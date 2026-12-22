import test from "node:test";
import assert from "node:assert/strict";
import { isVodUrl, parseM3u, parseM3uStream } from "../src/m3u.js";
import { countriesCompatible, countryGroup, countryOf } from "../src/identity.js";
import { createDlhdMatcher } from "../src/dlhd-matcher.js";
import { buildDlhdReference } from "../src/dlhd.js";
import { mappingAllowedForCountries } from "../src/catalog.js";
import { builtInLineupChannels } from "../src/provider-order.js";
import { config } from "../src/config.js";
import { eventTypeFor } from "../src/finalize.js";
import { parseGroupTimezones, parseProviderEventRow, resolveProviderEvents } from "../src/provider-events.js";

const NOW = Date.UTC(2026, 11, 22, 20, 0);
const GROUPS = new RegExp(config.providerEvents.groups, "i");
const opts = { now: NOW, timezone: "UTC", groupRe: GROUPS, groupTimezones: parseGroupTimezones(config.providerEvents.groupTimezones) };
const lineup = createDlhdMatcher(buildDlhdReference({ channels: builtInLineupChannels(), schedule: { events: [] }, mode: "test" }));
const names = (row) => lineup.match(row).map((ref) => ref.name).sort();
const parse = (name, group) => parseProviderEventRow({ name, tvgName: name, group }, opts);
const iso = (ms) => new Date(ms).toISOString();

test("a comma inside an attribute does not cut the channel name", () => {
  const line = (attrs, name) => parseM3u(`#EXTM3U\n#EXTINF:-1 ${attrs},${name}\nhttp://h/u/p/1\n`)[0];
  const row = line('tvg-id="" tvg-name="IT| Darts, Sessione 1" tvg-logo="http://l/a,b.png" group-title="EU | ITALY"', "IT| Darts, Sessione 1");
  assert.equal(row.name, "IT| Darts, Sessione 1");
  assert.equal(row.tvgName, "IT| Darts, Sessione 1");
  assert.equal(line('tvg-name="A "B", C" group-title="G"', "Real name").name, "Real name");
  assert.equal(parseM3u("#EXTINF:-1,Plain, name\nhttp://h/1\n")[0].name, "Plain, name");
  assert.equal(parseM3u("#EXTINF:-1 tvg-chno=5 group-title='X, Y',Quoted\nhttp://h/1\n")[0].name, "Quoted");
});

test("films and episodes are skipped, live channels are not", async () => {
  assert.equal(isVodUrl("http://h:80/movie/u/p/1.mkv"), true);
  assert.equal(isVodUrl("http://h/series/u/p/1.mp4"), true);
  assert.equal(isVodUrl("http://h/u/p/1"), false);
  assert.equal(isVodUrl("http://h/live/u/p/1.ts"), false);
  assert.equal(isVodUrl("http://h/hls/movie/index.m3u8"), false);
  const body = "#EXTM3U\n#EXTINF:-1,Sick\nhttp://h/movie/u/p/1.mkv\n#EXTINF:-1,PT| SIC K HD\nhttp://h/u/p/2\n#EXTINF:-1,Show\nhttp://h/series/u/p/3.mkv\n";
  const rows = [];
  const stats = await parseM3uStream((async function* () { yield Buffer.from(body); })(), { skipVod: true, onRow: (row) => rows.push(row.name) });
  assert.deepEqual(rows, ["PT| SIC K HD"]);
  assert.deepEqual([stats.rows, stats.vod], [1, 2]);
  assert.equal(parseM3u(body).length, 3, "skipping is opt-in");
});

test("AR| is Arabic, ARG| is Argentina, and AM | is the Americas rather than Armenia", () => {
  assert.equal(countryOf({ name: "AR| BEIN SPORTS 1 HD", group: "AR | BEIN" }), "XA");
  assert.equal(countryOf({ name: "AR-SP| SSC 1", group: "AR | ARAB SPORT" }), "XA");
  assert.equal(countryOf({ name: "24/7-AR| X", group: "24/7 | ARABE" }), "XA");
  assert.equal(countryOf({ name: "AR| DUBAI SPORTS", tvgId: "dubaisports.ae", group: "AR | SPORT" }), "XA", "Arabic channels stay together");
  assert.equal(countryOf({ name: "EGY| ON E HD", group: "AR | EGYPT" }), "EG");
  assert.equal(countryOf({ name: "ARG| TYC SPORTS", group: "AM | ARGENTINA" }), "AR");
  assert.equal(countryOf({ name: "AR| TYC SPORTS", group: "Argentina" }), "AR");
  assert.equal(countryOf({ name: "TNT Sports AR", group: "" }), "AR");
  assert.equal(countryOf({ name: "HT| TELE 1", group: "AM | HAITI" }), "HT");
  assert.equal(countryOf({ name: "CAR| CNN", tvgId: "cnn.us", group: "AM | CARIBBEAN" }), "XC");
  assert.equal(countryOf({ name: "SV| CANAL 4", group: "AM | EL SALVADOR" }), "XL");
  assert.equal(countryOf({ name: "SV| SVT 1", group: "EU | SWEDEN" }), "SE");
  assert.equal(countryOf({ name: "ARM| H1", group: "EU | ARMENIA" }), "AM");
  assert.equal(countryOf({ name: "SH| FRANCE 2", group: "EU | SWITZERLAND" }), "CH");
  // Region groups survive the round trip through a published group title.
  for (const code of ["XA", "XC", "XL", "XY"]) assert.equal(countryOf({ name: "X", group: countryGroup(code) }), code);
});

test("a regional row matches its member countries but no others", () => {
  assert.equal(countriesCompatible("XA", "QA"), true);
  assert.equal(countriesCompatible("RS", "XY"), true);
  assert.equal(countriesCompatible("XA", "GB"), false);
  assert.equal(countriesCompatible("", "GB"), true);
  assert.deepEqual(names({ name: "AR| CARTOON NETWORK HD", group: "AR | KIDS" }), []);
  const row = { name: "AR| ABU DHABI SPORTS 1", group: "AR | SPORT" };
  assert.equal(mappingAllowedForCountries(row, { kind: "channel", name: "Abu Dhabi Sports 1 UAE" }, ["AE"]), true);
  assert.equal(mappingAllowedForCountries(row, { kind: "channel", name: "Abu Dhabi Sports 1 UAE" }, ["GB"]), false);
});

test("the name outranks a wrong tvg-id, and an unrelated tvg-id is ignored", () => {
  assert.deepEqual(names({ name: "UK| DISCOVERY CHANNEL HD ( US )", tvgId: "discoveryscience.uk", group: "EU | UK" }), [], "the US feed");
  assert.deepEqual(names({ name: "UK| DISCOVERY CHANNEL HD", tvgId: "discoveryscience.uk", group: "EU | UK" }), ["Discovery UK"]);
  assert.deepEqual(names({ name: "PT| AXN MOVIES HD", tvgId: "axn.pt", group: "EU | PORTUGAL" }), ["AXN Movies PT"]);
  const us = createDlhdMatcher(buildDlhdReference({ channels: [{ id: "1", name: "AMC USA" }], schedule: { events: [] }, mode: "t" }));
  assert.equal(us.match({ name: "US| AHC FHD", tvgId: "amc.us", group: "AM | USA" }).length, 0);
  const mtv = createDlhdMatcher(buildDlhdReference({ channels: [{ id: "1", name: "MTV USA" }], schedule: { events: [] }, mode: "t" }));
  assert.equal(mtv.match({ name: "US| MTV U HD", tvgId: "mtv.us", group: "AM | USA" }).length, 0);
  assert.equal(us.match({ name: "US| AMC EXTRA", tvgId: "amc.us", group: "AM | USA" }).length, 1);
});

test("empty slots and section dividers are not channels", () => {
  assert.deepEqual(names({ name: "UK| BBC EVENT 01 [EVENT ONLY]", group: "EU | UK" }), []);
  assert.deepEqual(names({ name: "✦●✦ UK SKY NEWS ✦●✦", tvgId: "skynews.uk", group: "EU | UK" }), []);
  assert.deepEqual(names({ name: "##### BBC One #####", group: "EU | UK" }), []);
  assert.deepEqual(names({ name: "UK| BBC SCOTLAND HD", group: "EU | UK" }), ["BBC Scotland UK"]);
  assert.deepEqual(names({ name: "UK| SKY SPORTS + HD", group: "EU | UK" }), ["Sky Sports+ UK"]);
});

test("provider spellings of UK and PT channels are recognised", () => {
  for (const [name, expected] of [
    ["UK| DAVE HD", ["U&Dave UK"]], ["UK| NAT GEO WILD FHD", ["National Geographic Wild UK"]],
    ["UK| SKY SPORTS PREMIER LEAGUE 50 FPS", ["Sky Sports Premier League UK"]], ["UK| CNN HD", ["CNN International UK"]],
    ["UK| BBC 4 / CBEEBIES HD", ["BBC Four UK", "CBeebies UK"]], ["UK| SKY CINEMA HITS HEVC", ["Sky Hits UK"]],
    ["UK| ITV+ 1 HD", []], ["PT| BTV 1 HD", ["Benfica TV PT"]], ["PT| TVI V+ HD", ["V+ TVI PT"]], ["PT| STAR HD", ["STAR Channel PT"]],
  ]) assert.deepEqual(names({ name, tvgName: name, group: "" }), expected, name);
  assert.deepEqual(names({ name: "BG| BTV HD", group: "EU | BULGARIA" }), []);
});

test("event clocks use the zone of their section or the one named in the title", () => {
  assert.equal(iso(parse("CA| SN 08 [NHL: Montreal vs Columbus @ Dec 22 7:00 PM]", "AM | CANADA LIVE EVENT-PPV").start), "2026-12-23T00:00:00.000Z");
  assert.equal(iso(parse("FR| DAZN 10 [Varese - UCAM Murcia | BCL (2026-12-22 18:30:00)]", "EU | FRANCE DAZN S2 SPORTS").start), "2026-12-22T17:30:00.000Z");
  assert.equal(iso(parse("IT| DAZN 1 [Varese - UCAM Murcia | BCL (2026-12-22 17:30:00)]", "EU | ITALY DAZN EVENTO").start), "2026-12-22T17:30:00.000Z");
  assert.equal(iso(parse("UK| X 1 [A vs B (2026-07-01 20:00:00)]", "EU | UK LIVE EVENTS-PPV").start), "2026-07-01T19:00:00.000Z", "British Summer Time");
  const espn = parse("US| ESPN+ 003 [The Golics Dec 22 10:00AM ET (2026-12-22 10:00:00)]", "ESPN PPV");
  assert.deepEqual([espn.title, iso(espn.start)], ["The Golics", "2026-12-22T15:00:00.000Z"]);
  assert.equal(iso(parse("X| 1 [A vs B 8:00PM ET (2026-12-23 01:00:00)]", "X PPV").start), "2026-12-23T01:00:00.000Z", "a different clock is not relabelled");
});

test("bad time zone rules are skipped, not fatal", () => {
  assert.deepEqual(parseGroupTimezones("a=Nowhere/Land;(=UTC;nozone;ok=Europe/Paris").map((x) => x.zone), ["Europe/Paris"]);
  assert.deepEqual(parseGroupTimezones(""), []);
});

test("event titles: nested brackets, day-first dates, start: markers and language tags", () => {
  assert.equal(parse("PPV| F1 01 [Formula 1: Practice 3 [Main Broadcast] (UHD) (2026-12-05 05:05:00)]", "X PPV").title, "Formula 1: Practice 3 [Main Broadcast] (UHD)");
  const old = parse("UK| SL 04 [Wolves v Tigers | Round 5 // UK Sat 21 Mar 3:55pm]", "EU | UK LIVE EVENTS-PPV");
  assert.deepEqual([iso(old.start), old.competition], ["2026-03-21T15:55:00.000Z", "Round 5"]);
  const darts = parse("UK| DART 01 [World Darts | Day 12 – start:2026-12-22 12:30:00 stop:2026-12-22 17:00:00]", "EU | UK DART PPV");
  assert.deepEqual([iso(darts.start), darts.competition], ["2026-12-22T12:30:00.000Z", "Day 12"]);
  assert.equal(parse("BE| DAZN 1 [A - B | LaLiga (nl) (2026-12-22 20:00:00)]", "EU | BELGIUM DAZN").competition, "LaLiga");
});

test("'A - B' joins 'A vs. B' only when another listing confirms the fixture", () => {
  const item = (title, start = NOW, competition = "") => ({ source: { id: "s" }, row: { name: title, url: `${title}${start}` }, parsed: { title, competition, qualifier: "", start, timeSource: "title-timestamp", group: "X PPV" } });
  const run = (items, extra = {}) => resolveProviderEvents({ items, now: NOW, ...extra });
  const merged = run([item("Antwerp Giants - AEK", NOW, "BCL"), item("Antwerp Giants vs. AEK", NOW, "Basketball Champions League")]);
  assert.equal(merged.refs.length, 1);
  assert.equal(merged.rows.length, 2);
  assert.equal(run([item("Night 12 - Evening Session"), item("Antwerp Giants vs. AEK")]).refs.length, 2);
  assert.equal(run([item("Antwerp Giants - AEK"), item("Antwerp Giants vs. AEK", NOW - 24 * 3600e3)], { tailMinutes: 9999 }).refs.length, 2, "another day");
  const attached = run([item("Antwerp Giants - AEK")], { dlhdEvents: [{ id: "d", kind: "event", name: "Antwerp Giants vs AEK", start: NOW }] });
  assert.equal(attached.status.attachedToDlhd, 1);
});

test("the provider's section decides the sport when the title does not", () => {
  const type = (category, name) => eventTypeFor({ category, name });
  assert.equal(type("UEFA PPV", "AGF vs Twente"), "Football");
  assert.equal(type("UK RuGBI EVENTS", "Bath vs Bristol"), "Rugby");
  assert.equal(type("UK SCOTTISH PPV", "Buckie Thistle vs Dundee United"), "Football");
  assert.equal(type("USA PPV-LIVE EVENTS", "NCAA Football: Puerto Rico Bowl: Delaware vs. Miami (OH)"), "American Football");
  assert.equal(type("FRANCE DAZN S2 SPORTS", "Betclic ÉLITE: Pau-Lacq-Orthez vs. Boulazac"), "Basketball");
  assert.equal(type("UEFA PPV", "Tennis: A vs B"), "Tennis", "the title still wins");
  assert.equal(type(type("UFC PPV", "Smith vs Jones"), "Smith vs Jones"), "Combat Sports", "stable on a second pass");
  assert.equal(type("PPV-SPORT EVENTS", "A vs B"), "Other");
});

test("undated fixtures that contradict each other are held back", () => {
  const slot = (title, { group = "VIP | UEFA PPV", id = "s", start = NOW, timeSource = "title-clock" } = {}) =>
    ({ source: { id }, row: { name: title, url: `${title}${start}`, group }, parsed: { title, competition: "", qualifier: "", start, timeSource, group } });
  const run = (items, extra = {}) => resolveProviderEvents({ items, now: NOW, ...extra });
  const shown = (r) => r.refs.map((x) => x.name).sort();
  const clash = run([slot("Gent vs Brann"), slot("Thun vs Gent"), slot("Ajax vs Getafe")]);
  assert.deepEqual(shown(clash), ["Ajax vs Getafe"]);
  assert.equal(clash.status.contradictory, 2);
  // A date, or the event calendar, settles which one is real.
  assert.deepEqual(shown(run([slot("Gent vs Brann", { timeSource: "title-date" }), slot("Ajax vs Getafe")])), ["Ajax vs Getafe", "Gent vs Brann"]);
  assert.deepEqual(shown(run([slot("Gent vs Brann"), slot("Thun vs Gent")], { calendarEvents: [{ title: "Gent vs Brann", start: NOW, end: NOW + 7200e3, category: "Football" }] })), ["Gent vs Brann"]);
  // Not contradictions: other sections (spelling differs), different times, unknown opponents, the same game twice.
  assert.equal(run([slot("Brighton vs Man Utd"), slot("Brighton vs Manchester United", { group: "UK EVENTS" })]).status.contradictory, 0);
  assert.equal(run([slot("Gent vs Brann", { start: NOW - 5 * 3600e3 }), slot("Thun vs Gent")], { tailMinutes: 9999 }).status.contradictory, 0);
  assert.equal(run([slot("TBC vs Ajax"), slot("TBC vs Getafe")]).status.contradictory, 0);
  assert.equal(run([slot("Inter vs Lazio"), slot("Lazio vs Inter")]).status.contradictory, 0);
});
