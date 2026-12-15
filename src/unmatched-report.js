// Lists unmatched DLHD static channels with the closest provider names:
// `docker compose exec -T justone node src/unmatched-report.js [--min 0.5]`
import { loadSnapshot } from "./store.js";
import { normalize } from "./util.js";

const NOISE = new Set(["hd", "fhd", "uhd", "sd", "tv", "channel", "live", "the", "4k", "hevc"]);
const tokens = (v) => new Set(normalize(String(v)).split(" ").filter((t) => t && !NOISE.has(t)));

export function suggestFor(name, providerNames, { min = 0.5, limit = 3 } = {}) {
  const want = tokens(name);
  if (!want.size) return [];
  return providerNames.map((p) => {
    const have = tokens(p);
    let common = 0;
    for (const t of want) if (have.has(t)) common += 1;
    return { name: p, score: common / Math.max(want.size, have.size) };
  }).filter((x) => x.score >= min).sort((a, b) => b.score - a.score).slice(0, limit);
}

async function main() {
  const min = Number(process.argv[process.argv.indexOf("--min") + 1]) || 0.5;
  const snap = await loadSnapshot();
  const unmatched = (snap?.dlhdStatus?.unmatchedReferences || []).filter((r) => r.kind === "channel");
  const names = [...new Set((snap?.channels || []).flatMap((c) => (c.variants || []).map((v) => v.name)))];
  let withHit = 0;
  const lines = [];
  for (const ref of unmatched) {
    const hits = suggestFor(ref.name, names, { min });
    if (!hits.length) continue;
    withHit += 1;
    lines.push(`${ref.name}  ->  ${hits.map((h) => `${h.name} (${h.score.toFixed(2)})`).join(" | ")}`);
  }
  console.log(`${unmatched.length} unmatched static channels, ${withHit} with a likely provider row (min score ${min}):`);
  console.log(lines.join("\n"));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
