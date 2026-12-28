import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Builder } from "../src/builder.js";
import { openWriter } from "../src/db.js";
import { Library, MARKER } from "../src/library.js";

const DAY = 86_400_000;
const film = (id, name, extra = {}) => ({ stream_id: id, name, container_extension: "mkv", added: String(id), ...extra });

function setup(t, lists, details = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vod-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = openWriter(path.join(dir, "data"));
  const clock = { now: Date.now() };
  const calls = [];
  const api = {
    fetchIndex: async (login, kind) => { const x = lists[login.username][kind]; if (x instanceof Error) throw x; return x || []; },
    fetchAdultCategories: async () => new Set(["99"]),
    fetchMovie: async (login, id) => { calls.push(`${login.username}:${id}`); const x = details[id]; if (x instanceof Error) throw x; return x || { info: {}, data: {} }; },
    fetchSeries: async (login, id) => { calls.push(`${login.username}:s${id}`); return { info: details[`s${id}`]?.info || {}, episodes: (lists[login.username].episodes || details[`s${id}`]?.episodes || {})[id] || details[`s${id}`]?.list || [] }; },
  };
  const library = new Library({ db, dir: path.join(dir, "lib"), publicUrl: "http://vod:8100", key: "secret", maxNewPerDay: 1000, removeAfterDays: 7, now: () => clock.now });
  const builder = new Builder({ db, library, api, now: () => clock.now, log() {}, options: { userAgent: "x", detailDelayMs: 0, syncHours: 24 },
    loadProviders: async () => Object.keys(lists).map((id) => ({ id, name: id, enabled: lists[id].enabled !== false, login: { username: id } })) });
  const files = () => fs.readdirSync(path.join(dir, "lib"), { recursive: true }).filter((x) => x.endsWith(".strm")).sort();
  const all = async () => { await builder.refreshSources(); await builder.sync(); while (await builder.step()); return builder.publish(); };
  return { db, dir, clock, builder, library, files, all, calls, lib: path.join(dir, "lib") };
}
const many = (n, from = 1) => Array.from({ length: n }, (_, i) => film(from + i, `EN - Film ${from + i} (2001)`));

test("films and series become files; equal lists are read once", async (t) => {
  const rows = [...many(40), film(500, "EN - Heat (1995)"), film(501, "4K-EN - Heat (1995)"), film(502, "PT - Heat (1995)"), film(503, "EN - Mystery"), film(504, "EN - Private (2020)", { category_id: "99" })];
  const series = [{ series_id: 9, name: "EN - Dark (2017)", last_modified: "1" }];
  const list = { movie: rows, series };
  const s = setup(t, { a: list, b: { ...list, movie: rows.slice(1) } }, {
    500: { info: { tmdb_id: "949", releasedate: "1995-12-15" }, data: {} }, 501: { info: { tmdb_id: 949 }, data: {} },
    s9: { info: { tmdb: "70523" }, list: [{ id: "77", season: 1, episode: 1, title: "EN - Dark - S01E01 - Secrets", ext: "mp4" }, { id: "78", season: 1, episode: 2, title: "", ext: "mkv" }] },
  });
  const out = await s.all();
  assert.equal(out.refused, 0);
  const files = s.files();
  assert.ok(files.includes("Films/EN/Heat (1995) [tmdbid-949]/Heat (1995) [tmdbid-949].strm"));
  assert.ok(files.includes("Films/PT/Heat (1995)/Heat (1995).strm"));
  assert.ok(files.includes("TV/EN/Dark (2017) [tmdbid-70523]/Season 01/Dark (2017) - S01E01 - Secrets.strm"));
  assert.ok(files.includes("TV/EN/Dark (2017) [tmdbid-70523]/Season 01/Dark (2017) - S01E02.strm"));
  assert.equal(files.length, 44);
  assert.match(fs.readFileSync(path.join(s.lib, files[0]), "utf8"), /^http:\/\/vod:8100\/v\/[0-9a-f]{24}\/[0-9a-f]{32}\.mkv\n$/);
  const status = s.builder.status();
  assert.equal(new Set(status.sources.map((x) => x.catalogue_id)).size, 1);
  assert.deepEqual(status.sources.map((x) => x.episodes_ok), [1, 1]);
  assert.deepEqual(status.held.map((x) => ({ ...x })), [{ reason: "no ID and no year", n: 1 }]);
  assert.equal(status.index.adult, 1);
  // both versions of Heat belong to one file, normal quality first
  const streams = s.db.prepare("SELECT s.remote_id FROM stream s JOIN playable p ON p.id = s.playable_id JOIN title t ON t.id = p.title_id WHERE t.tmdb_id = 949 ORDER BY s.rank").all().map((x) => x.remote_id);
  assert.deepEqual(streams, ["500", "501"]);
  assert.deepEqual(s.db.prepare("SELECT source_id, remote_id FROM absent").all().map((x) => ({ ...x })), [{ source_id: "b", remote_id: "1" }]);
  assert.equal(s.calls.filter((x) => x.endsWith(":500")).length, 1);
  // a second run changes nothing and asks nothing
  const before = s.calls.length;
  assert.deepEqual(await s.all(), { added: 0, removed: 0, postponed: 0, refused: 0, blocked: 0 });
  assert.equal(s.calls.length, before);
});

test("the target limits the library and is spread over languages", async (t) => {
  const s = setup(t, { a: { movie: [...many(80), ...Array.from({ length: 20 }, (_, i) => film(900 + i, `PT - Filme ${i} (2001)`))] } });
  s.builder.saveSettings({ targetMovies: 10 });
  await s.all();
  assert.equal(s.files().length, 10);
  assert.equal(s.files().filter((x) => x.startsWith("Films/PT/")).length, 2);
  s.builder.saveSettings({ targetMovies: 12, languages: "pt" });
  while (await s.builder.step());
  await s.builder.publish();
  assert.equal(s.files().filter((x) => x.startsWith("Films/PT/")).length, 4);
});

test("another provider's equal numbers are not mixed up", async (t) => {
  const s = setup(t, { a: { movie: many(30) }, b: { movie: Array.from({ length: 30 }, (_, i) => film(1 + i, `EN - Other ${i} (1990)`)) } });
  await s.all();
  assert.equal(new Set(s.builder.status().sources.map((x) => x.catalogue_id)).size, 2);
  assert.equal(s.files().length, 60);
});

test("a number that now means another film never plays the new film under the old name", async (t) => {
  const lists = { a: { movie: many(30) } };
  const s = setup(t, lists);
  await s.all();
  const old = fs.readFileSync(path.join(s.lib, "Films/EN/Film 5 (2001)/Film 5 (2001).strm"), "utf8");
  lists.a.movie = lists.a.movie.map((x) => (x.stream_id === 5 ? film(5, "EN - Changed (2015)") : x));
  await s.all();
  assert.ok(s.files().includes("Films/EN/Changed (2015)/Changed (2015).strm"));
  assert.ok(!s.files().includes("Films/EN/Film 5 (2001)/Film 5 (2001).strm"));
  // when it returns under another number, the old address is used again
  lists.a.movie.push(film(300, "EN - Film 5 (2001)"));
  await s.all();
  assert.equal(fs.readFileSync(path.join(s.lib, "Films/EN/Film 5 (2001)/Film 5 (2001).strm"), "utf8"), old);
});

test("missing titles go after a week, never on a failed or cut-off answer", async (t) => {
  const lists = { a: { movie: many(100) } };
  const s = setup(t, lists);
  await s.all();
  lists.a.movie = new Error("answer 502");
  await s.all();
  lists.a.movie = many(10);
  await s.all();
  s.clock.now += 8 * DAY;
  await s.builder.publish();
  assert.equal(s.files().length, 100);
  lists.a.movie = many(95);
  await s.all();
  assert.equal(s.files().length, 100);
  s.clock.now += 8 * DAY;
  await s.all();
  assert.equal(s.files().length, 95);
  assert.ok(!fs.existsSync(path.join(s.lib, "Films/EN/Film 99 (2001)")));
});

test("a mass removal waits for approval, and a wrong folder stops everything", async (t) => {
  const lists = { a: { movie: many(200) } };
  const s = setup(t, lists);
  await s.all();
  lists.a.movie = many(120);
  await s.all();
  s.clock.now += 8 * DAY;
  assert.equal((await s.builder.publish()).blocked, 80);
  assert.equal(s.files().length, 200);
  await s.builder.publish({ allowRemoval: true });
  assert.equal(s.files().length, 120);
  fs.rmSync(path.join(s.lib, MARKER));
  await assert.rejects(s.builder.publish(), /marker/);
});

test("files that are not ours are never overwritten", async (t) => {
  const s = setup(t, { a: { movie: many(30) } });
  const mine = path.join(s.lib, "Films/EN/Film 7 (2001)");
  fs.mkdirSync(mine, { recursive: true });
  fs.writeFileSync(path.join(mine, "Film 7 (2001).strm"), "my own file");
  assert.equal((await s.all()).refused, 1);
  assert.equal(fs.readFileSync(path.join(mine, "Film 7 (2001).strm"), "utf8"), "my own file");
});

test("the daily limit per folder postpones the rest", async (t) => {
  const s = setup(t, { a: { movie: many(30) } });
  s.library.maxNewPerDay = 20;
  assert.equal((await s.all()).postponed, 10);
  s.clock.now += DAY + 1;
  await s.builder.publish();
  assert.equal(s.files().length, 30);
});

test("a new address rewrites the files but keeps their IDs", async (t) => {
  const s = setup(t, { a: { movie: many(30) } });
  await s.all();
  const file = path.join(s.lib, s.files()[0]), before = fs.readFileSync(file, "utf8");
  s.library.publicUrl = "http://10.0.0.5:8100";
  await s.builder.publish();
  assert.equal(fs.readFileSync(file, "utf8"), before.replace("vod:8100", "10.0.0.5:8100"));
});

test("a list with other episode numbers is not used for episodes", async (t) => {
  const series = Array.from({ length: 6 }, (_, i) => ({ series_id: i + 1, name: `EN - Show ${i} (2010)` }));
  const eps = (base) => Object.fromEntries(series.map((x) => [x.series_id, [1, 2, 3].map((e) => ({ id: String(base + x.series_id * 10 + e), season: 1, episode: e, title: "", ext: "mkv" }))]));
  const s = setup(t, { a: { movie: many(30), series, episodes: eps(0) }, b: { movie: many(30), series, episodes: eps(5000) }, c: { movie: many(30), series, episodes: eps(0) } });
  await s.all();
  assert.deepEqual(s.builder.status().sources.map((x) => x.episodes_ok), [1, 0, 1]);
  assert.equal(s.files().filter((x) => x.startsWith("TV/")).length, 18);
});

test("new and renumbered episodes are picked up", async (t) => {
  const lists = { a: { series: [{ series_id: 1, name: "EN - Show (2010)", last_modified: "1" }] } };
  const ep = (id, episode) => ({ id: String(id), season: 1, episode, title: "", ext: "mkv" });
  const details = { s1: { list: [ep(1, 1), ep(2, 2)] } };
  const s = setup(t, lists, details);
  await s.all();
  details.s1.list = [ep(2, 1), ep(3, 2), ep(4, 3)];
  lists.a.series = [{ ...lists.a.series[0], last_modified: "2" }];
  await s.all();
  assert.equal(s.files().length, 3);
  const map = s.db.prepare("SELECT p.episode, s.remote_id FROM stream s JOIN playable p ON p.id = s.playable_id ORDER BY p.episode").all().map((x) => [x.episode, x.remote_id]);
  assert.deepEqual(map, [[1, "2"], [2, "3"], [3, "4"]]);
});

test("repeated provider errors pause the work instead of hammering", async (t) => {
  const s = setup(t, { a: { movie: many(30) } }, Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i + 1, new Error("answer 502")])));
  await s.builder.refreshSources();
  await s.builder.sync();
  for (let i = 0; i < 3; i += 1) await s.builder.step();
  assert.ok(s.builder.pauseUntil > s.clock.now);
  assert.equal(s.builder.titles.movie, 0);
});

const verdict = (s, result, pick) => {
  const items = s.db.prepare("SELECT id entryId, title_id titleId, remote_id rid FROM entry WHERE state = 'ok'").all().filter((x) => pick(Number(x.rid)));
  return s.builder.checked({ results: items.map((x) => ({ ...x, result })) });
};

test("a title that stays refused is hidden after a second day, and comes back when it plays", async (t) => {
  const s = setup(t, { a: { movie: many(30) } });
  await s.all();
  const path7 = "Films/EN/Film 7 (2001)/Film 7 (2001).strm", before = fs.readFileSync(path.join(s.lib, path7), "utf8");
  verdict(s, "ok", (n) => n !== 7);
  verdict(s, "refused", (n) => n === 7);
  s.clock.now += 3_600_000;
  verdict(s, "refused", (n) => n === 7);
  await s.builder.publish();
  assert.equal(s.files().length, 30);
  s.clock.now += DAY;
  assert.ok(s.builder.toCheck({ sources: ["a"] }).some((x) => x.streams[0].id === "7"));
  verdict(s, "refused", (n) => n === 7);
  assert.equal((await s.builder.publish()).removed, 1);
  assert.ok(!s.files().includes(path7));
  assert.deepEqual({ ...s.builder.status().health }, { checked: 30, once: 0, hidden: 1, total: 30 });
  verdict(s, "unknown", (n) => n === 7);
  assert.equal((await s.builder.publish()).added, 0);
  verdict(s, "ok", (n) => n === 7);
  await s.builder.publish();
  assert.equal(fs.readFileSync(path.join(s.lib, path7), "utf8"), before);
});

test("a refused copy does not hide a film that another copy can play", async (t) => {
  const s = setup(t, { a: { movie: [...many(30), film(500, "EN - Heat (1995)"), film(501, "4K-EN - Heat (1995)")] } });
  await s.all();
  for (let i = 0; i < 2; i += 1) { verdict(s, "refused", (n) => n === 500); s.clock.now += DAY; }
  assert.equal((await s.builder.publish()).removed, 0);
  verdict(s, "refused", (n) => n === 501); s.clock.now += DAY; verdict(s, "refused", (n) => n === 501);
  assert.equal((await s.builder.publish()).removed, 1);
});

test("nothing is hidden when a large part is refused, unless you say so; switching off brings all back", async (t) => {
  const s = setup(t, { a: { movie: many(200) } });
  await s.all();
  verdict(s, "ok", (n) => n > 80);
  verdict(s, "refused", (n) => n <= 80);
  s.clock.now += DAY;
  verdict(s, "refused", (n) => n <= 80);
  const out = await s.builder.publish();
  assert.deepEqual([out.unplayable, out.removed, out.blocked, s.files().length], [80, 0, 0, 200]);
  await s.builder.publish({ allowHiding: true });
  assert.equal(s.files().length, 120);
  assert.equal((await s.builder.publish()).unplayable, undefined);
  s.builder.saveSettings({ checking: false });
  await s.builder.publish();
  assert.equal(s.files().length, 200);
});

test("chosen languages are checked first, and a number that means another film starts again", async (t) => {
  const lists = { a: { movie: [...many(60), ...Array.from({ length: 10 }, (_, i) => film(900 + i, `PT - Filme ${i} (2001)`))] } };
  const s = setup(t, lists);
  await s.all();
  const first = s.builder.toCheck({ sources: ["a"] });
  assert.equal(first.length, 25);
  assert.equal(first.slice(0, 10).filter((x) => Number(x.streams[0].id) >= 900).length, 10);
  assert.deepEqual(s.builder.toCheck({ sources: [] }), []);
  s.db.exec("DELETE FROM health");
  for (let i = 0; i < 2; i += 1) { verdict(s, "refused", (n) => n === 3); s.clock.now += DAY; }
  const old = s.db.prepare("SELECT id entryId, title_id titleId FROM entry WHERE remote_id = '3'").get();
  lists.a.movie = lists.a.movie.map((x) => (x.stream_id === 3 ? film(3, "EN - Other Film (2010)") : x));
  await s.all();
  s.builder.checked({ results: [{ ...old, result: "refused" }] });
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM health").get().n, 0);
  assert.ok(s.files().includes("Films/EN/Other Film (2010)/Other Film (2010).strm"));
});
