// Finds titles that the provider lists but refuses to send. It asks for the first bytes and stops at the first answer:
// a good title answers with a redirect to the video server, which is never followed, so no video is opened.
import { setTimeout as nap } from "node:timers/promises";
import { callProvider } from "./provider.js";

const MINUTE = 60_000, LOOK = 15_000;

// "ok", "refused", "opens" (this provider sends the video at once, so asking would use a connection) or "unknown".
export async function askFirst(login, kind, { id, ext }, { userAgent, timeoutMs = 10000 } = {}) {
  const part = encodeURIComponent, url = `${login.server_url.replace(/\/+$/, "")}/${kind}/${part(login.username)}/${part(login.password)}/${part(id)}.${part(ext)}`;
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), timeoutMs);
  try {
    const { status, headers } = await fetch(url, { redirect: "manual", signal: stop.signal, headers: { "user-agent": userAgent, range: "bytes=0-1" } });
    if (status >= 300 && status < 400) return "ok";
    if ([403, 404, 410].includes(status)) return "refused";
    if (status === 200 || status === 206) return /^\s*text\//i.test(headers.get("content-type") || "") ? "refused" : "opens";
    return "unknown";
  } catch { return "unknown"; } finally { clearTimeout(timer); stop.abort(); }
}

// Connections in use according to the provider, which also counts devices that Dispatcharr does not know.
async function askUsed(login, options) {
  const n = Number((await callProvider(login, "", {}, options))?.user_info?.active_cons);
  return Number.isFinite(n) ? n : 0;
}

export class Checker {
  constructor({ ask, idle, logins, enabled, userAgent, delayMs = 1000, probe = askFirst, used = askUsed, pause = nap, log = console.log }) {
    Object.assign(this, { ask, idle, logins, enabled, delayMs, probe, used, pause, log, options: { userAgent } });
    this.activity = "starting";
    this.turn = 0;
  }

  async one(login, kind, stream) {
    if (!this.idle()) return "busy";
    await this.pause(this.delayMs);
    if (!this.idle()) return "busy";
    const answer = await this.probe(login, kind, stream, this.options);
    // A refusal while somebody starts a film may only mean that the connection is taken.
    return answer === "ok" || this.idle() ? answer : "busy";
  }

  // Refused means: by every list that has it. One good answer is enough.
  async title(item, lists) {
    const sources = item.sources.filter((x) => lists.has(x));
    if (!sources.length) return { result: "unknown" };
    const at = this.turn++ % sources.length, order = [...sources.slice(at), ...sources.slice(0, at)];
    for (const stream of item.streams) for (const source of order) {
      const result = await this.one(lists.get(source), item.kind, stream);
      if (result === "ok") return { result, source, stream };
      if (result !== "refused") return { result };
    }
    return { result: "refused", sources: order };
  }

  // One round. Returns how long to wait before the next one.
  async round() {
    if (!this.enabled()) { this.activity = "off"; return LOOK; }
    if (!this.idle()) { this.activity = "waiting until nobody is watching"; return LOOK; }
    const lists = await this.logins();
    if (!lists.size) { this.activity = "waiting for a connected list"; return LOOK; }
    for (const login of lists.values()) {
      if (await this.used(login, this.options) > 0) { this.activity = "waiting: a list is in use"; return 5 * MINUTE; }
    }
    const items = await this.ask("toCheck", { sources: [...lists.keys()] });
    if (!items.length) { this.activity = "up to date"; return 10 * MINUTE; }
    this.activity = "checking";
    const good = [], refused = [], unsure = [];
    let wait = 0, inRow = 0;
    for (const item of items) {
      const answer = await this.title(item, lists);
      if (answer.result === "busy") { this.activity = "waiting until nobody is watching"; wait = MINUTE; break; }
      if (answer.result === "opens") {
        this.activity = "off: this provider would open the video for every check";
        return 24 * 60 * MINUTE;
      }
      if (answer.result === "unknown") {
        unsure.push(item);
        if ((inRow += 1) >= 3) { this.activity = "waiting: the provider does not answer clearly"; wait = 10 * MINUTE; break; }
        continue;
      }
      inRow = 0;
      if (answer.result === "ok") good.push({ item, ...answer }); else refused.push({ item, ...answer });
    }
    const results = good.map(({ item }) => ({ ...item, result: "ok" }));
    if (refused.length) {
      const trusted = await this.trusted(new Set(refused.flatMap((x) => x.sources)), good, lists);
      const sure = refused.filter((x) => x.sources.every((s) => trusted.has(s)));
      results.push(...sure.map(({ item }) => ({ ...item, result: "refused" })));
      if (sure.length < refused.length && !wait) { this.activity = "waiting: a list refuses everything at the moment"; wait = 10 * MINUTE; }
    }
    if (!wait) results.push(...unsure.map((item) => ({ ...item, result: "unknown" })));
    if (results.length) await this.ask("checked", { results: results.map(({ entryId, titleId, result }) => ({ entryId, titleId, result })) });
    return wait;
  }

  // A list that refuses a title it just sent, or sends nothing at all, has another problem: its refusals prove nothing.
  async trusted(sources, good, lists) {
    const out = new Set();
    for (const source of sources) {
      const known = good.filter((x) => x.item.sources.includes(source)).sort((a, b) => (b.source === source) - (a.source === source));
      for (const { item, stream } of known.slice(0, 3)) {
        const answer = await this.one(lists.get(source), item.kind, stream);
        if (answer === "ok") { out.add(source); break; }
        if (answer === "busy") return out;
      }
    }
    return out;
  }

  async run() {
    while (!this.stopped) {
      let wait;
      try { wait = await this.round(); } catch (error) {
        // The catalogue thread can be busy for a while. Nothing is lost, the same titles come again.
        this.activity = `waiting: ${error.message}`;
        wait = MINUTE;
      }
      await this.pause(wait || this.delayMs);
    }
  }
}
