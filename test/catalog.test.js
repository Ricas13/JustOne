import test from "node:test";
import assert from "node:assert/strict";
import { existingChannelAllowedForCountries, orderVariantsBreadthFirst } from "../src/catalog.js";

const sources = [
  { id: "a1", name: "A1", provider: "A", priority: 10 },
  { id: "a2", name: "A2", provider: "A", priority: 20 },
  { id: "b1", name: "B1", provider: "B", priority: 10 },
];

function v(sourceId, quality, backup = false) {
  return { sourceId, name: `${sourceId}-${quality}-${backup}`, quality, backup, url: `http://${sourceId}/${quality}/${backup}` };
}

test("failover order prioritises independent families before deeper variants", () => {
  const ordered = orderVariantsBreadthFirst([
    v("a1", "HD"), v("a1", "FHD"),
    v("a2", "HD"), v("a2", "FHD"),
    v("b1", "HD"), v("b1", "FHD"),
  ], sources, ["HD", "FHD", "SD", "UNKNOWN"]);
  assert.deepEqual(ordered.map((x) => `${x.sourceId}:${x.quality}`), [
    "a1:HD", "b1:HD", "a2:HD", "a1:FHD", "b1:FHD", "a2:FHD",
  ]);
});


test("last-known-good retention accepts any explicitly configured country", () => {
  const france = { referenceKind: "channel", name: "Canal+ Foot France", group: "TV | France" };
  const germany = { referenceKind: "channel", name: "Sky Sport Mix DE", group: "TV | Germany" };
  const event = { referenceKind: "event", name: "UFC 400", group: "Events | Combat Sports" };

  assert.equal(existingChannelAllowedForCountries(france, new Set(["FR"])), true);
  assert.equal(existingChannelAllowedForCountries(germany, new Set(["FR"])), false);
  assert.equal(existingChannelAllowedForCountries(event, new Set(["FR"])), true);
  assert.equal(existingChannelAllowedForCountries(germany, new Set()), true);
});

test("DLHD mirror fallback tries the next base URL and remembers the working one", async () => {
  const { config } = await import("../src/config.js");
  const { withDlhdMirror } = await import("../src/catalog.js");
  const saved = config.dlhd.baseUrls;
  config.dlhd.baseUrls = ["https://dead.example", "https://live.example"];
  try {
    const calls = [];
    const result = await withDlhdMirror(async (base) => {
      calls.push(base);
      if (base.includes("dead")) throw new Error("fetch failed (ENOTFOUND)");
      return base;
    });
    assert.equal(result, "https://live.example");
    assert.deepEqual(calls, ["https://dead.example", "https://live.example"]);
    calls.length = 0;
    await withDlhdMirror(async (base) => { calls.push(base); return base; });
    assert.deepEqual(calls, ["https://live.example"]);
    await assert.rejects(withDlhdMirror(async () => { throw new Error("boom"); }), /live\.example: boom; dead\.example: boom/);
  } finally {
    config.dlhd.baseUrls = saved;
  }
});

test("empty DLHD pages are described so a bot challenge is distinguishable from a redesign", async () => {
  const { describeEmptyDlhdPage } = await import("../src/catalog.js");
  const challenge = describeEmptyDlhdPage("<html><head><title>Just a moment...</title></head><body>Enable JavaScript</body></html>");
  assert.match(challenge, /title "Just a moment\.\.\."/);
  assert.match(challenge, /bot\/JS challenge/);
  const redesign = describeEmptyDlhdPage("<html><title>Channels</title><a href='/x'>x</a><a href='/y'>y</a></html>");
  assert.match(redesign, /2 links/);
  assert.doesNotMatch(redesign, /challenge/);
});

test("suffix-less DLHD references take their country group from the provider rows", async () => {
  const { buildRawChannels } = await import("../src/catalog.js");
  const ref = { key: "channel|magenta sport 1", id: "channel-magenta-sport-1-x", tvgId: "justone.channel.magenta-sport-1.x", name: "Magenta Sport 1", group: "TV | International", kind: "channel" };
  const source = { id: "s1", name: "S1", provider: "P", account: "A", maxStreams: 1 };
  const row = (name) => ({ name, tvgName: name, tvgId: "", group: "EU | GERMANY MAGENTA SPORT", url: "http://x/1", logo: "" });
  const out = buildRawChannels([
    { reference: ref, source, row: row("DE| MAGENTA SPORT 1 FHD") },
    { reference: ref, source, row: row("DE| MAGENTA SPORT 1 HD") },
  ], { sources: [source] }, {});
  assert.equal(out[0].group, "TV | Germany");
});

test("a country-less channel that resolves to a country and only repeats an explicit twin is dropped", async () => {
  const { buildRawChannels } = await import("../src/catalog.js");
  const source = { id: "s1", name: "S1", provider: "P", account: "A", maxStreams: 1 };
  const mk = (name, key) => ({ key, id: key, tvgId: `justone.channel.${key}`, name, group: name.includes("Portugal") ? "TV | PT" : "TV | International", kind: "channel" });
  const row = (n) => ({ name: `PT| SPORT TV 1 ${n}`, tvgName: "", tvgId: "", group: "PT| SPORTS", url: `http://x/${n}`, logo: "" });
  const out = buildRawChannels([
    { reference: mk("Sport TV 1", "a"), source, row: row("HD") },
    { reference: mk("Sport TV 1 Portugal", "b"), source, row: row("HD") },
  ], { sources: [source] }, {});
  assert.deepEqual(out.map((c) => c.name), ["Sport TV 1 Portugal"]);
});

test("EPG-assisted matching compares only programmes that are on during an event", async () => {
  const { resolveWithEpg } = await import("../src/catalog.js");
  const hour = 3600_000, start = Date.UTC(2026, 11, 28, 20);
  const stamp = (ms) => `${new Date(ms).toISOString().replace(/[-:T]/g, "").slice(0, 14)} +0000`;
  const event = { id: "e", kind: "event", start, end: start + 2 * hour };
  const programmes = Array.from({ length: 72 }, (_, i) => `<programme start="${stamp(start + (i - 24) * hour)}" stop="${stamp(start + (i - 23) * hour)}" channel="x"><title>${i === 24 ? "A v B" : `Show ${i}`}</title></programme>`);
  const compared = [];
  const matcher = { match: (row) => { compared.push(row.name); return row.name === "A v B" ? [event] : []; } };
  const run = (eventRefs) => resolveWithEpg({
    candidates: [{ source: { id: "s", url: "http://p.example/x" }, row: { name: "Sport 1", url: "u", tvgId: "x" } }],
    guideDocs: [{ url: "http://g.example/x", parsed: { channels: new Map(), programmes: new Map([["x", programmes]]) } }],
    matcher, allowedCountries: new Set(), existingRows: [], eventRefs,
  });
  const result = run([event]);
  assert.equal(result.events, 1);
  assert.ok(compared.length < 30, `${compared.length} names compared`);
  compared.length = 0;
  assert.equal(run([]).events, 0);
  assert.equal(compared.length, 0);
});
