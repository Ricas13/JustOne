import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ADMIN_ASSETS, ADMIN_HTML, adminAsset } from "../src/ui.js";

const jsFiles = [...ADMIN_ASSETS.keys()].filter((k) => k.endsWith(".js"));
const source = (name) => ADMIN_ASSETS.get(name).body;
const allJs = jsFiles.map(source).join("\n");

test("admin shell serves a persistent sidebar and the six required sections", () => {
  assert.match(ADMIN_HTML, /<title>JustOne Catalogue Control<\/title>/);
  assert.match(ADMIN_HTML, /id="sidebar"/);
  assert.match(ADMIN_HTML, /id="collapse"/);
  assert.equal(adminAsset("/admin").type, "text/html; charset=utf-8");
  assert.equal(adminAsset("/admin/app.css").type, "text/css; charset=utf-8");
  assert.equal(adminAsset("/admin/js/app.js").type, "text/javascript; charset=utf-8");
  assert.equal(adminAsset("/admin/../server.js"), null);
  assert.equal(adminAsset("/admin/js/missing.js"), null);
  for (const title of ["Overview", "Provider Playlists", "Catalogue", "EPG & Matching", "Dispatcharr", "Settings"]) {
    assert.ok(allJs.includes(`title: "${title}"`), `missing section ${title}`);
  }
  assert.match(source("js/app.js"), /hashchange/);
});

test("admin assets have no external font, icon or script dependencies", () => {
  for (const [name, asset] of ADMIN_ASSETS) {
    assert.doesNotMatch(asset.body, /(?:src|href)=["']https?:\/\//i, `${name} loads an external resource`);
    assert.doesNotMatch(asset.body, /@import\s+url\(\s*["']?https?:/i, `${name} imports external CSS`);
    assert.doesNotMatch(asset.body, /import\(["']https?:|from ["']https?:/i, `${name} imports external JS`);
    assert.doesNotMatch(asset.body, /fonts\.googleapis|cdn\./i, `${name} references a CDN`);
  }
});

test("browser alert, prompt and confirm dialogs are not used", () => {
  assert.doesNotMatch(allJs, /(?<![.\w])(alert|prompt|confirm)\s*\(/);
});

test("every admin module parses and every icon it uses exists", () => {
  for (const name of jsFiles) {
    const tmp = path.join(fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "justone-ui-")), "m.mjs");
    fs.writeFileSync(tmp, source(name));
    const result = spawnSync(process.execPath, ["--check", tmp], { encoding: "utf8" });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
  }
  const defined = new Set([...source("js/core.js").matchAll(/^\s{2}(\w+): ['"]</gm)].map((m) => m[1]));
  for (const m of allJs.matchAll(/\bicon\(\s*["'](\w+)["']\s*\)/g)) assert.ok(defined.has(m[1]), `unknown icon ${m[1]}`);
  for (const m of allJs.matchAll(/\bicon:\s*"(\w+)"/g)) assert.ok(defined.has(m[1]), `unknown view icon ${m[1]}`);
});

test("provider table exposes every required column, filter and operation", () => {
  const js = source("js/providers.js");
  for (const col of ["Provider", "Account / line", "Playlist health", "Account status", "Expiry", "Remaining", "Active", "Provider max", "JustOne max", "Priority", "Rows matched", "Cached", "Playlist refreshed", "Account checked"]) {
    assert.ok(js.includes(`"${col}"`), `missing column ${col}`);
  }
  for (const sort of ["provider", "expiry", "health", "priority"]) assert.match(js, new RegExp(`${sort}: \\(a, b\\)`));
  for (const op of ["/api/sources/bulk", "/api/accounts/refresh", "/account/refresh", "method: \"PATCH\"", "method: \"DELETE\"", "Copy filtered M3U URL", "pagerHtml"]) {
    assert.ok(js.includes(op), `missing operation ${op}`);
  }
});

test("Dispatcharr safety gates and read-only messaging are retained", () => {
  const js = source("js/dispatcharr.js");
  for (const s of ["/api/dispatcharr/inputs/preview", "/api/dispatcharr/inputs/provision", "/api/dispatcharr/preview", "/api/dispatcharr/reconcile", "readyForApply", "applyEnabled", "DISPATCHARR_APPLY_ENABLED", "apply: true", "refresh: true", "delete stale events", "Scheduled events carried on normal channels remain EPG-only", "Raw provider credentials remain in JustOne"]) {
    assert.ok(js.includes(s), `missing ${s}`);
  }
});

test("native stream monitoring stays out of the default UI and loads only when the proxy is enabled", () => {
  assert.doesNotMatch(ADMIN_HTML, /streams/i);
  assert.doesNotMatch(allJs.replace(source("js/streams.js"), ""), /\/api\/streams/);
  assert.match(source("js/app.js"), /streamProxy\?\.enabled[\s\S]*import\("\.\/streams\.js"\)/);
});

test("expiry warning colours cover every required band", () => {
  const css = source("app.css");
  for (const tone of ["green", "amber", "orange", "red", "grey", "neutral"]) assert.match(css, new RegExp(`\\.badge\\.${tone}`));
});
