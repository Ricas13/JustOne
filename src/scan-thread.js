import { parentPort, workerData } from "node:worker_threads";
import { runScan } from "./scan.js";

try {
  const result = await runScan({ ...workerData, onProgress: (progress) => parentPort.postMessage({ progress }) });
  parentPort.postMessage({ result });
} catch (error) {
  console.error(`[refresh ${workerData.id}]`, error);
  parentPort.postMessage({ error: error?.message || String(error) });
}
