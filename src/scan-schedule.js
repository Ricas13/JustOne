import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";
import { loadSnapshot, loadState } from "./store.js";

const DAY = 24 * 60 * 60 * 1000;

// "5:00, 13:00" -> ["05:00", "13:00"]. An empty list means no automatic scans.
export function parseTimes(value) {
  const parts = (Array.isArray(value) ? value : String(value ?? "").split(/[,;\s]+/)).map((x) => String(x).trim()).filter(Boolean);
  const times = parts.map((part) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(part);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`"${part.slice(0, 20)}" is not a time. Use for example 05:00, 13:00, 21:00`);
    return `${m[1].padStart(2, "0")}:${m[2]}`;
  });
  if (new Set(times).size > 12) throw new Error("use at most 12 scan times");
  return [...new Set(times)].sort();
}

function wallClock(ms, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(ms);
  const p = Object.fromEntries(parts.map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

// The moment at which the clock in this time zone shows the given date and time.
function toInstant(wall, timeZone) {
  let at = wall;
  for (let i = 0; i < 2; i += 1) at += wall - wallClock(at, timeZone);
  return at;
}

function slots(times, timeZone, now) {
  const today = Math.floor(wallClock(now, timeZone) / DAY) * DAY;
  return [-1, 0, 1].flatMap((day) => times.map((time) => {
    const [h, m] = time.split(":").map(Number);
    return toInstant(today + day * DAY + (h * 60 + m) * 60_000, timeZone);
  }));
}

export function lastSlot(times, timeZone, now) {
  return Math.max(-Infinity, ...slots(times, timeZone, now).filter((at) => at <= now));
}

export function nextSlot(times, timeZone, now) {
  const at = Math.min(Infinity, ...slots(times, timeZone, now).filter((x) => x > now));
  return Number.isFinite(at) ? at : null;
}

// The first time of the day downloads the lists again; the others reuse the downloaded lists.
export function dueScan({ times, timeZone, now, last, lastFull }) {
  if (!times.length) return null;
  if (lastSlot(times.slice(0, 1), timeZone, now) > lastFull) return "network";
  return lastSlot(times, timeZone, now) > last ? "cache" : null;
}

export function scanTimes(settings = {}) {
  try { return parseTimes(settings.scanTimes ?? config.scan.times); } catch { return parseTimes(config.scan.times); }
}

export function createScanSchedule({ manager, getState = loadState, getSnapshot = loadSnapshot, file = path.join(config.dataDir, "scan-times.json"), timeZone = config.scan.timeZone, now = Date.now, log = console.log }) {
  let done = null, seen = null, first = true, busy = false;

  // Before the first record exists, the saved channel list tells when it was made.
  async function load() {
    try {
      const saved = JSON.parse(await fs.readFile(file, "utf8"));
      if (Number.isFinite(saved.last) && Number.isFinite(saved.lastFull)) return saved;
    } catch (error) { if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error; }
    const snapshot = await getSnapshot();
    const last = Date.parse(snapshot.generatedAt) || 0;
    const downloads = (snapshot.sourceStatus || []).map((x) => Date.parse(x.cachedAt)).filter(Number.isFinite);
    return { last, lastFull: downloads.length ? Math.max(...downloads) : last };
  }

  // Every finished scan counts, also one started with the button and one that failed.
  async function record() {
    const status = manager.status();
    if (status.running || !status.finishedAt || status.id === seen) return;
    const at = Date.parse(status.finishedAt);
    done = { last: at, lastFull: status.sourceMode === "cache" ? done.lastFull : at };
    await fs.writeFile(`${file}.tmp`, `${JSON.stringify(done)}\n`, { mode: 0o600 });
    await fs.rename(`${file}.tmp`, file);
    seen = status.id;
  }

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      done ||= await load();
      await record();
      const starting = first;
      first = false;
      if (manager.status().running) return;
      if (starting && !(await getSnapshot()).channels?.length) return void manager.start("startup", { sourceMode: "auto" });
      const mode = dueScan({ times: scanTimes((await getState()).settings), timeZone, now: now(), ...done });
      if (mode) manager.start("scheduled", { sourceMode: mode });
      else if (starting) log("Using the saved channel list; no scan is due");
    } catch (error) {
      log(`Scan schedule: ${error.message}`);
    } finally { busy = false; }
  }
  return { tick };
}
