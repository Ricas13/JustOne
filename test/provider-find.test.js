import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findInPlaylist, parseExtinf } from "../src/provider-find.js";

test("provider-find lists matching rows without URLs and can hide VOD groups", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pf-")), "p.m3u");
  fs.writeFileSync(file, [
    "#EXTM3U",
    '#EXTINF:-1 tvg-id="cbeebies.uk" group-title="UK Kids",UK| CBEEBIES HD', "http://secret.example/u/p/1",
    '#EXTINF:-1 tvg-id="" group-title="VOD Movies",CBeebies: The Movie', "http://secret.example/u/p/2",
    '#EXTINF:-1 group-title="UK",UK| ITV1 HD', "http://secret.example/u/p/3",
  ].join("\n"));
  const all = await findInPlaylist(file, ["cbeebies"]);
  assert.equal(all.total, 2);
  const live = await findInPlaylist(file, ["cbeebies"], { live: true });
  assert.deepEqual(live.found.map((r) => r.name), ["UK| CBEEBIES HD"]);
  assert.ok(!JSON.stringify(all).includes("secret"));
  assert.deepEqual(parseExtinf('#EXTINF:-1 tvg-id="a.b" group-title="G",Name, X'), { name: "X", group: "G", tvgId: "a.b" });
});
