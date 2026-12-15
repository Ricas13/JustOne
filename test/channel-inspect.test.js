import test from "node:test";
import assert from "node:assert/strict";
import { findChannels, describeChannel } from "../src/channel-inspect.js";

const channels = [
  { number: 1, name: "Eurosport 1", id: "a", tvgId: "x", variants: [{ sourceName: "S", name: "PT| EUROSPORT 1 HD", originalTvgId: "rtp1.pt", logo: "l", url: "http://secret/u/p/1" }] },
  { number: 2, name: "BBC One", id: "b", variants: [] },
];

test("channel-inspect finds channels by name or variant name and never prints URLs", () => {
  const found = findChannels(channels, "eurosport 1");
  assert.deepEqual(found.map((c) => c.id), ["a"]);
  const text = describeChannel(found[0]);
  assert.match(text, /tvg-id=rtp1\.pt/);
  assert.doesNotMatch(text, /secret/);
  assert.deepEqual(findChannels(channels, ""), []);
});
