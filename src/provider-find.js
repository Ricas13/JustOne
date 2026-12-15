// Searches the cached provider playlists by channel name, without printing URLs:
// `docker compose exec -T justone node src/provider-find.js "cbeebies" "u&alibi" [--live]`
// Tells you whether a provider carries a channel at all (and under what name),
// which separates "not in the catalogue because no provider has it" from a matching bug.
// --live hides rows that look like VOD (movies/series) by keeping only rows whose
// group does not look like one.
import fs from "node:fs";
import readline from "node:readline";
import { loadState, providerCachePath } from "./store.js";

const VOD_GROUP_RE = /\b(vod|movie|movies|film|films|series|serie|season|episode|replay|catch.?up)\b/i;

export function parseExtinf(line) {
  const comma = line.lastIndexOf(",");
  const name = comma >= 0 ? line.slice(comma + 1).trim() : "";
  const group = /group-title="([^"]*)"/i.exec(line)?.[1] || "";
  const tvgId = /tvg-id="([^"]*)"/i.exec(line)?.[1] || "";
  return { name, group, tvgId };
}

export function matchesAny(name, patterns) {
  const hay = String(name).toLowerCase();
  return patterns.some((p) => hay.includes(p));
}

export async function findInPlaylist(file, patterns, { live = false, limit = 12 } = {}) {
  const found = [];
  let total = 0;
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.startsWith("#EXTINF")) continue;
    const row = parseExtinf(line);
    if (!matchesAny(row.name, patterns)) continue;
    if (live && VOD_GROUP_RE.test(row.group)) continue;
    total += 1;
    if (found.length < limit) found.push(row);
  }
  return { total, found };
}

async function main() {
  const live = process.argv.includes("--live");
  const patterns = process.argv.slice(2).filter((a) => !a.startsWith("--")).map((a) => a.toLowerCase());
  if (!patterns.length) throw new Error('usage: node src/provider-find.js "name" ["name" ...] [--live]');
  const state = await loadState();
  for (const source of state.sources || []) {
    const file = providerCachePath(source.id);
    if (!fs.existsSync(file)) { console.log(`\n[${source.name}] no cached playlist`); continue; }
    for (const pattern of patterns) {
      const { total, found } = await findInPlaylist(file, [pattern], { live });
      console.log(`\n[${source.name}] "${pattern}": ${total} row(s)`);
      for (const r of found) console.log(`   ${r.name}  |  group: ${r.group || "-"}  |  tvg-id: ${r.tvgId || "-"}`);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
