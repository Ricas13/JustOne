import { attr, text } from "./util.js";

// The display name starts at the first comma after the attributes. Attribute values
// may contain commas themselves (tvg-name="Rai Radio 1, Roma"), so quoted values are skipped.
const EXTINF_HEAD_RE = /^#EXTINF:[^\s,"]*(?:\s+[\w-]+=(?:"[^"]*"|'[^']*'|[^\s,"']*))*\s*,/;

function displayName(line) {
  const head = EXTINF_HEAD_RE.exec(line)?.[0];
  if (head) return line.slice(head.length);
  // Stray quotes inside a value: the name follows the last quoted attribute.
  const last = line.lastIndexOf('",');
  return line.slice((last === -1 ? line.indexOf(",") : last + 1) + 1);
}

// Xtream playlists append the whole film and series library to the live channels.
const VOD_URL_RE = /^https?:\/\/[^/]+\/(?:.+\/)?(?:movie|series)\/[^/]+\/[^/]+\/[^/]+$/i;
export function isVodUrl(url) {
  return VOD_URL_RE.test(String(url || ""));
}

function extinfMeta(line) {
  return {
    name: text(displayName(line)),
    tvgId: attr(line, "tvg-id"),
    tvgName: attr(line, "tvg-name"),
    logo: attr(line, "tvg-logo"),
    group: attr(line, "group-title") || "Live TV",
    channelNumber: Number(attr(line, "tvg-chno")) || null,
  };
}

function consumeLine(raw, state) {
  const line = String(raw || "").trim();
  if (line.startsWith("#EXTINF:")) {
    state.extinf = line; // parsed only once the URL shows the entry is wanted
    return null;
  }
  if (state.extinf && /^(https?|rtsp|rtmp):\/\//i.test(line)) {
    const extinf = state.extinf;
    state.extinf = null;
    if (state.skipVod && isVodUrl(line)) {
      state.vod += 1;
      return null;
    }
    return { ...extinfMeta(extinf), url: line };
  }
  return null;
}

export function parseM3u(body) {
  const rows = [];
  const state = { extinf: null, vod: 0 };
  for (const raw of String(body || "").split(/\r?\n/)) {
    const row = consumeLine(raw, state);
    if (row) rows.push(row);
  }
  return rows;
}

// Incremental parser for very large provider playlists. The full M3U is never
// materialised as one string or split into a giant array. Only the current line
// and the current EXTINF line are retained while bytes arrive.
export async function parseM3uStream(readable, {
  onRow,
  onChunk,
  onProgress,
  skipVod = false,
  progressIntervalBytes = 25 * 1024 * 1024,
  maxLineLength = 4 * 1024 * 1024,
} = {}) {
  if (!readable || typeof readable[Symbol.asyncIterator] !== "function") {
    throw new Error("M3U response body is not streamable");
  }
  const decoder = new TextDecoder("utf-8");
  const state = { extinf: null, skipVod, vod: 0 };
  let carry = "";
  let rows = 0;
  let bytes = 0;
  let lastProgressBytes = 0;

  async function handle(raw) {
    const row = consumeLine(raw.replace(/\r$/, ""), state);
    if (!row) return;
    rows += 1;
    if (onRow) await onRow(row);
  }

  async function progress(force = false) {
    if (!onProgress) return;
    if (!force && bytes - lastProgressBytes < progressIntervalBytes) return;
    lastProgressBytes = bytes;
    await onProgress({ rows, bytes, vod: state.vod });
  }

  for await (const chunk of readable) {
    if (onChunk) await onChunk(chunk);
    bytes += chunk?.byteLength ?? chunk?.length ?? 0;
    carry += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = carry.indexOf("\n")) !== -1) {
      const line = carry.slice(0, newline);
      carry = carry.slice(newline + 1);
      if (line.length > maxLineLength) throw new Error(`M3U line exceeds ${maxLineLength} characters`);
      await handle(line);
    }
    if (carry.length > maxLineLength) throw new Error(`M3U line exceeds ${maxLineLength} characters`);
    await progress(false);
  }

  carry += decoder.decode();
  if (carry) await handle(carry);
  await progress(true);
  return { rows, bytes, vod: state.vod };
}

function q(value) {
  return String(value ?? "").replace(/["\r\n]/g, " ").trim();
}

export function buildM3u(snapshot, { sourceId = null, guideUrl = "", publicGuideUrl = "", streamUrlForChannel = null } = {}) {
  const xmltv = guideUrl || publicGuideUrl;
  const header = xmltv
    ? `#EXTM3U url-tvg="${q(xmltv)}" x-tvg-url="${q(xmltv)}"`
    : "#EXTM3U";
  const lines = [header];
  for (const channel of snapshot.channels || []) {
    if (!sourceId && typeof streamUrlForChannel === "function") {
      const streamUrl = streamUrlForChannel(channel);
      if (!streamUrl) continue;
      lines.push(
        `#EXTINF:-1 tvg-id="${q(channel.tvgId)}" tvg-name="${q(channel.name)}" tvg-logo="${q(channel.logo)}" tvg-chno="${q(channel.number)}" group-title="${q(channel.group)}",${q(channel.name)}`
      );
      lines.push(streamUrl);
      continue;
    }

    const variants = (channel.variants || []).filter((v) => !sourceId || v.sourceId === sourceId);
    for (const variant of variants) {
      const rank = String(variant.order + 1).padStart(3, "0");
      const variantLabel = `${channel.name} [JO:${rank}] [${variant.quality}]${variant.backup ? " [BACKUP]" : ""}`;
      // The master feed is consumed by brokers such as IPTV Tunerr that merge
      // duplicate tvg-id rows only when their display names also match. Keep its
      // display name canonical while preserving ranked labels on per-source feeds
      // because Dispatcharr uses [JO:n] to retain JustOne's stream ordering.
      const displayName = sourceId ? variantLabel : channel.name;
      lines.push(
        `#EXTINF:-1 tvg-id="${q(channel.tvgId)}" tvg-name="${q(channel.name)}" tvg-logo="${q(channel.logo)}" tvg-chno="${q(channel.number)}" group-title="${q(channel.group)}",${q(displayName)}`
      );
      lines.push(variant.url);
    }
  }
  return `${lines.join("\n")}\n`;
}
