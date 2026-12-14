import test from "node:test";
import assert from "node:assert/strict";
import { auditGuide } from "../src/epg-audit.js";

const prog = (ch, i, title) => `<programme start="2099010${i}0000 +0000" stop="2099010${i}0100 +0000" channel="${ch}"><title>${title}</title></programme>`;
const run = (ids, titles) => ids.map((id) => titles.map((t, i) => prog(id, i + 1, t)).join("")).join("");
const ch = (id, name) => `<channel id="${id}"><display-name>${name}</display-name></channel>`;

test("audit flags missing, placeholder-only and shared-schedule channels", () => {
  const same = ["A", "B", "C", "D"];
  const xml = `<tv>${ch("a", "Benfica TV")}${ch("b", "BTV 1")}${ch("c", "Sport HD")}${ch("d", "Sport FHD")}${ch("e", "Empty")}${ch("f", "Tba")}${ch("g", "Own")}
    ${run(["a", "b"], same)}${run(["c", "d"], ["W", "X", "Y", "Z"])}${run(["f"], ["TBA", "TBA"])}${run(["g"], ["P", "Q", "R", "S"])}</tv>`;
  const r = auditGuide(xml, { now: Date.parse("2098-12-31T00:00:00Z") });
  assert.deepEqual(r.missing, ["Empty"]);
  assert.deepEqual(r.placeholderOnly, ["Tba"]);
  assert.equal(r.sharedSchedules.length, 1);
  assert.deepEqual(r.sharedSchedules[0].map((x) => x.name).sort(), ["BTV 1", "Benfica TV"]);
});

test("audit can read the real generated JustOne guide", () => {
  const xml = `<?xml version="1.0"?><tv generator-info-name="JustOne Catalog">${ch("a", "One")}${run(["a"], ["P", "Q", "R", "S"])}</tv>`;
  const r = auditGuide(xml, { now: Date.parse("2098-12-31T00:00:00Z") });
  assert.equal(r.total, 1);
  assert.equal(r.ok, 1);
});

test("audit ignores spelling variants of the same channel but keeps different ones", () => {
  const t = ["A", "B", "C", "D"];
  const xml = `<tv>${ch("a", "ESPN 2")}${ch("b", "ESPN2")}${ch("c", "DAZN 1 (ES)")}${ch("d", "DAZN 1")}${ch("e", "Sport 1 +")}${ch("f", "Sport1+")}${ch("g", "Racing UK")}${ch("h", "Racing TV")}${run(["a","b"], t)}${run(["c","d"], ["E","F","G","H"])}${run(["e","f"], ["I","J","K","L"])}${run(["g","h"], ["W","X","Y","Z"])}</tv>`;
  const r = auditGuide(xml, { now: Date.parse("2098-12-31T00:00:00Z") });
  const names = r.sharedSchedules.flat().map((x) => x.name);
  assert.ok(!names.some((n) => /ESPN|DAZN|Sport/.test(n)), names.join());
  assert.deepEqual(names.sort(), ["Racing TV", "Racing UK"]);
});
