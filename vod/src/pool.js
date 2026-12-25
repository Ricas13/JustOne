// What Dispatcharr's connection pool looks like right now, and whether a film may start.
import { setTimeout as nap } from "node:timers/promises";

export class Pool {
  constructor({ bridge, settings, startSettleMs = 1200, now = Date.now }) {
    Object.assign(this, { bridge, settings, startSettleMs, now });
    this.accounts = new Map(); // list id -> account in Dispatcharr
    this.used = {};
    this.freedAt = new Map();
    this.pending = 0; // films let in that Dispatcharr does not count yet
    this.locks = new Map();
    this.error = null;
    this.readAt = 0;
  }

  async loadAccounts() {
    try {
      const { accounts } = await this.bridge.call("accounts");
      this.all = accounts;
      this.accounts = new Map(accounts.filter((x) => x.usable).map((x) => [x.source, x]));
      this.error = null;
    } catch (error) { this.error = error.message; throw error; }
  }

  async read() {
    // Requests at the same moment share one question.
    if (this.reading) return this.reading;
    this.reading = (async () => {
      const profiles = [...this.accounts.values()].flatMap((a) => [a.profile, ...a.live_profiles]);
      const { used } = await this.bridge.call("usage", { profiles });
      const before = this.used;
      this.used = used;
      for (const [source, a] of this.accounts) if (this.usedBy(a, used) < this.usedBy(a, before)) this.freedAt.set(source, this.now());
      this.readAt = this.now();
      this.error = null;
    })();
    try { await this.reading; } catch (error) { this.error = error.message; throw error; } finally { this.reading = null; }
  }

  usedBy(a, used = this.used) { return (used[a.profile] || 0) + this.liveOf(a, used); }
  liveOf(a, used = this.used) { return a.live_profiles.reduce((n, id) => n + (used[id] || 0), 0); }
  free(source) { const a = this.accounts.get(source); return a ? Math.max(0, a.limit - this.usedBy(a)) : 0; }

  summary() {
    const list = [...this.accounts.values()], { livePeak, spare } = this.settings();
    const total = list.reduce((n, a) => n + a.limit, 0), live = list.reduce((n, a) => n + this.liveOf(a), 0);
    const films = list.reduce((n, a) => n + (this.used[a.profile] || 0), 0);
    const free = [...this.accounts.keys()].reduce((n, s) => n + this.free(s), 0);
    return { total, live, films, free, pending: this.pending, mostFilms: Math.max(0, total - livePeak - spare), kept: Math.max(0, livePeak - live) + spare };
  }

  // Both rules: room for Live TV's usual peak plus a reserve, and films that are still starting count as used.
  mayStart() { const s = this.summary(); return s.free - s.pending >= 1 + s.kept; }

  async withLock(source, fn) {
    const before = this.locks.get(source) || Promise.resolve();
    let open;
    const mine = new Promise((k) => { open = k; });
    this.locks.set(source, mine);
    await before;
    try { return await fn(); } finally { open(); if (this.locks.get(source) === mine) this.locks.delete(source); }
  }

  // Providers can count a closed connection a little longer than Dispatcharr does.
  async settle(source) {
    const left = (this.freedAt.get(source) || 0) + this.startSettleMs - this.now();
    if (left > 0) await nap(left);
  }
}
