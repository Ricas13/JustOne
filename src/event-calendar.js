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

async function loadTheSportsDb({ key, sports, days, now, fetchImpl, timeoutMs }) {
  const events = [];
  const errors = [];
  const base = `https://www.thesportsdb.com/api/v1/json/${encodeURIComponent(key)}/eventsday.php`;
  for (let offset = 0; offset < days; offset++) {
    const day = new Date(now + offset * DAY_MS).toISOString().slice(0, 10);
    for (const sport of sports) {
      const url = `${base}?d=${day}&s=${encodeURIComponent(sport)}`;
      try {
        const response = await fetchImpl(url, {
          signal: AbortSignal.timeout(timeoutMs),
          headers: { "user-agent": "JustOne Catalog event-calendar/1.0", accept: "application/json" },
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        events.push(...parseTheSportsDbEvents(await response.json()));
      } catch (error) {
        const cause = error?.cause?.code || error?.cause?.message;
        errors.push(`${day} ${sport}: ${error.message}${cause ? ` (${cause})` : ""}`);
      }
    }
  }
  return { events, error: errors.length ? `thesportsdb: ${errors.length} request(s) failed, e.g. ${errors[0]}` : "" };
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
} = {}) {
  const status = { enabled: Boolean(settings?.enabled), sources: {}, errors: [], cached: false, events: 0 };
  if (!settings?.enabled) return { events: [], status };

  const cache = await readCacheImpl();
  const events = [];
  const nextCache = { ...(cache || {}), sources: { ...(cache?.sources || {}) } };

  const manual = await loadManual(settings.manualFile);
  events.push(...manual.events);
  status.sources.manual = manual.events.length;
  if (manual.error) status.errors.push(manual.error);

  if (settings.sources.includes("thesportsdb")) {
    const cached = cache?.sources?.thesportsdb;
    const age = now - Date.parse(cached?.fetchedAt || "");
    if (Array.isArray(cached?.events) && Number.isFinite(age) && age >= 0 && age < settings.cacheMinutes * 60_000) {
      events.push(...cached.events);
      status.sources.thesportsdb = cached.events.length;
      status.cached = true;
    } else {
      const result = await loadTheSportsDb({
        key: settings.theSportsDbKey,
        sports: settings.sports,
        days: settings.days,
        now,
        fetchImpl,
        timeoutMs: settings.timeoutMs,
      });
      if (result.events.length || !result.error) {
        nextCache.sources.thesportsdb = { fetchedAt: new Date(now).toISOString(), events: result.events };
        events.push(...result.events);
        status.sources.thesportsdb = result.events.length;
      } else if (Array.isArray(cached?.events)) {
        // Total failure: keep serving the last good fetch rather than nothing.
        events.push(...cached.events);
        status.sources.thesportsdb = cached.events.length;
        status.cached = true;
      } else {
        status.sources.thesportsdb = 0;
      }
      if (result.error) status.errors.push(result.error);
    }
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
