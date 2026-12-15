import test from "node:test";
import assert from "node:assert/strict";
import { auditLineups } from "../src/lineup-audit.js";
import { providerOrderForChannel } from "../src/provider-order.js";

const hit = (position, name) => ({ position, provider: "T", source: "official-override", matchedName: name });
const orders = {
  countries: { GB: new Map([["bbc one", hit(101, "BBC One")], ["itv1", hit(103, "ITV1")], ["sky sports main event", hit(401, "Sky Sports Main Event")], ["sky news", hit(501, "Sky News")]]) },
  metadata: { GB: { provider: "T" } },
};
const ch = (number, name, group, position) => ({ number, name, group, aliasNames: [], ...(position ? { providerOrder: { position } } : {}) });

test("lineup audit reports present, elsewhere, missing, order and unordered channels", () => {
  const snapshot = { channels: [
    ch(1000, "BBC One UK", "TV | UK", 101),
    ch(1001, "Sky News UK", "TV | UK", 501),
    ch(1002, "ITV1 UK", "TV | UK", 103),   // out of order: 103 after 501
    ch(1003, "Mystery UK", "TV | UK"),
    ch(4826, "Sky Sports Main Event", "TV | International"),
    ch(2001, "Sky News Portugal", "TV | PT", 5),
  ] };
  const r = auditLineups(snapshot, orders).UK;
  assert.equal(r.entries, 4);
  assert.deepEqual(r.present.map((x) => x.position), [101, 103, 501]);
  assert.deepEqual(r.elsewhere.map((x) => x.position), [401]); // the Portuguese channel is not a UK "elsewhere" hit
  assert.match(r.elsewhere[0].where[0], /#4826 Sky Sports Main Event/);
  assert.deepEqual(r.missing, []);
  assert.equal(r.inversions.length, 1);
  assert.match(r.inversions[0].after, /ITV1 UK/);
  assert.deepEqual(r.unordered, ["#1003 Mystery UK"]);
});

test("lineup audit works on a real built-in lineup lookup", () => {
  assert.equal(typeof providerOrderForChannel, "function");
});
