import test from "node:test";
import assert from "node:assert/strict";
import { loadEventCalendar, parseManualEvents, parseTheSportsDbEvents } from "../src/event-calendar.js";
import { parseProviderEventRow, resolveProviderEvents, matchCalendarEvent, eventSignature } from "../src/provider-events.js";
import { config } from "../src/config.js";

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0); // 2026-12-19 12:00 UTC
const GROUPS = new RegExp(config.providerEvents.groups, "i");
const opts = { now: NOW, timezone: "UTC", groupRe: GROUPS };
const row = (name, group = "VIP | PPV-SPORT EVENTS") => ({ name, tvgName: name, group, url: `http://p/${encodeURIComponent(name)}` });
const source = (id) => ({ id, name: id, provider: id, maxStreams: 1 });
const item = (name, src = "a") => ({ source: source(src), row: row(name), parsed: parseProviderEventRow(row(name), opts) });

const calendarEvent = (title, startIso, extra = {}) => ({
  id: `cal-${title}`, title, start: Date.parse(startIso), end: null, category: "Boxing", platform: "Netflix", source: "manual", ...extra,
});

test("manual events are parsed and invalid rows dropped", () => {
  const events = parseManualEvents([
    { title: "Joshua vs Armando", start: "2026-12-20T20:00:00Z", category: "Boxing", platform: "Netflix", durationMinutes: 240 },
    { title: "", start: "2026-12-20T20:00:00Z" },
    { title: "No date" },
  ]);
  assert.equal(events.length, 1);
  assert.equal(events[0].platform, "Netflix");
  assert.equal(events[0].end - events[0].start, 240 * 60_000);
});

test("TheSportsDB rows use the UTC timestamp and league as category", () => {
  const events = parseTheSportsDbEvents({ events: [
    { strEvent: "UFC 330: A vs B", strTimestamp: "2026-12-20T03:00:00", strLeague: "UFC", strSport: "Fighting" },
    { strEvent: "Fallback", dateEvent: "2026-12-21", strTime: "19:30:00", strSport: "Motorsport" },
  ] });
  assert.equal(events[0].start, Date.UTC(2026, 11, 20, 3, 0, 0));
  assert.equal(events[0].category, "UFC");
  assert.equal(events[1].start, Date.UTC(2026, 11, 21, 19, 30, 0));
  assert.deepEqual(parseTheSportsDbEvents(null), []);
});

test("an untimed slot takes the real start time and clean title from the calendar", () => {
  const cal = calendarEvent("Anthony Joshua vs Armando Duran", "2026-12-19T20:00:00Z");
  const result = resolveProviderEvents({
    items: [item("PPV| LIVE EVENT 02 [Joshua v Duran]")],
    calendarEvents: [cal],
    now: NOW,
    leadMinutes: 60 * 12,
  });
  assert.equal(result.status.calendarMatched, 1);
  assert.equal(result.refs.length, 1);
  assert.equal(result.refs[0].start, cal.start);
  assert.equal(result.refs[0].name, "Anthony Joshua vs Armando Duran");
  assert.equal(result.refs[0].timeSource, "calendar");
  assert.equal(result.refs[0].timeEstimated, false);
  assert.equal(result.refs[0].platform, "Netflix");
});

test("a stale slot title does not pick up an event days away", () => {
  const cal = calendarEvent("Anthony Joshua vs Armando Duran", "2026-12-24T20:00:00Z");
  const sig = eventSignature("Joshua v Duran");
  const matched = matchCalendarEvent({ signature: sig, start: null }, [{ event: cal, signature: eventSignature(cal.title) }], NOW);
  assert.equal(matched, null);
});

test("both sides must match, and a different fight is not matched", () => {
  const cal = calendarEvent("Anthony Joshua vs Armando Duran", "2026-12-19T20:00:00Z");
  const sigs = [{ event: cal, signature: eventSignature(cal.title) }];
  assert.equal(matchCalendarEvent({ signature: eventSignature("Joshua v Fury"), start: null }, sigs, NOW), null);
  assert.equal(matchCalendarEvent({ signature: eventSignature("Duran vs Joshua"), start: null }, sigs, NOW), cal);
});

test("a slot that already carries a full date keeps its own time", () => {
  const cal = calendarEvent("Anthony Joshua vs Armando Duran", "2026-12-19T20:00:00Z");
  const result = resolveProviderEvents({
    items: [item("PPV| LIVE EVENT 02 [Joshua v Duran (2026-12-19 21:30:00)]")],
    calendarEvents: [cal],
    now: NOW,
    leadMinutes: 60 * 12,
  });
  assert.equal(result.status.calendarMatched, 0);
  assert.equal(result.refs[0].start, Date.UTC(2026, 11, 19, 21, 30, 0));
});

const baseSettings = () => ({ ...config.eventCalendar, enabled: true, sources: ["thesportsdb"], manualFile: "/nonexistent/manual.json", days: 2, sports: ["Fighting", "Motorsport"], cacheMinutes: 60, theSportsDbKey: "k", timeoutMs: 1000, requestDelayMs: 0 });
const okBody = (title) => ({ ok: true, status: 200, json: async () => ({ events: [{ strEvent: title, strTimestamp: "2026-12-19T22:00:00", strSport: "Fighting" }] }) });

test("a rate limit stops the run, keeps what succeeded, and the next refresh fills in only what is missing", async () => {
  let cache = null;
  const calls = [];
  const flaky = async (url) => {
    calls.push(url);
    if (calls.length === 3) return { ok: false, status: 429, json: async () => ({}) };
    return okBody(`Fight ${calls.length} A vs B`);
  };
  const io = { readCacheImpl: async () => cache, writeCacheImpl: async (c) => { cache = c; }, sleepImpl: async () => {} };

  const first = await loadEventCalendar({ now: NOW, settings: baseSettings(), fetchImpl: flaky, ...io });
  assert.equal(calls.length, 3, "stops after the 429 instead of hammering the API");
  assert.equal(first.events.length, 2);
  assert.match(first.status.errors[0], /429/);

  const second = [];
  const ok = async (url) => { second.push(url); return okBody(`Later ${second.length} C vs D`); };
  const next = await loadEventCalendar({ now: NOW + 60_000, settings: baseSettings(), fetchImpl: ok, ...io });
  assert.equal(second.length, 2, "only the two missing (day, sport) requests are repeated");
  assert.equal(next.events.length, 4);
  assert.deepEqual(next.status.errors, []);

  const third = [];
  await loadEventCalendar({ now: NOW + 120_000, settings: baseSettings(), fetchImpl: async (u) => { third.push(u); return okBody("x"); }, ...io });
  assert.equal(third.length, 0, "everything fresh: no requests");
});

test("requests are paced and a total failure keeps serving cached events", async () => {
  const sleeps = [];
  const settings = { ...baseSettings(), requestDelayMs: 1500 };
  await loadEventCalendar({ now: NOW, settings, fetchImpl: async () => okBody("A v B"), readCacheImpl: async () => null, writeCacheImpl: async () => {}, sleepImpl: async (ms) => sleeps.push(ms) });
  assert.deepEqual(sleeps, [1500, 1500, 1500]);

  const day = new Date(NOW).toISOString().slice(0, 10);
  const stale = { sources: { thesportsdb: { requests: { [`${day}|Fighting`]: { fetchedAt: new Date(NOW - 2 * 3600_000).toISOString(), events: [{ id: "cal-x", title: "Cached Fight A vs B", start: NOW + 3600_000, end: null, category: "", platform: "", source: "thesportsdb" }] } } } } };
  const out = await loadEventCalendar({ now: NOW, settings: { ...baseSettings(), cacheMinutes: 600 }, fetchImpl: async () => { throw new Error("fetch failed"); }, readCacheImpl: async () => stale, writeCacheImpl: async () => {}, sleepImpl: async () => {} });
  assert.equal(out.events.length, 1);
  assert.match(out.status.errors[0], /thesportsdb/);

  const disabled = await loadEventCalendar({ now: NOW, settings: { ...baseSettings(), enabled: false } });
  assert.deepEqual(disabled.events, []);
});
