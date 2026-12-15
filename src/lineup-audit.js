// Checks the UK / PT / US curated lineups against the catalogue:
// `docker compose exec -T justone node src/lineup-audit.js [--all]`
//   present   - the lineup position has a channel in that country's group
//   elsewhere - the channel exists but only outside the country group (e.g. "International")
//   missing   - no channel for that lineup position (usually no provider row carries it)
// It also verifies the country block really runs in lineup order.
import { loadSnapshot } from "./store.js";
import { loadProviderOrders, providerOrderForChannel } from "./provider-order.js";

const COUNTRIES = [
  ["GB", "UK", /TV\s*\|\s*(?:UK|GB)\b/i],
  ["PT", "PT", /TV\s*\|\s*PT\b/i],
  ["US", "USA", /TV\s*\|\s*(?:USA|US)\b/i],
];

export function auditLineups(snapshot, providerOrders) {
  const channels = (snapshot?.channels || []).filter((c) => c.referenceKind !== "event");
  const result = {};
  for (const [cc, label, groupRe] of COUNTRIES) {
    const index = providerOrders?.countries?.[cc];
    if (!index) continue;
    const inCountry = channels.filter((c) => groupRe.test(String(c.group || ""))).sort((a, b) => a.number - b.number);
    // Channels already in another lineup country's group (UK/PT/US) belong there, not "elsewhere".
    const outside = channels.filter((c) => !COUNTRIES.some(([, , re]) => re.test(String(c.group || ""))));

    const entries = new Map(); // position -> Set(names)
    for (const hit of index.values()) {
      const names = entries.get(hit.position) || new Set();
      names.add(hit.matchedName);
      entries.set(hit.position, names);
    }

    const presentPositions = new Set(inCountry.map((c) => Number(c.providerOrder?.position)).filter(Number.isFinite));
    const elsewherePositions = new Map(); // position -> ["#4826 Sky Sports Main Event [TV | International]"]
    for (const c of outside) {
      const hit = providerOrderForChannel({ name: c.name, aliasNames: c.aliasNames, group: `TV | ${label}` }, providerOrders);
      if (!hit) continue;
      const list = elsewherePositions.get(hit.position) || [];
      list.push(`#${c.number} ${c.name} [${c.group}]`);
      elsewherePositions.set(hit.position, list);
    }

    const present = [], elsewhere = [], missing = [];
    for (const [position, names] of [...entries].sort((a, b) => a[0] - b[0])) {
      const name = [...names].join(" / ");
      if (presentPositions.has(position)) present.push({ position, name });
      else if (elsewherePositions.has(position)) elsewhere.push({ position, name, where: elsewherePositions.get(position) });
      else missing.push({ position, name });
    }

    const inversions = [];
    let previous = null;
    for (const c of inCountry) {
      const position = Number(c.providerOrder?.position);
      if (!Number.isFinite(position)) continue;
      if (previous && position < previous.position) inversions.push({ before: `#${previous.number} ${previous.name} (${previous.position})`, after: `#${c.number} ${c.name} (${position})` });
      previous = { position, number: c.number, name: c.name };
    }

    result[label] = {
      provider: providerOrders?.metadata?.[cc]?.provider || null,
      entries: entries.size,
      channelsInGroup: inCountry.length,
      present, elsewhere, missing, inversions,
      unordered: inCountry.filter((c) => !c.providerOrder).map((c) => `#${c.number} ${c.name}`),
    };
  }
  return result;
}

async function main() {
  const all = process.argv.includes("--all");
  const snap = await loadSnapshot();
  const audit = auditLineups(snap, await loadProviderOrders());
  const cap = (rows) => (all ? rows : rows.slice(0, 25));
  for (const [label, r] of Object.entries(audit)) {
    console.log(`\n=== ${label} (${r.provider}) ===`);
    console.log(`lineup positions: ${r.entries} | in catalogue: ${r.present.length} | only outside the ${label} group: ${r.elsewhere.length} | not in catalogue: ${r.missing.length}`);
    console.log(`channels in group: ${r.channelsInGroup} | out of lineup order: ${r.inversions.length} | without a lineup position (sorted last): ${r.unordered.length}`);
    if (r.inversions.length) { console.log("order problems:"); for (const x of cap(r.inversions)) console.log(`  ${x.before}  ->  ${x.after}`); }
    if (r.elsewhere.length) { console.log("exist, but not in this group:"); for (const x of cap(r.elsewhere)) console.log(`  ${x.position} ${x.name}  <-  ${x.where.slice(0, 2).join(" ; ")}`); }
    if (r.unordered.length) console.log(`no lineup position: ${cap(r.unordered).join(" | ")}${!all && r.unordered.length > 25 ? " ..." : ""}`);
    if (r.missing.length) console.log(`not in catalogue (${all ? "all" : "first 25"}): ${cap(r.missing).map((x) => `${x.position} ${x.name}`).join(" | ")}`);
  }
  if (!all) console.log("\n(run with --all for the full lists)");
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
