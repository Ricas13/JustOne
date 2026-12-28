// Plays films and episodes. Every provider connection is opened and counted by Dispatcharr;
// here one viewer has at most one request to it, and the newest one wins.
import crypto from "node:crypto";
import http from "node:http";
import { setTimeout as nap } from "node:timers/promises";
import { sign } from "./library.js";

const TYPES = { mkv: "video/x-matroska", mp4: "video/mp4", m4v: "video/mp4", avi: "video/x-msvideo", ts: "video/mp2t", mov: "video/quicktime", webm: "video/webm" };
const DEFAULTS = { seekSettleMs: 300, seekLimitMs: 8000, openTimeoutMs: 20000, idleMs: 60000, pauseMs: 120000, forgetMs: 30000, secondViewerMs: 30000, secondViewerWaitMs: 1000, reopen: 3, refusedMs: 60000, errorMs: 5000 };

// Dispatcharr answers 500 for every provider error; the provider's own code is only in the text.
// The text also holds the address and login, so nothing but the number is taken from it.
async function providerCode(response) {
  let text = "";
  try { for await (const part of response) { text += part; if (text.length > 4096) break; } } catch { /* no text, no reason */ }
  return Number(/\b([45]\d\d) (?:Client|Server) Error\b/.exec(text)?.[1]) || null;
}

export class Gateway {
  constructor({ db, pool, bridge, dispatcharrUrl, signingKey, onSize = () => {}, onRefused = () => {}, log = console.log, timing = {} }) {
    Object.assign(this, { db, pool, bridge, signingKey, onSize, onRefused, log });
    this.t = { ...DEFAULTS, ...timing };
    this.target = new URL(dispatcharrUrl);
    this.agent = new http.Agent({ keepAlive: false });
    this.sessions = new Map(); // title and client -> viewers
    this.boot = crypto.randomBytes(4).toString("hex");
    this.count = 0;
    this.refused = new Map(); // list and stream -> why it did not open, and until when not to ask again
    this.problems = []; // the latest titles that did not play, for the page
    this.stats = { started: 0, full: 0, failed: 0, jumps: 0, otherList: 0, resumed: 0 };
    this.cleaner = setInterval(() => this.forget(), 5000);
    this.cleaner.unref();
  }

  forget() {
    for (const [key, list] of this.sessions) {
      const kept = list.filter((v) => v.serving || v.waiting > 0 || Date.now() - v.seen < this.t.forgetMs);
      if (kept.length) this.sessions.set(key, kept); else this.sessions.delete(key);
    }
    for (const [key, x] of this.refused) if (x.until <= Date.now()) this.refused.delete(key);
  }
  blocked(source, stream) { return this.refused.get(`${source}|${stream.remote_id}`)?.until > Date.now(); }

  reason(h) {
    const code = h.provider || h.status;
    return h.wrong ? "the provider sent something that is not this video" : h.provider || code >= 400 ? `the provider answered ${code}` : code ? "unusable answer" : "no answer";
  }

  // Remembered for a short time only: a refusal can be temporary. Players repeat a failed request many times a second.
  refuse(v, source, stream, h) {
    const code = h.provider || h.status;
    const final = h.wrong || [401, 403, 404, 410].includes(code);
    v.why = this.reason(h);
    v.final = final;
    this.refused.set(`${source}|${stream.remote_id}`, { why: v.why, final, until: Date.now() + (final ? this.t.refusedMs : this.t.errorMs) });
  }
  problem(v) {
    const { title } = v.item, last = this.problems.find((x) => x.title === title);
    this.problems = [{ title, reason: v.why, at: Date.now(), times: (last?.times || 0) + 1 }, ...this.problems.filter((x) => x !== last)].slice(0, 20);
    if (v.final) this.onRefused({ entryIds: v.item.streams.map((x) => x.entry_id) });
    this.log(`VOD playback: "${title}" did not start: ${v.why}`);
  }
  viewers() {
    return [...this.sessions.values()].flat().filter((v) => v.serving)
      .map((v) => ({ title: v.item.title, source: v.source, since: v.since, paused: Boolean(v.current?.done), bytes: v.bytes }));
  }

  // ---- what can be played --------------------------------------------------
  find(id) {
    const item = this.db.prepare(`SELECT p.id, p.season, p.episode, t.kind, t.name FROM playable p JOIN title t ON t.id = p.title_id WHERE p.id = ?`).get(id);
    if (!item) return null;
    const streams = this.db.prepare(`SELECT s.entry_id, s.remote_id, s.ext, s.rank, s.size, e.catalogue_id FROM stream s JOIN entry e ON e.id = s.entry_id WHERE s.playable_id = ? ORDER BY s.rank, e.missing_since IS NOT NULL, s.entry_id`).all(id);
    const lists = this.db.prepare(`SELECT s.id FROM source s WHERE s.catalogue_id = ? AND s.enabled = 1 AND (? = 'movie' OR s.episodes_ok = 1)
      AND NOT EXISTS (SELECT 1 FROM absent a JOIN entry e ON e.id = ? WHERE a.source_id = s.id AND a.kind = e.kind AND a.remote_id = e.remote_id) ORDER BY s.ord DESC`);
    const title = item.kind === "movie" ? item.name : `${item.name} S${String(item.season).padStart(2, "0")}E${String(item.episode).padStart(2, "0")}`;
    return { id, kind: item.kind === "movie" ? "movie" : "episode", title, streams: streams.map((s) => ({ ...s, sources: lists.all(s.catalogue_id, item.kind, s.entry_id).map((x) => x.id) })) };
  }

  // ---- one request to Dispatcharr ------------------------------------------
  async open(source, item, stream, start, end) {
    const account = this.pool.accounts.get(source);
    if (!account) return { status: 0 };
    const { uuid } = await this.bridge.call("prepare", { kind: item.kind, account: account.account, stream: stream.remote_id, ext: stream.ext });
    if (!uuid) return { status: 0 };
    // A new session name each time: requests that share one also share a slot, which would hide a second connection.
    const session = `justone${this.boot}n${this.count += 1}`;
    return new Promise((resolve) => {
      const request = http.get({
        host: this.target.hostname, port: this.target.port || 80, agent: this.agent, timeout: this.t.openTimeoutMs,
        path: `/proxy/vod/${item.kind}/${uuid}/${session}?m3u_account_id=${account.account}&stream_id=${encodeURIComponent(stream.remote_id)}`,
        headers: { range: `bytes=${start}-${end ?? ""}`, "user-agent": session },
      }, (response) => {
        const h = { request, response, status: response.statusCode, headers: response.headers, done: false, since: Date.now() };
        response.on("error", () => {});
        response.once("close", () => { h.done = true; });
        request.setTimeout(0);
        if (h.status === 206 || h.status === 200) return resolve(h);
        request.setTimeout(3000);
        return providerCode(response).then((code) => { h.provider = code; resolve(h); });
      });
      request.on("timeout", () => request.destroy());
      request.on("error", () => resolve({ status: 0 }));
    });
  }

  async close(h) {
    if (!h?.response) return;
    h.closing ??= (async () => {
      if (!h.response.closed) {
        const closed = new Promise((k) => h.response.once("close", k));
        h.request.destroy();
        await Promise.race([closed, nap(3000)]);
      }
      h.done = true;
    })();
    await h.closing;
  }

  good(h, start, size) {
    // Some providers answer an unknown file with a web page and "200 OK". Errors are always text and keep their own meaning.
    if ([200, 206].includes(h.status) && /^\s*(?:text\/|application\/(?:json|xml|xhtml))/i.test(h.headers?.["content-type"] || "")) { h.wrong = true; return false; }
    if (h.status === 206) {
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(h.headers["content-range"] || "");
      // The bytes must be the ones asked for, and from the same file as before.
      if (!m || Number(m[1]) !== start || (size && Number(m[3]) !== size)) return false;
      h.last = Number(m[2]);
      h.size = Number(m[3]);
      return true;
    }
    if (h.status !== 200 || start !== 0) return false;
    h.size = Number(h.headers["content-length"]) || null;
    h.last = h.size ? h.size - 1 : null;
    return !size || h.size === size;
  }

  // ---- starting ------------------------------------------------------------
  async start(v, start, end) {
    await this.pool.read();
    if (!this.pool.mayStart()) { this.stats.full += 1; return null; }
    this.pool.pending += 1;
    try {
      let tries = 0, busy = 0, skipped = 0;
      Object.assign(v, { why: null, final: false });
      for (const stream of v.item.streams) {
        const sources = stream.sources.filter((s) => this.pool.accounts.has(s))
          .sort((a, b) => this.pool.free(b) - this.pool.free(a) || (this.pool.freedAt.get(a) || 0) - (this.pool.freedAt.get(b) || 0));
        for (const source of sources) {
          if (v.gone || tries >= 5) return null;
          if (this.blocked(source, stream)) { skipped += 1; const { why, final } = this.refused.get(`${source}|${stream.remote_id}`); Object.assign(v, { why, final }); continue; }
          const before = tries;
          const h = await this.take(v, source, stream, start, end, null, () => { tries += 1; });
          if (h) { this.stats.started += 1; return h; }
          if (tries === before) busy += 1;
        }
      }
      if (v.gone) return null;
      if (tries && v.why) { this.stats.failed += 1; this.problem(v); return "failed"; }
      // Refused a moment ago: say so again, instead of asking the provider again or calling it "full".
      if (skipped && !busy) return "failed";
      this.stats.full += 1;
      return null;
    } finally { this.pool.pending -= 1; }
  }

  take(v, source, stream, start, end, size, onTry = () => {}) {
    return this.pool.withLock(source, async () => {
      await this.pool.read();
      if (!this.pool.free(source)) return null;
      await this.pool.settle(source);
      await this.pool.read();
      if (!this.pool.free(source) || v.gone) return null;
      onTry();
      const h = await this.open(source, v.item, stream, start, end);
      if (this.good(h, start, size)) {
        Object.assign(v, { source, stream, why: null, final: false });
        this.refused.delete(`${source}|${stream.remote_id}`);
        // Dispatcharr counts it from here on, so the pending mark may go.
        await this.pool.read().catch(() => {});
        return h;
      }
      await this.close(h);
      // A good answer with another size is only wrong for this viewer, who is in the middle of a different copy.
      if (size && !h.wrong && [200, 206].includes(h.status)) v.bad.add(`${source}|${stream.remote_id}`);
      else if (h.status !== 429 && h.status !== 503) this.refuse(v, source, stream, h);
      return null;
    });
  }

  // ---- jumping -------------------------------------------------------------
  // The slot is held in Dispatcharr while the old connection closes, so a channel cannot start in between
  // and meet a provider that still counts it.
  async resume(v, start, end) {
    const until = Date.now() + this.t.seekLimitMs, size = v.stream.size || v.size;
    let refused = null;
    Object.assign(v, { why: null, final: false });
    this.stats.jumps += 1;
    for (let first = true; Date.now() < until && !v.gone; first = false) {
      const account = this.pool.accounts.get(v.source);
      const lease = `${this.boot}-${this.count += 1}`;
      const held = account && (await this.bridge.call("reserve", { profile: account.profile, lease, ttl: 10 })).reserved;
      if (held) {
        await nap(this.t.seekSettleMs);
        await this.bridge.call("release", { lease });
        const h = await this.open(v.source, v.item, v.stream, start, end);
        if (this.good(h, start, size)) return h;
        await this.close(h);
        // Right after closing, a provider may still count the old connection, so keep trying until the time is up.
        refused = h.provider || h.wrong ? h : null;
        await nap(300);
        continue;
      }
      // A channel took the list. The same file on another list may continue, if one is free.
      if (!first || !account) {
        for (const source of v.stream.sources) {
          if (source === v.source || v.bad.has(`${source}|${v.stream.remote_id}`) || this.blocked(source, v.stream) || !this.pool.accounts.has(source)) continue;
          const h = await this.take(v, source, v.stream, start, end, size);
          if (h) { this.stats.otherList += 1; return h; }
        }
      }
      await nap(100);
    }
    if (refused && !v.gone) { v.why = this.reason(refused); this.problem(v); }
    return null;
  }

  // ---- requests ------------------------------------------------------------
  // Jellyfin asks for every viewer from the same address. A request belongs to a viewer whose last request is closed;
  // if that one keeps playing undisturbed, it is a second person watching the same title.
  async viewer(key, item) {
    let list = this.sessions.get(key);
    if (!list) this.sessions.set(key, list = []);
    const idle = () => list.filter((v) => !v.waiting && (!v.serving || v.clientClosed)).sort((a, b) => b.seen - a.seen)[0];
    const add = () => { const v = { item, bad: new Set(), waiting: 0, want: 0, serving: 0, servingSince: 0, seen: Date.now(), since: Date.now(), bytes: 0 }; list.push(v); this.sessions.set(key, list); return v; };
    if (!list.length) return add();
    const free = idle();
    if (free) return free;
    const newest = [...list].sort((a, b) => b.seen - a.seen)[0];
    if (newest.waiting || Date.now() - newest.servingSince < this.t.secondViewerMs) return newest;
    for (let waited = 0; waited < this.t.secondViewerWaitMs; waited += 50) {
      await nap(50);
      const now = idle();
      if (now) return now;
    }
    return add();
  }

  async handle(req, res, id, signature) {
    const expected = sign(this.signingKey, id);
    if (signature.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return this.answer(res, 404);
    const item = this.find(id);
    if (!item || !item.streams.length) return this.answer(res, 404);
    const known = item.streams[0];
    const type = TYPES[known.ext] || "application/octet-stream";
    if (req.method === "HEAD") {
      res.writeHead(200, { "content-type": type, "accept-ranges": "bytes", ...(known.size ? { "content-length": known.size } : {}) });
      return res.end();
    }
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ""));
    const suffix = m && m[1] === "" && m[2] !== "" ? Number(m[2]) : null;
    const v = await this.viewer(`${id}|${req.headers["user-agent"] || ""}|${req.socket.remoteAddress}`, item);
    v.waiting += 1;
    v.seen = Date.now();
    const mine = v.want += 1;
    v.gone = true; // ends whatever an older request of this viewer is still trying
    const size = v.size || known.size;
    // Not worth a connection of its own: the size becomes known with the first normal request.
    if (suffix !== null && !size) { v.waiting -= 1; return this.answer(res, 416); }
    const start = suffix !== null ? Math.max(0, size - suffix) : Number(m?.[1] || 0);
    const end = m && suffix === null && m[2] !== "" ? Number(m[2]) : null;
    if (size && start >= size) { v.waiting -= 1; return this.answer(res, 416, { "content-range": `bytes */${size}` }); }
    let gone = false;
    res.on("close", () => { gone = true; if (v.want === mine) { v.gone = true; v.clientClosed = true; } });
    const stale = () => gone || v.want !== mine;
    let h = null;
    try {
      h = await this.serial(v, async () => {
        if (stale()) return null;
        await this.close(v.current);
        if (stale()) return null;
        v.gone = v.clientClosed = false;
        const opened = v.stream ? await this.resume(v, start, end) || (v.why ? "failed" : null) : await this.start(v, start, end);
        v.current = opened && opened !== "failed" ? opened : null;
        if (v.current && stale()) { await this.close(v.current); return null; }
        return opened || "full";
      });
    } catch (error) {
      this.log(`VOD playback: ${error.message}`);
      h = "failed";
    } finally { v.waiting -= 1; }
    if (h === null) return res.destroy();
    if (h === "full") return this.answer(res, 503, { "retry-after": "5" });
    if (h === "failed") return this.answer(res, v.final ? 404 : 502);
    if (h.size && v.size !== h.size) { v.size = h.size; if (v.stream.size !== h.size) this.onSize({ playableId: id, entryId: v.stream.entry_id, remoteId: v.stream.remote_id, size: h.size }); }
    const last = h.last ?? null;
    const headers = { "content-type": h.headers["content-type"] || type, "accept-ranges": "bytes", "cache-control": "no-store" };
    if (last !== null) headers["content-length"] = last - start + 1;
    if (m && last !== null) headers["content-range"] = `bytes ${start}-${last}/${h.size}`;
    res.writeHead(m && last !== null ? 206 : 200, headers);
    return this.pump(v, mine, h, res, start, last);
  }

  serial(v, fn) {
    const before = v.lock || Promise.resolve();
    const run = before.then(fn, fn);
    v.lock = run.catch(() => {});
    return run;
  }

  // Sends the video on, without storing it. A long pause gives the connection back; so does a broken one.
  async pump(v, mine, h, res, start, last) {
    let position = start, reopened = 0, client = true;
    const clientClosed = new Promise((k) => res.once("close", () => { client = false; k("closed"); }));
    const mineStill = () => client && v.want === mine;
    // The reader below may be waiting for data; a closed player must end it at once.
    clientClosed.then(() => this.close(v.want === mine ? v.current : h));
    res.on("error", () => {});
    v.serving = mine;
    v.servingSince = Date.now();
    try {
      while (mineStill()) {
        h.request.setTimeout(this.t.idleMs);
        let paused = false;
        try {
          for await (const chunk of h.response) {
            if (!mineStill()) break;
            position += chunk.length;
            v.bytes += chunk.length;
            v.seen = Date.now();
            if (res.write(chunk)) continue;
            h.request.setTimeout(0);
            const drained = new Promise((k) => res.once("drain", () => k("drain")));
            const stop = new AbortController();
            const what = await Promise.race([drained, clientClosed, nap(this.t.pauseMs, "pause", { signal: stop.signal }).catch(() => "")]);
            stop.abort();
            if (what === "pause") {
              paused = true;
              await this.close(h);
              await Promise.race([drained, clientClosed]);
              break;
            }
            h.request.setTimeout(this.t.idleMs);
          }
        } catch { /* the connection broke; handled below */ }
        await this.close(h);
        if (!mineStill()) return;
        if (last === null || position > last) { res.end(); return; }
        if (!paused && (reopened += 1) > this.t.reopen) break;
        this.stats.resumed += 1;
        const again = await this.serial(v, async () => {
          if (!mineStill()) return null;
          v.gone = false;
          return v.current = await this.resume(v, position, last);
        });
        if (!again) break;
        h = again;
      }
    } catch (error) { this.log(`VOD playback: ${error.message}`); }
    finally {
      if (v.serving === mine) v.serving = 0;
      v.seen = Date.now();
      await this.close(h);
    }
    if (client && !res.writableEnded) res.destroy(); // an incomplete answer must not look complete
  }

  answer(res, status, headers = {}) {
    if (res.headersSent || res.destroyed) return res.destroy();
    res.writeHead(status, { "content-length": 0, ...headers });
    return res.end();
  }

  async shutdown() {
    clearInterval(this.cleaner);
    await Promise.all([...this.sessions.values()].flat().map((v) => { v.want += 1; v.gone = true; return this.close(v.current); }));
  }
}
