import { setTimeout as nap } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { Bridge } from "./bridge.js";
import { Checker } from "./checker.js";
import { DEFAULT_SETTINGS, config } from "./config.js";
import { getSetting, openReader } from "./db.js";
import { Gateway } from "./gateway.js";
import { loadProviders } from "./justone.js";
import { signingKey } from "./library.js";
import { Pool } from "./pool.js";
import { createServer } from "./server.js";

if (config.key.length < 16) {
  console.error("VOD_KEY is missing or shorter than 16 characters. Set the same key for JustOne and this service.");
  process.exit(1);
}

const secret = signingKey(config.dataDir);
const worker = new Worker(new URL("./worker.js", import.meta.url), { execArgv: ["--disable-warning=ExperimentalWarning"], resourceLimits: { maxOldGenerationSizeMb: 3072 } });
const waiting = new Map();
let sequence = 0;
const ask = (method, args) => new Promise((resolve, reject) => {
  const id = ++sequence;
  const timer = setTimeout(() => { waiting.delete(id); reject(new Error("busy with a large list, try again in a moment")); }, 20000);
  waiting.set(id, { resolve, reject, timer });
  worker.postMessage({ id, method, args });
});
await new Promise((resolve, reject) => {
  worker.on("message", (m) => {
    if (m.ready) return resolve();
    const w = waiting.get(m.id);
    if (!w) return undefined;
    waiting.delete(m.id);
    clearTimeout(w.timer);
    return m.error ? w.reject(new Error(m.error)) : w.resolve(m.result);
  });
  // Without the worker nothing is updated any more; a restart is the clean way back.
  worker.on("error", (error) => { console.error(`Catalogue worker stopped: ${error.message}`); reject(error); process.exit(1); });
});

const db = openReader(config.dataDir);
const settings = () => ({ ...DEFAULT_SETTINGS, ...getSetting(db, "settings", {}) });
const bridge = new Bridge({ url: config.bridgeUrl, key: config.key });
const pool = new Pool({ bridge, settings });
const gateway = new Gateway({ db, pool, bridge, dispatcharrUrl: config.dispatcharrUrl, signingKey: secret, onSize: (args) => worker.postMessage({ method: "size", args }), onRefused: (args) => worker.postMessage({ method: "suspect", args }) });

// Asks the provider which titles it really sends, only while no channel and no film is playing.
const checker = new Checker({
  ask, userAgent: config.userAgent, delayMs: config.checkDelayMs,
  enabled: () => settings().running && settings().checking,
  idle: () => { const s = pool.summary(); return !pool.error && Date.now() - pool.readAt < 10_000 && s.live + s.films + s.pending === 0 && !gateway.sessions.size; },
  logins: async () => new Map((await loadProviders(config)).filter((x) => x.enabled && x.login && pool.accounts.has(x.id)).map((x) => [x.id, x.login])),
});

// One film account per list in Dispatcharr, joined with its Live TV account.
let lastLists = "";
async function connect(apply) {
  const sources = (await loadProviders(config)).filter((x) => x.enabled && x.login);
  const report = await bridge.call("setup", { apply, sources: sources.map((x) => ({ id: x.id, name: x.name, ...x.login })) }, 60000);
  if (apply) {
    lastLists = JSON.stringify(sources);
    if (!settings().connected) await ask("settings", { connected: true });
    await pool.loadAccounts();
  }
  return report;
}

// The catalogue thread can be busy with a large list for a while. Playback is always reported, next to the last known catalogue status.
let catalogue = null, asking = null;
async function catalogueStatus() {
  asking ||= ask("status").then((x) => { catalogue = x; }).finally(() => { asking = null; });
  const answered = await Promise.race([asking.then(() => true, (error) => { if (!catalogue) throw error; return false; }), nap(catalogue ? 1500 : 15000, false)]);
  if (!answered && !catalogue) throw new Error("busy with a large list, try again in a moment");
  return { ...catalogue, busy: !answered };
}

const api = {
  "GET /api/status": async () => ({
    ...(await catalogueStatus()),
    checker: checker.activity,
    playback: { ...pool.summary(), error: pool.error, viewers: gateway.viewers(), stats: gateway.stats, problems: gateway.problems, lists: (pool.all || []).map((x) => ({ source: x.source, usable: x.usable, reason: x.reason, limit: x.limit })) },
  }),
  "GET /api/held": (q) => ask("held", { limit: Number(q.limit) || 100 }),
  "GET /api/titles": (q) => ask("search", { q: q.q || "", limit: Number(q.limit) || 50 }),
  "PUT /api/settings": ({ connected, ...input }) => ask("settings", input),
  "POST /api/sync": () => ask("sync"),
  "POST /api/recheck": () => ask("recheck"),
  "POST /api/allow-removal": () => ask("allowRemoval"),
  "POST /api/allow-hiding": () => ask("allowHiding"),
  "POST /api/connect": (input) => connect(input.apply === true),
};

// Watching the pool tells us when a list became free. Quick while films play, slow otherwise.
let stopped = false;
async function watch() {
  let last = 0, lists = 0, swept = 0;
  while (!stopped) {
    try {
      if (Date.now() - lists > 60_000) {
        lists = Date.now();
        await pool.loadAccounts();
        // A list you add in JustOne is connected by itself once you have connected the first ones.
        if (settings().connected && JSON.stringify((await loadProviders(config)).filter((x) => x.enabled && x.login)) !== lastLists) await connect(true);
        if (Date.now() - swept > 86_400_000) { swept = Date.now(); await bridge.call("sweep"); }
      }
      if (pool.accounts.size) await pool.read();
      last = 0;
    } catch (error) {
      if (!last) console.log(`VOD: ${error.message}`);
      last = 1;
    }
    await new Promise((k) => setTimeout(k, last ? 5000 : gateway.sessions.size ? 250 : 1000));
  }
}
watch();
checker.run();

const server = createServer({ key: config.key, gateway, api });
server.listen(config.port, () => console.log(`JustOne films and TV listening on port ${config.port}`));

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, async () => {
    if (stopped) return;
    stopped = checker.stopped = true;
    server.close();
    // Close the connections first, so Dispatcharr gets its slots back.
    await gateway.shutdown();
    worker.postMessage({ method: "stop" });
    setTimeout(() => process.exit(0), 1500);
  });
}
