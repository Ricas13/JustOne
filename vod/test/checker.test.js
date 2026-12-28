import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { Checker, askFirst } from "../src/checker.js";

const item = (n, extra = {}) => ({ entryId: n, titleId: `t${n}`, kind: "movie", sources: ["a"], streams: [{ id: String(n), ext: "mp4" }], ...extra });
function setup(items, answers, extra = {}) {
  const s = { saved: null, asked: [], idle: true, used: 0 };
  s.checker = new Checker({
    ask: async (method, args) => { if (method === "toCheck") return items; s.saved = Object.fromEntries(args.results.map((x) => [x.entryId, x.result])); return {}; },
    idle: () => s.idle, enabled: () => true, userAgent: "x", pause: async () => {}, log() {},
    logins: async () => new Map([["a", { list: "a" }], ["b", { list: "b" }]]),
    used: async () => s.used,
    probe: async (login, kind, { id }) => { s.asked.push(`${login.list}${id}`); return answers(login.list, Number(id), s); },
    ...extra,
  });
  return s;
}

test("only the first answer is read: the video server is never contacted", async (t) => {
  let videos = 0;
  const video = http.createServer((q, r) => { videos += 1; r.end("video"); });
  await new Promise((k) => video.listen(0, "127.0.0.1", k));
  const provider = http.createServer((q, r) => {
    const n = /\/(\d+)\.mp4$/.exec(q.url)[1];
    if (n === "1") { r.writeHead(302, { location: `http://127.0.0.1:${video.address().port}/x` }); return r.end(); }
    if (n === "2") { r.writeHead(403, { "content-type": "text/html" }); return r.end("no"); }
    if (n === "3") { r.writeHead(200, { "content-type": "text/html" }); return r.end("no"); }
    if (n === "4") { r.writeHead(206, { "content-type": "video/mp4" }); return r.end("ab"); }
    r.writeHead(n === "5" ? 429 : 401);
    return r.end();
  });
  await new Promise((k) => provider.listen(0, "127.0.0.1", k));
  t.after(() => { for (const x of [video, provider]) { x.closeAllConnections(); x.close(); } });
  const login = { server_url: `http://127.0.0.1:${provider.address().port}/`, username: "u/1", password: "p" };
  const got = [];
  for (const id of ["1", "2", "3", "4", "5", "6"]) got.push(await askFirst(login, "movie", { id, ext: "mp4" }, { userAgent: "x" }));
  assert.deepEqual(got, ["ok", "refused", "refused", "opens", "unknown", "unknown"]);
  assert.equal(await askFirst({ ...login, server_url: "http://127.0.0.1:1" }, "movie", { id: "1", ext: "mp4" }), "unknown");
  assert.equal(videos, 0);
});

test("a refusal counts only from every list, and only when those lists still send a good title", async () => {
  const both = { sources: ["a", "b"] };
  const s = setup([item(1, both), item(2, both), item(3, both)], (list, n) => (n === 1 ? "ok" : n === 2 ? "refused" : list === "a" ? "refused" : "ok"));
  assert.equal(await s.checker.round(), 0);
  assert.deepEqual(s.saved, { 1: "ok", 2: "refused", 3: "ok" });
  // list b goes bad: nothing it refuses is believed
  const bad = setup([item(1, both), item(2, both)], (list, n) => (n === 1 && list === "a" ? "ok" : "refused"));
  assert.ok(await bad.checker.round() > 0);
  assert.deepEqual(bad.saved, { 1: "ok" });
  const all = setup([item(1), item(2)], () => "refused");
  assert.ok(await all.checker.round() > 0);
  assert.equal(all.saved, null);
});

test("a series is refused only when all the episodes asked for are", async () => {
  const series = (n, ids) => item(n, { kind: "series", streams: ids.map((id) => ({ id: String(id), ext: "mp4" })) });
  const s = setup([series(1, [10, 11, 12]), series(2, [20, 21, 22])], (_, n) => (n === 12 ? "ok" : "refused"));
  await s.checker.round();
  assert.deepEqual(s.saved, { 1: "ok", 2: "refused" });
});

test("it stops as soon as somebody watches, and that moment proves nothing", async () => {
  const s = setup([item(1), item(2), item(3)], (_, n, x) => { if (n === 2) { x.idle = false; return "refused"; } return "ok"; });
  assert.ok(await s.checker.round() > 0);
  assert.deepEqual(s.saved, { 1: "ok" });
  assert.deepEqual(s.asked, ["a1", "a2"]);
  s.asked.length = 0;
  await s.checker.round();
  assert.deepEqual(s.asked, []);
  s.idle = true;
  s.used = 1;
  assert.ok(await s.checker.round() > 0);
  assert.deepEqual(s.asked, []);
});

test("unclear answers pause the work, and a provider that opens the video is left alone", async () => {
  const s = setup([1, 2, 3, 4, 5].map((n) => item(n)), () => "unknown");
  assert.ok(await s.checker.round() >= 600_000);
  assert.equal(s.asked.length, 3);
  assert.equal(s.saved, null);
  const o = setup([item(1), item(2)], () => "opens");
  assert.ok(await o.checker.round() >= 86_400_000);
  assert.equal(o.asked.length, 1);
});
