import assert from "node:assert/strict";
import test from "node:test";
import { Tmdb, decide, providerFacts } from "../src/identify.js";
import { compareKey } from "../src/names.js";

const entry = (name, year, extra = {}) => ({ kind: "movie", name, year, key: compareKey(name), poster: null, ...extra });

test("without TMDB, a contradiction holds a title back", () => {
  assert.deepEqual(decide(entry("Heat", 1995), { tmdbId: 949, year: 1995 }), { state: "ok", tmdbId: 949, name: "Heat", year: 1995, basis: "provider" });
  assert.equal(decide(entry("Heat", 1995), { tmdbId: 1, year: 1972 }).state, "held");
  assert.deepEqual(decide(entry("Heat", 1995), { tmdbId: null, year: null }), { state: "ok", tmdbId: null, name: "Heat", year: 1995, basis: "name" });
  assert.equal(decide(entry("Heat", null), { tmdbId: null, year: null }).state, "held");
  assert.equal(decide(entry("", 1995), { tmdbId: 5, year: 1995 }).state, "held");
});

test("provider details in several shapes", () => {
  const f = providerFacts({ tmdb_id: "0", releasedate: "2014-11-05" }, { tmdb_id: "157336" });
  assert.equal(f.tmdbId, 157336);
  assert.equal(f.year, 2014);
  assert.equal(providerFacts({ tmdb_id: "abc" }).tmdbId, null);
});

function tmdb(rows, search = []) {
  const calls = [];
  return Object.assign(new Tmdb({ key: "k", url: "http://tmdb.test/3", fetchImpl: async (url) => {
    calls.push(url.pathname);
    const id = /\/(?:movie|tv)\/(\d+)$/.exec(url.pathname)?.[1];
    const body = id ? rows[id] : { results: search };
    return { status: body ? 200 : 404, json: async () => body };
  } }), { calls });
}
const heat = { id: 949, title: "Heat", original_title: "Heat", release_date: "1995-12-15", poster_path: "/heat.jpg" };

test("TMDB confirms, corrects or refuses the provider's ID", async () => {
  assert.deepEqual(await tmdb({ 949: heat }).verify(entry("Heat", 1995), { tmdbId: 949 }), { state: "ok", tmdbId: 949, name: "Heat", year: 1995, basis: "tmdb" });
  // wrong ID, but name and year lead to exactly one title
  assert.equal((await tmdb({ 7: { id: 7, title: "Other", release_date: "1980-01-01" } }, [heat]).verify(entry("Heat", 1995), { tmdbId: 7 })).tmdbId, 949);
  // wrong ID and two possible titles: held, not guessed
  assert.equal((await tmdb({ 7: { id: 7, title: "Other" } }, [heat, { ...heat, id: 950 }]).verify(entry("Heat", 1995), { tmdbId: 7 })).state, "held");
  // translated title, confirmed through the poster
  assert.equal((await tmdb({ 949: heat }).verify(entry("Cidade Sob Pressão", 1995, { poster: "heat.jpg" }), { tmdbId: 949 })).tmdbId, 949);
  // same name, other year: not the same film
  assert.equal((await tmdb({ 949: heat }).verify(entry("Heat", 1972), { tmdbId: 949 })).state, "held");
});
