// Runs the catalogue work in its own thread, so it can never slow playback down.
import { parentPort } from "node:worker_threads";
import { Builder } from "./builder.js";
import { config } from "./config.js";
import { openWriter } from "./db.js";
import { Tmdb } from "./identify.js";
import { loadProviders } from "./justone.js";
import { Library, signingKey } from "./library.js";

const db = openWriter(config.dataDir);
const library = new Library({ db, dir: config.libraryDir, publicUrl: config.publicUrl, key: signingKey(config.dataDir), maxNewPerDay: config.maxNewPerDay, removeAfterDays: config.removeAfterDays });
const builder = new Builder({
  db, library, options: config, loadProviders: () => loadProviders(config),
  tmdb: config.tmdbKey ? new Tmdb({ key: config.tmdbKey, url: config.tmdbUrl }) : null,
});

let wake = () => {};
let stopping = false;
const wait = (ms) => (stopping ? "stop" : new Promise((done) => {
  const timer = setTimeout(done, ms);
  wake = (word) => { clearTimeout(timer); done(word); };
}));

const methods = {
  status: () => builder.status(),
  held: (args) => builder.held(args),
  search: (args) => builder.search(args),
  settings: (args) => { const out = builder.saveSettings(args); builder.pauseUntil = 0; wake(); return out; },
  sync: () => { builder.syncRequested = true; builder.pauseUntil = 0; wake(); return { started: true }; },
  recheck: () => { const reset = builder.recheck(); wake(); return { reset }; },
  // Only between two steps of the main loop: the writer must not run twice at the same time.
  allowRemoval: () => { builder.removalAllowed = true; wake(); return { started: true }; },
  allowHiding: () => { builder.hidingAllowed = true; wake(); return { started: true }; },
  toCheck: (args) => builder.toCheck(args),
  checked: (args) => builder.checked(args),
  suspect: (args) => builder.suspect(args),
  size: (args) => builder.setSize(args),
  stop: () => { stopping = true; wake("stop"); },
};
parentPort.on("message", ({ id, method, args }) => {
  let reply;
  try { reply = { id, result: methods[method](args || {}) }; } catch (error) { reply = { id, error: error.message }; }
  if (id) parentPort.postMessage(reply);
});

parentPort.postMessage({ ready: true });
await builder.run({ wait });
db.close();
parentPort.close();
