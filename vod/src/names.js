// Reads a provider's title. It only removes what is clearly not part of the name; nothing is guessed.
const QUALITY = /\b(?:4K|8K|UHD|FHD|HD|SD|HEVC|H\.?26[45]|HDR(?:10)?|2160p|1080p|720p|480p)\b/gi;
const TAG = /^(?:multi|sub|subs|dub|dubbed|vost\w*|vf\w*|4k|8k|uhd|fhd|hd|sd|hevc|hdr\d*|2160p|1080p|720p|3d|cam|ts|[a-z]{2})$/i;
const YEAR = /[[(]((?:19|20)\d\d)[\])]/g;
const PREFIX = /^\s*(?:\|\s*([A-Z0-9+-]{2,12})\s*\|\s*[-:]?|([A-Z0-9+-]{2,12})\s*\||([A-Z0-9+-]{2,12})\s+-\s|([A-Z]{2,4}):\s)\s*/;
const QUALITY_TOKENS = new Set(["4K", "8K", "UHD", "FHD", "HD", "SD", "HEVC", "HDR", "3D"]);

export const OTHER = "OTHER";
// Always a prefix, however rare. Anything else must be common in the catalogue.
export const LANGUAGES = "AF AL ALB AR AZ BE BG BN BR CA CN CZ DA DE DK EE EN ES ET EXYU FA FI FR GR HE HI HR HU ID IL IN IR IS IT JA JP KO KR KU LT LV MK ML MT MY NL NO PH PK PL PT RO RS RU SE SI SK SQ SR SV TA TE TH TR UA UK UR US VN".split(" ");

// "4K-EN" and "EN" are the same library.
export function prefixOf(raw) {
  const match = PREFIX.exec(String(raw));
  if (!match) return null;
  const label = match[1] || match[2] || match[3] || match[4];
  const kept = label.split(/[-+]/).filter((x) => x && !QUALITY_TOKENS.has(x));
  return { label: kept.join("-") || OTHER, length: match[0].length, uhd: /\b(?:4K|8K|UHD)\b/.test(label) };
}

export const compareKey = (value) => String(value).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/&/g, "and").replace(/[^\p{L}\p{N}]+/gu, "");

const between = (year) => (year >= 1900 && year <= new Date().getFullYear() + 2 ? year : null);
export const yearIn = (value) => between(Number(/(?:19|20)\d\d/.exec(String(value ?? ""))?.[0] || 0));

// `known` holds the prefixes this catalogue really uses, so "X-MEN | …" is not read as a language.
export function parseName(raw, known = null) {
  let name = String(raw ?? "").normalize("NFC").replace(/[\u0000-\u001f\u200b-\u200f\ufeff]/g, " ");
  const prefix = prefixOf(name);
  const uses = prefix && (!known || known.has(prefix.label));
  if (uses) name = name.slice(prefix.length);
  const uhd = Boolean((uses && prefix.uhd) || /\b(?:4K|8K|UHD|2160p)\b/i.test(name) || /ᵁᴴᴰ|⁴ᴷ/.test(name));
  const years = [...name.matchAll(YEAR)];
  let year = years.length ? between(Number(years.at(-1)[1])) : null;
  if (year) name = name.slice(0, years.at(-1).index) + " " + name.slice(years.at(-1).index + 6);
  else {
    const tail = /^(.*\S)\s+-\s+((?:19|20)\d\d)\s*$/.exec(name);
    if (tail && between(Number(tail[2]))) { name = tail[1]; year = Number(tail[2]); }
  }
  name = name
    .replace(/[ᴬ-ᵪ⁰-₟ᴴᴰ]+/gu, " ")
    .replace(/\[[^\]]*\]/g, " ")
    // "(US)" stays: "The Office (US)" is a different series.
    .replace(/\(([^)]*)\)/g, (all, inside) => (inside.trim() === "" || (TAG.test(inside.trim()) && !/^[A-Z]{2}$/.test(inside.trim())) || /multi|sub|dub/i.test(inside) ? " " : all));
  const plain = name.replace(QUALITY, " ").replace(/\s+/g, " ").replace(/^[\s\-|:•]+|[\s\-|:•]+$/g, "");
  return { lang: uses ? prefix.label : OTHER, name: plain, key: compareKey(plain), year, uhd };
}

// Share of words both names have. Used to notice a provider ID that belongs to another film.
export function similarity(a, b) {
  const words = (x) => new Set(String(x).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  const both = [...x].filter((w) => y.has(w)).length;
  return both / Math.min(x.size, y.size);
}

export function posterFile(value) {
  return /image\.tmdb\.org\/t\/p\/[^/]+\/([\w-]+\.(?:jpg|png|webp))/i.exec(String(value ?? ""))?.[1] || null;
}

export function episodeName(raw, show) {
  let name = String(raw ?? "").replace(/^.*\bS\d{1,3}\s*E\d{1,4}\b\s*[-:.]*\s*/i, "");
  if (name === String(raw ?? "")) name = parseName(name).name;
  name = name.replace(/\s+/g, " ").trim();
  if (!name || /^(?:episode|episodio|épisode|folge|ep\.?)?\s*\d+$/i.test(name) || compareKey(name) === compareKey(show)) return null;
  return name;
}
