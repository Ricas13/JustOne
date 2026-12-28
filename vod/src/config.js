import path from "node:path";

const env = process.env;
const url = (value, fallback = "") => String(value || fallback).replace(/\/+$/, "");
const number = (name, fallback, min = 0) => {
  const value = Number(env[name]);
  return env[name] !== undefined && env[name] !== "" && Number.isFinite(value) ? Math.max(min, value) : fallback;
};

export const config = {
  port: number("VOD_PORT", 8100),
  // One key for JustOne, this service and the bridge plugin. Never appears in a STRM file.
  key: String(env.VOD_KEY || ""),
  dataDir: path.resolve(env.VOD_DATA_DIR || "./vod-data"),
  libraryDir: path.resolve(env.VOD_LIBRARY_DIR || "./vod-library"),
  // Address written into the STRM files. The media server must be able to reach it.
  publicUrl: url(env.VOD_PUBLIC_URL, "http://justone-vod:8100"),
  justoneUrl: url(env.VOD_JUSTONE_URL, "http://justone-catalog:8091"),
  dispatcharrUrl: url(env.DISPATCHARR_URL, "http://dispatcharr:9191"),
  bridgeUrl: url(env.VOD_BRIDGE_URL, `http://${new URL(url(env.DISPATCHARR_URL, "http://dispatcharr:9191")).hostname}:9655`),
  tmdbKey: String(env.TMDB_API_KEY || ""),
  tmdbUrl: url(env.TMDB_API_URL, "https://api.themoviedb.org/3"),
  userAgent: String(env.STREAM_USER_AGENT || "VLC/3.0.20 LibVLC/3.0.20"),
  syncHours: number("VOD_SYNC_HOURS", 24, 1),
  detailDelayMs: number("VOD_DETAIL_DELAY_MS", 1000, 0),
  checkDelayMs: number("VOD_CHECK_DELAY_MS", 1000, 200),
  removeAfterDays: number("VOD_REMOVE_AFTER_DAYS", 7, 1),
  maxNewPerDay: number("VOD_MAX_NEW_PER_DAY", 20000, 1),
  includeAdult: /^(1|true|yes|on)$/i.test(env.VOD_INCLUDE_ADULT || ""),
};

// Changed from the JustOne page while running; kept in the database.
export const DEFAULT_SETTINGS = Object.freeze({
  running: false, // nothing is read or written until you press Start
  targetMovies: 500,
  targetSeries: 50,
  languages: "", // empty: all
  // Optional limits for films. At 0, Live TV and films share every connection, first come first served.
  livePeak: 0, // connections Live TV usually needs at its busiest
  spare: 0, // kept free on top of that, for channel changes
  checking: true, // ask the provider for each title, and hide the ones it keeps refusing
  checkFirst: "PT", // languages to check before the others
  connected: false, // set by Connect; new lists are then connected automatically
});

export function cleanSettings(input, current = DEFAULT_SETTINGS) {
  const out = { ...DEFAULT_SETTINGS, ...current };
  for (const key of ["targetMovies", "targetSeries", "livePeak", "spare"]) {
    if (input[key] === undefined) continue;
    const value = Number(input[key]);
    const max = key.startsWith("target") ? 1_000_000 : 1000;
    if (!Number.isInteger(value) || value < 0 || value > max) throw new Error(`${key} must be a whole number from 0 to ${max}`);
    out[key] = value;
  }
  for (const key of ["running", "connected", "checking"]) if (input[key] !== undefined) out[key] = input[key] === true;
  for (const key of ["languages", "checkFirst"]) {
    if (input[key] === undefined) continue;
    out[key] = [...new Set(String(input[key]).toUpperCase().split(/[\s,]+/).filter((x) => /^[A-Z0-9-]{1,12}$/.test(x)))].join(",");
  }
  return out;
}
