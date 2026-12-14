// Audits the generated XMLTV guide: `docker compose exec -T justone node src/epg-audit.js [--all]`
import crypto from "node:crypto";
import { isPlaceholderProgrammeTitle, parseXmlTv, programmeHint } from "./epg.js";
import { normalize } from "./util.js";

const QUALITY = new Set(["hd", "fhd", "uhd", "4k", "sd", "hevc", "h264", "h265", "1080p", "720p", "2160p"]);

// Same channel, different spelling: "ESPN 2" / "ESPN2", "DAZN 1 (ES)" / "DAZN 1",
// "Sport 1 +" / "Sport1+", HD/FHD variants. Those legitimately share a guide.
function baseName(name) {
  const parts = normalize(String(name).replace(/\([^)]*\)/g, " ")).split(" ").filter(Boolean);
  while (parts.length > 1 && QUALITY.has(parts.at(-1))) parts.pop();
  return parts.join("").replace(/plus/g, "");
}

export function auditGuide(xml, { now = Date.now(), minHorizonHours = 12 } = {}) {
  // parseXmlTv deliberately refuses JustOne's own guide as upstream input; the
  // audit only reads it, so neutralise the generator marker for this parse.
  const parsed = parseXmlTv(String(xml).replace(/generator-info-name\s*=\s*("[^"]*"|'[^']*')/i, 'generator-info-name="epg-audit"'));
  const result = { total: 0, ok: 0, missing: [], placeholderOnly: [], shortHorizon: [], sharedSchedules: [] };
  const fingerprints = new Map();

  for (const [id, channel] of parsed.channels) {
    if (id.includes(".event.")) continue; // one-programme event channels are expected
    result.total += 1;
    const name = channel.display[0] || id;
    const hints = (parsed.programmes.get(id) || []).map(programmeHint);
    if (!hints.length) { result.missing.push(name); continue; }
    const real = hints.filter((h) => !isPlaceholderProgrammeTitle(h.title));
    if (!real.length) { result.placeholderOnly.push(name); continue; }
    const horizonH = (Math.max(...hints.map((h) => Number(h.stop) || 0)) - now) / 3_600_000;
    if (horizonH < minHorizonHours) { result.shortHorizon.push(`${name} (${Math.max(0, Math.round(horizonH))}h)`); continue; }
    const key = crypto.createHash("sha1")
      .update(real.slice(0, 8).map((h) => `${h.start}|${normalize(h.title)}`).join("\n")).digest("hex");
    if (real.length >= 4) {
      const list = fingerprints.get(key) || [];
      list.push({ name, first: real[0].title });
      fingerprints.set(key, list);
    }
    result.ok += 1;
  }

  for (const list of fingerprints.values()) {
    // HD/FHD variants of one channel legitimately share a schedule; different names do not.
    if (new Set(list.map((x) => baseName(x.name))).size > 1) result.sharedSchedules.push(list);
  }
  return result;
}

async function main() {
  const all = process.argv.includes("--all");
  const port = process.env.INTERNAL_PORT || 8091;
  const key = process.env.INTERNAL_KEY || "";
  const res = await fetch(`http://127.0.0.1:${port}/epg/guide.xml?key=${encodeURIComponent(key)}`);
  if (!res.ok) throw new Error(`guide request failed: HTTP ${res.status}`);
  const r = auditGuide(await res.text());
  const show = (title, rows, fmt = (x) => x) => {
    console.log(`\n${title}: ${rows.length}`);
    for (const row of (all ? rows : rows.slice(0, 25))) console.log("  - " + fmt(row));
    if (!all && rows.length > 25) console.log(`  ... ${rows.length - 25} more (run with --all)`);
  };
  console.log(`Channels checked: ${r.total}   OK: ${r.ok}`);
  show("No guide data", r.missing);
  show("Placeholder titles only", r.placeholderOnly);
  show("Guide ends in under 12h", r.shortHorizon);
  show("DIFFERENT channels sharing the same schedule (likely wrong match)", r.sharedSchedules,
    (g) => g.map((x) => x.name).join("  |  ") + `   e.g. "${g[0].first}"`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
