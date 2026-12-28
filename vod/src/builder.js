// Builds the catalogue: reads each list's index, identifies titles at a slow, steady pace, and publishes them.
import { DEFAULT_SETTINGS, cleanSettings } from "./config.js";
import { getSetting, newId, setSetting, transaction } from "./db.js";
import { decide, providerFacts } from "./identify.js";
import { LANGUAGES, OTHER, compareKey, episodeName, parseName, posterFile, prefixOf, similarity, yearIn } from "./names.js";
import { titleFolder } from "./paths.js";
import * as provider from "./provider.js";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const breathe = () => new Promise(setImmediate);
const extension = (value) => (/^[a-z0-9]{2,5}$/i.test(String(value || "")) ? String(value).toLowerCase() : "mp4");
const near = (a, b) => !a || !b || Math.abs(a - b) <= 1;

export class Builder {
  constructor({ db, library, options, loadProviders, tmdb = null, api = provider, now = Date.now, log = console.log }) {
    Object.assign(this, { db, library, options, loadProviders, tmdb, api, now, log });
    this.logins = new Map(); // in memory only: provider logins are never stored here
    this.turn = 0;
    this.activity = "idle";
    this.lastError = null;
    this.refreshQueue = [];
    this.call = { userAgent: options.userAgent };
    this.recount();
  }

  // ---- settings and status -------------------------------------------------
  settings() { return { ...DEFAULT_SETTINGS, ...getSetting(this.db, "settings", {}) }; }
  saveSettings(input) {
    const next = cleanSettings(input, this.settings());
    // Switched off: everything that was hidden comes back.
    if (!next.checking && this.settings().checking && this.db.prepare("DELETE FROM health WHERE state = 'refused'").run().changes) this.unpublished += 1;
    setSetting(this.db, "settings", next);
    return next;
  }

  recount() {
    const count = (kind) => this.db.prepare(`SELECT COUNT(*) n FROM title t WHERE t.kind = ? AND EXISTS (
      SELECT 1 FROM playable p JOIN stream s ON s.playable_id = p.id WHERE p.title_id = t.id)`).get(kind).n;
    this.titles = { movie: count("movie"), series: count("series") };
  }

  status() {
    const all = (sql, ...args) => this.db.prepare(sql).all(...args);
    const files = Object.fromEntries(all("SELECT t.kind, COUNT(DISTINCT f.title_id) titles, COUNT(*) files FROM file f JOIN title t ON t.id = f.title_id GROUP BY t.kind").map((x) => [x.kind, x]));
    const index = Object.fromEntries(all("SELECT kind, COUNT(*) n, SUM(adult) adult FROM entry WHERE missing_since IS NULL GROUP BY kind").map((x) => [x.kind, x]));
    return {
      settings: this.settings(), activity: this.activity, error: this.lastError, tmdb: Boolean(this.tmdb),
      titles: { ...this.titles }, health: this.health(),
      published: { movies: files.movie?.titles || 0, series: files.series?.titles || 0, episodes: files.series?.files || 0 },
      index: { movies: index.movie?.n || 0, series: index.series?.n || 0, adult: (index.movie?.adult || 0) + (index.series?.adult || 0) },
      held: all("SELECT reason, COUNT(*) n FROM entry WHERE state NOT IN ('new', 'ok') GROUP BY reason ORDER BY n DESC"),
      languages: all("SELECT lang, SUM(kind = 'movie') movies, SUM(kind = 'series') series FROM entry WHERE missing_since IS NULL GROUP BY lang ORDER BY COUNT(*) DESC"),
      folders: all("SELECT root, COUNT(DISTINCT title_id) titles FROM file GROUP BY root ORDER BY root"),
      sources: all("SELECT id, name, enabled, catalogue_id, movies, series, episodes_ok, synced_at, error FROM source ORDER BY ord"),
      basis: all("SELECT basis, COUNT(*) n FROM title GROUP BY basis"),
      lastSync: getSetting(this.db, "last_sync"), lastPublish: getSetting(this.db, "last_publish"),
    };
  }

  held({ limit = 100 } = {}) {
    return this.db.prepare("SELECT kind, lang, raw, reason FROM entry WHERE state NOT IN ('new', 'ok') ORDER BY checked_at DESC LIMIT ?").all(Math.min(500, limit));
  }
  search({ q = "", limit = 50 } = {}) {
    return this.db.prepare(`SELECT t.id, t.kind, t.lang, t.name, t.year, t.tmdb_id, t.basis,
        (SELECT COUNT(*) FROM file f WHERE f.title_id = t.id) files
      FROM title t WHERE (? = '' OR instr(t.key, ?) > 0) ORDER BY t.created_at DESC LIMIT ?`).all(compareKey(q), compareKey(q), Math.min(200, limit));
  }
  recheck() {
    return this.db.prepare("UPDATE entry SET state = 'new', reason = NULL, checked = NULL, checked_at = NULL WHERE state = 'held'").run().changes;
  }
  setSize({ playableId, entryId, remoteId, size }) {
    this.db.prepare("UPDATE stream SET size = ? WHERE playable_id = ? AND entry_id = ? AND remote_id = ?").run(size, playableId, entryId, remoteId);
  }

  // ---- lists ---------------------------------------------------------------
  async refreshSources() {
    const rows = (await this.loadProviders()).filter((x) => x.login);
    const before = new Set(this.db.prepare("SELECT id FROM source WHERE enabled = 1").all().map((x) => x.id));
    this.logins = new Map(rows.map((x) => [x.id, x.login]));
    transaction(this.db, () => {
      const put = this.db.prepare(`INSERT INTO source (id, name, ord, enabled) VALUES (?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET name = excluded.name, ord = excluded.ord, enabled = excluded.enabled`);
      rows.forEach((x, i) => put.run(x.id, x.name, i, x.enabled ? 1 : 0));
      for (const { id } of this.db.prepare("SELECT id FROM source").all()) {
        if (this.logins.has(id)) continue;
        this.db.prepare("DELETE FROM absent WHERE source_id = ?").run(id);
        this.db.prepare("DELETE FROM source WHERE id = ?").run(id);
      }
    });
    return rows.some((x) => x.enabled && !before.has(x.id));
  }

  member(catalogueId, kind, remoteId) {
    const rows = this.db.prepare(`SELECT s.id FROM source s WHERE s.catalogue_id = ? AND s.enabled = 1 AND (? = 'movie' OR s.episodes_ok = 1)
      AND NOT EXISTS (SELECT 1 FROM absent a WHERE a.source_id = s.id AND a.kind = ? AND a.remote_id = ?) ORDER BY s.ord`)
      .all(catalogueId, kind, kind, remoteId).filter((x) => this.logins.has(x.id));
    return rows.length ? this.logins.get(rows[this.turn++ % rows.length].id) : null;
  }

  // ---- index ---------------------------------------------------------------
  async sync() {
    const started = this.now();
    const sources = this.db.prepare("SELECT * FROM source WHERE enabled = 1 ORDER BY ord").all().filter((x) => this.logins.has(x.id));
    const firstPass = getSetting(this.db, "pass", 0) + 1;
    let pass = firstPass - 1;
    const complete = new Map(); // catalogue+kind -> every member list answered
    for (const [i, source] of sources.entries()) {
      const login = this.logins.get(source.id);
      const errors = [];
      const read = {};
      for (const kind of ["movie", "series"]) {
        this.activity = `reading ${kind === "movie" ? "films" : "series"} of list ${i + 1} of ${sources.length}`;
        try {
          const rows = await this.api.fetchIndex(login, kind, this.call);
          this.guardSize(source, kind, rows.length);
          const adult = await this.api.fetchAdultCategories(login, kind, this.call).catch(() => new Set());
          read[kind] = this.clean(rows, kind, adult);
        } catch (error) { errors.push(`${kind === "movie" ? "films" : "series"}: ${error.message}`); }
      }
      const sample = read.movie?.length ? read.movie : read.series;
      if (sample?.length) source.catalogue_id = this.assign(source, sample, read.movie?.length ? "movie" : "series");
      for (const kind of ["movie", "series"]) {
        if (!source.catalogue_id) continue;
        const slot = `${source.catalogue_id}|${kind}`;
        complete.set(slot, complete.get(slot) !== false && Boolean(read[kind]));
        if (!read[kind]) continue;
        pass += 1;
        setSetting(this.db, "pass", pass);
        await this.merge(source, kind, read[kind], pass, firstPass);
        this.db.prepare(`UPDATE source SET ${kind === "movie" ? "movies" : "series"} = ? WHERE id = ?`).run(read[kind].length, source.id);
        read[kind] = null;
      }
      this.db.prepare("UPDATE source SET synced_at = ?, error = ? WHERE id = ?").run(this.now(), errors.join("; ") || null, source.id);
    }
    this.activity = "comparing with the last run";
    for (const { id } of this.db.prepare("SELECT id FROM catalogue").all()) {
      const used = this.db.prepare("SELECT 1 FROM source WHERE catalogue_id = ? AND enabled = 1").get(id);
      for (const kind of ["movie", "series"]) {
        if (used && complete.get(`${id}|${kind}`) !== true) continue;
        this.db.prepare("UPDATE entry SET missing_since = ? WHERE catalogue_id = ? AND kind = ? AND run < ? AND missing_since IS NULL").run(started, id, kind, used ? firstPass : Number.MAX_SAFE_INTEGER);
      }
      if (used) await this.verifyEpisodes(id);
    }
    this.order();
    this.refreshQueue = this.db.prepare(`SELECT id FROM entry WHERE kind = 'series' AND state = 'ok' AND missing_since IS NULL
      AND (modified IS NOT checked OR (modified IS NULL AND checked_at < ?))`).all(started - 7 * DAY).map((x) => x.id);
    this.recount();
    const failed = this.db.prepare("SELECT 1 FROM source WHERE enabled = 1 AND error IS NOT NULL").get();
    setSetting(this.db, "last_sync", this.now());
    setSetting(this.db, "next_sync", this.now() + (failed ? 1 : this.options.syncHours) * HOUR);
    return sources.length;
  }

  // A cut-off answer must not look like thousands of removed titles. Accept it only when it stays that way.
  guardSize(source, kind, count) {
    const before = source[kind === "movie" ? "movies" : "series"], key = `shrunk:${source.id}:${kind}`;
    if (!before || count >= before * 0.5) { setSetting(this.db, key, 0); return; }
    const times = getSetting(this.db, key, 0) + 1;
    setSetting(this.db, key, times);
    if (times < 3) throw new Error("index much smaller than before, ignored for now");
    setSetting(this.db, key, 0);
  }

  clean(rows, kind, adultCategories) {
    const out = [];
    for (const row of rows) {
      const id = String((kind === "movie" ? row?.stream_id : row?.series_id) ?? "");
      const raw = String(row?.name ?? row?.title ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
      if (!/^\w{1,20}$/.test(id) || !raw) continue;
      out.push({
        id, raw, year: yearIn(row.year || row.releaseDate || row.release_date || row.releasedate),
        poster: posterFile(row.stream_icon || row.cover), ext: extension(row.container_extension),
        added: Number(row.added) || 0, modified: row.last_modified ? String(row.last_modified) : null,
        adult: String(row.is_adult) === "1" || [row.category_id, ...(Array.isArray(row.category_ids) ? row.category_ids : [])].some((x) => adultCategories.has(String(x))) ? 1 : 0,
      });
    }
    return out;
  }

  // Lists with the same numbers and names are the same catalogue: read and identified once.
  assign(source, rows, type) {
    const step = Math.max(1, Math.floor(rows.length / 2000)), sample = rows.filter((_, i) => i % step === 0);
    const find = this.db.prepare("SELECT raw FROM entry WHERE catalogue_id = ? AND kind = ? AND remote_id = ?");
    const share = (id) => sample.filter((x) => find.get(id, type, x.id)?.raw === x.raw).length / sample.length;
    const ids = this.db.prepare("SELECT id FROM catalogue").all().map((x) => x.id).sort((a, b) => (b === source.catalogue_id) - (a === source.catalogue_id));
    let id = ids.find((x) => share(x) >= 0.9);
    if (!id) id = Number(this.db.prepare("INSERT INTO catalogue (created_at) VALUES (?)").run(this.now()).lastInsertRowid);
    if (id !== source.catalogue_id) this.db.prepare("UPDATE source SET catalogue_id = ?, episodes_ok = 0 WHERE id = ?").run(id, source.id);
    return id;
  }

  // A prefix counts as a language or section only when the catalogue uses it often.
  prefixes(catalogueId, rows) {
    const key = `prefixes:${catalogueId}`, known = new Set(getSetting(this.db, key, [])), seen = new Map();
    for (const row of rows) { const label = prefixOf(row.raw)?.label; if (label) seen.set(label, (seen.get(label) || 0) + 1); }
    const needed = Math.min(20, Math.max(2, rows.length * 0.005));
    for (const [label, n] of seen) if (n >= needed) known.add(label);
    known.delete(OTHER);
    setSetting(this.db, key, [...known]);
    for (const x of LANGUAGES) known.add(x);
    known.add(OTHER); // a bare "4K |" is still a prefix
    return known;
  }

  async merge(source, kind, rows, pass, firstPass) {
    const cat = source.catalogue_id, known = this.prefixes(cat, rows);
    const get = this.db.prepare("SELECT id, raw, lang, key, year, uhd, run, state, modified FROM entry WHERE catalogue_id = ? AND kind = ? AND remote_id = ?");
    const add = this.db.prepare(`INSERT INTO entry (catalogue_id, kind, remote_id, raw, lang, name, key, year, uhd, poster, ext, added, modified, adult, run)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const touch = this.db.prepare("UPDATE entry SET run = ?, missing_since = NULL, modified = ?, adult = ?, poster = COALESCE(?, poster) WHERE id = ?");
    const rename = this.db.prepare("UPDATE entry SET raw = ?, lang = ?, name = ?, key = ?, year = ?, uhd = ?, ext = ? WHERE id = ?");
    const others = this.db.prepare("SELECT id FROM source WHERE catalogue_id = ? AND id <> ?").all(cat, source.id);
    const lacks = this.db.prepare("INSERT OR IGNORE INTO absent VALUES (?, ?, ?)");
    for (let at = 0; at < rows.length; at += 2000) {
      transaction(this.db, () => {
        for (const row of rows.slice(at, at + 2000)) {
          const old = get.get(cat, kind, row.id);
          if (old && old.raw === row.raw) { touch.run(pass, row.modified, row.adult, row.poster, old.id); if (old.state === "held" && row.modified && row.modified !== old.modified) this.reset(old.id); continue; }
          // Another list of this run gives this number to a different title: this list does not have it.
          if (old && old.run >= firstPass) continue;
          const p = parseName(row.raw, known), year = p.year || row.year;
          if (!old) {
            add.run(cat, kind, row.id, row.raw, p.lang, p.name, p.key, year, p.uhd ? 1 : 0, row.poster, row.ext, row.added, row.modified, row.adult, pass);
            for (const o of others) lacks.run(o.id, kind, row.id);
            continue;
          }
          rename.run(row.raw, p.lang, p.name, p.key, year, p.uhd ? 1 : 0, row.ext, old.id);
          touch.run(pass, row.modified, row.adult, row.poster, old.id);
          // The number now belongs to something else: forget what it was.
          if (p.key !== old.key || p.lang !== old.lang || !near(year, old.year) || old.state === "held") this.reset(old.id);
        }
      });
      await breathe();
    }
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM absent WHERE source_id = ? AND kind = ?").run(source.id, kind);
      this.db.prepare("INSERT INTO absent SELECT ?, kind, remote_id FROM entry WHERE catalogue_id = ? AND kind = ? AND run <> ?").run(source.id, cat, kind, pass);
    });
  }

  reset(entryId) {
    this.db.prepare("DELETE FROM stream WHERE entry_id = ?").run(entryId);
    this.db.prepare("DELETE FROM health WHERE entry_id = ?").run(entryId);
    this.db.prepare("UPDATE entry SET state = 'new', reason = NULL, title_id = NULL, checked = NULL, checked_at = NULL, pick = 1 WHERE id = ?").run(entryId);
  }

  // Film numbers are compared for every title. Episode numbers only appear in the details, so a few series are compared.
  async verifyEpisodes(catalogueId) {
    const lists = this.db.prepare("SELECT id, episodes_ok ok FROM source WHERE catalogue_id = ? AND enabled = 1 AND series > 0 ORDER BY episodes_ok DESC, ord").all(catalogueId).filter((x) => this.logins.has(x.id));
    if (!lists.length || lists.every((x) => x.ok)) return;
    const mark = (id) => this.db.prepare("UPDATE source SET episodes_ok = 1 WHERE id = ?").run(id);
    const stored = this.db.prepare(`SELECT e.id, e.remote_id FROM entry e WHERE e.catalogue_id = ? AND e.kind = 'series' AND e.state = 'ok' AND e.missing_since IS NULL
      AND EXISTS (SELECT 1 FROM stream s WHERE s.entry_id = e.id) ORDER BY e.id DESC LIMIT 5`).all(catalogueId);
    const ask = async (list, id) => new Set((await this.api.fetchSeries(this.logins.get(list), id, this.call)).episodes.map((x) => x.id));
    const same = (a, b) => { const [s, l] = a.size < b.size ? [a, b] : [b, a]; return s.size > 0 && [...s].filter((x) => l.has(x)).length >= s.size * 0.9; };
    let reference = lists.find((x) => x.ok)?.id;
    if (!reference && !stored.length) { reference = lists[0].id; mark(reference); lists[0].ok = 1; }
    const series = stored.length ? stored : this.db.prepare("SELECT id, remote_id FROM entry WHERE catalogue_id = ? AND kind = 'series' AND missing_since IS NULL ORDER BY added DESC LIMIT 5").all(catalogueId);
    let answered = false;
    for (const list of lists) {
      if (list.ok) continue;
      let good = 0, bad = 0;
      for (const row of series) {
        try {
          const expected = stored.length ? new Set(this.db.prepare("SELECT remote_id FROM stream WHERE entry_id = ?").all(row.id).map((x) => x.remote_id)) : await ask(reference, row.remote_id);
          if (!expected.size) continue;
          if (same(expected, await ask(list.id, row.remote_id))) good += 1; else bad += 1;
          answered = true;
        } catch { /* no answer proves nothing */ }
      }
      if (good && !bad) { mark(list.id); reference ||= list.id; }
    }
    if (!reference && answered) {
      // None of the remaining lists uses the stored episode numbers: read the series again from the first one.
      transaction(this.db, () => { for (const { id } of this.db.prepare("SELECT id FROM entry WHERE catalogue_id = ? AND kind = 'series' AND state = 'ok'").all(catalogueId)) this.reset(id); });
      mark(lists[0].id);
    }
  }

  // Spread the first titles over all languages in proportion, newest first; other versions of a known title go first.
  order() {
    transaction(this.db, () => {
      this.db.prepare(`UPDATE entry SET pick = r.x FROM (SELECT id, CAST(row_number() OVER (PARTITION BY kind, lang ORDER BY added DESC, id) AS REAL) / COUNT(*) OVER (PARTITION BY kind, lang) x
        FROM entry WHERE state = 'new') r WHERE entry.id = r.id`).run();
      this.db.prepare(`UPDATE entry SET pick = -1 WHERE state = 'new' AND EXISTS (SELECT 1 FROM title t WHERE t.kind = entry.kind AND t.lang = entry.lang AND t.key = entry.key)`).run();
    });
  }

  // ---- identification ------------------------------------------------------
  next(kind, settings) {
    const langs = settings.languages ? settings.languages.split(",") : [];
    const row = this.db.prepare(`SELECT * FROM entry WHERE kind = ? AND state = 'new' AND missing_since IS NULL AND adult <= ? AND (checked_at IS NULL OR checked_at < ?)
      ${langs.length ? `AND lang IN (${langs.map(() => "?").join(",")})` : ""} ORDER BY pick LIMIT 1`).get(kind, this.options.includeAdult ? 1 : 0, this.now() - 6 * HOUR, ...langs);
    if (!row) return null;
    const target = kind === "movie" ? settings.targetMovies : settings.targetSeries;
    return row.pick < 0 || this.titles[kind] < target ? row : null;
  }

  // One provider request. Returns false when there is nothing to do.
  async step(settings = this.settings()) {
    let entry = null;
    while (!entry && this.refreshQueue.length) entry = this.db.prepare("SELECT * FROM entry WHERE id = ? AND state = 'ok' AND missing_since IS NULL").get(this.refreshQueue.shift());
    // Films and series take turns, so both grow from the start.
    const kinds = (this.kindTurn = !this.kindTurn) ? ["movie", "series"] : ["series", "movie"];
    entry ||= this.next(kinds[0], settings) || this.next(kinds[1], settings);
    if (!entry) return false;
    this.activity = `identifying titles (${this.titles.movie} films, ${this.titles.series} series so far)`;
    const seen = this.db.prepare("UPDATE entry SET checked = ?, checked_at = ? WHERE id = ?");
    const login = this.member(entry.catalogue_id, entry.kind, entry.remote_id);
    if (!login) { seen.run(null, this.now(), entry.id); return true; }
    try {
      const details = entry.kind === "movie" ? await this.api.fetchMovie(login, entry.remote_id, this.call) : await this.api.fetchSeries(login, entry.remote_id, this.call);
      await this.identify(entry, details);
      this.failures = 0;
      this.lastError = null;
    } catch (error) {
      seen.run(null, this.now(), entry.id);
      this.failures = (this.failures || 0) + 1;
      this.lastError = error.message;
      if (this.failures >= 3) { this.pauseUntil = this.now() + 10 * 60_000; this.failures = 0; }
    }
    return true;
  }

  async identify(entry, details) {
    if (entry.state === "ok") return this.refreshEpisodes(entry, details);
    const facts = providerFacts(details.info, details.data);
    const decision = entry.kind === "series" && !details.episodes.length ? { state: "held", reason: "no episodes" }
      : this.tmdb && entry.key ? await this.tmdb.verify(entry, facts) : decide(entry, facts);
    transaction(this.db, () => {
      const result = decision.state === "ok" ? this.attach(entry, decision, details) : decision;
      this.db.prepare("UPDATE entry SET state = ?, reason = ?, title_id = ?, checked = ?, checked_at = ? WHERE id = ?")
        .run(result.state, result.reason || null, result.titleId || null, entry.modified, this.now(), entry.id);
    });
  }

  attach(entry, d, details) {
    const { kind, lang, key } = entry;
    let title = d.tmdbId ? this.db.prepare("SELECT * FROM title WHERE kind = ? AND lang = ? AND tmdb_id = ?").get(kind, lang, d.tmdbId) : null;
    if (title && d.basis !== "tmdb" && title.key !== key && (!near(title.year, d.year) || similarity(title.name, entry.name) < 0.5)) {
      return { state: "held", reason: "provider ID is already used by another title" };
    }
    title ||= this.db.prepare(`SELECT * FROM title WHERE kind = ? AND lang = ? AND key = ? AND (tmdb_id IS NULL OR ? IS NULL) AND abs(COALESCE(year, 0) - ?) <= 1 ORDER BY tmdb_id IS NULL LIMIT 1`)
      .get(kind, lang, key, d.tmdbId, d.year || 0);
    if (!title) {
      title = { id: newId(), folder: titleFolder(d) };
      if (this.db.prepare("SELECT 1 FROM title WHERE kind = ? AND lang = ? AND folder = ?").get(kind, lang, title.folder)) return { state: "held", reason: "same folder name as another title" };
      this.db.prepare("INSERT INTO title VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(title.id, kind, lang, key, d.tmdbId, d.name, d.year, title.folder, d.basis, this.now());
      this.titles[kind] += 1;
      // Fetch the other versions (such as 4K) of this title next, so they end up in the same place.
      this.db.prepare("UPDATE entry SET pick = -1 WHERE kind = ? AND lang = ? AND key = ? AND state = 'new'").run(kind, lang, key);
    }
    if (kind === "movie") this.addStream(title.id, entry, -1, -1, null, entry.remote_id, extension(details.data?.container_extension || entry.ext));
    else for (const x of details.episodes) this.addStream(title.id, entry, x.season, x.episode, episodeName(x.title, entry.name), x.id, extension(x.ext));
    return { state: "ok", titleId: title.id };
  }

  addStream(titleId, entry, season, episode, name, remoteId, ext) {
    this.db.prepare("INSERT OR IGNORE INTO playable VALUES (?, ?, ?, ?, ?)").run(newId(), titleId, season, episode, name);
    const { id } = this.db.prepare("SELECT id FROM playable WHERE title_id = ? AND season = ? AND episode = ?").get(titleId, season, episode);
    // Normal versions first, 4K as the reserve: it plays on more devices and needs less bandwidth.
    this.db.prepare("INSERT OR IGNORE INTO stream VALUES (?, ?, ?, ?, ?, NULL)").run(id, entry.id, remoteId, ext, entry.uhd);
  }

  refreshEpisodes(entry, details) {
    transaction(this.db, () => {
      const old = this.db.prepare("SELECT playable_id, remote_id FROM stream WHERE entry_id = ?").all(entry.id);
      const now = new Set(details.episodes.map((x) => x.id));
      if (now.size >= old.length * 0.5) {
        // Renumbered or removed episodes: drop the old link before adding the new one.
        const drop = this.db.prepare("DELETE FROM stream WHERE entry_id = ? AND playable_id = ? AND remote_id = ?");
        const at = this.db.prepare("SELECT season, episode FROM playable WHERE id = ?");
        const wanted = new Set(details.episodes.map((x) => `${x.id}|${x.season}|${x.episode}`));
        for (const row of old) { const p = at.get(row.playable_id); if (!wanted.has(`${row.remote_id}|${p.season}|${p.episode}`)) drop.run(entry.id, row.playable_id, row.remote_id); }
        for (const x of details.episodes) this.addStream(entry.title_id, entry, x.season, x.episode, episodeName(x.title, entry.name), x.id, extension(x.ext));
      }
      this.db.prepare("UPDATE entry SET checked = ?, checked_at = ? WHERE id = ?").run(entry.modified, this.now(), entry.id);
    });
  }

  // ---- which titles the provider really sends ------------------------------
  // Due again first, then titles never asked for: the chosen languages, plus a few from anywhere to compare with.
  toCheck({ sources = [], limit = 25 } = {}) {
    const now = this.now(), settings = this.settings(), usable = new Set(sources), picked = new Map();
    const columns = "e.id, e.kind, e.catalogue_id, e.remote_id, e.title_id", valid = "e.state = 'ok' AND e.missing_since IS NULL";
    const add = (rows) => { for (const x of rows) if (picked.size < limit) picked.set(x.id, x); };
    const all = (sql, ...args) => this.db.prepare(sql).all(...args);
    const fresh = (kind, langs, n) => all(`SELECT ${columns} FROM entry e WHERE e.kind = ? AND ${valid} ${langs.length ? `AND e.lang IN (${langs.map(() => "?").join(",")})` : ""}
      AND NOT EXISTS (SELECT 1 FROM health h WHERE h.entry_id = e.id) LIMIT ?`, kind, ...langs, n);
    const from = Math.floor(Math.random() * ((this.db.prepare("SELECT MAX(id) n FROM entry").get().n || 0) + 1));
    const mixed = all(`SELECT ${columns} FROM entry e WHERE e.id >= ? AND ${valid} AND NOT EXISTS (SELECT 1 FROM health h WHERE h.entry_id = e.id AND h.state = 'refused') ORDER BY e.id LIMIT 5`, from);
    const main = limit - mixed.length, langs = settings.checkFirst ? settings.checkFirst.split(",") : [];
    const due = all(`SELECT ${columns} FROM health h JOIN entry e ON e.id = h.entry_id WHERE h.next_at <= ? AND ${valid} ORDER BY h.next_at LIMIT ?`, now, main);
    const rows = [...due];
    for (const [kind, only] of [...(langs.length ? [["movie", langs], ["series", langs]] : []), ["movie", []], ["series", []]]) if (rows.length < main) rows.push(...fresh(kind, only, main - rows.length));
    if (!rows.length) return [];
    add(rows);
    add(mixed);
    const lists = this.db.prepare(`SELECT s.id FROM source s WHERE s.catalogue_id = ? AND s.enabled = 1 AND (? = 'movie' OR s.episodes_ok = 1)
      AND NOT EXISTS (SELECT 1 FROM absent a WHERE a.source_id = s.id AND a.kind = ? AND a.remote_id = ?) ORDER BY s.ord`);
    const streams = this.db.prepare("SELECT remote_id id, ext FROM stream WHERE entry_id = ? ORDER BY playable_id");
    const out = [];
    for (const x of picked.values()) {
      const found = streams.all(x.id), on = lists.all(x.catalogue_id, x.kind, x.kind, x.remote_id).map((s) => s.id).filter((id) => usable.has(id));
      // Nothing to ask for now: look again in a day.
      if (!found.length || !on.length) { this.mark(x.id, "unknown", now + DAY); continue; }
      // One good episode is enough for a series. Only when three of them are refused does the series count as refused.
      const some = [...new Set([0, found.length >> 1, found.length - 1])].map((i) => ({ ...found[i] }));
      out.push({ entryId: x.id, titleId: x.title_id, kind: x.kind, sources: on, streams: some });
    }
    return out;
  }

  // An unclear answer changes nothing that is already known, only when to ask again.
  mark(entryId, state, next) {
    this.db.prepare(`INSERT INTO health (entry_id, state, checked_at, next_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (entry_id) DO UPDATE SET next_at = excluded.next_at`).run(entryId, state, this.now(), next);
  }

  checked({ results = [] }) {
    const now = this.now();
    transaction(this.db, () => {
      for (const { entryId, titleId, result } of results) {
        // The number may belong to another title by now.
        if (!this.db.prepare("SELECT 1 FROM entry WHERE id = ? AND title_id = ? AND state = 'ok'").get(entryId, titleId)) continue;
        if (result === "unknown") { this.mark(entryId, "unknown", now + 6 * HOUR); continue; }
        const old = this.db.prepare("SELECT refused_since since, hidden FROM health WHERE entry_id = ?").get(entryId);
        const since = result === "refused" ? old?.since ?? now : null;
        // Hidden only when it is still refused most of a day later.
        const hidden = since !== null && (old?.hidden || now - since >= 20 * HOUR) ? 1 : 0;
        const next = result === "ok" ? now + (30 + (entryId % 10)) * DAY : hidden ? now + 7 * DAY : since + 20 * HOUR;
        this.db.prepare("INSERT OR REPLACE INTO health VALUES (?, ?, ?, ?, ?, ?)").run(entryId, result, since, hidden, now, next);
        if (hidden !== (old?.hidden || 0)) this.visibilityChanged = true;
      }
    });
    return { saved: results.length };
  }

  // Somebody pressed play and it was refused: check that title next.
  suspect({ entryIds = [] }) {
    for (const id of entryIds) this.mark(id, "unknown", 0);
  }

  health() {
    const n = this.db.prepare(`SELECT COUNT(*) FILTER (WHERE state <> 'unknown') checked, COUNT(*) FILTER (WHERE state = 'refused' AND hidden = 0) once, COUNT(*) FILTER (WHERE hidden = 1) hidden FROM health`).get();
    return { ...n, total: this.db.prepare("SELECT COUNT(*) n FROM entry WHERE state = 'ok' AND missing_since IS NULL").get().n };
  }

  // ---- publishing ----------------------------------------------------------
  async publish(options) {
    const activity = this.activity;
    this.activity = "writing library files";
    const result = await this.library.publish(options);
    setSetting(this.db, "last_publish", { at: this.now(), ...result });
    this.unpublished = 0;
    this.visibilityChanged = false;
    this.activity = activity;
    return result;
  }

  // ---- main loop -----------------------------------------------------------
  async run({ wait }) {
    let sourcesAt = 0, publishedAt = 0, needSync = false;
    this.unpublished = 0;
    this.visibilityChanged = true; // a restart may have come between hiding a title and removing its file
    for (;;) {
      let delay = 30_000;
      try {
        if (this.now() - sourcesAt > 5 * 60_000) { needSync = await this.refreshSources() || needSync; sourcesAt = this.now(); }
        const settings = this.settings();
        const due = this.syncRequested || needSync || this.now() > getSetting(this.db, "next_sync", 0);
        if (this.removalAllowed) { this.removalAllowed = false; await this.publish({ allowRemoval: true }); }
        if (this.hidingAllowed) { this.hidingAllowed = false; await this.publish({ allowHiding: true }); }
        if (!settings.running) this.activity = "stopped";
        else if (this.pauseUntil > this.now()) this.activity = "waiting before the next try";
        else if (due && this.logins.size) {
          this.syncRequested = needSync = false;
          await this.sync();
          await this.publish();
          delay = 0;
        } else if (await this.step(settings)) { this.unpublished += 1; delay = this.options.detailDelayMs; }
        else this.activity = "up to date";
        if (this.unpublished && (this.unpublished >= 300 || delay === 30_000 || this.now() - publishedAt > 5 * 60_000) || (settings.running && this.visibilityChanged && this.now() - publishedAt > HOUR)) { await this.publish(); publishedAt = this.now(); }
      } catch (error) {
        this.lastError = error.message;
        this.activity = "waiting after an error";
        this.log(`VOD builder: ${error.message}`);
        this.pauseUntil = this.now() + 5 * 60_000;
      }
      if (await wait(delay) === "stop") return;
    }
  }
}
