// Xtream-compatible provider account information (player_api.php `user_info`).
// Everything here is independent of playlist downloads and catalogue matching,
// and never starts a playback session.
import crypto from "node:crypto";
import { text } from "./util.js";

const DAY_MS = 86_400_000;
export const DEFAULT_WARNING_DAYS = Object.freeze({ amber: 30, orange: 7 });
export const MAX_ACCOUNT_RESPONSE_BYTES = 1024 * 1024;

function parsedUrl(value) {
  try {
    const parsed = new URL(text(value));
    return /^https?:$/.test(parsed.protocol) ? parsed : null;
  } catch {
    return null;
  }
}

function credentialsOf(parsed) {
  const username = parsed.searchParams.get("username");
  const password = parsed.searchParams.get("password");
  return username && password ? { username, password } : null;
}

// Mirrors deriveXtreamXmltvUrl: keeps scheme, host, port and any installation subdirectory.
export function deriveXtreamPlayerApiUrl(value) {
  const parsed = parsedUrl(value);
  if (!parsed || !/\/(?:get|playlist)\.php$/i.test(parsed.pathname)) return "";
  const credentials = credentialsOf(parsed);
  if (!credentials) return "";
  const dir = parsed.pathname.replace(/[^/]+$/, "");
  const api = new URL(`${dir}player_api.php`, parsed.origin);
  api.searchParams.set("username", credentials.username);
  api.searchParams.set("password", credentials.password);
  return api.toString();
}

// Identical credentials on the same endpoint share one request.
export function accountCredentialKey(value) {
  const api = deriveXtreamPlayerApiUrl(value);
  if (!api) return "";
  const parsed = new URL(api);
  const credentials = credentialsOf(parsed);
  return crypto.createHash("sha256")
    .update(`${parsed.origin}${parsed.pathname}\n${credentials.username}\n${credentials.password}`)
    .digest("hex").slice(0, 24);
}

function flag(value) {
  if (value === true || value === 1 || value === "1") return true;
  if (value === false || value === 0 || value === "0") return false;
  return null;
}

function count(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

function unixToIso(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "number" && !/^\d+(\.\d+)?$/.test(String(value).trim())) return null;
  let n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n > 1e11) n /= 1000; // millisecond timestamps
  const ms = n * 1000;
  // Sanity window 2000..2100 so garbage values never read as dates.
  if (ms < Date.UTC(2000, 0, 1) || ms > Date.UTC(2100, 0, 1)) return null;
  return new Date(ms).toISOString();
}

// Normalises a raw player_api.php reply. `reason` is set when the reply is not usable.
export function normaliseAccountInfo(payload) {
  const raw = payload && typeof payload === "object" ? payload.user_info : null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { supported: false, info: null };
  const hasExpKey = Object.prototype.hasOwnProperty.call(raw, "exp_date");
  const expiresAt = unixToIso(raw.exp_date);
  return {
    supported: true,
    info: {
      auth: flag(raw.auth),
      status: text(raw.status) || null,
      expiresAt,
      // Only an explicit JSON null counts as "no expiry". A missing or malformed
      // value stays unknown instead of being read as an unlimited subscription.
      noExpiry: hasExpKey && raw.exp_date === null,
      expiryMalformed: hasExpKey && raw.exp_date !== null && !expiresAt,
      activeConnections: count(raw.active_cons),
      maxConnections: count(raw.max_connections),
      createdAt: unixToIso(raw.created_at),
      isTrial: flag(raw.is_trial),
    },
  };
}

export function normaliseWarningDays(value = {}) {
  const amber = Number(value.amber ?? value.amberDays);
  const orange = Number(value.orange ?? value.orangeDays);
  const a = Number.isFinite(amber) && amber >= 2 ? Math.floor(amber) : DEFAULT_WARNING_DAYS.amber;
  const o = Number.isFinite(orange) && orange >= 1 ? Math.floor(orange) : DEFAULT_WARNING_DAYS.orange;
  return o < a ? { amber: a, orange: o } : { ...DEFAULT_WARNING_DAYS };
}

// -> { state, tone, label, daysRemaining, hoursRemaining }
export function classifyAccount(record, { now = Date.now(), warn = DEFAULT_WARNING_DAYS } = {}) {
  const none = { daysRemaining: null, hoursRemaining: null };
  if (!record || record.outcome === "unsupported") return { state: "unsupported", tone: "grey", label: "Unsupported", ...none };
  const info = record.info;
  if (record.outcome === "auth_failed" || info?.auth === false) return { state: "auth_failed", tone: "red", label: "Authentication failed", ...none };
  if (!info) return { state: "unknown", tone: "grey", label: record.outcome === "unavailable" ? "Unavailable" : "Unknown", ...none };
  const status = String(info.status || "").toLowerCase();
  if (/banned|disabled|blocked|suspend/.test(status)) return { state: "disabled", tone: "red", label: status.includes("ban") ? "Banned" : "Disabled", ...none };
  if (info.expiresAt) {
    const ms = Date.parse(info.expiresAt) - now;
    const days = Math.ceil(ms / DAY_MS);
    const view = { daysRemaining: Math.max(0, days), hoursRemaining: Math.max(0, Math.floor(ms / 3_600_000)) };
    if (ms <= 0 || status === "expired") return { state: "expired", tone: "red", label: "Expired", ...view, daysRemaining: 0, hoursRemaining: 0 };
    if (ms < DAY_MS) return { state: "expiring", tone: "red", label: "Expires in under 24h", ...view };
    if (days <= warn.orange) return { state: "expiring", tone: "orange", label: `${days} day${days === 1 ? "" : "s"} left`, ...view };
    if (days <= warn.amber) return { state: "expiring", tone: "amber", label: `${days} days left`, ...view };
    return { state: "active", tone: "green", label: `${days} days left`, ...view };
  }
  if (status === "expired") return { state: "expired", tone: "red", label: "Expired", daysRemaining: 0, hoursRemaining: 0 };
  if (info.noExpiry) return { state: "no_expiry", tone: "neutral", label: "No expiry", ...none };
  return { state: "unknown", tone: "grey", label: "Expiry unknown", ...none };
}

export function accountIsStale(record, { now = Date.now(), refreshMinutes = 360 } = {}) {
  if (!record?.info && record?.outcome !== "unsupported") return false;
  if (record.transient === true || record.outcome === "unavailable") return true;
  if (!record.lastSuccessAt) return false;
  const limit = Math.max(1, refreshMinutes) * 60_000 * 2;
  return now - Date.parse(record.lastSuccessAt) > limit;
}

function redact(message, parsed) {
  let out = String(message || "request failed");
  const credentials = parsed ? credentialsOf(parsed) : null;
  for (const secret of [credentials?.username, credentials?.password]) {
    if (secret && secret.length > 1) out = out.split(secret).join("***");
  }
  return out.replace(/https?:\/\/\S+/g, "[provider]").slice(0, 200);
}

async function readLimited(response, limit) {
  const reader = response.body?.getReader?.();
  if (!reader) return (await response.text()).slice(0, limit);
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) { await reader.cancel().catch(() => {}); throw new Error("account response too large"); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// One player_api request. Never throws: always resolves to an outcome.
export async function fetchAccountInfo(playlistUrl, { fetchImpl = fetch, timeoutMs = 10_000, userAgent = "JustOne account check" } = {}) {
  const api = deriveXtreamPlayerApiUrl(playlistUrl);
  if (!api) return { outcome: "unsupported", info: null };
  const parsed = new URL(api);
  try {
    const response = await fetchImpl(api, {
      headers: { accept: "application/json", "user-agent": userAgent },
      signal: AbortSignal.timeout(Math.max(1000, timeoutMs)),
    });
    if (response.status === 401) return { outcome: "auth_failed", info: null, error: "HTTP 401" };
    if (response.status === 404) return { outcome: "unsupported", info: null, error: "HTTP 404" };
    if (!response.ok) return { outcome: "unavailable", info: null, error: `HTTP ${response.status}` };
    const body = await readLimited(response, MAX_ACCOUNT_RESPONSE_BYTES);
    let payload;
    try { payload = JSON.parse(body); } catch { return { outcome: "unsupported", info: null, error: "not a player API response" }; }
    const normalised = normaliseAccountInfo(payload);
    if (!normalised.supported) return { outcome: "unsupported", info: null, error: "no user_info in response" };
    return { outcome: normalised.info.auth === false ? "auth_failed" : "ok", info: normalised.info };
  } catch (error) {
    return { outcome: "unavailable", info: null, error: redact(error?.name === "TimeoutError" ? "request timed out" : error?.message, parsed) };
  }
}

// Merges a fresh result into the previous record, keeping last-known-good on transient failure.
export function mergeAccountResult(previous, result, { credKey, now = Date.now() } = {}) {
  const at = new Date(now).toISOString();
  const base = { credKey, lastAttemptAt: at };
  if (result.outcome === "unavailable") {
    const sameAccount = previous && previous.credKey === credKey;
    return {
      ...base,
      outcome: sameAccount && previous.info ? previous.outcome : "unavailable",
      info: sameAccount ? previous.info || null : null,
      lastSuccessAt: sameAccount ? previous.lastSuccessAt || null : null,
      lastError: result.error || "unavailable",
      lastFailureAt: at,
      transient: true,
    };
  }
  return {
    ...base,
    outcome: result.outcome,
    info: result.info,
    lastSuccessAt: at,
    lastError: result.outcome === "ok" ? null : result.error || null,
    lastFailureAt: null,
    transient: false,
  };
}

export function createAccountManager({
  loadState, loadAccounts, saveAccounts, fetchImpl = fetch,
  concurrency = 3, timeoutMs = 10_000, now = () => Date.now(), defaultRefreshMinutes = 360,
} = {}) {
  let running = null;
  let lastRun = null;

  function settingsOf(state) {
    const s = state?.settings || {};
    const minutes = Number(s.accountRefreshMinutes);
    return {
      refreshMinutes: Number.isFinite(minutes) && minutes >= 0 ? minutes : defaultRefreshMinutes,
      warn: normaliseWarningDays(s.accountWarnings || {}),
    };
  }

  function view(source, record, settings) {
    const supported = Boolean(deriveXtreamPlayerApiUrl(source.url));
    const classification = record || !supported
      ? classifyAccount(record || { outcome: "unsupported" }, { now: now(), warn: settings.warn })
      : { state: "unknown", tone: "grey", label: "Not checked yet", daysRemaining: null, hoursRemaining: null };
    return {
      sourceId: source.id,
      supported,
      outcome: record?.outcome || (supported ? "pending" : "unsupported"),
      info: record?.info || null,
      lastAttemptAt: record?.lastAttemptAt || null,
      lastSuccessAt: record?.lastSuccessAt || null,
      lastError: record?.lastError || null,
      stale: record ? accountIsStale(record, { now: now(), refreshMinutes: settings.refreshMinutes }) : false,
      ...classification,
    };
  }

  async function list() {
    const state = await loadState();
    const store = await loadAccounts();
    const settings = settingsOf(state);
    const accounts = {};
    for (const source of state.sources || []) accounts[source.id] = view(source, store[source.id], settings);
    return { settings, accounts, running: Boolean(running), lastRun };
  }

  async function runRefresh(sourceIds, { onlyDue = false } = {}) {
    const state = await loadState();
    const settings = settingsOf(state);
    const store = await loadAccounts();
    const wanted = new Set(sourceIds || []);
    const sources = (state.sources || []).filter((s) => (!sourceIds || wanted.has(s.id)));
    const groups = new Map();
    for (const source of sources) {
      const credKey = accountCredentialKey(source.url);
      if (!credKey) {
        if (!store[source.id] || store[source.id].outcome !== "unsupported") {
          store[source.id] = { credKey: "", outcome: "unsupported", info: null, lastAttemptAt: new Date(now()).toISOString(), lastSuccessAt: null, lastError: null };
        }
        continue;
      }
      const previous = store[source.id];
      if (onlyDue && previous && previous.credKey === credKey && settings.refreshMinutes > 0) {
        const age = now() - Date.parse(previous.lastAttemptAt || 0);
        if (Number.isFinite(age) && age < settings.refreshMinutes * 60_000) continue;
      }
      if (onlyDue && settings.refreshMinutes === 0 && previous && previous.credKey === credKey) continue;
      if (!groups.has(credKey)) groups.set(credKey, { credKey, url: source.url, sources: [] });
      groups.get(credKey).sources.push(source);
    }
    const queue = [...groups.values()];
    let checked = 0;
    async function worker() {
      while (queue.length) {
        const group = queue.shift();
        const result = await fetchAccountInfo(group.url, { fetchImpl, timeoutMs });
        checked += 1;
        for (const source of group.sources) {
          store[source.id] = mergeAccountResult(store[source.id], result, { credKey: group.credKey, now: now() });
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length || 1)) }, worker));
    // Drop records for removed playlists.
    const live = new Set((state.sources || []).map((s) => s.id));
    for (const id of Object.keys(store)) if (!live.has(id)) delete store[id];
    await saveAccounts(store);
    lastRun = { at: new Date(now()).toISOString(), requests: checked, sources: sources.length };
    return lastRun;
  }

  // Single-flight: concurrent callers share the in-progress run.
  function refresh(sourceIds = null, options = {}) {
    if (running) return { started: false, done: running };
    const done = runRefresh(sourceIds, options).catch((error) => {
      console.error("[accounts] refresh failed:", error.message);
      lastRun = { at: new Date(now()).toISOString(), error: error.message };
      return lastRun;
    }).finally(() => { running = null; });
    running = done;
    return { started: true, done };
  }

  return {
    list,
    refresh,
    refreshDue: () => refresh(null, { onlyDue: true }),
    isRunning: () => Boolean(running),
    settingsOf,
  };
}
