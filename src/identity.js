import { hash, normalize, slug, text } from "./util.js";

const QUALITY_PATTERNS = [
  ["UHD", /\b(?:uhd|4k|2160p)\b/i],
  ["FHD", /\b(?:fhd|full\s*hd|1080p?)\b/i],
  ["HD", /\b(?:hd|720p?)\b/i],
  ["SD", /\b(?:sd|576p?|480p?)\b/i],
];

const BACKUP_RE = /\b(?:backup|back[- ]?up|secondary|alternate|alternative|alt|reserve|spare|mirror)\b/i;
const DECORATION_RE = /(?:\[[^\]]*\]|\([^)]*(?:uhd|4k|fhd|hd|sd|backup|alt|1080|720|576|480)[^)]*\))/gi;

const COUNTRY_DEFINITIONS = [
  ["GB","United Kingdom",["united kingdom","england","scotland","wales"],["uk","gb"]],
  ["PT","Portugal",["portugal"],["pt"]],
  ["US","United States",["united states"],["usa","us"]],
  ["ES","Spain",["spain"],["es"]], ["FR","France",["france"],["fr"]], ["DE","Germany",["germany"],["de"]],
  ["IT","Italy",["italy"],["it"]], ["CA","Canada",["canada"],["ca"]], ["AU","Australia",["australia"],["au"]],
  ["GR","Greece",["greece"],["gr"]], ["NL","Netherlands",["netherlands","holland"],["nl"]], ["PL","Poland",["poland"],["pl"]],
  ["DK","Denmark",["denmark"],["dk"]], ["BG","Bulgaria",["bulgaria"],["bg"]], ["TR","Turkey",["turkey","turkiye"],["tr"]],
  ["AR","Argentina",["argentina"],["ar"]], ["IE","Ireland",["ireland"],["ie"]], ["RO","Romania",["romania"],["ro"]],
  ["SE","Sweden",["sweden"],["se"]], ["NO","Norway",["norway"],["no"]], ["FI","Finland",["finland"],["fi"]],
  ["IL","Israel",["israel"],["il"]], ["MX","Mexico",["mexico"],["mx"]], ["BR","Brazil",["brazil","brasil"],["br"]],
  ["NZ","New Zealand",["new zealand"],["nz"]], ["JP","Japan",["japan"],["jp"]], ["KR","South Korea",["south korea","korea"],["kr"]],
  ["CN","China",["china"],["cn"]], ["RU","Russia",["russia"],["ru"]], ["SK","Slovakia",["slovakia"],["sk"]],
  ["CZ","Czechia",["czech republic","czechia","czech"],["cz"]], ["RS","Serbia",["serbia"],["rs"]], ["HR","Croatia",["croatia"],["hr"]],
  ["BE","Belgium",["belgium"],["be"]], ["CH","Switzerland",["switzerland"],["ch"]], ["AT","Austria",["austria"],["at"]],
  ["AE","United Arab Emirates",["united arab emirates","uae"],["ae"]], ["SA","Saudi Arabia",["saudi arabia"],["sa"]],
  ["QA","Qatar",["qatar"],["qa"]], ["MY","Malaysia",["malaysia"],["my"]], ["IN","India",["india"],["in"]],
  ["ZA","South Africa",["south africa"],["za"]], ["EG","Egypt",["egypt"],["eg"]], ["CO","Colombia",["colombia"],["co"]],
  ["UY","Uruguay",["uruguay"],["uy"]], ["PE","Peru",["peru"],["pe"]], ["HU","Hungary",["hungary"],["hu"]],
  ["CY","Cyprus",["cyprus"],["cy"]], ["SI","Slovenia",["slovenia"],["si"]], ["BA","Bosnia and Herzegovina",["bosnia and herzegovina","bosnia"],["ba"]],
  ["ME","Montenegro",["montenegro"],["me"]], ["MK","North Macedonia",["north macedonia","macedonia"],["mk"]], ["AL","Albania",["albania"],["al"]],
  ["UA","Ukraine",["ukraine"],["ua"]], ["BY","Belarus",["belarus"],["by"]], ["LT","Lithuania",["lithuania"],["lt"]],
  ["LV","Latvia",["latvia"],["lv"]], ["EE","Estonia",["estonia"],["ee"]], ["IS","Iceland",["iceland"],["is"]],
  ["LU","Luxembourg",["luxembourg"],["lu"]], ["MT","Malta",["malta"],["mt"]], ["CL","Chile",["chile"],["cl"]],
  ["EC","Ecuador",["ecuador"],["ec"]], ["VE","Venezuela",["venezuela"],["ve"]], ["BO","Bolivia",["bolivia"],["bo"]],
  ["PY","Paraguay",["paraguay"],["py"]], ["CR","Costa Rica",["costa rica"],["cr"]], ["PA","Panama",["panama"],["pa"]],
  ["DO","Dominican Republic",["dominican republic"],["do"]], ["PR","Puerto Rico",["puerto rico"],["pr"]], ["JM","Jamaica",["jamaica"],["jm"]],
  ["TT","Trinidad and Tobago",["trinidad and tobago","trinidad"],["tt"]], ["GH","Ghana",["ghana"],["gh"]], ["NG","Nigeria",["nigeria"],["ng"]],
  ["KE","Kenya",["kenya"],["ke"]], ["MA","Morocco",["morocco"],["ma"]], ["DZ","Algeria",["algeria"],["dz"]],
  ["TN","Tunisia",["tunisia"],["tn"]], ["SN","Senegal",["senegal"],["sn"]], ["CI","Ivory Coast",["ivory coast","cote d ivoire"],["ci"]],
  ["CM","Cameroon",["cameroon"],["cm"]], ["ET","Ethiopia",["ethiopia"],["et"]], ["TZ","Tanzania",["tanzania"],["tz"]],
  ["UG","Uganda",["uganda"],["ug"]], ["ZW","Zimbabwe",["zimbabwe"],["zw"]], ["PK","Pakistan",["pakistan"],["pk"]],
  ["BD","Bangladesh",["bangladesh"],["bd"]], ["LK","Sri Lanka",["sri lanka"],["lk"]], ["NP","Nepal",["nepal"],["np"]],
  ["ID","Indonesia",["indonesia"],["id"]], ["PH","Philippines",["philippines"],["ph"]], ["TH","Thailand",["thailand"],["th"]],
  ["VN","Vietnam",["vietnam","viet nam"],["vn"]], ["SG","Singapore",["singapore"],["sg"]], ["HK","Hong Kong",["hong kong"],["hk"]],
  ["TW","Taiwan",["taiwan"],["tw"]], ["IR","Iran",["iran"],["ir"]], ["IQ","Iraq",["iraq"],["iq"]],
  ["JO","Jordan",["jordan"],["jo"]], ["LB","Lebanon",["lebanon"],["lb"]], ["KW","Kuwait",["kuwait"],["kw"]],
  ["OM","Oman",["oman"],["om"]], ["BH","Bahrain",["bahrain"],["bh"]], ["GE","Georgia",["georgia"],["ge"]],
  ["AM","Armenia",["armenia"],["am"]], ["AZ","Azerbaijan",["azerbaijan"],["az"]], ["KZ","Kazakhstan",["kazakhstan"],["kz"]],
  ["UZ","Uzbekistan",["uzbekistan"],["uz"]], ["HT","Haiti",["haiti"],["ht"]],
  ["SR","Suriname",["suriname"],[]], ["AF","Afghanistan",["afghanistan"],[]],
];

// Provider sections that span several countries. They are not countries, but a row
// from one of them must not be treated as "country unknown" (which matches anything).
const REGIONS = new Map([
  ["XA", { name: "Arabic", aliases: ["arabic", "arabe", "arab"], members: ["AE","SA","QA","EG","IQ","JO","LB","KW","OM","BH","MA","DZ","TN"] }],
  ["XY", { name: "Ex-Yugoslavia", aliases: ["ex yugoslavia", "exyu", "ex yu"], members: ["RS","HR","SI","BA","ME","MK"] }],
  ["XC", { name: "Caribbean", aliases: ["caribbean"], members: ["JM","TT","DO","PR","HT"] }],
  ["XL", { name: "Latin America", aliases: ["latin america", "latino", "el salvador", "honduras", "nicaragua"], members: ["AR","MX","CO","UY","PE","CL","EC","VE","BO","PY","CR","PA","DO","PR","BR"] }],
]);

// Non-ISO tags providers put before the pipe: "SW| SVT 1", "ARG| ESPN", "EXYU| E!".
const NAME_TAGS = new Map(Object.entries({
  sw: "SE", sh: "CH", ic: "IS", arg: "AR", srb: "RS", bih: "BA", ukr: "UA", arm: "AM", egy: "EG",
  ksa: "SA", jor: "JO", afg: "AF", su: "SR", exyu: "XY", car: "XC", latino: "XL",
}));

const COUNTRY_BY_CODE = new Map(COUNTRY_DEFINITIONS.map(([code, name, aliases, codes]) => [code, { code, name, aliases, codes }]));
const COUNTRY_CODE_TOKEN = new Map();
const COUNTRY_NAME_ALIASES = [];
const COUNTRY_EDGE_ALIASES = new Set();
for (const [code, name, aliases, codes] of COUNTRY_DEFINITIONS) {
  for (const token of codes) {
    const key = normalize(token);
    COUNTRY_CODE_TOKEN.set(key, code);
    COUNTRY_EDGE_ALIASES.add(key);
  }
  for (const alias of [name, ...aliases]) {
    const key = normalize(alias);
    if (key) {
      COUNTRY_NAME_ALIASES.push([key, code]);
      COUNTRY_EDGE_ALIASES.add(key);
    }
  }
}
COUNTRY_NAME_ALIASES.sort((a, b) => b[0].length - a[0].length);
const COUNTRY_EDGE_PREFIXES = new Map();
const COUNTRY_EDGE_SUFFIXES = new Map();
for (const alias of COUNTRY_EDGE_ALIASES) {
  const tokens = alias.split(" ").filter(Boolean);
  if (!tokens.length) continue;
  const prefixRows = COUNTRY_EDGE_PREFIXES.get(tokens[0]) || [];
  prefixRows.push(alias);
  COUNTRY_EDGE_PREFIXES.set(tokens[0], prefixRows);
  const suffixRows = COUNTRY_EDGE_SUFFIXES.get(tokens[tokens.length - 1]) || [];
  suffixRows.push(alias);
  COUNTRY_EDGE_SUFFIXES.set(tokens[tokens.length - 1], suffixRows);
}
for (const rows of [...COUNTRY_EDGE_PREFIXES.values(), ...COUNTRY_EDGE_SUFFIXES.values()]) {
  rows.sort((a, b) => b.length - a.length);
}

const PREFIX_RE = new RegExp(
  `^\\s*(?:${[...COUNTRY_CODE_TOKEN.keys()].sort((a,b)=>b.length-a.length).join("|")})\\s*[:|\\-]\\s*`,
  "i",
);

function countryFromName(value) {
  const hay = normalize(value);
  if (!hay) return "";
  const tokens = hay.split(" ").filter(Boolean);

  // An explicit country code at an edge is the strongest signal. This avoids
  // treating a channel such as "Georgia Bulldogs USA" as the country Georgia.
  const boundaryCode = COUNTRY_CODE_TOKEN.get(tokens[0]) || COUNTRY_CODE_TOKEN.get(tokens[tokens.length - 1]);
  if (boundaryCode) return boundaryCode;

  const padded = ` ${hay} `;
  for (const [alias, code] of COUNTRY_NAME_ALIASES) {
    if (padded.includes(` ${alias} `)) return code;
  }
  return "";
}

function countryFromId(value) {
  const tokens = String(value || "").toLowerCase().split(/[._-]+/).map(normalize).filter(Boolean);
  if (!tokens.length) return "";
  return COUNTRY_CODE_TOKEN.get(tokens[tokens.length - 1]) || COUNTRY_CODE_TOKEN.get(tokens[0]) || "";
}

export function stripCountryDecoration(value) {
  let base = normalize(value);
  if (!base) return "";

  let changed = true;
  while (changed) {
    changed = false;
    const tokens = base.split(" ").filter(Boolean);
    if (tokens.length <= 1) break;

    for (const alias of COUNTRY_EDGE_PREFIXES.get(tokens[0]) || []) {
      if (base.startsWith(`${alias} `) && base.length > alias.length) {
        base = base.slice(alias.length + 1).trim();
        changed = true;
        break;
      }
    }
    if (changed) continue;

    const last = tokens[tokens.length - 1];
    for (const alias of COUNTRY_EDGE_SUFFIXES.get(last) || []) {
      if (base.endsWith(` ${alias}`) && base.length > alias.length) {
        base = base.slice(0, -(alias.length + 1)).trim();
        changed = true;
        break;
      }
    }
  }
  return base;
}

export function countryName(code) {
  const cc = String(code || "").toUpperCase();
  return COUNTRY_BY_CODE.get(cc)?.name || REGIONS.get(cc)?.name || "";
}

export function isRegion(code) {
  return REGIONS.has(code);
}

/** Unknown matches anything; a region matches itself and its member countries. */
export function countriesCompatible(a, b) {
  if (!a || !b || a === b) return true;
  return Boolean(REGIONS.get(a)?.members.includes(b) || REGIONS.get(b)?.members.includes(a));
}

export function countryGroup(code) {
  const cc = String(code || "").toUpperCase();
  if (cc === "GB") return "TV | UK";
  if (cc === "PT") return "TV | PT";
  if (cc === "US") return "TV | USA";
  const name = countryName(cc);
  return name ? `TV | ${name}` : "TV | International";
}

export function qualityOf(value) {
  const s = text(value);
  return QUALITY_PATTERNS.find(([, re]) => re.test(s))?.[0] || "UNKNOWN";
}

export function isBackup(value) {
  return BACKUP_RE.test(text(value));
}

export function strippedChannelName(value) {
  let s = text(value).replace(PREFIX_RE, "").replace(DECORATION_RE, " ");
  s = s
    .replace(/\b(?:uhd|4k|2160p|fhd|full\s*hd|1080p?|hd|720p?|sd|576p?|480p?)\b/gi, " ")
    .replace(BACKUP_RE, " ")
    .replace(/\b(?:stream|feed)\s*\d*\b/gi, " ")
    .replace(/\s+[|:\-]\s*$/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s || text(value);
}

export function canonicalIdentity(row, aliases = {}) {
  const candidate = text(row.tvgName || row.name);
  const stripped = strippedChannelName(candidate);
  const key = normalize(stripped);
  const aliased = text(aliases[key] || stripped);
  const canonicalKey = normalize(aliased);
  const short = slug(aliased).slice(0, 48);
  const suffix = hash(canonicalKey, 8);
  return {
    key: canonicalKey,
    id: `${short}-${suffix}`,
    tvgId: `justone.${short}.${suffix}`,
    name: aliased,
  };
}

export function countryOf(row = {}) {
  // Explicit country information in a channel name/tvg-name outranks broad
  // provider grouping. Two-letter codes are only interpreted as boundary
  // tokens or separated tvg-id tokens, avoiding false positives such as "in".
  const label = String(row.name || row.tvgName || "");
  const tag = /^\s*([a-z]{2,6})(?:[-_ ][^|]{0,8})?\|/i.exec(label)?.[1].toLowerCase() || "";
  const tagged = NAME_TAGS.get(tag);
  if (tagged && !isRegion(tagged)) return tagged;

  const found = countryFromName(`${row.name || ""} ${row.tvgName || ""}`) || countryFromId(row.tvgId);
  // Inside a regional section only a member country is more specific than the region:
  // "CAR| CNN" with tvg-id "cnn.us" is still the Caribbean feed.
  if (tagged) return found && countriesCompatible(tagged, found) ? found : tagged;
  // "AR|" is how providers tag Arabic, not Argentina (which they tag "ARG|").
  if ((!found || found === "AR") && isArabicRow(row, tag)) {
    return found ? "XA" : countryFromGroup(row.group) || "XA";
  }
  return found || countryFromGroup(row.group);
}

function isArabicRow(row, tag) {
  if (/\bargentin/i.test(`${row.name || ""} ${row.tvgName || ""} ${row.group || ""}`)) return false;
  return tag === "ar" || /^\s*AR\s*\||\barab(?:ic|e)?\b/i.test(String(row.group || ""));
}

function countryFromGroup(value) {
  // "AM | CANADA" / "AR | EGYPT": the first part is a continent or language folder
  // (Americas, Arabic), not Armenia or Argentina.
  const folder = /^\s*(AM|AR)\s*\|\s*(?=\S)/i.exec(String(value || ""));
  const rest = folder ? String(value).slice(folder[0].length) : value;
  const country = countryFromName(rest || "");
  if (country) return country;
  const hay = ` ${normalize(rest)} `;
  for (const [code, region] of REGIONS) if (region.aliases.some((alias) => hay.includes(` ${alias} `))) return code;
  return "";
}

export function canonicalGroup(row) {
  return countryGroup(countryOf(row));
}

export function variantRank(variant, qualityOrder) {
  const q = qualityOrder.indexOf(variant.quality);
  const quality = q === -1 ? qualityOrder.length : q;
  return quality * 2 + (variant.backup ? 1 : 0);
}
