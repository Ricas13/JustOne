// Folder and file names in the TRaSH Guides layout for Jellyfin.
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i;

export function safeName(value, maxBytes = 200) {
  let name = String(value).normalize("NFC")
    .replace(/:\s/g, " - ").replace(/[\\/:|]/g, "-").replace(/[*?"<>\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\ufeff]/g, "")
    .replace(/\s+/g, " ").trim();
  while (Buffer.byteLength(name) > maxBytes) name = [...name].slice(0, -1).join("");
  name = name.replace(/^[. ]+|[. ]+$/g, "");
  if (RESERVED.test(name)) name = `_${name}`;
  return name || "Untitled";
}

export const rootOf = (kind, lang) => `${kind === "movie" ? "Films" : "TV"}/${safeName(lang, 40)}`;

export function titleFolder({ name, year, tmdbId }) {
  const base = safeName(name, 180);
  return [base, year ? `(${year})` : "", tmdbId ? `[tmdbid-${tmdbId}]` : ""].filter(Boolean).join(" ");
}

const two = (n) => String(n).padStart(2, "0");

export function filePath(title, playable) {
  const root = rootOf(title.kind, title.lang);
  if (title.kind === "movie") return `${root}/${title.folder}/${title.folder}.strm`;
  const show = title.folder.replace(/ \[tmdbid-\d+\]$/, "");
  const code = `S${two(playable.season)}E${two(playable.episode)}`;
  const file = safeName([show, code, playable.name ? safeName(playable.name, 90) : ""].filter(Boolean).join(" - "), 235);
  return `${root}/${title.folder}/Season ${two(playable.season)}/${file}.strm`;
}
