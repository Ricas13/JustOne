import { countriesCompatible, countryOf, strippedChannelName } from "./identity.js";
import { normalize } from "./util.js";

const COUNTRY_WORDS = new Set([
  "uk","gb","usa","us","united","kingdom","states","portugal","pt","spain","es","france","fr","germany","de",
  "italy","it","canada","ca","australia","au","romania","poland","sweden","norway","denmark","finland","ireland",
  "netherlands","nl","belgium","ch","switzerland","austria","greece","turkey","serbia","croatia","israel","mexico",
  "brazil","argentina","new","zealand","nz","india","japan","korea","china","russia","bulgaria","slovakia","cz",
  // "Scotland" and "Wales" are not here: BBC Scotland and BBC One Wales are channels of their own.
  "england"
]);
const NUMBER_WORDS = new Map([
  ["one","1"],["two","2"],["three","3"],["four","4"],["five","5"],
  ["six","6"],["seven","7"],["eight","8"],["nine","9"],["ten","10"],
]);
const REGION_TOKENS = new Set(["east","west"]);
const BORING_TOKENS = new Set([
  "live","channel","sports","sport","tv","hd","fhd","uhd","sd","vs","versus","event","events","only","feed","stream",
  "start","stop"
]);
const EVENT_BORING_TOKENS = new Set([
  "live","channel","tv","hd","fhd","uhd","sd","vs","versus","event","events","only","feed","stream","start","stop",
  "uk","gb","us","usa","pt","eu","am"
]);
const EVENT_LIKE_RE = /(?:\bvs\.?\b|\bv\b|\bx\b|@|\bppv\b|\bevents?\b|\b(?:final|semifinal|semi-final|quarterfinal|quarter-final|qualifying|practice|race|round|stage|session)\b)/i;
const EVENT_GROUP_RE = /(?:\blive\s*events?\b|\bppv\b|\bespn\s*plus\b|\bdazn\b|\bflo\b|\bfanatiz\b|\bmax\s*ppv\b|\bncaa\b|\bnfl\b|\bnba\b|\bnhl\b|\bmlb\b|\bmls\b)/i;
const EVENT_EPG_CARRIER_RE = /(?:\bsports?\b|\bfutbol\b|\bfutebol\b|\bsoccer\b|\bfootball\b|\btennis\b|\bbasketball\b|\bvolleyball\b|\bhandball\b|\bhockey\b|\bbaseball\b|\bcricket\b|\brugby\b|\bgolf\b|\bracing\b|\bmotorsport\b|\bmma\b|\bboxing\b|\bwrestling\b|\bufc\b|\bespn\b|\bdazn\b|\bbein\b|\btnt\s*sports?\b|\bfox\s*sports?\b|\bpremiere\b|\bsportv\b|\btyc\b|\bfanatiz\b|\btudn\b|\bgol\s*tv\b|\bclaro\s*sports?\b|\bsky\s*sports?\b|\beurosport\b|\bsupersport\b|\barena\s*sport\b)/i;
// Codec / frame-rate labels say nothing about which channel a row is.
const ENCODING_RE = /\b(?:hevc|h\.?26[45]|50\s*fps|60\s*fps)\b/gi;
const EMPTY_SLOT_RE = /\[\s*event\s*only\s*\]/i;
// Section dividers such as "✦●✦ USA QMJHL ✦●✦" or "##### SPORTS #####".
const DIVIDER_RE = /^[^\p{L}\p{N}\s([{"'|]{2,}.*[^\p{L}\p{N}\s)\]}"'|.!?+]{2,}$/u;
const DECORATION_BRACKET_RE = /^(?:event\s*only|ppv|live|bk|backup|alt|hd|fhd|uhd|sd|km|bg)$/i;

// Deliberate brand/callsign equivalents only. These add exact lookup keys and
// never loosen fuzzy matching. Static matches are also country-checked below,
// which makes aliases such as DAZN 1 <-> Eleven Sports 1 safe across GB/PT.
const STATIC_ALIAS_GROUPS = [
  ["bbc four", "bbc 4"],
  ["u and dave", "dave"], ["u and gold", "gold"], ["u and drama", "drama"], ["u and alibi", "alibi"],
  ["u and yesterday", "yesterday"], ["u and eden", "eden"],
  ["discovery channel", "discovery"],
  ["national geographic", "national geographic channel", "nat geo", "nat geographic"],
  ["national geographic wild", "nat geo wild"],
  ["disney junior", "disney jr"],
  ["disney cinema", "sky disney cinema"],
  ["v tvi", "tvi v"],
  // Sky's film channels are listed with and without "Cinema". Not Comedy: that is a separate channel.
  ["sky premiere", "sky cinema premiere"], ["sky hits", "sky cinema hits"], ["sky family", "sky cinema family"],
  ["sky action", "sky cinema action"], ["sky greats", "sky cinema greats"], ["sky thriller", "sky cinema thriller"],
  ["sky drama", "sky cinema drama"],
  // Bare "BTV" is also a Bulgarian, Lithuanian, Indian and Bangladeshi channel,
  // so it is only treated as Benfica TV for Portuguese rows (see BENFICA_BTV below).
  ["benfica tv", "benfica tv 1"],
  ["tnt sports 1", "tnt sport 1", "tnt sports 01", "tnt sport 01", "bt sport 1", "bt sports 1"],
  ["tnt sports 2", "tnt sport 2", "tnt sports 02", "tnt sport 02", "bt sport 2", "bt sports 2"],
  ["tnt sports 3", "tnt sport 3", "tnt sports 03", "tnt sport 03", "bt sport 3", "bt sports 3"],
  ["tnt sports 4", "tnt sport 4", "tnt sports 04", "tnt sport 04", "bt sport 4", "bt sports 4"],
  ["viaplay sports 1", "premier sports 1"],
  ["viaplay sports 2", "premier sports 2"],
  ["big ten network", "big 10 network", "big ten network btn", "big 10 network btn", "btn"],
  ["abc ny", "wabc", "abc 7 ny", "abc 7 new york", "wabc 7"],
  ["cbsny", "cbs ny", "wcbs", "cbs 2 ny", "cbs 2 new york", "wcbs 2"],
  ["nbcny", "nbc ny", "wnbc", "nbc 4 ny", "nbc 4 new york", "wnbc 4"],
  ["foxny", "fox ny", "wnyw", "fox 5 ny", "fox 5 new york", "wnyw 5"],
  ["cw pix 11", "pix 11", "pix11", "wpix", "wpix 11"],
  ["my9tv", "my 9", "my9", "wwor", "wwor 9"],
  ["fox", "fox network", "fox east", "fox national"],
  ["cw", "cw network", "the cw"],
  ["cbs", "cbs network"],
  ["crime investigation", "crime plus investigation", "crime and investigation", "crime investigation network", "c i", "ci"],
  ["mgm", "mgm usa epix", "mgm plus", "mgm plus usa epix", "epix"],
  ["showtime 2", "showtime 2 sho2", "sho2"],
  ["showtime family zone", "showtime family zone sho family zone", "sho family zone"],
  ["showtime next", "showtime next sho next", "sho next"],
  ["tmc channel", "the movie channel", "tmc"],
  ["heroes and icons", "heroes and icons h and i", "h and i"],
  ["investigation discovery", "investigation discovery id", "discovery id", "id network", "id"],
  ["racer tv", "racer network", "mavtv", "mav tv"],
  ["sky sports action", "sky sports nfl"],
  ["spectrum sportsnet", "spectrum sports net"],
  ["sky cinema select", "sky select"],
  ["sky cinema animation", "sky animation"],
  ["sky cinema sci fi horror", "sky cinema sci fi and horror", "sky cinema sci fi & horror", "sky sci fi horror", "sky scifi horror", "sky cinema scifi", "sky cinema scifi horror"],
  ["tudn", "tudn network"],
  ["tvi reality", "tvi reality 24 7", "tvi reality 24/7"],
  ["eleven sports 1", "dazn eleven 1", "dazn 1", "dazn 01"],
  ["eleven sports 2", "dazn eleven 2", "dazn 2", "dazn 02"],
  ["eleven sports 3", "dazn eleven 3", "dazn 3", "dazn 03"],
  ["eleven sports 4", "dazn eleven 4", "dazn 4", "dazn 04"],
  ["eleven sports 5", "dazn eleven 5", "dazn 5", "dazn 05"],
];

const STATIC_ALIAS_INDEX = (() => {
  const index = new Map();
  for (const group of STATIC_ALIAS_GROUPS) {
    const values = [...new Set(group.map((value) => normalize(value)).filter(Boolean))];
    for (const value of values) index.set(value, values);
  }
  return index;
})();

function expandLeagueAliases(value) {
  return String(value || "")
    .replace(/\bEPL\b/gi, "Premier League")
    .replace(/\bUCL\b/gi, "Champions League")
    .replace(/\bUEL\b/gi, "Europa League")
    .replace(/\bUECL\b/gi, "Conference League")
    .replace(/\bL1\b/gi, "League One")
    .replace(/\bL2\b/gi, "League Two")
    .replace(/\bSPL\b/gi, "Scottish Premiership")
    .replace(/\bWSL\b/gi, "Women Super League");
}

function meaningfulBracket(value) {
  const source = String(value || "");
  for (const match of source.matchAll(/\[([^\]]+)\]/g)) {
    const inner = String(match[1] || "").trim();
    if (!inner || DECORATION_BRACKET_RE.test(inner)) continue;
    if (EVENT_LIKE_RE.test(inner) || /\d{4}-\d{2}-\d{2}/.test(inner) || /\b(?:cricket|hockey|football|soccer|basketball|baseball|wrestling|mma|boxing|tennis|golf)\b/i.test(inner)) return inner;
  }
  return "";
}

function cleanEventDecorations(value) {
  const bracket = meaningfulBracket(value);
  let source = bracket || String(value || "");
  source = source
    .replace(/\b([A-Za-z][A-Za-z0-9 .'-]{1,40})\s+x\s+([A-Za-z][A-Za-z0-9 .'-]{1,40})\b/gi, "$1 vs $2")
    .replace(/\b(?:start|stop)\s*:\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\b/gi, " ")
    .replace(/\(\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?\s*\)/g, " ")
    .replace(/\[(?:event\s*only|ppv|live|bk|backup|alt|hd|fhd|uhd|sd)\]/gi, " ")
    .replace(/\b(?:live\s+football|live\s+soccer|event|ppv|mlb\s+live|nhl\s+live|nba\s+live)\s*\d{1,3}\s*[:|-]?/gi, " ")
    .replace(/\b(?:[01]?\d|2[0-3]):[0-5]\d\s*(?:am|pm)?\b/gi, " ")
    .replace(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/gi, " ");
  return expandLeagueAliases(source);
}

function canonicalToken(token) {
  if (NUMBER_WORDS.has(token)) return NUMBER_WORDS.get(token);
  if (token === "events") return "event";
  if (token === "channels") return "channel";
  return token;
}

function normalizedBase(value) {
  let base = normalize(strippedChannelName(cleanEventDecorations(value))
    .replace(ENCODING_RE, " ")
    // "ITV+1" is ITV1 an hour late, not ITV1.
    .replace(/\bITV\s*\+\s*1\b/i, "ITV1 plus1"));
  base = base
    .replace(/\bgalavisi n\b/g, "galavision")
    .replace(/\bgalavisi o n\b/g, "galavision");
  if (!base) return "";
  let tokens = base.split(" ").filter(Boolean);
  while (tokens.length > 1 && COUNTRY_WORDS.has(tokens[0])) tokens.shift();
  while (tokens.length > 1 && COUNTRY_WORDS.has(tokens[tokens.length - 1])) tokens.pop();
  return tokens.map(canonicalToken).join(" ");
}

const LEAGUES = "nhl|nba|nfl|mlb|ahl|mls|wnba";
// Extra exact-lookup identities for club/team streams and US local stations, where
// DLHD and providers order the same words differently:
//   "Boston Bruins (NHL)"            <-> "NHL BOSTON BRUINS HD"
//   "Bradford City"                  <-> "L1 : Bradford City"
//   "FOX 14 EL Paso TX (Kfox)"       <-> "FOX 14 (KFOX) EL PASO"
function extraBases(value, base) {
  const out = [];
  const raw = String(value || "");
  const league = new RegExp(`\\((${LEAGUES})\\)\\s*$`, "i").exec(raw);
  if (league) {
    const rest = normalize(strippedChannelName(raw.replace(league[0], "")));
    if (rest.split(" ").length >= 2) out.push(`${league[1].toLowerCase()} ${rest}`, rest);
  }
  const prefixed = new RegExp(`^(?:${LEAGUES}|league (?:one|two|1|2)) (.+)$`).exec(base);
  if (prefixed && prefixed[1].split(" ").length >= 2) out.push(prefixed[1]);
  const call = /^\s*(?:[A-Za-z]{2,4}\|\s*)?([A-Za-z]+)\s+(\d{1,2})\b[^()]*\(([KkWw][A-Za-z]{2,3})\)/.exec(raw);
  if (call) out.push(normalize(`${call[1]} ${call[2]} ${call[3]}`));
  return out;
}

function keyVariants(value) {
  const base = normalizedBase(value);
  if (!base) return [];
  const bases = new Set([base]);
  for (const extra of extraBases(value, base)) if (extra) bases.add(extra);
  for (const alias of STATIC_ALIAS_INDEX.get(base) || []) bases.add(alias);

  const knownCorePatterns = [
    [/^mgm(?: plus)? .* epix$/, "mgm"],
    [/^showtime 2 .* sho2.*$/, "showtime 2"],
    [/^showtime family zone .* sho family zone.*$/, "showtime family zone"],
    [/^showtime next .* sho next.*$/, "showtime next"],
    [/^big (?:ten|10) network .* btn.*$/, "big 10 network"],
    [/^heroes and icons .* h and i.*$/, "heroes and icons"],
    [/^investigation discovery .* id.*$/, "investigation discovery"],
  ];
  for (const [re, replacement] of knownCorePatterns) {
    if (!re.test(base)) continue;
    bases.add(replacement);
    for (const alias of STATIC_ALIAS_INDEX.get(replacement) || []) bases.add(alias);
  }

  const out = new Set();
  const add = (parts) => {
    if (!parts.length) return;
    const joined = parts.join(" ");
    out.add(joined);
    out.add(joined.replace(/\s+/g, ""));
    if (joined.endsWith(" tv")) out.add(joined.slice(0, -3).trim());
  };
  for (const candidate of bases) {
    const tokens = candidate.split(" ").filter(Boolean).map(canonicalToken);
    add(tokens);
    const withoutRegion = tokens.filter((token) => !REGION_TOKENS.has(token));
    if (withoutRegion.length !== tokens.length) add(withoutRegion);
  }
  return [...out].filter(Boolean);
}

function significantTokens(value) {
  const first = keyVariants(value)[0] || "";
  return new Set(first.split(" ").filter((x) => x.length > 1 && !COUNTRY_WORDS.has(x) && !BORING_TOKENS.has(x) && !/^\d+$/.test(x)));
}

function eventSignificantTokens(value) {
  const base = normalize(cleanEventDecorations(value));
  if (!base) return new Set();
  return new Set(base.split(" ")
    .map(canonicalToken)
    .filter((x) => x.length > 1 && !EVENT_BORING_TOKENS.has(x) && !/^\d+$/.test(x)));
}

function tokenScore(a, b) {
  if (!a.size || !b.size) return { score: 0, common: 0, shortCoverage: 0, refCoverage: 0 };
  let common = 0;
  for (const token of a) if (b.has(token)) common += 1;
  const shortCoverage = common / Math.min(a.size, b.size);
  const refCoverage = common / b.size;
  return { score: 0.72 * shortCoverage + 0.28 * refCoverage, common, shortCoverage, refCoverage };
}

function fuzzyTokenMatch(a, b) {
  const result = tokenScore(a, b);
  if (Math.min(a.size, b.size) < 2) return false;
  return result.common >= 2 && result.shortCoverage >= 0.8;
}

function addIndex(map, values, row) {
  for (const value of values) {
    for (const key of keyVariants(value)) {
      const rows = map.get(key) || [];
      if (!rows.some((x) => x.id === row.id)) rows.push(row);
      map.set(key, rows);
    }
  }
}

// Short names that only identify a channel within one country: "PT| BTV 1 HD" is
// Benfica TV; "LT| BTV HD" / "BG| BTV" / "IN| BTV" are not.
const COUNTRY_ALIASES = {
  PT: { btv: ["benfica tv"], "btv 1": ["benfica tv"], star: ["star channel"] },
  GB: { cnn: ["cnn international"], "bbc 4 cbeebies": ["bbc four", "cbeebies"], "bbc 3 cbbc": ["bbc three", "cbbc"] },
};
function countryAliasKeys(row, value) {
  return COUNTRY_ALIASES[countryOf(row)]?.[normalizedBase(value)] || [];
}

const compact = (value) => normalize(value).replace(/\s+/g, "");
// Providers reuse or mistype tvg-ids (an "AHC" row tagged as AMC). An id is only
// believed when the row's own name has at least one word in common with it, or says
// nothing at all ("PROVIDER SLOT 004").
const GENERIC_NAME_WORDS = new Set(["tv", "hd", "the", "channel", "network", "provider", "slot", "live", "event"]);
// Sister channels whose tvg-id is that of the main channel.
const SISTER_CHANNELS = new Set(["mtv u", "geo kahani"]);
// "UK| DISCOVERY CHANNEL HD ( US )" is the American feed inside the UK section.
const FOREIGN_FEED_RE = /\(\s*(US|USA|UK)\s*\)/i;
function isForeignFeed(row, value) {
  const label = FOREIGN_FEED_RE.exec(value)?.[1].toUpperCase();
  return Boolean(label) && !countriesCompatible(countryOf(row), label === "UK" ? "GB" : "US");
}
function idAgreesWithName(row, ref) {
  if (SISTER_CHANNELS.has(normalizedBase(row?.name || row?.tvgName))) return false;
  const target = `${compact(tvgIdName(row?.tvgId))}|${compact(ref?.name)}`;
  const words = normalizedBase(row?.name || row?.tvgName).split(" ")
    .filter((word) => (word.length > 1 || /\d/.test(word)) && !GENERIC_NAME_WORDS.has(word));
  return words.every((word) => /^\d+$/.test(word)) || words.some((word) => target.includes(word));
}

function staticCountryCompatible(row, ref) {
  const rowCountry = countryOf(row);
  const refCountry = countryOf({ name: ref?.name || "", group: ref?.group || "" });
  return countriesCompatible(rowCountry, refCountry);
}

function tvgIdName(value) {
  return String(value || "")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[._-]+/g, " ")
    .trim();
}

function isDirectEventLikeRow(row) {
  const value = `${row?.group || ""} ${row?.tvgName || ""} ${row?.name || ""}`;
  return EVENT_GROUP_RE.test(value) || EVENT_LIKE_RE.test(value) || Boolean(meaningfulBracket(value));
}

export function isEventLikeRow(row) {
  const value = `${row?.group || ""} ${row?.tvgName || ""} ${row?.name || ""}`;
  return isDirectEventLikeRow(row) || EVENT_EPG_CARRIER_RE.test(value);
}

export function createDlhdMatcher(reference, aliases = {}) {
  const staticIndex = new Map();
  const eventTitleIndex = new Map();
  const eventAliasIndex = new Map();
  const fuzzyEvents = [];
  const tokenIndex = new Map();
  const refTokens = new Map();
  const refs = [...(reference?.channels || []), ...(reference?.events || [])];
  // "beIN Sports 1 (PH)" only matches a row that is itself tagged PH. The country
  // suffix is dropped for the lookup, but never lets another country's feed through.
  const strictCountryIndex = new Map();

  for (const ref of reference?.channels || []) addIndex(staticIndex, [ref.name, ...(ref.aliases || [])], ref);
  for (const ref of reference?.channels || []) {
    const suffix = /\(([A-Za-z]{2,3})\)\s*$/.exec(ref.name || "");
    if (!suffix || !countryOf({ name: ref.name, group: "" })) continue;
    addIndex(strictCountryIndex, [String(ref.name).replace(suffix[0], "")], ref);
  }
  for (const ref of reference?.events || []) {
    addIndex(eventTitleIndex, [ref.name], ref);
    addIndex(eventAliasIndex, (ref.aliases || []).slice(1), ref);
    fuzzyEvents.push({ ref, tokens: eventSignificantTokens(ref.name) });
  }
  for (const ref of refs) {
    const tokens = ref.kind === "event" ? eventSignificantTokens(ref.name) : significantTokens(ref.name);
    refTokens.set(ref.id, tokens);
    for (const token of tokens) {
      const rows = tokenIndex.get(token) || [];
      if (!rows.some((x) => x.id === ref.id)) rows.push(ref);
      tokenIndex.set(token, rows);
    }
  }

  function namesFor(row) {
    const rawNames = [row?.tvgName, row?.name].filter(Boolean);
    const aliasName = aliases[normalize(strippedChannelName(rawNames[0] || ""))];
    if (aliasName) rawNames.push(aliasName);
    return [...new Set(rawNames)];
  }

  function match(row) {
    const rawNames = namesFor(row);
    const matches = new Map();
    if (rawNames.some((value) => DIVIDER_RE.test(value.trim()))) return [];

    const rowCountry = countryOf(row);
    const matchStatic = (value, accept = () => true) => {
      for (const key of [...keyVariants(value), ...countryAliasKeys(row, value).flatMap(keyVariants)]) {
        for (const ref of staticIndex.get(key) || []) {
          if (staticCountryCompatible(row, ref) && accept(ref)) matches.set(ref.id, ref);
        }
        if (!rowCountry) continue;
        for (const ref of strictCountryIndex.get(key) || []) {
          if (countryOf({ name: ref.name, group: "" }) === rowCountry && accept(ref)) matches.set(ref.id, ref);
        }
      }
    };

    // An empty numbered slot ("UK| BBC EVENT 01 [EVENT ONLY]") is not the BBC.
    if (!rawNames.some((value) => EMPTY_SLOT_RE.test(value) || isForeignFeed(row, value))) {
      for (const value of rawNames) matchStatic(value);
      // The name is the better evidence; the TVG ID only helps when the name is not
      // recognised. IDs never feed the event fuzzy matcher, so opaque IDs cannot
      // accidentally create events.
      const idName = tvgIdName(row?.tvgId);
      if (!matches.size && idName) matchStatic(idName, (ref) => idAgreesWithName(row, ref));
    }

    for (const value of rawNames) {
      for (const key of keyVariants(value)) {
        // Event aliases intentionally do not country-filter because one event
        // may legitimately be carried by a channel from any territory.
        for (const ref of eventTitleIndex.get(key) || []) matches.set(ref.id, ref);
        for (const ref of eventAliasIndex.get(key) || []) matches.set(ref.id, ref);
      }
    }

    const hasEvent = [...matches.values()].some((ref) => ref.kind === "event");
    // Only obviously event-shaped rows get direct fuzzy event matching. Normal
    // sports channels are still retained as EPG carriers by isEventLikeRow(),
    // but their channel names cannot accidentally become event identities.
    if (!hasEvent && isDirectEventLikeRow(row)) {
      for (const value of rawNames) {
        const tokens = eventSignificantTokens(value);
        if (tokens.size < 2) continue;
        for (const candidate of fuzzyEvents) {
          if (fuzzyTokenMatch(tokens, candidate.tokens)) matches.set(candidate.ref.id, candidate.ref);
        }
      }
    }
    return [...matches.values()];
  }

  function suggest(row, { kind = null, limit = 5, minScore = 0.34 } = {}) {
    const rawNames = namesFor(row);
    const byRef = new Map();
    for (const value of rawNames) {
      const staticTokens = significantTokens(value);
      const eventTokens = eventSignificantTokens(value);
      const lookupTokens = new Set([...staticTokens, ...eventTokens]);
      if (!lookupTokens.size) continue;
      const candidates = new Map();
      for (const token of lookupTokens) {
        for (const ref of tokenIndex.get(token) || []) {
          if (kind && ref.kind !== kind) continue;
          if (ref.kind === "channel" && !staticCountryCompatible(row, ref)) continue;
          candidates.set(ref.id, ref);
        }
      }
      for (const ref of candidates.values()) {
        const tokens = ref.kind === "event" ? eventTokens : staticTokens;
        const scoreData = tokenScore(tokens, refTokens.get(ref.id) || new Set());
        if (scoreData.score < minScore || scoreData.common < 1) continue;
        const previous = byRef.get(ref.id);
        if (!previous || scoreData.score > previous.score) {
          byRef.set(ref.id, {
            ref,
            score: Number(scoreData.score.toFixed(3)),
            commonTokens: scoreData.common,
            candidateName: String(row?.tvgName || row?.name || ""),
            providerName: String(row?.name || row?.tvgName || ""),
            group: String(row?.group || ""),
          });
        }
      }
    }
    return [...byRef.values()]
      .sort((a, b) => b.score - a.score || b.commonTokens - a.commonTokens || a.ref.name.localeCompare(b.ref.name))
      .slice(0, limit);
  }

  return {
    match,
    suggest,
    staticCount: reference?.channels?.length || 0,
    eventCount: reference?.events?.length || 0,
  };
}
