// Shows how one catalogue channel was built (which provider rows feed it, their
// tvg-ids/logos, and which guide channel it got):
// `docker compose exec -T justone node src/channel-inspect.js "eurosport 1"`
// Provider URLs are never printed.
import { loadSnapshot } from "./store.js";
import { normalize } from "./util.js";

export function findChannels(channels, query) {
  const q = normalize(query);
  if (!q) return [];
  return channels.filter((c) => {
    const names = [c.name, ...(c.aliasNames || []), ...(c.variants || []).map((v) => v.name)];
    return names.some((n) => normalize(n).includes(q));
  });
}

export function describeChannel(c) {
  const lines = [`#${c.number}  ${c.name}  [${c.group || "-"}]  id=${c.id}  tvg-id=${c.tvgId || "-"}  dlhdRef=${c.dlhdRefId || "-"}`];
  lines.push(`    logo: ${c.logo || "-"}`);
  const e = c.epg;
  lines.push(`    guide: ${e ? (e.guideId ? `${e.guideId} / ${e.sourceId} (match=${e.match}, candidates=${e.candidateGuides}, future=${e.realFutureProgrammes})` : e.generated) : "none"}`);
  for (const v of c.variants || []) {
    lines.push(`    - [${v.sourceName}] ${v.name}  tvg-id=${v.originalTvgId || "-"}  logo=${v.logo || "-"}`);
  }
  return lines.join("\n");
}

async function main() {
  const query = process.argv.slice(2).filter((a) => !a.startsWith("--")).join(" ");
  if (!query) throw new Error('usage: node src/channel-inspect.js "channel name"');
  const snap = await loadSnapshot();
  const rows = findChannels(snap?.channels || [], query).slice(0, 25);
  console.log(`${rows.length} channel(s) mentioning "${query}"`);
  for (const c of rows) console.log("\n" + describeChannel(c));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
