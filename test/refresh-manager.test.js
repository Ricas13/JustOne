import test from "node:test";
import assert from "node:assert/strict";
import { createRefreshManager } from "../src/refresh-manager.js";
import { runScanInThread } from "../src/scan.js";

test("refresh manager starts asynchronously, passes source mode and prevents overlaps", async () => {
  let release;
  let receivedMode = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const manager = createRefreshManager(async ({ onProgress, sourceMode }) => {
    receivedMode = sourceMode;
    onProgress({ phase:"scanning-source", currentSource:"Line 1", rows:123, megabytes:4.2 });
    await gate;
    return {
      sourceMode,
      channels:[
        { referenceKind:"channel" },
        { referenceKind:"event" },
      ],
      dlhdStatus:{ matchedReferences:2, totalReferences:3 },
    };
  });

  const first = manager.start("test", { sourceMode:"cache" });
  assert.equal(first.started, true);
  assert.equal(manager.status().running, true);
  assert.equal(manager.status().sourceMode, "cache");

  const second = manager.start("duplicate", { sourceMode:"network" });
  assert.equal(second.started, false);
  assert.equal(manager.status().currentSource, "Line 1");
  assert.equal(manager.status().progress.rows, 123);

  release();
  await manager.wait();
  const finished = manager.status();
  assert.equal(receivedMode, "cache");
  assert.equal(finished.running, false);
  assert.equal(finished.phase, "complete");
  assert.equal(finished.summary.sourceMode, "cache");
  assert.equal(finished.summary.staticChannels, 1);
  assert.equal(finished.summary.events, 1);
  assert.equal(finished.summary.channels, 2);
});

test("refresh manager records errors without throwing through the HTTP caller", async () => {
  const manager = createRefreshManager(async () => {
    throw new Error("provider failed");
  });
  const started = manager.start("test-error", { sourceMode:"network" });
  assert.equal(started.started, true);
  await manager.wait();
  const finished = manager.status();
  assert.equal(finished.running, false);
  assert.equal(finished.phase, "failed");
  assert.equal(finished.lastError, "provider failed");
});


test("refresh completion listeners fire only after successful refreshes", async () => {
  const events = [];
  const manager = createRefreshManager(async ({ sourceMode }) => ({
    sourceMode,
    channels: [{ referenceKind:"channel" }],
  }));

  const unsubscribe = manager.onComplete((event) => {
    events.push(event);
  });

  manager.start("scheduled-test", { sourceMode:"cache" });
  await manager.wait();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(events.length, 1);
  assert.equal(events[0].reason, "scheduled-test");
  assert.equal(events[0].sourceMode, "cache");
  assert.equal(events[0].status.phase, "complete");

  unsubscribe();
  manager.start("after-unsubscribe", { sourceMode:"cache" });
  await manager.wait();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 1);
});

test("refresh completion listeners do not run after failed refreshes", async () => {
  let fired = false;
  const manager = createRefreshManager(async () => {
    throw new Error("boom");
  });
  manager.onComplete(() => { fired = true; });

  manager.start("failure");
  await manager.wait();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(fired, false);
  assert.equal(manager.status().phase, "failed");
});

test("a scan runs in its own thread, and a thread that dies counts as a failed scan", async () => {
  const thread = (code) => new URL(`data:text/javascript,${encodeURIComponent(`import { parentPort, workerData } from "node:worker_threads"; ${code}`)}`);
  const progress = [];
  // Busy for 400 ms: this thread has to keep answering meanwhile.
  const busy = thread("parentPort.postMessage({ progress: { rows: 5 } }); const end = Date.now() + 400; while (Date.now() < end); parentPort.postMessage({ result: { sourceMode: workerData.sourceMode, channels: [] } });");
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 20);
  const result = await runScanInThread({ id: "x", sourceMode: "cache", onProgress: (x) => progress.push(x) }, busy);
  clearInterval(timer);
  assert.equal(result.sourceMode, "cache");
  assert.deepEqual(progress, [{ rows: 5 }]);
  assert.ok(ticks > 8, `only ${ticks} ticks`);
  await assert.rejects(runScanInThread({ id: "x" }, thread('parentPort.postMessage({ error: "no list" });')), /no list/);
  await assert.rejects(runScanInThread({ id: "x" }, thread("process.exit(3);")), /stopped unexpectedly \(3\)/);
  await assert.rejects(runScanInThread({ id: "x" }, thread('throw new Error("boom");')), /boom/);
});
