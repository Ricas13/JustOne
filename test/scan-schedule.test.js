import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createScanSchedule, dueScan, nextSlot, parseTimes } from "../src/scan-schedule.js";

const TIMES = ["05:00", "13:00", "21:00"], timeZone = "Europe/Lisbon";
const at = (x) => Date.parse(x);

test("scan times are checked and sorted", () => {
  assert.deepEqual(parseTimes("21:00, 5:00;13:00 05:00"), TIMES);
  assert.deepEqual(parseTimes(""), []);
  for (const bad of ["24:00", "5", "05:60", "x"]) assert.throws(() => parseTimes(bad));
});

test("the next scan follows summer time", () => {
  assert.equal(nextSlot(TIMES, timeZone, at("2026-12-28T06:00:00Z")), at("2026-12-28T13:00:00Z"));
  assert.equal(nextSlot(TIMES, timeZone, at("2026-07-01T22:00:00Z")), at("2026-07-02T04:00:00Z"));
  assert.equal(nextSlot(TIMES, timeZone, at("2026-03-28T22:00:00Z")), at("2026-03-29T04:00:00Z"));
  assert.equal(nextSlot([], timeZone, 0), null);
});

test("only the first scan of the day downloads the lists", () => {
  const due = (now, last, lastFull = last) => dueScan({ times: TIMES, timeZone, now: at(now), last: at(last), lastFull: at(lastFull) });
  assert.equal(due("2026-12-28T12:59:00Z", "2026-12-28T05:20:00Z"), null);
  assert.equal(due("2026-12-28T13:00:00Z", "2026-12-28T05:20:00Z"), "cache");
  assert.equal(due("2026-12-29T05:00:00Z", "2026-12-28T21:20:00Z", "2026-12-28T05:20:00Z"), "network");
  assert.equal(due("2026-12-29T10:00:00Z", "2026-12-28T05:20:00Z"), "network", "missed while it was off");
  assert.equal(dueScan({ times: [], timeZone, now: at("2026-12-29T10:00:00Z"), last: 0, lastFull: 0 }), null);
});

async function setup(t, { snapshot, now }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scan-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const clock = { now: at(now) }, starts = [];
  const boot = () => {
    let status = { running: false, id: null, finishedAt: null };
    const manager = {
      status: () => status,
      start: (reason, { sourceMode }) => { starts.push(`${reason} ${sourceMode}`); status = { running: true, id: `${starts.length}`, sourceMode, finishedAt: null }; },
      finish: () => { status = { ...status, running: false, finishedAt: new Date(clock.now).toISOString() }; },
    };
    return { manager, ...createScanSchedule({ manager, getState: async () => ({ settings: {} }), getSnapshot: async () => snapshot, file: path.join(dir, "scan-times.json"), timeZone, now: () => clock.now, log: () => {} }) };
  };
  return { clock, starts, boot };
}

test("a restart does not scan, a scheduled time does, once", async (t) => {
  const { clock, starts, boot } = await setup(t, { now: "2026-12-28T10:00:00Z", snapshot: { generatedAt: "2026-12-28T09:00:00Z", channels: [{}], sourceStatus: [{ cachedAt: "2026-12-28T06:00:00Z" }] } });
  let app = boot();
  await app.tick();
  app = boot();
  await app.tick();
  assert.deepEqual(starts, []);
  clock.now = at("2026-12-28T13:00:10Z");
  await app.tick();
  await app.tick();
  assert.deepEqual(starts, ["scheduled cache"]);
  clock.now = at("2026-12-28T13:20:00Z");
  app.manager.finish();
  await app.tick();
  app = boot();
  await app.tick();
  assert.deepEqual(starts, ["scheduled cache"], "a restart remembers the scan");
});

test("a scan cut off by a restart runs again", async (t) => {
  const { starts, boot } = await setup(t, { now: "2026-12-28T13:01:00Z", snapshot: { generatedAt: "2026-12-28T06:00:00Z", channels: [{}] } });
  await boot().tick();
  await boot().tick();
  assert.deepEqual(starts, ["scheduled cache", "scheduled cache"]);
});

test("a new installation scans at once, and does not repeat a scan that found nothing", async (t) => {
  const { starts, boot } = await setup(t, { now: "2026-12-28T10:00:00Z", snapshot: { generatedAt: null, channels: [] } });
  const app = boot();
  await app.tick();
  app.manager.finish();
  await app.tick();
  assert.deepEqual(starts, ["startup auto"]);
});
