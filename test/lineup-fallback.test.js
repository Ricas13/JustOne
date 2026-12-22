import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "justone-fallback-"));
Object.assign(process.env, {
  DATA_DIR: dir, DLHD_BASE_URL: "http://dlhd.invalid", DLHD_INCLUDE_SCHEDULE: "true", DLHD_FAIL_CLOSED: "true",
  DLHD_LINEUP_FALLBACK: "true", EVENT_CALENDAR_ENABLED: "false",
});
const { refreshCatalog } = await import("../src/catalog.js");
const { saveState } = await import("../src/store.js");

test("with DLHD down and nothing saved, the lineup fallback publishes on every refresh", async (t) => {
  const playlist = "#EXTM3U\n#EXTINF:-1 group-title=\"EU | UK\",UK| DAVE HD\nhttp://h/u/p/1\n#EXTINF:-1 group-title=\"EU | PORTUGAL\",PT| BTV 1 HD\nhttp://h/u/p/2\n"
    + "#EXTINF:-1 group-title=\"[PT] 2019\",PT| Sick\nhttp://h/movie/u/p/3.mkv\n";
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).startsWith("http://list.invalid")) return new Response(playlist);
    throw new TypeError("fetch failed");
  });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await saveState({ sources: [{ id: "s1", name: "S", provider: "P", url: "http://list.invalid/a.m3u", enabled: true }] });
  for (const attempt of ["first", "second"]) {
    const snapshot = await refreshCatalog({ sourceMode: "provider" });
    assert.deepEqual(snapshot.channels.map((c) => c.name).sort(), ["Benfica TV PT", "U&Dave UK"], attempt);
    assert.equal(snapshot.dlhdStatus.lineupFallback, true, attempt);
    assert.equal(snapshot.sourceStatus[0].vodSkipped, 1);
  }
});
