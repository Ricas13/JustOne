import path from "node:path";
function intEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}
function boolEnv(name, fallback = false) {
  const value = process.env[name];
  if (value == null || value === "") return fallback;
  return /^(1|true|yes|on)$/i.test(value);
}
function timeZoneEnv(name, fallback) {
  try { return new Intl.DateTimeFormat("en", { timeZone: process.env[name] || fallback }).resolvedOptions().timeZone; } catch {
    console.warn(`${name} is not a known time zone; using ${fallback}`);
    return fallback;
  }
}
function cleanUrl(value, fallback = "") {
  return String(value || fallback).replace(/\/+$/, "");
}
function csvEnv(name, fallback = "") {
  return String(process.env[name] || fallback)
    .split(",")
    .map((x) => x.trim().toUpperCase())
    .filter(Boolean);
}

const adminPort = intEnv("PORT", 8090);
const internalPort = intEnv("INTERNAL_PORT", 8091);

export const config = {
  port: adminPort,
  bindAddress: String(process.env.BIND_ADDRESS || "0.0.0.0"),
  internalPort,
  internalBindAddress: String(process.env.INTERNAL_BIND_ADDRESS || "0.0.0.0"),
  internalBaseUrl: cleanUrl(process.env.INTERNAL_BASE_URL, `http://justone-catalog:${internalPort}`),
  internalKey: String(process.env.INTERNAL_KEY || ""),
  dataDir: path.resolve(process.env.DATA_DIR || "./data"),
  adminKey: String(process.env.ADMIN_KEY || ""),

  scan: { times: process.env.SCAN_TIMES ?? "05:00,13:00,21:00", timeZone: timeZoneEnv("SCAN_TIMEZONE", "Europe/Lisbon") },
  providerCacheMaxAgeMinutes: intEnv("PROVIDER_CACHE_MAX_AGE_MINUTES", 24 * 60),

  accounts: {
    // Xtream account metadata (player_api.php). 0 disables the scheduled check; manual refresh still works.
    refreshMinutes: intEnv("ACCOUNT_REFRESH_MINUTES", 6 * 60),
    concurrency: Math.max(1, intEnv("ACCOUNT_REFRESH_CONCURRENCY", 3)),
    timeoutMs: Math.max(1000, intEnv("ACCOUNT_REQUEST_TIMEOUT_MS", 10000)),
  },
  fetchTimeoutMs: intEnv("FETCH_TIMEOUT_MS", 30000),
  xmltvFetchTimeoutMs: intEnv("XMLTV_FETCH_TIMEOUT_MS", 5 * 60 * 1000),
  playlistFetchTimeoutMs: intEnv("PLAYLIST_FETCH_TIMEOUT_MS", 30 * 60 * 1000),
  playlistMaxLineLength: intEnv("PLAYLIST_MAX_LINE_LENGTH", 4 * 1024 * 1024),
  qualityOrder: String(process.env.DEFAULT_QUALITY_ORDER || "FHD,HD,UHD,SD,UNKNOWN")
    .split(",").map((x) => x.trim().toUpperCase()).filter(Boolean),

  streamProxy: {
    enabled: boolEnv("STREAM_PROXY_ENABLED", false),
    masterEnabled: boolEnv("STREAM_PROXY_MASTER_ENABLED", false),
    // Keep proxy bearer auth separate from the legacy internal-output key so
    // enabling the proxy cannot break an existing Dispatcharr rollback path.
    // INTERNAL_KEY remains a compatibility fallback for earlier deployments.
    key: String(process.env.STREAM_PROXY_KEY || process.env.INTERNAL_KEY || ""),
    startupTimeoutMs: intEnv("STREAM_STARTUP_TIMEOUT_MS", 8000),
    startupQueueTimeoutMs: intEnv("STREAM_STARTUP_QUEUE_TIMEOUT_MS", 1500),
    stallTimeoutMs: intEnv("STREAM_STALL_TIMEOUT_MS", 15000),
    relayGraceMs: intEnv("STREAM_RELAY_GRACE_MS", 8000),
    failoverWindowMs: intEnv("STREAM_FAILOVER_WINDOW_MS", 12000),
    failureCooldownMs: intEnv("STREAM_FAILURE_COOLDOWN_MS", 10000),
    notFoundCooldownMs: intEnv("STREAM_NOT_FOUND_COOLDOWN_MS", 300000),
    sourceFailureCooldownMs: intEnv("STREAM_SOURCE_FAILURE_COOLDOWN_MS", 60000),
    maxClientBufferBytes: intEnv("STREAM_MAX_CLIENT_BUFFER_BYTES", 8 * 1024 * 1024),
    startupBufferBytes: intEnv("STREAM_STARTUP_BUFFER_BYTES", 256 * 1024),
    replayBufferBytes: intEnv("STREAM_REPLAY_BUFFER_BYTES", 1024 * 1024),
    failoverKeepaliveMs: intEnv("STREAM_FAILOVER_KEEPALIVE_MS", 500),
    userAgent: String(process.env.STREAM_USER_AGENT || "VLC/3.0.20 LibVLC/3.0.20"),
  },
  dlhd: {
    enabled: boolEnv("DLHD_FILTER_ENABLED", true),
    // DLHD_BASE_URL may list several mirrors, comma-separated; they are tried in order.
    baseUrls: String(process.env.DLHD_BASE_URL || "https://dlive.sx").split(",").map((x) => cleanUrl(x.trim())).filter(Boolean),
    baseUrl: cleanUrl(String(process.env.DLHD_BASE_URL || "https://dlive.sx").split(",")[0].trim()),
    apiKey: String(process.env.DLHD_API_KEY || ""),
    include247: boolEnv("DLHD_INCLUDE_247", true),
    includeSchedule: boolEnv("DLHD_INCLUDE_SCHEDULE", true),
    includeUpcoming: boolEnv("DLHD_INCLUDE_UPCOMING", true),
    failClosed: boolEnv("DLHD_FAIL_CLOSED", true),
    // When DLHD is unreachable AND no earlier list was saved, fall back to the built-in
    // UK/PT/US lineups instead of refusing to publish anything.
    lineupFallback: boolEnv("DLHD_LINEUP_FALLBACK", true),
    staticCountries: csvEnv("DLHD_STATIC_COUNTRIES", "ALL"),
    // DLHD's 24/7 list has no national Portuguese/UK/US general channels (TVI, SIC, RTP,
    // BBC One...). The built-in lineups for these countries are added next to DLHD's list
    // so such channels keep a place in the catalogue. UK, PT, US, ALL or NONE.
    lineupSupplement: csvEnv("DLHD_LINEUP_SUPPLEMENT", "PT"),
  },
  // Events listed by the IPTV providers themselves (numbered "LIVE EVENT 03 [Title]"
  // slots) that DLHD does not carry. They are clustered per event, attached to a
  // standalone DLHD event when one matches, and expire after their time window.
  providerEvents: {
    enabled: boolEnv("PROVIDER_EVENTS_ENABLED", true),
    groups: String(process.env.PROVIDER_EVENT_GROUPS || "\\bppv\\b|live\\s*events?|\\bevents?\\b|\\bevento\\b|\\bdazn\\b"),
    timezone: String(process.env.PROVIDER_EVENT_TIMEZONE || "UTC"),
    // Some provider sections write local clocks. "regex=Zone" pairs separated by ";", tested
    // against the group title; the first match wins and anything else uses PROVIDER_EVENT_TIMEZONE.
    groupTimezones: String(process.env.PROVIDER_EVENT_GROUP_TIMEZONES
      ?? "\\bcanada\\b=America/New_York;\\bmax ppv\\b=America/New_York;\\bfrance dazn\\b=Europe/Paris;\\b(?:uk|uefa)\\b=Europe/London"),
    // Short window: an event channel with nothing airing should not sit on the Jellyfin home screen.
    leadMinutes: intEnv("PROVIDER_EVENT_LEAD_MINUTES", 60),
    tailMinutes: intEnv("PROVIDER_EVENT_TAIL_MINUTES", 15),
    maxRowsPerSource: intEnv("PROVIDER_EVENT_MAX_ROWS_PER_SOURCE", 5000),
    maxEvents: intEnv("PROVIDER_EVENT_MAX_EVENTS", 150),
  },
  // Forward-looking event calendar (next N days) that supplies real start times and
  // clean titles for provider event slots. Every source is optional and non-fatal.
  eventCalendar: {
    enabled: boolEnv("EVENT_CALENDAR_ENABLED", true),
    sources: String(process.env.EVENT_CALENDAR_SOURCES || "manual,thesportsdb").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean),
    manualFile: path.resolve(process.env.EVENT_CALENDAR_MANUAL_FILE || path.join(process.env.DATA_DIR || "./data", "manual-events.json")),
    theSportsDbKey: String(process.env.EVENT_CALENDAR_THESPORTSDB_KEY || "123"),
    sports: String(process.env.EVENT_CALENDAR_SPORTS || "Fighting,Motorsport").split(",").map((x) => x.trim()).filter(Boolean),
    days: Math.max(1, intEnv("EVENT_CALENDAR_DAYS", 7)),
    cacheMinutes: intEnv("EVENT_CALENDAR_CACHE_MINUTES", 12 * 60),
    timeoutMs: intEnv("EVENT_CALENDAR_TIMEOUT_MS", 15000),
    // The free API rate-limits; pace requests (~27/min).
    requestDelayMs: intEnv("EVENT_CALENDAR_REQUEST_DELAY_MS", 2200),
  },
  // Generic XMLTV categories (Movie / Sports / Kids / News) so Jellyfin's Live TV
  // "Upcoming ..." rows have something to sort programmes by.
  guideCategories: {
    enabled: boolEnv("GUIDE_CATEGORIES_ENABLED", true),
  },
  // Films and TV: a separate service (see vod/). Everything about it is off while VOD_KEY is empty.
  vod: {
    key: String(process.env.VOD_KEY || ""),
    url: cleanUrl(process.env.VOD_URL, "http://justone-vod:8100"),
  },

  dispatcharr: {
    url: cleanUrl(process.env.DISPATCHARR_URL),
    apiKey: String(process.env.DISPATCHARR_API_KEY || ""),
    username: String(process.env.DISPATCHARR_USERNAME || ""),
    password: String(process.env.DISPATCHARR_PASSWORD || ""),
    applyEnabled: boolEnv("DISPATCHARR_APPLY_ENABLED", false),
    syncLogos: boolEnv("DISPATCHARR_SYNC_LOGOS", true),
    epgRefreshHours: intEnv("DISPATCHARR_EPG_REFRESH_HOURS", 24),
    autoSyncEnabled: boolEnv("DISPATCHARR_AUTO_SYNC_ENABLED", true),
    autoSyncPollSeconds: intEnv("DISPATCHARR_AUTO_SYNC_POLL_SECONDS", 5),
    autoSyncTimeoutMinutes: intEnv("DISPATCHARR_AUTO_SYNC_TIMEOUT_MINUTES", 15),
  },
};

export function withInternalKey(url) {
  const u = new URL(url);
  // Event artwork is generated by a dedicated metadata-only listener on the
  // next internal port. It remains on media_net and is never host-published.
  if (u.pathname.startsWith("/artwork/") && Number(u.port || 80) === config.internalPort) {
    u.port = String(config.internalPort + 1);
  }
  if (config.internalKey) u.searchParams.set("key", config.internalKey);
  return u.toString();
}


export function withStreamProxyKey(url) {
  const u = new URL(url);
  if (config.streamProxy.key) u.searchParams.set("key", config.streamProxy.key);
  return u.toString();
}
