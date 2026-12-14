import fsp from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";
import { hash, text } from "./util.js";

// Event calendar: a forward-looking list of real events (title, start time,
// category, optional platform such as "Netflix") used to give provider event
// slots a correct start time and a clean title. It is event-first on purpose:
// streaming-exclusive events have no linear TV channel to look up, and the
// stream itself always comes from an IPTV provider slot.
//
// Sources (all optional, all non-fatal):
//   manual       data/manual-events.json, for one-off events no API lists
//   thesportsdb  TheSportsDB "events on a day" listing for the next N days
//
// A failed source never blocks a refresh: the last successful fetch is cached
// and reused, and a missing calendar just means slots keep their own times.

const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_FILE = () => path.join(config.dataDir, "event-calendar-cache.json");

function cleanTitle(value) {
  return text(String(value ?? "").replace(/<[^>]*>/g, " "));
}

/** @returns {{id:string,title:string,start:number,end:number|null,category:string,platform:string,source:string}|null} */
export function normalizeCalendarEvent(raw, source) {
  const title = cleanTitle(raw?.title);
  const start = Number.isFinite(Number(raw?.start)) ? Number(raw.start) : Date.parse(String(raw?.start ?? ""));
  if (!title || !Number.isFinite(start)) return null;
  const minutes = Number(raw?.durationMinutes);
  return {
    id: `cal-${hash(`${source}|${title}|${new Date(start).toISOString()}`, 12)}`,
    title,
    start,
    end: Number.isFinite(minutes) && minutes > 0 ? start + minutes * 60_000 : null,
    category: cleanTitle(raw?.category),
    platform: cleanTitle(raw?.platform),
    source,
  };
}

/** Manual list: [{ "title": "...", "start": "2026-12-20T20:00:00Z", "category": "Boxing", "platform": "Netflix", "durationMinutes": 240 }] */
export function parseManualEvents(payload) {
  const rows = Array.isArray(payload) ? payload : Array.isArray(payload?.events) ? payload.events : [];
  return rows.map((row) => normalizeCalendarEvent(row, "manual")).filter(Boolean);
}

/**
 * TheSportsDB eventsday listing: { events: [{ strEvent, strTimestamp, dateEvent, strTime, strSport, strLeague }] }.
 * strTimestamp is UTC without a zone suffix; dateEvent/strTime are the fallback.
 */
export function parseTheSportsDbEvents(payload) {
  const rows = Array.isArray(payload?.events) ? payload.events : [];
  const out = [];
  for (const row of rows) {
    let stamp = text(row.strTimestamp);
    if (!stamp && row.dateEvent) stamp = `${row.dateEvent}T${text(row.strTime) || "00:00:00"}`;
    if (!stamp) continue;
    const iso = /(?:Z|[+-]\d{2}:?\d{2})$/.test(stamp) ? stamp : `${stamp.replace(" ", "T")}Z`;
    const event = normalizeCalendarEvent({
      title: row.strEvent || row.strEventAlternate,
      start: iso,
      category: row.strLeague || row.strSport,
    }, "thesportsdb");
    if (event) out.push(event);
  }
  return out;
}

async function readCache() {
  try {
    const parsed = JSON.parse(await fsp.readFile(CACHE_FILE(), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

async function writeCache(cache) {
  try {
    await fsp.mkdir(config.dataDir, { recursive: true });
    await fsp.writeFile(CACHE_FILE(), `${JSON.stringify(cache)}\n`);
  } catch (error) {
    console.warn("Event calendar cache write failed:", error.message);
  }
}

async function loadManual(file) {
  try {
    return { events: parseManualEvents(JSON.parse(await fsp.readFile(file, "utf8"))) };
  } catch (error) {
    if (error.code === "ENOENT") return { events: [] };
    return { events: [], error: `manual events: ${error.message}` };
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One request per (day, sport), each cached on its own. The free tier rate-limits (HTTP 429),
 * so requests are paced, and after a 429 the rest of the run is skipped; the next refresh fills
 * in only the (day, sport) pairs still missing or stale instead of starting over.
 */
async function loadTheSportsDb({ key, sports, days, now, fetchImpl, timeoutMs, cached, cacheMs, delayMs, sleepImpl }) {
  const requests = { ...(cached?.requests || {}) };
  const errors = [];
  const base = `https://www.thesportsdb.com/api/v1/json/${encodeURIComponent(key)}/eventsday.php`;
  let rateLimited = false;
  let needsPause = false; // pace only after a request that reached the API
  for (let offset = 0; offset < days && !rateLimited; offset++) {
    const day = new Date(now + offset * DAY_MS).toISOString().slice(0, 10);
    for (const sport of sports) {
      const id = `${day}|${sport}`;
      const age = now - Date.parse(requests[id]?.fetchedAt || "");
      if (Array.isArray(requests[id]?.events) && Number.isFinite(age) && age >= 0 && age < cacheMs) continue;
      if (needsPause && delayMs > 0) await sleepImpl(delayMs);
      needsPause = false;
      try {
        const response = await fetchImpl(`${base}?d=${day}&s=${encodeURIComponent(sport)}`, {
          signal: AbortSignal.timeout(timeoutMs),
          headers: { "user-agent": "JustOne Catalog event-calendar/1.0", accept: "application/json" },
        });
        needsPause = true;
        if (response.status === 429) { rateLimited = true; throw new Error("HTTP 429 (rate limited; will retry on the next refresh)"); }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        requests[id] = { fetchedAt: new Date(now).toISOString(), events: parseTheSportsDbEvents(await response.json()) };
      } catch (error) {
        const cause = error?.cause?.code || error?.cause?.message;
        errors.push(`${id}: ${error.message}${cause ? ` (${cause})` : ""}`);
        if (rateLimited) break;
      }
    }
  }
  // Forget entries for days that have passed.
  const horizonStart = new Date(now - DAY_MS).toISOString().slice(0, 10);
  for (const id of Object.keys(requests)) if (id.slice(0, 10) < horizonStart) delete requests[id];
  const events = Object.values(requests).flatMap((entry) => entry.events || []);
  return { requests, events, error: errors.length ? `thesportsdb: ${errors.length} request(s) failed, e.g. ${errors[0]}` : "" };
}

/**
 * Loads the calendar. Returns { events, status }. Never throws.
 * options are injectable for tests; defaults come from config.eventCalendar.
 */
export async function loadEventCalendar({
  now = Date.now(),
  settings = config.eventCalendar,
  fetchImpl = fetch,
  readCacheImpl = readCache,
  writeCacheImpl = writeCache,
  sleepImpl = sleep,
} = {}) {
  const status = { enabled: Boolean(settings?.enabled), sources: {}, errors: [], events: 0 };
  if (!settings?.enabled) return { events: [], status };

  const cache = await readCacheImpl();
  const events = [];
  const nextCache = { ...(cache || {}), sources: { ...(cache?.sources || {}) } };

  const manual = await loadManual(settings.manualFile);
  events.push(...manual.events);
  status.sources.manual = manual.events.length;
  if (manual.error) status.errors.push(manual.error);

  if (settings.sources.includes("thesportsdb")) {
    const result = await loadTheSportsDb({
      key: settings.theSportsDbKey,
      sports: settings.sports,
      days: settings.days,
      now,
      fetchImpl,
      timeoutMs: settings.timeoutMs,
      cached: cache?.sources?.thesportsdb,
      cacheMs: settings.cacheMinutes * 60_000,
      delayMs: settings.requestDelayMs ?? 0,
      sleepImpl,
    });
    nextCache.sources.thesportsdb = { requests: result.requests };
    events.push(...result.events);
    status.sources.thesportsdb = result.events.length;
    if (result.error) status.errors.push(result.error);
  }

  if (JSON.stringify(nextCache.sources) !== JSON.stringify(cache?.sources || {})) await writeCacheImpl(nextCache);

  // Keep only events still relevant: from just before now to the horizon, de-duplicated.
  const horizon = now + settings.days * DAY_MS;
  const seen = new Set();
  const usable = events.filter((event) => {
    if (event.start < now - 12 * 60 * 60_000 || event.start > horizon + DAY_MS) return false;
    if (seen.has(event.id)) return false;
    seen.add(event.id);
    return true;
  }).sort((a, b) => a.start - b.start);
  status.events = usable.length;
  return { events: usable, status };
}
