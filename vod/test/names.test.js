import assert from "node:assert/strict";
import test from "node:test";
import { episodeName, parseName, similarity } from "../src/names.js";
import { filePath, safeName, titleFolder } from "../src/paths.js";

test("titles are read without inventing anything", () => {
  const read = (raw, known) => { const p = parseName(raw, known && new Set(known)); return [p.lang, p.name, p.year, p.uhd]; };
  assert.deepEqual(read("EN - The Matrix (1999)"), ["EN", "The Matrix", 1999, false]);
  assert.deepEqual(read("4K-EN - The Matrix (1999) [MULTI-SUB]"), ["EN", "The Matrix", 1999, true]);
  assert.deepEqual(read("|PT| O Pátio das Cantigas - 2015"), ["PT", "O Pátio das Cantigas", 2015, false]);
  assert.deepEqual(read("DE| Der Schuh des Manitu FHD"), ["DE", "Der Schuh des Manitu", null, false]);
  assert.deepEqual(read("EN - Blade Runner 2049"), ["EN", "Blade Runner 2049", null, false]);
  assert.deepEqual(read("EN - 1917 (2019)"), ["EN", "1917", 2019, false]);
  assert.deepEqual(read("EN - The Office (US)"), ["EN", "The Office (US)", null, false]);
  assert.deepEqual(read("AR - باب الحارة (2006)"), ["AR", "باب الحارة", 2006, false]);
  assert.deepEqual(read("No prefix here (2001)"), ["OTHER", "No prefix here", 2001, false]);
  assert.deepEqual(read("X-MEN | First Class (2011)", ["EN"]), ["OTHER", "X-MEN | First Class", 2011, false]);
  assert.equal(parseName("EN - 4K").key, "");
});

test("episode names lose the series and number, and are left out when they say nothing", () => {
  assert.equal(episodeName("EN - Dark (2017) - S01E02 - Lies", "Dark"), "Lies");
  assert.equal(episodeName("EN - Dark - S01E02", "Dark"), null);
  assert.equal(episodeName("Episode 4", "Dark"), null);
  assert.equal(episodeName("Dark", "Dark"), null);
});

test("paths follow the TRaSH layout and cannot leave the library", () => {
  const film = { kind: "movie", lang: "EN", folder: titleFolder({ name: "Alien: Romulus", year: 2024, tmdbId: 945961 }) };
  assert.equal(filePath(film, {}), "Films/EN/Alien - Romulus (2024) [tmdbid-945961]/Alien - Romulus (2024) [tmdbid-945961].strm");
  const show = { kind: "series", lang: "PT", folder: titleFolder({ name: "Glória", year: 2021, tmdbId: 5 }) };
  assert.equal(filePath(show, { season: 1, episode: 101, name: "A/B: C?" }), "TV/PT/Glória (2021) [tmdbid-5]/Season 01/Glória (2021) - S01E101 - A-B - C.strm");
  for (const bad of ["../../etc", "..", "/", "a/../..", "CON", ""]) {
    const name = safeName(bad);
    assert.ok(!name.includes("/") && name !== ".." && name !== "." && name !== "CON" && name, bad);
  }
  assert.ok(Buffer.byteLength(safeName("ж".repeat(500))) <= 200);
});

test("similarity compares whole words", () => {
  assert.equal(similarity("Spider-Man: No Way Home", "Spider Man No Way Home"), 1);
  assert.equal(similarity("Heat", "Alien"), 0);
});
