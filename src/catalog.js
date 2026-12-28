import fs from "node:fs";
import fsp from "node:fs/promises";
import { config } from "./config.js";
import {
  ensureProviderCacheDir,
  loadGuide,
  loadProviderCacheMeta,
  loadSnapshot,
  loadState,
  providerCacheExists,
  providerCachePath,
  saveGuide,
  saveProviderCacheMeta,
  saveSnapshot,
} from "./store.js";
import { parseM3uStream } from "./m3u.js";
import { builtInLineupChannels } from "./provider-order.js";
import { loadEventCalendar } from "./event-calendar.js";
import { canonicalGroup, canonicalIdentity, countryGroup, countryOf, isBackup, isRegion, qualityOf, stripCountryDecoration, variantRank } from "./identity.js";
import { enrichAndBuildGuide, epgHintsForChannelId, guideSummary, parseXmlTv } from "./epg.js";
import { buildDlhdReference, fetchChannelCatalogue, parse247Html, parseProtectedChannels, parseProtectedSchedule, parseScheduleHtml } from "./dlhd.js";
import { createDlhdMatcher, isEventLikeRow } from "./dlhd-matcher.js";
import { excludeClaimedRows, parseGroupTimezones, parseProviderEventRow, providerEventRetainable, resolveProviderEvents, sameProviderOccurrence } from "./provider-events.js";
import { loadCachedXmltv, saveCachedXmltv } from "./upstream-xmltv-cache.js";
import { normalize, text, timeoutSignal } from "./util.js";

const MAX_EPG_CANDIDATES_PER_SOURCE = 50000;
const EVENT_TIME_SLOP_MS = 4 * 60 * 60 * 1000;

function elapsedSeconds(started) {
  return Number(((Date.now() - started) / 1000).toFixed(1));
}

function report(onProgress, payload) {
  try { onProgress?.(payload); } catch (error) { console.warn("Refresh progress callback failed:", error.message); }
}

// Node's fetch rejects with a bare "fetch failed"; the real reason (DNS,
// refused, TLS, timeout) is on error.cause. Surface it so diagnostics are useful.
function describeFetchError(error) {
  const cause = error?.cause;
  const detail = cause?.code || cause?.message;
  return detail && !String(error.message).includes(detail) ? `${error.message} (${detail})` : error.message;
}

async function fetchText(url, timeoutMs = config.fetchTimeoutMs) {
  const response = await fetch(url, {
    signal: timeoutSignal(timeoutMs),
    redirect: "follow",
    headers: { "user-agent": "Mozilla/5.0 JustOne Catalog", accept: "*/*" },
  }).catch((error) => { throw new Error(describeFetchError(error)); });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
  return await response.text();
}

async function fetchGuideText(url, timeoutMs = config.xmltvFetchTimeoutMs) {
  const response = await fetch(url, {
    signal: timeoutSignal(timeoutMs),
    redirect: "follow",
    headers: { "user-agent": "Mozilla/5.0 JustOne Catalog", accept: "application/xml,text/xml,*/*" },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
  return {
    body: await response.text(),
    cached: response.headers.get("x-justone-upstream-cache") === "1",
    stale: response.headers.get("x-justone-upstream-cache-stale") === "1",
    contentType: response.headers.get("content-type") || "application/xml",
  };
}

async function fetchPlaylist(url) {
  const response = await fetch(url, {
    signal: timeoutSignal(config.playlistFetchTimeoutMs),
    redirect: "follow",
    headers: { "user-agent": "Mozilla/5.0 JustOne Catalog", accept: "audio/x-mpegurl,application/x-mpegURL,text/plain,*/*" },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
  if (!response.body) throw new Error("playlist response has no body");
  return response;
}

function sourcePriority(source) {
  return Number.isFinite(Number(source.priority)) ? Number(source.priority) : 100;
}

function familyOrder(sources) {
  const enabled = [...sources]
    .filter((s) => s.enabled !== false)
    .sort((a, b) => sourcePriority(a) - sourcePriority(b) || text(a.name).localeCompare(text(b.name)));
  const byProvider = new Map();
  for (const source of enabled) {
    const provider = text(source.provider || source.name || source.id);
    const arr = byProvider.get(provider) || [];
    arr.push(source);
    byProvider.set(provider, arr);
  }
  const providers = [...byProvider.entries()].sort((a, b) => {
    const ap = Math.min(...a[1].map(sourcePriority));
    const bp = Math.min(...b[1].map(sourcePriority));
    return ap - bp || a[0].localeCompare(b[0]);
  });
  const out = [];
  const max = Math.max(0, ...providers.map(([, arr]) => arr.length));
  for (let depth = 0; depth < max; depth++) {
    for (const [, arr] of providers) if (arr[depth]) out.push(arr[depth]);
  }
  return out;
}

export function orderVariantsBreadthFirst(variants, sources, defaultQualityOrder = config.qualityOrder) {
  const families = familyOrder(sources);
  const bySource = new Map();
  for (const variant of variants) {
    const source = sources.find((s) => s.id === variant.sourceId);
    const qualityOrder = Array.isArray(source?.qualityOrder) && source.qualityOrder.length
      ? source.qualityOrder.map((x) => String(x).toUpperCase())
      : defaultQualityOrder;
    const arr = bySource.get(variant.sourceId) || [];
    arr.push({ ...variant, _variantRank: variantRank(variant, qualityOrder) });
    bySource.set(variant.sourceId, arr);
  }
  for (const arr of bySource.values()) {
    arr.sort((a, b) => a._variantRank - b._variantRank || a.name.localeCompare(b.name));
  }
  const ordered = [];
  const maxDepth = Math.max(0, ...[...bySource.values()].map((arr) => arr.length));
  for (let depth = 0; depth < maxDepth; depth++) {
    for (const source of families) {
      const variant = bySource.get(source.id)?.[depth];
      if (variant) ordered.push(variant);
    }
  }
  return ordered.map(({ _variantRank, ...variant }, order) => ({ ...variant, order }));
}

// Try each configured DLHD mirror (last known working one first). The first
// mirror that yields a result wins; if all fail, the errors are combined.
let dlhdPreferredBase = "";
export async function withDlhdMirror(fn) {
  const bases = config.dlhd.baseUrls?.length ? config.dlhd.baseUrls : [config.dlhd.baseUrl];
  const ordered = [...bases].sort((a, b) => (b === dlhdPreferredBase) - (a === dlhdPreferredBase));
  const errors = [];
  for (const base of ordered) {
    try {
      const result = await fn(base);
      dlhdPreferredBase = base;
      return result;
    } catch (error) {
      errors.push(ordered.length > 1 ? `${new URL(base).host}: ${error.message}` : error.message);
    }
  }
  throw new Error(errors.join("; "));
}

async function fetchDlhdProtected(endpoint, base = config.dlhd.baseUrl) {
  const url = new URL(`${base}/daddyapi.php`);
  url.searchParams.set("key", config.dlhd.apiKey);
  url.searchParams.set("endpoint", endpoint);
  const payload = JSON.parse(await fetchText(url.toString()));
  if (payload?.success === false) throw new Error(payload.message || payload.error || `DLHD ${endpoint} API failed`);
  return payload;
}

async function freshDlhdChannels() {
  return withDlhdMirror(freshDlhdChannelsFrom);
}

// When a DLHD page parses to nothing, say what it actually was: a Cloudflare/bot
// check or a redesigned page looks very different from an empty catalogue.
export function describeEmptyDlhdPage(html) {
  const body = String(html || "");
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1]?.replace(/\s+/g, " ").trim().slice(0, 80);
  const blocked = /just a moment|attention required|cf-browser-verification|challenge-platform|captcha|access denied|enable javascript/i.test(body);
  const anchors = (body.match(/<a\b[^>]*href=/gi) || []).length;
  return `${body.length} bytes, ${anchors} links${title ? `, title "${title}"` : ""}${blocked ? ", looks like a bot/JS challenge page" : ""}`;
}

async function freshDlhdChannelsFrom(base) {
  if (config.dlhd.apiKey) {
    try {
      const rows = parseProtectedChannels(await fetchDlhdProtected("channels", base), base);
      if (rows.length) return { rows, mode: "api" };
    } catch (error) {
      console.warn("DLHD protected channels failed; falling back to public page:", error.message);
    }
  }
  const html = await fetchText(`${base}/24-7-channels.php`);
  const rows = await fetchChannelCatalogue(html, base, fetchText);
  if (!rows.length) throw new Error(`DLHD 24/7 catalogue returned no channels (${describeEmptyDlhdPage(html)})`);
  return { rows, mode: "html" };
}

async function freshDlhdSchedule() {
  return withDlhdMirror(freshDlhdScheduleFrom);
}

async function freshDlhdScheduleFrom(base) {
  if (config.dlhd.apiKey) {
    try {
      const parsed = parseProtectedSchedule(await fetchDlhdProtected("schedule", base), base);
      if (parsed.events.length) return { parsed, mode: "api" };
    } catch (error) {
      console.warn("DLHD protected schedule failed; falling back to public page:", error.message);
    }
  }
  const html = await fetchText(`${base}/`);
  const parsed = parseScheduleHtml(html, base);
  if (!parsed.events.length) throw new Error(`DLHD public schedule returned no events (${describeEmptyDlhdPage(html)})`);
  return { parsed, mode: "html" };
}

// Built-in lineup entries (TVI, SIC, RTP...) for the configured countries that DLHD's own
// list does not already carry under the same name.
export function lineupSupplementChannels(dlhdRows, countries = config.dlhd.lineupSupplement) {
  if (!countries?.length || countries.includes("NONE")) return [];
  const base = (name) => normalize(String(name || "").replace(/\s*\((?:pt|uk|usa?)\)\s*$/i, "").replace(/\s+(?:pt|portugal|uk|usa)$/i, ""));
  // A built-in entry is only redundant when DLHD already lists the same channel *for the same
  // country*. A country-less DLHD "Sport TV 1" pools every country's rows, so it does not
  // replace the Portuguese "Sport TV 1 Portugal" (which keeps only Portuguese rows).
  const keyOf = (name) => `${base(name)}|${countryOf({ name }) || ""}`;
  const have = new Set((dlhdRows || []).map((row) => keyOf(row.name)));
  // DLHD names its Portuguese channels "TVI Portugal", "RTP 1 Portugal"; use the same form.
  return builtInLineupChannels(countries)
    .map((row) => ({ ...row, name: row.name.replace(/^BTV(?= PT$)/, "Benfica TV").replace(/ Portugal PT$/, " Portugal").replace(/ PT$/, " Portugal") }))
    .filter((row) => !have.has(keyOf(row.name)));
}

async function loadDlhdReference(previous) {
  if (!config.dlhd.enabled) return { reference: null, status: { enabled: false } };
  // A reference saved from the built-in lineups is not a last-known-good DLHD list.
  const saved = previous.dlhdReference || { channels: [], events: [], linearEvents: [] };
  const old = String(saved.mode || "").includes("lineup-fallback") ? { ...saved, channels: [] } : saved;
  let channelsRaw = null;
  let scheduleRaw = null;
  let channelsMode = "disabled";
  let scheduleMode = "disabled";
  let channelsError = "";
  let scheduleError = "";

  if (config.dlhd.include247) {
    try {
      const result = await freshDlhdChannels();
      channelsRaw = result.rows;
      channelsMode = result.mode;
    } catch (error) {
      channelsError = error.message;
    }
  }
  if (config.dlhd.includeSchedule) {
    try {
      const result = await freshDlhdSchedule();
      scheduleRaw = result.parsed;
      scheduleMode = result.mode;
    } catch (error) {
      scheduleError = error.message;
    }
  }

  let lineupFallback = false;
  if (config.dlhd.include247 && !channelsRaw && !(old.channels || []).length && config.dlhd.lineupFallback) {
    channelsRaw = builtInLineupChannels();
    channelsMode = "lineup-fallback";
    lineupFallback = true;
    console.warn("DLHD 24/7 list unavailable and none saved: using built-in UK/PT/US lineups");
  }

  const supplement = channelsRaw && !lineupFallback ? lineupSupplementChannels(channelsRaw) : [];
  const mode = [channelsMode, scheduleMode].filter((x) => x !== "disabled").join("+") || "none";
  const freshStatic = buildDlhdReference({
    channels: [...(channelsRaw || []), ...supplement],
    schedule: { events: [] },
    mode,
  });
  const channels = config.dlhd.include247
    ? (channelsRaw ? freshStatic.channels : old.channels || [])
    : [];

  // Classify schedule rows against the effective static catalogue, including a
  // last-known-good static list when the 24/7 endpoint is temporarily down.
  // This prevents a partial DLHD outage from turning every linear event into a
  // standalone event channel.
  const effectiveStaticInput = channels.map((channel) => ({
    id: channel.dlhdId || channel.id,
    name: channel.name,
    logo: channel.logo,
  }));
  const storedSchedule = [
    ...(old.events || []),
    ...(old.linearEvents || []),
  ].map((event) => ({
    id: event.dlhdId || event.id,
    title: event.name,
    category: event.category,
    time: event.time,
    start: event.start,
    end: event.end,
    upcoming: event.upcoming === true,
    channels: event.linkedChannels || [],
  }));
  const scheduleReference = config.dlhd.includeSchedule
    ? buildDlhdReference({
        channels: effectiveStaticInput,
        schedule: scheduleRaw || { events: storedSchedule },
        mode,
      })
    : { events: [], linearEvents: [] };
  let events = scheduleReference.events || [];
  let linearEvents = scheduleReference.linearEvents || [];
  if (!config.dlhd.includeUpcoming) {
    events = events.filter((event) => !event.upcoming);
    linearEvents = linearEvents.filter((event) => !event.upcoming);
  }

  const scheduleReferenceCount = events.length + linearEvents.length;
  const missingRequired = (config.dlhd.include247 && !channels.length)
    // The lineup fallback exists for when DLHD is down, and then the schedule is down too.
    || (config.dlhd.includeSchedule && !scheduleReferenceCount && !lineupFallback);
  if (missingRequired && config.dlhd.failClosed) {
    const detail = [channelsError && `channels: ${channelsError}`, scheduleError && `schedule: ${scheduleError}`]
      .filter(Boolean).join("; ");
    throw new Error(`DLHD reference unavailable; refusing to publish unfiltered IPTV catalogue${detail ? ` (${detail})` : ""}`);
  }

  return {
    reference: { generatedAt: new Date().toISOString(), mode, channels, events, linearEvents },
    status: {
      enabled: true,
      channels: channels.length,
      events: events.length,
      linearEvents: linearEvents.length,
      scheduleEvents: events.length + linearEvents.length,
      channelsMode: channelsRaw ? channelsMode : "last-known-good",
      scheduleMode: scheduleRaw ? scheduleMode : "last-known-good",
      channelsError,
      scheduleError,
      lineupFallback,
      lineupSupplement: supplement.length,
      retainedChannels: !channelsRaw && channels.length > 0,
      retainedSchedule: !scheduleRaw && scheduleReferenceCount > 0,
    },
  };
}

const INTERNATIONAL_GROUP = countryGroup("");

export function buildRawChannels(sourceRows, state, previous) {
  const grouped = new Map();
  for (const item of sourceRows) {
    const ref = item.reference;
    const identity = ref
      ? { key: ref.key, id: ref.id, tvgId: ref.tvgId, name: ref.name }
      : canonicalIdentity(item.row, state.aliases || {});
    const override = state.overrides?.[identity.id] || state.overrides?.[identity.key] || {};
    if (override.disabled) continue;

    const channel = grouped.get(identity.key) || {
      ...identity,
      name: text(override.name || identity.name),
      group: text(override.group || ref?.group || canonicalGroup(item.row)),
      logo: text(override.logo || ref?.logo || ""),
      aliasNames: new Set(),
      variants: [],
      referenceKind: ref?.kind || "provider",
      dlhdRefId: ref?.id || null,
      dlhdId: ref?.dlhdId || null,
      event: ref?.kind === "event"
        ? {
            start: ref.start, end: ref.end, time: ref.time, category: ref.category, linkedChannels: ref.linkedChannels || [],
            ...(ref.source === "provider" ? { source: "provider", timeSource: ref.timeSource, timeEstimated: ref.timeEstimated === true } : {}),
          }
        : null,
    };
    channel.aliasNames.add(text(item.row.tvgName || item.row.name));
    if (!override.group && ref?.kind !== "event") {
      const rowCountry = countryOf(item.row);
      if (rowCountry) {
        channel.countryVotes ||= new Map();
        channel.countryVotes.set(rowCountry, (channel.countryVotes.get(rowCountry) || 0) + 1);
      }
    }
    for (const alias of ref?.aliases || []) channel.aliasNames.add(text(alias));
    channel.variants.push({
      sourceId: item.source.id,
      sourceName: item.source.name,
      provider: text(item.source.provider || item.source.name),
      account: text(item.source.account || item.source.name),
      maxStreams: Number(item.source.maxStreams || 1),
      name: item.row.name,
      url: item.row.url,
      originalTvgId: item.row.tvgId,
      logo: item.row.logo,
      quality: qualityOf(`${item.row.name} ${item.row.group}`),
      backup: isBackup(`${item.row.name} ${item.row.group}`),
    });
    grouped.set(identity.key, channel);
  }

  const oldNumbers = new Map((previous.channels || []).map((ch) => [ch.id, ch.number]));
  const staticOld = [...(previous.channels || [])]
    .filter((ch) => ch.referenceKind !== "event")
    .map((ch) => Number(ch.number)).filter((n) => Number.isFinite(n) && n < 90000);
  const eventOld = [...(previous.channels || [])]
    .filter((ch) => ch.referenceKind === "event")
    .map((ch) => Number(ch.number)).filter((n) => Number.isFinite(n) && n >= 90000);
  let nextNumber = Math.max(999, ...staticOld) + 1;
  let nextEvent = Math.max(89999, ...eventOld) + 1;
  let channels = [...grouped.values()].sort((a, b) => a.name.localeCompare(b.name));

  for (const channel of channels) {
    if (channel.group === INTERNATIONAL_GROUP && channel.countryVotes?.size) {
      // DLHD names such as "Magenta Sport 1" carry no country token; borrow the
      // country the providers tag the matching rows with (DE| / UK| / PT| ...).
      const [country] = [...channel.countryVotes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
      channel.group = countryGroup(country);
      channel.inferredCountry = country;
    }
    delete channel.countryVotes;
  }

  // A country-less DLHD "Sport TV 1" that resolved to Portugal duplicates the
  // explicit "Sport TV 1 Portugal" when it carries nothing but the same rows.
  const explicit = new Map();
  for (const channel of channels) {
    if (channel.referenceKind === "event" || channel.inferredCountry) continue;
    const country = countryOf({ name: channel.name });
    if (country) explicit.set(`${stripCountryDecoration(channel.name)}|${country}`, channel);
  }
  const dropped = new Set();
  for (const channel of channels) {
    if (!channel.inferredCountry) continue;
    const twin = explicit.get(`${stripCountryDecoration(channel.name)}|${channel.inferredCountry}`);
    if (!twin) continue;
    const twinUrls = new Set(twin.variants.map((v) => v.url));
    if (channel.variants.every((v) => twinUrls.has(v.url))) dropped.add(channel);
  }
  if (dropped.size) channels = channels.filter((channel) => !dropped.has(channel));

  for (const channel of channels) {
    const override = state.overrides?.[channel.id] || state.overrides?.[channel.key] || {};
    delete channel.inferredCountry;
    channel.variants = orderVariantsBreadthFirst(channel.variants, state.sources || []);
    channel.aliasNames = [...channel.aliasNames];
    const requested = Number(override.number);
    channel.number = Number.isFinite(requested) && requested > 0
      ? requested
      : oldNumbers.get(channel.id) || (channel.referenceKind === "event" ? nextEvent++ : nextNumber++);
  }
  return channels.sort((a, b) => a.number - b.number || a.name.localeCompare(b.name));
}

function staticCountry(row, ref) {
  const country = countryOf(row);
  if (country && !isRegion(country)) return country;
  return countryOf({ name: ref?.name || "", group: ref?.group || "" }) || country;
}

export function mappingAllowedForCountries(row, ref, countries) {
  const allowed = countries instanceof Set ? countries : new Set(countries || []);
  if (ref?.kind === "event") return true;
  if (!ref || !allowed.size) return true;
  return allowed.has(staticCountry(row, ref));
}

export function existingChannelAllowedForCountries(channel, countries) {
  const allowed = countries instanceof Set ? countries : new Set(countries || []);
  if (channel?.referenceKind === "event" || !allowed.size) return true;
  const country = countryOf({ name: channel?.name || "", group: channel?.group || "" });
  return Boolean(country && allowed.has(country));
}

function targetReference(ref, allowedCountries) {
  if (ref.kind === "event") return true;
  if (!allowedCountries.size) return true;
  return allowedCountries.has(countryOf({ name: ref.name || "", group: ref.group || "" }));
}

async function cacheState(source) {
  const exists = await providerCacheExists(source.id);
  const meta = exists ? await loadProviderCacheMeta(source.id) : null;
  const urlMatches = Boolean(meta && meta.url === source.url);
  const cachedAtMs = Date.parse(meta?.cachedAt || "");
  const maxAgeMs = config.providerCacheMaxAgeMinutes * 60 * 1000;
  const fresh = exists && urlMatches && Number.isFinite(cachedAtMs) && (Date.now() - cachedAtMs) <= maxAgeMs;
  return { exists, meta, urlMatches, fresh };
}

function shouldKeepEpgCandidate(row, allowedCountries) {
  if (!row?.tvgId) return false;
  if (isEventLikeRow(row)) return true;
  if (!allowedCountries.size) return true;
  const cc = countryOf(row);
  return Boolean(cc && allowedCountries.has(cc));
}

async function scanSource(source, matcher, allowedCountries, onProgress, sourceMode = "auto", providerEventOptions = null) {
  const kept = [];
  const providerEventRows = [];
  const epgCandidates = [];
  const matchedRefs = new Set();
  let matchedInputRows = 0;
  const cache = await cacheState(source);
  let readable;
  let input = "provider";
  let cacheHandle = null;
  let tmpPath = null;
  let response = null;

  const useCache = sourceMode === "cache"
    ? cache.exists && cache.urlMatches
    : sourceMode === "auto"
      ? cache.fresh
      : false;

  if (useCache) {
    readable = fs.createReadStream(providerCachePath(source.id));
    input = "cache";
  } else {
    try {
      response = await fetchPlaylist(source.url);
      readable = response.body;
      await ensureProviderCacheDir();
      tmpPath = `${providerCachePath(source.id)}.${process.pid}.${Date.now()}.tmp`;
      cacheHandle = await fsp.open(tmpPath, "w", 0o600);
      input = "provider";
    } catch (error) {
      if (cache.exists && cache.urlMatches) {
        console.warn(`Source ${source.name}: provider fetch failed (${error.message}); using last cached M3U`);
        readable = fs.createReadStream(providerCachePath(source.id));
        input = "cache-fallback";
      } else {
        throw error;
      }
    }
  }

  let stats;
  try {
    stats = await parseM3uStream(readable, {
      maxLineLength: config.playlistMaxLineLength,
      skipVod: true,
      onChunk: cacheHandle ? async (chunk) => { await cacheHandle.write(chunk); } : undefined,
      onRow: (row) => {
        if (!matcher) {
          kept.push({ source, row });
          matchedInputRows += 1;
          return;
        }
        const refs = matcher.match(row);
        let accepted = 0;
        let acceptedEvent = false;
        for (const ref of refs) {
          if (!mappingAllowedForCountries(row, ref, allowedCountries)) continue;
          kept.push({ source, row, reference: ref, matchReason: "m3u" });
          matchedRefs.add(ref.id);
          accepted += 1;
          if (ref.kind === "event") acceptedEvent = true;
        }
        if (accepted) matchedInputRows += 1;

        // Rows DLHD did not recognise as an event may still be a provider-listed
        // event slot ("LIVE EVENT 03 [Title]"); they are resolved after the scan.
        if (providerEventOptions && !acceptedEvent && providerEventRows.length < providerEventOptions.maxRows) {
          const parsed = parseProviderEventRow(row, providerEventOptions);
          if (parsed) providerEventRows.push({ source, row, parsed });
        }

        const needsEpg = shouldKeepEpgCandidate(row, allowedCountries)
          && (!accepted || (isEventLikeRow(row) && !acceptedEvent));
        if (needsEpg && epgCandidates.length < MAX_EPG_CANDIDATES_PER_SOURCE) {
          epgCandidates.push({ source, row, directMatched: accepted > 0 });
        }
      },
      onProgress: ({ rows, bytes, vod }) => {
        report(onProgress, {
          phase: "scanning-source",
          currentSource: source.name,
          sourceId: source.id,
          sourceInput: input,
          rows,
          vodSkipped: vod,
          bytes,
          megabytes: Number((bytes / 1024 / 1024).toFixed(1)),
          matchedInputRows,
          outputMappings: kept.length,
          epgCandidates: epgCandidates.length,
        });
      },
    });
  } catch (error) {
    if (cacheHandle) {
      try { await cacheHandle.close(); } catch {}
      try { await fsp.rm(tmpPath, { force: true }); } catch {}
      cacheHandle = null;
    }
    throw error;
  }

  if (cacheHandle) {
    await cacheHandle.close();
    await fsp.rename(tmpPath, providerCachePath(source.id));
    const cachedAt = new Date().toISOString();
    await saveProviderCacheMeta(source.id, {
      sourceId: source.id,
      name: source.name,
      url: source.url,
      cachedAt,
      bytes: stats.bytes,
      rows: stats.rows,
    });
    cache.meta = { ...(cache.meta || {}), cachedAt, url: source.url, bytes: stats.bytes, rows: stats.rows };
  }

  return {
    ...stats,
    kept,
    providerEventRows,
    epgCandidates,
    matchedInputRows,
    matchedRefs,
    input,
    cachedAt: input === "provider" ? new Date().toISOString() : cache.meta?.cachedAt || null,
  };
}

function hostOf(value) {
  try { return new URL(value).host.toLowerCase(); } catch { return ""; }
}

function guideDocsForSource(source, docs) {
  const sourceHost = hostOf(source.url);
  const preferred = docs.filter((doc) => doc.sourceId === source.id || (sourceHost && hostOf(doc.url) === sourceHost));
  if (preferred.length) return preferred;
  return docs.filter((doc) => doc.auto !== true);
}

function eventTimeCompatible(ref, programme) {
  const eventStart = Number(ref?.start);
  const programmeStart = Number(programme?.start);
  if (!Number.isFinite(eventStart) || !Number.isFinite(programmeStart)) return true;
  const eventEnd = Number.isFinite(Number(ref?.end)) ? Number(ref.end) : eventStart + 4 * 60 * 60 * 1000;
  const programmeEnd = Number.isFinite(Number(programme?.stop)) ? Number(programme.stop) : programmeStart + 4 * 60 * 60 * 1000;
  return programmeStart <= eventEnd + EVENT_TIME_SLOP_MS && programmeEnd >= eventStart - EVENT_TIME_SLOP_MS;
}

function mappingKey(source, row, ref) {
  return `${source.id}|${row.url}|${ref.id}`;
}

export function resolveWithEpg({ candidates, guideDocs, matcher, allowedCountries, existingRows, eventRefs }) {
  if (!matcher || !guideDocs.length || !candidates.length) {
    return { rows: [], refIds: new Set(), newlyMatchedRows: 0, mappingsBySource: new Map(), events: 0, statics: 0 };
  }

  const existing = new Set(existingRows.map((item) => mappingKey(item.source, item.row, item.reference)));
  const rows = [];
  const refIds = new Set();
  const matchedCandidateKeys = new Set();
  const mappingsBySource = new Map();
  let events = 0;
  let statics = 0;

  function add(item, ref, reason) {
    if (!mappingAllowedForCountries(item.row, ref, allowedCountries)) return false;
    const key = mappingKey(item.source, item.row, ref);
    if (existing.has(key)) return false;
    existing.add(key);
    rows.push({ source: item.source, row: item.row, reference: ref, matchReason: reason });
    refIds.add(ref.id);
    const current = mappingsBySource.get(item.source.id) || { mappings: 0, newlyMatchedRows: 0, rowKeys: new Set() };
    current.mappings += 1;
    const rowKey = `${item.source.id}|${item.row.url}`;
    if (!item.directMatched && !current.rowKeys.has(rowKey)) {
      current.rowKeys.add(rowKey);
      current.newlyMatchedRows += 1;
      matchedCandidateKeys.add(rowKey);
    }
    mappingsBySource.set(item.source.id, current);
    if (ref.kind === "event") events += 1;
    else statics += 1;
    return true;
  }

  for (const item of candidates) {
    const docs = guideDocsForSource(item.source, guideDocs);
    if (!docs.length) continue;
    for (const doc of docs) {
      const hints = epgHintsForChannelId(doc.parsed, item.row.tvgId);
      if (!hints.displayNames.length && !hints.programmes.length) continue;

      for (const displayName of hints.displayNames) {
        const refs = matcher.match({ ...item.row, name: displayName, tvgName: displayName });
        for (const ref of refs) {
          if (ref.kind !== "channel") continue;
          add(item, ref, "epg-channel-name");
        }
      }

      for (const programme of hints.programmes) {
        // Comparing names is slow, and only an event at this time can match below.
        if (!eventRefs.some((ref) => eventTimeCompatible(ref, programme))) continue;
        const names = [programme.title, programme.subTitle, `${programme.title || ""} ${programme.subTitle || ""}`.trim()]
          .filter(Boolean);
        for (const name of names) {
          const refs = matcher.match({ ...item.row, name, tvgName: name, group: "EPG Live Event" });
          for (const ref of refs) {
            if (ref.kind !== "event" || !eventTimeCompatible(ref, programme)) continue;
            add(item, ref, "epg-programme-title");
          }
        }
      }
    }
  }

  for (const value of mappingsBySource.values()) delete value.rowKeys;
  return { rows, refIds, newlyMatchedRows: matchedCandidateKeys.size, mappingsBySource, events, statics };
}

function parseUsefulGuide(body) {
  const parsed = parseXmlTv(body);
  if (parsed.channels.size === 0) throw new Error("XMLTV contains no channels");
  if (parsed.programmes.size === 0) throw new Error("XMLTV contains no programme data");
  return parsed;
}

function addGuideSuccess(guideDocs, guideStatus, guide, parsed, {
  cached = false,
  stale = false,
  cachedAt = null,
  recoveredFrom = null,
} = {}) {
  guideDocs.push({ ...guide, parsed });
  guideStatus.push({
    id: guide.id,
    name: guide.name,
    ok: true,
    channels: parsed.channels.size,
    programmeChannels: parsed.programmes.size,
    auto: guide.auto === true,
    cached,
    stale,
    ...(cachedAt ? { cachedAt } : {}),
    ...(recoveredFrom ? { recoveredFrom } : {}),
  });
  console.log(
    `Guide ${guide.name}: ${parsed.channels.size} channels, ${parsed.programmes.size} with programmes`
    + `${guide.auto ? " (auto)" : ""}${cached ? stale ? " (stale cache)" : " (cache)" : ""}`,
  );
}

export async function loadGuideDocs(state, sourceMode = "auto") {
  const guideDocs = [];
  const guideStatus = [];
  for (const guide of [...(state.guides || [])]
    .filter((g) => g.enabled !== false)
    .sort((a, b) => Number(a.priority || 100) - Number(b.priority || 100))) {
    try {
      if (sourceMode === "cache") {
        const hit = await loadCachedXmltv(guide.url, { allowStale: true });
        if (!hit) throw new Error("no cached upstream XMLTV available for cache-only refresh");
        const parsed = parseUsefulGuide(hit.body.toString("utf8"));
        addGuideSuccess(guideDocs, guideStatus, guide, parsed, {
          cached: true,
          stale: hit.stale === true,
          cachedAt: hit.meta?.cachedAt || null,
        });
        continue;
      }

      const fetched = await fetchGuideText(guide.url, config.xmltvFetchTimeoutMs);
      const parsed = parseUsefulGuide(fetched.body);

      // Explicitly cache every configured guide after successful parsing, even
      // when its URL does not match the global XMLTV URL heuristics.
      if (!fetched.cached) {
        try {
          await saveCachedXmltv(guide.url, Buffer.from(fetched.body), { contentType: fetched.contentType });
        } catch (cacheError) {
          console.warn(`Guide ${guide.name} cache write failed: ${cacheError.message}`);
        }
      }

      addGuideSuccess(guideDocs, guideStatus, guide, parsed, {
        cached: fetched.cached,
        stale: fetched.stale,
      });
    } catch (error) {
      // A configured guide URL may not look like a conventional XMLTV endpoint,
      // so the global fetch wrapper may not have had a chance to use the cache.
      // Always make one explicit last-known-good cache attempt before declaring
      // the guide failed.
      if (sourceMode !== "cache") {
        try {
          const hit = await loadCachedXmltv(guide.url, { allowStale: true });
          if (hit) {
            const parsed = parseUsefulGuide(hit.body.toString("utf8"));
            console.warn(`Guide ${guide.name} failed live refresh (${error.message}); using cached XMLTV from ${hit.meta?.cachedAt || "unknown time"}`);
            addGuideSuccess(guideDocs, guideStatus, guide, parsed, {
              cached: true,
              stale: hit.stale === true,
              cachedAt: hit.meta?.cachedAt || null,
              recoveredFrom: error.message,
            });
            continue;
          }
        } catch (cacheError) {
          console.warn(`Guide ${guide.name} cache fallback failed: ${cacheError.message}`);
        }
      }

      guideStatus.push({ id: guide.id, name: guide.name, ok: false, error: error.message, auto: guide.auto === true });
      console.error(`Guide ${guide.name} failed: ${error.message}`);
    }
  }
  return { guideDocs, guideStatus };
}

function programmeCount(xml) {
  return (String(xml || "").match(/<programme\b/gi) || []).length;
}

function epgCoverageSummary(channels) {
  const statics = (channels || []).filter((channel) => channel.referenceKind !== "event");
  const realGuide = statics.filter((channel) => channel.epg?.guideId && Number(channel.epg.realFutureProgrammes || 0) > 0);
  const placeholderOnly = statics.filter((channel) =>
    channel.epg?.guideId
    && Number(channel.epg.realFutureProgrammes || 0) === 0
    && Number(channel.epg.placeholderFutureProgrammes || 0) > 0
  );
  const staleOrEmpty = statics.filter((channel) =>
    channel.epg?.guideId
    && Number(channel.epg.futureProgrammes || 0) === 0
  );
  const dlhdOnly = statics.filter((channel) => channel.epg?.generated === "dlhd-linear-schedule");
  const missing = statics.filter((channel) => !channel.epg);
  const horizons = realGuide
    .map((channel) => Number(channel.epg.horizonHours))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const median = horizons.length
    ? horizons[Math.floor((horizons.length - 1) / 2)]
    : 0;

  return {
    staticChannels: statics.length,
    realGuideChannels: realGuide.length,
    placeholderOnlyChannels: placeholderOnly.length,
    staleOrEmptyGuideChannels: staleOrEmpty.length,
    dlhdOnlyChannels: dlhdOnly.length,
    missingChannels: missing.length,
    horizonHours: {
      minimum: horizons.length ? Number(horizons[0].toFixed(1)) : 0,
      median: Number(median.toFixed(1)),
      maximum: horizons.length ? Number(horizons.at(-1).toFixed(1)) : 0,
    },
    under24Hours: realGuide.filter((channel) => Number(channel.epg.horizonHours || 0) < 24).length,
    under48Hours: realGuide.filter((channel) => Number(channel.epg.horizonHours || 0) < 48).length,
    atLeast72Hours: realGuide.filter((channel) => Number(channel.epg.horizonHours || 0) >= 72).length,
    sampleMissing: missing.slice(0, 20).map((channel) => channel.name),
    samplePlaceholderOnly: placeholderOnly.slice(0, 20).map((channel) => channel.name),
  };
}


export function protectLastKnownGoodGuide(previousGuide, nextGuide, guideStatus = []) {
  const failedGuides = (guideStatus || []).filter((row) => row?.ok === false);
  const previousProgrammes = programmeCount(previousGuide);
  const nextProgrammes = programmeCount(nextGuide);
  const preserve = failedGuides.length > 0
    && previousProgrammes > 0
    && nextProgrammes < previousProgrammes;

  return {
    xml: preserve ? previousGuide : nextGuide,
    preserved: preserve,
    failedGuides: failedGuides.length,
    previousProgrammes,
    nextProgrammes,
  };
}

export async function refreshCatalog({ onProgress, sourceMode = "auto" } = {}) {
  const started = Date.now();
  const state = await loadState();
  const previous = await loadSnapshot();
  const sourceStatus = [];
  const sourceRows = [];
  const epgCandidates = [];
  const matchedRefIds = new Set();
  let rawSourceRows = 0;
  let matchedInputRows = 0;
  const configuredCountries = config.dlhd.staticCountries || [];
  const allowedCountries = new Set(configuredCountries.includes("ALL") ? [] : configuredCountries);
  const enabledSources = (state.sources || []).filter((s) => s.enabled !== false);

  console.log(`Catalog refresh: ${enabledSources.length} enabled source(s); sourceMode=${sourceMode}; static countries=${[...allowedCountries].join(",") || "all DLHD countries"}`);
  report(onProgress, { phase: "loading-dlhd", currentSource: null, sourceMode, sourcesTotal: enabledSources.length });

  const { reference: dlhdReference, status: dlhdStatus } = await loadDlhdReference(previous);
  const matcher = dlhdReference ? createDlhdMatcher(dlhdReference, state.aliases || {}) : null;
  const refreshNow = Date.now();
  const providerEventOptions = matcher && config.providerEvents.enabled
    ? {
        now: refreshNow,
        timezone: config.providerEvents.timezone,
        groupTimezones: parseGroupTimezones(config.providerEvents.groupTimezones),
        groupRe: new RegExp(config.providerEvents.groups, "i"),
        maxRows: config.providerEvents.maxRowsPerSource,
      }
    : null;
  const providerEventItems = [];

  if (dlhdStatus?.channelsError) console.warn(`DLHD channels refresh warning: ${dlhdStatus.channelsError}`);
  if (dlhdStatus?.scheduleError) console.warn(`DLHD schedule refresh warning: ${dlhdStatus.scheduleError}`);
  console.log(`DLHD reference: ${dlhdReference?.channels?.length || 0} channels + ${dlhdReference?.events?.length || 0} standalone events + ${dlhdReference?.linearEvents?.length || 0} scheduled-on-channel events (${dlhdReference?.mode || "disabled"})`);
  report(onProgress, {
    phase: "scanning-sources",
    sourceMode,
    dlhdChannels: dlhdReference?.channels?.length || 0,
    dlhdEvents: dlhdReference?.events?.length || 0,
    dlhdLinearEvents: dlhdReference?.linearEvents?.length || 0,
  });

  for (let i = 0; i < enabledSources.length; i++) {
    const source = enabledSources[i];
    const sourceStarted = Date.now();
    console.log(`Source ${i + 1}/${enabledSources.length} ${source.name}: starting (${sourceMode})`);
    report(onProgress, {
      phase: "scanning-source",
      currentSource: source.name,
      sourceId: source.id,
      sourceMode,
      sourceIndex: i + 1,
      sourcesTotal: enabledSources.length,
      rows: 0,
      bytes: 0,
      megabytes: 0,
      matchedInputRows: 0,
      outputMappings: 0,
    });
    try {
      const scanned = await scanSource(source, matcher, allowedCountries, onProgress, sourceMode, providerEventOptions);
      providerEventItems.push(...scanned.providerEventRows);
      rawSourceRows += scanned.rows;
      matchedInputRows += scanned.matchedInputRows;
      sourceRows.push(...scanned.kept);
      epgCandidates.push(...scanned.epgCandidates);
      for (const id of scanned.matchedRefs) matchedRefIds.add(id);
      const status = {
        id: source.id,
        name: source.name,
        ok: true,
        input: scanned.input,
        cachedAt: scanned.cachedAt,
        rows: scanned.rows,
        vodSkipped: scanned.vod,
        matched: scanned.matchedInputRows,
        outputMappings: scanned.kept.length,
        epgCandidates: scanned.epgCandidates.length,
        bytes: scanned.bytes,
        megabytes: Number((scanned.bytes / 1024 / 1024).toFixed(1)),
        seconds: elapsedSeconds(sourceStarted),
      };
      sourceStatus.push(status);
      console.log(`Source ${source.name}: ${status.input}; ${status.rows.toLocaleString()} live rows (${status.vodSkipped.toLocaleString()} films/episodes skipped) / ${status.megabytes} MB; ${status.matched.toLocaleString()} input rows matched; ${status.outputMappings.toLocaleString()} mappings; ${status.epgCandidates.toLocaleString()} EPG candidate rows; ${status.seconds}s`);
    } catch (error) {
      const status = { id: source.id, name: source.name, ok: false, error: error.message, seconds: elapsedSeconds(sourceStarted) };
      sourceStatus.push(status);
      console.error(`Source ${source.name} failed after ${status.seconds}s: ${error.message}`);
      report(onProgress, {
        phase: "source-error",
        currentSource: source.name,
        sourceId: source.id,
        sourceIndex: i + 1,
        sourcesTotal: enabledSources.length,
        error: error.message,
      });
    }
  }

  report(onProgress, { phase: "loading-guides", epgCandidates: epgCandidates.length });
  const { guideDocs, guideStatus } = await loadGuideDocs(state, sourceMode);

  const assisted = resolveWithEpg({
    candidates: epgCandidates,
    guideDocs,
    matcher,
    allowedCountries,
    existingRows: sourceRows,
    eventRefs: dlhdReference?.events || [],
  });
  if (assisted.rows.length) {
    sourceRows.push(...assisted.rows);
    matchedInputRows += assisted.newlyMatchedRows;
    for (const id of assisted.refIds) matchedRefIds.add(id);
    for (const status of sourceStatus) {
      const extra = assisted.mappingsBySource.get(status.id);
      if (!extra) continue;
      status.matched = Number(status.matched || 0) + Number(extra.newlyMatchedRows || 0);
      status.outputMappings = Number(status.outputMappings || 0) + Number(extra.mappings || 0);
      status.epgAssistedMappings = extra.mappings;
    }
    console.log(`EPG-assisted matching: ${assisted.rows.length} mappings (${assisted.statics} static, ${assisted.events} event); ${assisted.newlyMatchedRows} previously-unmatched provider rows`);
  } else if (guideDocs.length && epgCandidates.length) {
    console.log(`EPG-assisted matching: no additional mappings from ${epgCandidates.length} candidate rows`);
  }

  let providerEvents = { rows: [], refs: [], registry: previous.providerEvents || {}, status: null };
  if (providerEventOptions) {
    // Non-fatal: a calendar failure just means slots keep their own times.
    const calendar = await loadEventCalendar({ now: refreshNow }).catch((error) => ({
      events: [], status: { enabled: true, events: 0, errors: [error.message], sources: {} },
    }));
    dlhdStatus.eventCalendar = calendar.status;
    for (const message of calendar.status.errors || []) console.warn(`Event calendar: ${message}`);
    providerEvents = resolveProviderEvents({
      calendarEvents: calendar.events,
      // DLHD stays authoritative: rows already mapped to an event, directly or
      // through EPG-assisted matching, never become provider-only events.
      items: excludeClaimedRows(providerEventItems, sourceRows),
      dlhdEvents: dlhdReference?.events || [],
      previousRegistry: previous.providerEvents || {},
      now: refreshNow,
      leadMinutes: config.providerEvents.leadMinutes,
      tailMinutes: config.providerEvents.tailMinutes,
      maxEvents: config.providerEvents.maxEvents,
      failedSourceIds: sourceStatus.filter((status) => !status.ok).map((status) => status.id),
    });
    sourceRows.push(...providerEvents.rows);
    for (const row of providerEvents.rows) matchedRefIds.add(row.reference.id);
    for (const status of sourceStatus) {
      const mappings = providerEvents.rows.filter((row) => row.source.id === status.id).length;
      if (!mappings) continue;
      status.outputMappings = Number(status.outputMappings || 0) + mappings;
      status.providerEventMappings = mappings;
    }
    const st = providerEvents.status;
    console.log(
      `Provider events: ${st.candidateRows} candidate rows -> ${st.clusters} events; ${st.created} created, `
      + `${st.attachedToDlhd} attached to DLHD events, ${st.calendarMatched} matched to the event calendar, ${st.expired} expired, ${st.notYetActive} not yet active, ${st.estimatedTimes} with estimated times, ${st.contradictory} undated and contradictory, ${st.capped} over the cap`,
    );
  }

  if (dlhdReference) {
    const allRefs = [...(dlhdReference.channels || []), ...(dlhdReference.events || [])];
    const refById = new Map(allRefs.map((ref) => [ref.id, ref]));
    const targetRefs = allRefs.filter((ref) => targetReference(ref, allowedCountries) || matchedRefIds.has(ref.id));
    const targetChannelRefs = targetRefs.filter((ref) => ref.kind === "channel");
    const targetEventRefs = targetRefs.filter((ref) => ref.kind === "event");
    const matchedChannels = [...matchedRefIds].filter((id) => refById.get(id)?.kind === "channel").length;
    const matchedEvents = [...matchedRefIds].filter((id) => refById.get(id)?.kind === "event").length;
    dlhdStatus.staticCountries = allowedCountries.size ? [...allowedCountries] : ["ALL"];
    dlhdStatus.referenceChannels = dlhdReference.channels?.length || 0;
    dlhdStatus.referenceEvents = dlhdReference.events?.length || 0;
    dlhdStatus.targetChannelReferences = targetChannelRefs.length;
    dlhdStatus.targetEventReferences = targetEventRefs.length;
    dlhdStatus.sourceRows = rawSourceRows;
    dlhdStatus.matchedInputRows = matchedInputRows;
    dlhdStatus.outputMappings = sourceRows.length;
    dlhdStatus.epgAssistedMappings = assisted.rows.length;
    dlhdStatus.epgAssistedStaticMappings = assisted.statics;
    dlhdStatus.epgAssistedEventMappings = assisted.events;
    dlhdStatus.matchedReferences = matchedRefIds.size;
    dlhdStatus.matchedChannelReferences = matchedChannels;
    dlhdStatus.matchedEventReferences = matchedEvents;
    dlhdStatus.totalReferences = targetRefs.length;
    dlhdStatus.providerEvents = providerEvents.status;
    dlhdStatus.unmatchedReferences = targetRefs
      .filter((ref) => !matchedRefIds.has(ref.id))
      .slice(0, 1500)
      .map((ref) => ({ id: ref.id, kind: ref.kind, name: ref.name, group: ref.group || "" }));
  }

  report(onProgress, { phase: "building-catalog", currentSource: null });
  let channels = buildRawChannels(sourceRows, state, previous);
  const failedSourceIds = new Set(sourceStatus.filter((row) => !row.ok).map((row) => row.id));
  const allowedDlhdIds = dlhdReference
    ? new Set([...(dlhdReference.channels || []), ...(dlhdReference.events || []), ...providerEvents.refs].map((ref) => ref.id))
    : null;

  if (failedSourceIds.size) {
    const byId = new Map(channels.map((channel) => [channel.id, channel]));
    for (const old of previous.channels || []) {
      if (old.referenceKind === "event" && old.event?.source === "provider") {
        // Provider-only events: kept only while their own window is still open, and
        // only for the same occurrence. Their id may be reused by a later occurrence
        // of the same title, so presence in the current catalogue is not enough.
        if (!providerEventOptions
          || !providerEventRetainable(old, { now: refreshNow, tailMinutes: config.providerEvents.tailMinutes })) continue;
        const sameId = byId.get(old.id);
        if (sameId && !sameProviderOccurrence(old, sameId)) continue;
      } else if (allowedDlhdIds && (!old.dlhdRefId || !allowedDlhdIds.has(old.dlhdRefId))) continue;
      if (!existingChannelAllowedForCountries(old, allowedCountries)) continue;
      const retained = (old.variants || []).filter((variant) => failedSourceIds.has(variant.sourceId));
      if (!retained.length) continue;
      const current = byId.get(old.id);
      if (current) {
        const seen = new Set(current.variants.map((variant) => `${variant.sourceId}|${variant.url}`));
        current.variants.push(...retained.filter((variant) => !seen.has(`${variant.sourceId}|${variant.url}`)));
        current.variants = orderVariantsBreadthFirst(current.variants, state.sources || []);
        current.retainedDueToSourceFailure = true;
      } else {
        const restored = {
          ...old,
          variants: orderVariantsBreadthFirst(retained, state.sources || []),
          retainedDueToSourceFailure: true,
        };
        channels.push(restored);
        byId.set(restored.id, restored);
      }
    }
    channels = channels.sort((a, b) => a.number - b.number || a.name.localeCompare(b.name));
  }

  const outputStaticChannels = channels.filter((channel) => channel.referenceKind !== "event").length;
  const outputEvents = channels.filter((channel) => channel.referenceKind === "event").length;
  if (dlhdStatus) {
    dlhdStatus.outputStaticChannels = outputStaticChannels;
    dlhdStatus.outputEvents = outputEvents;
  }

  const guideXml = enrichAndBuildGuide(channels, guideDocs, state.overrides || {}, { dlhdReference });
  const epgCoverage = epgCoverageSummary(channels);
  const previousGuideXml = await loadGuide();
  const guideProtection = protectLastKnownGoodGuide(previousGuideXml, guideXml, guideStatus);
  const snapshot = {
    generatedAt: new Date().toISOString(),
    sourceMode,
    channels,
    sourceStatus,
    guideStatus,
    guideSummary: guideSummary(guideDocs),
    epgCoverage,
    guideProtection: {
      preservedLastKnownGood: guideProtection.preserved,
      failedGuides: guideProtection.failedGuides,
      previousProgrammes: guideProtection.previousProgrammes,
      candidateProgrammes: guideProtection.nextProgrammes,
    },
    dlhdStatus,
    dlhdReference,
    providerEvents: providerEvents.registry,
  };
  await saveSnapshot(snapshot);
  await saveGuide(guideProtection.xml);
  if (guideProtection.preserved) {
    console.warn(
      `EPG fail-safe: preserved last-known-good guide with ${guideProtection.previousProgrammes} programmes because ${guideProtection.failedGuides} upstream guide(s) failed; candidate guide had ${guideProtection.nextProgrammes}`,
    );
  }
  console.log(
    `EPG coverage: ${epgCoverage.realGuideChannels}/${epgCoverage.staticChannels} static channels with real future guide data; `
    + `${epgCoverage.placeholderOnlyChannels} placeholder-only; ${epgCoverage.staleOrEmptyGuideChannels} stale/empty; `
    + `${epgCoverage.dlhdOnlyChannels} DLHD-only; ${epgCoverage.missingChannels} missing; `
    + `horizon median ${epgCoverage.horizonHours.median}h (min ${epgCoverage.horizonHours.minimum}h, max ${epgCoverage.horizonHours.maximum}h)`,
  );
  report(onProgress, { phase: "complete", currentSource: null, outputStaticChannels, outputEvents, epgCoverage });
  console.log(`Catalog refresh complete in ${elapsedSeconds(started)}s: ${outputStaticChannels} static + ${outputEvents} events = ${channels.length} channels`);
  return snapshot;
}
