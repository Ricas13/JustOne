import { Worker } from "node:worker_threads";
import { refreshCatalog } from "./catalog.js";
import { finalizeSnapshot, syncGuideEvents } from "./finalize.js";
import { loadProviderOrders } from "./provider-order.js";
import { loadGuide, loadState, saveGuide, saveSnapshot } from "./store.js";

// A complete scan: reads the lists, builds the channels and the guide, and saves both.
export async function runScan({ id, sourceMode, onProgress }) {
  const raw = await refreshCatalog({ sourceMode, onProgress });
  const { snapshot } = finalizeSnapshot(raw, await loadState(), { providerOrders: await loadProviderOrders() });

  // refreshCatalog builds static EPG from provider XMLTV and fills uncovered
  // linear time slots from the DLHD schedule. The final pass synchronizes
  // only genuine standalone event-channel metadata/artwork.
  await saveGuide(syncGuideEvents(await loadGuide(), snapshot.channels));
  console.log(`[refresh ${id}] event metadata synchronized for ${snapshot.channels.filter((x) => x.referenceKind === "event").length} event channel(s)`);
  await saveSnapshot(snapshot);
  for (const [country, info] of Object.entries(snapshot.lineupOrdering || {})) {
    console.log(`[refresh ${id}] ${country} lineup: ${info.matched}/${info.total} ordered by ${info.provider || "provider reference"}; ${info.unmatched} fallback alphabetical`);
  }

  // Only what the status needs; the full result is on disk.
  const { unmatchedReferences, ...dlhdStatus } = snapshot.dlhdStatus || {};
  return {
    sourceMode: snapshot.sourceMode,
    lineupOrdering: snapshot.lineupOrdering,
    dlhdStatus: snapshot.dlhdStatus ? { ...dlhdStatus, linearScheduleEvents: dlhdStatus.linearScheduleEvents ?? snapshot.dlhdReference?.linearEvents?.length ?? 0 } : null,
    channels: snapshot.channels.map(({ referenceKind }) => ({ referenceKind })),
  };
}

// The scan keeps a processor busy for minutes. In its own thread it cannot hold up the page, the channel list or streams.
export function runScanInThread({ id, sourceMode, onProgress }, file = new URL("./scan-thread.js", import.meta.url)) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(file, { workerData: { id, sourceMode } });
    worker.on("message", (message) => {
      if (message.progress) onProgress?.(message.progress);
      else {
        setTimeout(() => worker.terminate(), 10_000).unref(); // leftover provider connections must not keep it and its memory alive
        if (message.error) reject(new Error(message.error)); else resolve(message.result);
      }
    });
    worker.on("error", reject);
    worker.on("exit", (code) => reject(new Error(`the scan stopped unexpectedly (${code})`)));
  });
}
