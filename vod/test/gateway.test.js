import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as nap } from "node:timers/promises";
import { openReader, openWriter } from "../src/db.js";
import { Gateway } from "../src/gateway.js";
import { sign } from "../src/library.js";
import { Pool } from "../src/pool.js";
import { createServer } from "../src/server.js";

const FILE = crypto.randomBytes(3_000_000);
const FILM = "a".repeat(24), OTHER_FILM = "b".repeat(24);
const listen = (server) => new Promise((k) => server.listen(0, "127.0.0.1", () => k(server.address().port)));

// Stands in for Dispatcharr and the provider: one connection per list, counted strictly.
async function setup(t, { lists = 3, livePeak = 0, spare = 0, timing = {}, startSettleMs = 0, content = () => FILE } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vodg-"));
  const w = openWriter(dir);
  const d = { live: {}, films: {}, leases: new Map(), over: 0, opens: [], fail: {}, cut: 0, slow: false, peak: 0 };
  w.exec("INSERT INTO catalogue VALUES (1, 0)");
  for (let i = 1; i <= lists; i += 1) w.prepare("INSERT INTO source (id, name, ord, enabled, catalogue_id, episodes_ok) VALUES (?, ?, ?, 1, 1, 1)").run(`L${i}`, `List ${i}`, i);
  [[FILM, 1], [OTHER_FILM, 2]].forEach(([id, n]) => {
    w.prepare("INSERT INTO entry (id, catalogue_id, kind, remote_id, raw, lang, name, key, uhd, adult, run) VALUES (?, 1, 'movie', ?, 'x', 'EN', 'x', 'x', 0, 0, 1)").run(n, String(n));
    w.prepare("INSERT INTO title VALUES (?, 'movie', 'EN', 'x', NULL, ?, 2000, ?, 'name', 0)").run(`t${n}`, `Film ${n}`, `f${n}`);
    w.prepare("INSERT INTO playable VALUES (?, ?, -1, -1, NULL)").run(id, `t${n}`);
    w.prepare("INSERT INTO stream VALUES (?, ?, ?, 'mkv', 0, NULL)").run(id, n, String(n));
  });
  const used = (n) => (d.live[n] || 0) + (d.films[n] || 0);
  const bridge = { call: async (action, p = {}) => {
    if (action === "accounts") return { accounts: Array.from({ length: lists }, (_, i) => ({ source: `L${i + 1}`, account: i + 1, profile: i + 1, limit: 1, live_profiles: [101 + i], usable: true })) };
    if (action === "usage") return { used: Object.fromEntries(p.profiles.map((x) => [x, x > 100 ? d.live[x - 100] || 0 : d.films[x] || 0])) };
    if (action === "prepare") return { uuid: `u-${p.stream}` };
    if (action === "reserve") { if (used(p.profile) >= 1) return { reserved: false }; d.films[p.profile] = 1; d.leases.set(p.lease, p.profile); return { reserved: true }; }
    if (action === "release") { const x = d.leases.get(p.lease); if (x) { d.leases.delete(p.lease); d.films[x] -= 1; } return {}; }
    throw new Error(action);
  } };
  const dispatcharr = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x"), n = Number(u.searchParams.get("m3u_account_id"));
    d.opens.push(n);
    if (d.page) { res.writeHead(200, { "content-type": "text/html; charset=UTF-8" }); return res.end("<html>"); }
    if (d.fail[n]) { res.writeHead(d.fail[n], { "content-type": "text/html; charset=utf-8" }); return res.end(d.text); }
    if (used(n) >= 1) { d.over += 1; res.writeHead(503, { "content-type": "text/html; charset=utf-8" }); return res.end("No available stream"); }
    d.films[n] = (d.films[n] || 0) + 1;
    d.peak = Math.max(d.peak, Object.values(d.films).reduce((a, b) => a + b, 0));
    res.on("close", () => { d.films[n] -= 1; });
    const data = content(n), [, a, b] = /bytes=(\d+)-(\d*)/.exec(req.headers.range), start = Number(a), end = b ? Math.min(Number(b), data.length - 1) : data.length - 1;
    res.writeHead(206, { "content-type": "video/x-matroska", "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${data.length}` });
    if (d.cut) { d.cut -= 1; res.write(data.subarray(start, start + 100_000), () => res.destroy()); return undefined; }
    if (d.slow) { let at = start; const go = () => { if (res.destroyed) return; res.write(data.subarray(at, at + 20_000)); at += 20_000; setTimeout(go, 20); }; return go(); }
    return res.end(data.subarray(start, end + 1));
  });
  const port = await listen(dispatcharr);
  const db = openReader(dir), sizes = [];
  const pool = new Pool({ bridge, settings: () => ({ livePeak, spare }), startSettleMs });
  await pool.loadAccounts();
  await pool.read();
  const gateway = new Gateway({ db, pool, bridge, dispatcharrUrl: `http://127.0.0.1:${port}`, signingKey: "s", onSize: (x) => sizes.push(x), log() {}, timing: { seekSettleMs: 5, seekLimitMs: 600, ...timing } });
  const server = createServer({ key: "k".repeat(20), gateway, api: { "GET /api/status": async () => ({ fine: true }) }, log() {} });
  const own = await listen(server);
  t.after(async () => { await gateway.shutdown(); server.closeAllConnections(); server.close(); dispatcharr.closeAllConnections(); dispatcharr.close(); db.close(); w.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const url = (id, s = sign("s", id)) => `http://127.0.0.1:${own}/v/${id}/${s}.mkv`;
  const get = (id = FILM, { range, agent = "player", method = "GET", key } = {}) => new Promise((resolve, reject) => {
    const q = http.request(url(id, key), { method, agent: false, headers: { "user-agent": agent, ...(range ? { range } : {}) } }, (r) => resolve(Object.assign(r, { q })));
    q.on("error", reject);
    q.end();
  });
  const body = async (r) => { const parts = []; for await (const x of r) parts.push(x); return Buffer.concat(parts); };
  return { d, w, db, pool, gateway, get, body, sizes, own };
}
const settled = async (d) => { for (let i = 0; i < 100 && Object.values(d.films).some(Boolean); i += 1) await nap(10); return Object.values(d.films).reduce((a, b) => a + b, 0); };

test("a film plays whole and in parts, and gives its connection back", async (t) => {
  const { d, get, body, sizes } = await setup(t);
  const whole = await get();
  assert.equal(whole.statusCode, 200);
  assert.ok((await body(whole)).equals(FILE));
  const part = await get(FILM, { range: "bytes=1000-1999" });
  assert.equal(part.statusCode, 206);
  assert.equal(part.headers["content-range"], `bytes 1000-1999/${FILE.length}`);
  assert.ok((await body(part)).equals(FILE.subarray(1000, 2000)));
  assert.ok((await body(await get(FILM, { range: "bytes=-500" }))).equals(FILE.subarray(-500)));
  assert.equal((await get(FILM, { range: `bytes=${FILE.length}-` })).statusCode, 416);
  assert.equal(await settled(d), 0);
  assert.equal(sizes[0].size, FILE.length);
  assert.equal(d.over, 0);
});

test("wrong signatures, unknown titles and HEAD open no connection", async (t) => {
  const { d, get, own } = await setup(t);
  assert.equal((await get(FILM, { key: "0".repeat(32) })).statusCode, 404);
  assert.equal((await get("c".repeat(24))).statusCode, 404);
  assert.equal((await get(FILM, { method: "HEAD" })).statusCode, 200);
  assert.equal((await fetch(`http://127.0.0.1:${own}/api/status`)).status, 401);
  assert.equal((await fetch(`http://127.0.0.1:${own}/api/status`, { headers: { "x-vod-key": "k".repeat(20) } })).status, 200);
  assert.equal(d.opens.length, 0);
});

test("connections for Live TV stay free", async (t) => {
  const { d, get, pool } = await setup(t, { lists: 5, livePeak: 2, spare: 2 });
  d.slow = true;
  const first = await get();
  assert.equal(first.statusCode, 200);
  const second = await get(OTHER_FILM);
  assert.equal(second.statusCode, 503);
  assert.equal(second.headers["retry-after"], "5");
  assert.equal(pool.summary().mostFilms, 1);
  first.destroy();
});

test("with three lists the safe settings allow no film at all", async (t) => {
  const { d, get } = await setup(t, { lists: 3, livePeak: 2, spare: 2 });
  assert.equal((await get()).statusCode, 503);
  assert.equal(d.opens.length, 0);
});

test("films that start at the same moment do not share one free place", async (t) => {
  const { d, get } = await setup(t, { lists: 4, livePeak: 2, spare: 1 });
  d.slow = true;
  const all = await Promise.all([1, 2, 3, 4].map((i) => get(i % 2 ? FILM : OTHER_FILM, { agent: `p${i}` })));
  assert.deepEqual(all.map((x) => x.statusCode).sort(), [200, 503, 503, 503]);
  assert.equal(d.peak, 1);
  all.forEach((x) => x.destroy());
});

test("one viewer jumping quickly never has two connections", async (t) => {
  const { d, get, body } = await setup(t);
  d.slow = true;
  let last;
  for (let i = 0; i < 12; i += 1) { last?.destroy(); last = await get(FILM, { range: `bytes=${i * 100_000}-` }).catch(() => null); await nap(10); }
  last?.destroy();
  d.slow = false;
  assert.ok((await body(await get(FILM, { range: "bytes=2900000-" }))).equals(FILE.subarray(2_900_000)));
  assert.equal(d.peak, 1);
  assert.equal(d.over, 0);
  assert.equal(await settled(d), 0);
});

test("a list that fails is skipped", async (t) => {
  const { d, get, body } = await setup(t);
  d.fail = { 3: 404, 2: 500 };
  assert.ok((await body(await get())).equals(FILE));
  assert.equal(d.opens.at(-1), 1);
  d.fail = { 1: 404, 2: 404, 3: 404 };
  assert.equal((await get(OTHER_FILM)).statusCode, 404);
});

test("a jump moves to another list when a channel took this one", async (t) => {
  const { d, get, body, gateway } = await setup(t, { timing: { seekLimitMs: 3000 } });
  d.slow = true;
  const r = await get();
  const n = d.opens.at(-1);
  r.destroy();
  await settled(d);
  d.live[n] = 1;
  d.slow = false;
  assert.ok((await body(await get(FILM, { range: "bytes=2000000-" }))).equals(FILE.subarray(2_000_000)));
  assert.notEqual(d.opens.at(-1), n);
  assert.equal(gateway.stats.otherList, 1);
});

test("never continues in a different file", async (t) => {
  const { d, get } = await setup(t, { lists: 2, content: (n) => (n === 2 ? FILE : FILE.subarray(0, 2_500_000)) });
  d.slow = true;
  const r = await get();
  assert.equal(d.opens.at(-1), 2);
  r.destroy();
  await settled(d);
  d.live[2] = 1;
  assert.equal((await get(FILM, { range: "bytes=1000000-" })).statusCode, 503);
});

test("a broken connection is continued at the same byte", async (t) => {
  const { d, get, body } = await setup(t);
  d.cut = 2;
  assert.ok((await body(await get())).equals(FILE));
  assert.equal(d.opens.length, 3);
  d.cut = 99;
  await assert.rejects(get(OTHER_FILM).then(body));
  assert.equal(await settled(d), 0);
});

test("a long pause gives the connection back and playback continues correctly", async (t) => {
  const { d, get, body } = await setup(t, { timing: { pauseMs: 150 }, content: () => BIG });
  const r = await get();
  r.pause();
  await nap(600);
  assert.equal(Object.values(d.films).reduce((a, b) => a + b, 0), 0);
  assert.ok((await body(r)).equals(BIG));
});
const BIG = crypto.randomBytes(30_000_000);

test("a second person watching the same film gets a place of their own", async (t) => {
  const { d, get, gateway } = await setup(t, { timing: { secondViewerMs: 100, secondViewerWaitMs: 100 } });
  d.slow = true;
  const one = await get();
  one.resume();
  await nap(200);
  const two = await get();
  two.resume();
  await nap(100);
  assert.equal(gateway.viewers().length, 2);
  assert.equal(d.peak, 2);
  assert.equal(d.over, 0);
  one.destroy();
  two.destroy();
  assert.equal(await settled(d), 0);
});

test("a refused film is reported as refused, not as full, and is asked for again later", async (t) => {
  const { d, get, body, gateway } = await setup(t, { lists: 2, timing: { refusedMs: 300 } });
  d.fail = { 1: 500, 2: 500 };
  d.text = "Streaming error: 403 Client Error: Forbidden for url: http://provider.example/movie/user/secret/1.mkv";
  assert.equal((await get()).statusCode, 404);
  assert.equal(d.opens.length, 2, "both lists were tried");
  for (let i = 0; i < 5; i += 1) assert.equal((await get()).statusCode, 404);
  assert.equal(d.opens.length, 2, "repeats do not reach the provider");
  assert.equal(gateway.stats.full, 0);
  assert.equal(gateway.problems.length, 1);
  assert.equal(gateway.problems[0].reason, "the provider answered 403");
  assert.ok(!JSON.stringify(gateway.problems).includes("secret"));
  d.fail = {};
  assert.equal((await get(OTHER_FILM)).statusCode, 200, "other films are not affected");
  await nap(320);
  assert.ok((await body(await get())).equals(FILE));
});

test("a refusal on one list does not hide that the other list is busy", async (t) => {
  const { d, get } = await setup(t, { lists: 2 });
  d.live[1] = 1;
  d.fail = { 2: 500 };
  d.text = "Streaming error: 403 Client Error: Forbidden";
  assert.equal((await get()).statusCode, 404);
  assert.equal((await get()).statusCode, 503);
  d.live[1] = 0;
  assert.equal((await get()).statusCode, 200);
});

test("a web page is never passed on as a film", async (t) => {
  const { d, get } = await setup(t, { lists: 2 });
  d.page = true;
  assert.equal((await get()).statusCode, 404);
  assert.equal(await settled(d), 0);
});

test("a jump waits while the provider still counts the old connection", async (t) => {
  const { d, get, body, gateway } = await setup(t, { lists: 1, timing: { seekLimitMs: 5000 } });
  await body(await get(FILM, { range: "bytes=0-99" }));
  for (const [status, text] of [[500, "Streaming error: 403 Client Error: Forbidden"], [429, "Connection limit exceeded for profile"]]) {
    d.fail = { 1: status };
    d.text = text;
    setTimeout(() => { d.fail = {}; }, 1800);
    assert.ok((await body(await get(FILM, { range: "bytes=100-" }))).equals(FILE.subarray(100)));
  }
  assert.equal(gateway.problems.length, 0);
});

test("a film refused while jumping ends with a clear answer", async (t) => {
  const { d, get, body, gateway } = await setup(t, { lists: 1, timing: { seekLimitMs: 900 } });
  await body(await get(FILM, { range: "bytes=0-99" }));
  d.fail = { 1: 500 };
  d.text = "Streaming error: 403 Client Error: Forbidden";
  assert.equal((await get(FILM, { range: "bytes=100-" })).statusCode, 502);
  assert.equal(gateway.problems[0].reason, "the provider answered 403");
  assert.equal(gateway.problems.length, 1);
});
