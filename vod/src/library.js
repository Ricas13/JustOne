// Writes the STRM files. Only touches files it wrote itself, and only inside the marked folder.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { filePath, rootOf } from "./paths.js";
import { getSetting, setSetting, transaction } from "./db.js";

export const MARKER = ".justone-vod";
const DAY = 86_400_000;

export function signingKey(dataDir) {
  const file = path.join(dataDir, "signing.key");
  try { return fs.readFileSync(file, "utf8").trim(); } catch (error) { if (error.code !== "ENOENT") throw error; }
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  // The database refers to files signed with this key, so never replace one that already exists.
  fs.writeFileSync(file, `${crypto.randomBytes(32).toString("hex")}\n`, { mode: 0o600, flag: "wx" });
  return fs.readFileSync(file, "utf8").trim();
}
export const sign = (key, id) => crypto.createHmac("sha256", key).update(id).digest("hex").slice(0, 32);

const extension = (value) => (/^[a-z0-9]{2,5}$/i.test(String(value || "")) ? String(value).toLowerCase() : "mp4");

// Not hidden: the provider did not keep refusing it.
const SENT = "NOT EXISTS (SELECT 1 FROM health h WHERE h.entry_id = e.id AND h.hidden = 1)";

export class Library {
  constructor({ db, dir, publicUrl, key, maxNewPerDay, removeAfterDays, now = Date.now }) {
    Object.assign(this, { db, dir: path.resolve(dir), publicUrl, key, maxNewPerDay, removeAfterDays, now });
  }

  content(playableId, ext) { return `${this.publicUrl}/v/${playableId}/${sign(this.key, playableId)}.${extension(ext)}\n`; }

  resolve(relative) {
    const full = path.resolve(this.dir, relative);
    if (!full.startsWith(this.dir + path.sep)) throw new Error("path outside the library");
    return full;
  }

  // A missing marker with files on record means the disk is not mounted: stop before "repairing" it.
  check() {
    const marker = path.join(this.dir, MARKER);
    if (fs.existsSync(marker)) return;
    if (this.db.prepare("SELECT 1 FROM file LIMIT 1").get()) throw new Error("library folder is not the expected one (marker file missing)");
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o755 });
    fs.writeFileSync(marker, "Written by JustOne. Do not delete: it proves that this is the right folder.\n");
  }

  write(relative, content) {
    const full = this.resolve(relative);
    fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o755 });
    const tmp = path.join(path.dirname(full), `.${process.pid}-${crypto.randomBytes(4).toString("hex")}.tmp`);
    fs.writeFileSync(tmp, content, { mode: 0o644 });
    fs.renameSync(tmp, full);
  }

  foreign(relative) {
    try { return !/^https?:\/\/\S+\/v\/[0-9a-f]{24}\/[0-9a-f]{32}\.\w+\s*$/.test(fs.readFileSync(this.resolve(relative), "utf8")); } catch { return false; }
  }

  async publish({ allowRemoval = false, allowHiding = false } = {}) {
    this.check();
    const out = { added: 0, removed: 0, postponed: 0, refused: 0, blocked: 0 };
    if (getSetting(this.db, "public_url") !== this.publicUrl) await this.rewrite();
    await this.add(out);
    await this.remove(out, allowRemoval, allowHiding);
    return out;
  }

  async rewrite() {
    let last = "";
    for (;;) {
      const rows = this.db.prepare(`SELECT f.path, f.playable_id, (SELECT ext FROM stream WHERE playable_id = f.playable_id ORDER BY rank LIMIT 1) ext
        FROM file f WHERE f.path > ? ORDER BY f.path LIMIT 1000`).all(last);
      if (!rows.length) break;
      for (const row of rows) this.write(row.path, this.content(row.playable_id, row.ext));
      last = rows.at(-1).path;
      await new Promise(setImmediate);
    }
    setSetting(this.db, "public_url", this.publicUrl);
  }

  async add(out) {
    const now = this.now(), cutoff = now - this.removeAfterDays * DAY;
    const room = new Map(), counted = new Set();
    const roomFor = (root) => {
      if (!room.has(root)) room.set(root, this.maxNewPerDay - this.db.prepare("SELECT COUNT(DISTINCT title_id) n FROM file WHERE root = ? AND written_at > ?").get(root, now - DAY).n);
      return room.get(root);
    };
    const select = this.db.prepare(`SELECT p.rowid row, p.id, p.season, p.episode, p.name, t.id title_id, t.kind, t.lang, t.folder,
        (SELECT s.ext FROM stream s JOIN entry e ON e.id = s.entry_id
          WHERE s.playable_id = p.id AND (e.missing_since IS NULL OR e.missing_since > ?) AND ${SENT} ORDER BY s.rank LIMIT 1) ext
      FROM playable p JOIN title t ON t.id = p.title_id
      WHERE p.rowid > ? AND NOT EXISTS (SELECT 1 FROM file f WHERE f.playable_id = p.id) ORDER BY p.rowid LIMIT 1000`);
    const insert = this.db.prepare("INSERT INTO file VALUES (?, ?, ?, ?, ?)");
    const taken = this.db.prepare("SELECT 1 FROM file WHERE path = ?");
    for (let last = 0; ;) {
      const rows = select.all(cutoff, last);
      if (!rows.length) break;
      last = rows.at(-1).row;
      transaction(this.db, () => {
        for (const row of rows) {
          if (!row.ext) continue;
          const root = rootOf(row.kind, row.lang);
          if (!counted.has(row.title_id)) {
            // Media servers can fail when tens of thousands of new titles appear in one folder at once.
            if (roomFor(root) <= 0) { out.postponed += 1; continue; }
            room.set(root, room.get(root) - 1);
            counted.add(row.title_id);
          }
          const file = filePath({ kind: row.kind, lang: row.lang, folder: row.folder }, row);
          if (taken.get(file) || this.foreign(file)) { out.refused += 1; continue; }
          this.write(file, this.content(row.id, row.ext));
          insert.run(file, row.id, row.title_id, root, now);
          out.added += 1;
        }
      });
      await new Promise(setImmediate);
    }
  }

  async remove(out, allowRemoval, allowHiding) {
    const cutoff = this.now() - this.removeAfterDays * DAY;
    const found = this.db.prepare(`SELECT f.path, EXISTS (SELECT 1 FROM stream s JOIN entry e ON e.id = s.entry_id
        WHERE s.playable_id = f.playable_id AND (e.missing_since IS NULL OR e.missing_since > ?)) listed
      FROM file f WHERE NOT EXISTS (SELECT 1 FROM stream s JOIN entry e ON e.id = s.entry_id
        WHERE s.playable_id = f.playable_id AND (e.missing_since IS NULL OR e.missing_since > ?) AND ${SENT})`).all(cutoff, cutoff);
    const total = this.db.prepare("SELECT COUNT(*) n FROM file").get().n;
    let gone = found.filter((x) => !x.listed), hidden = found.filter((x) => x.listed);
    if (gone.length > Math.max(50, total * 0.1) && !allowRemoval) { out.blocked = gone.length; gone = []; }
    if (hidden.length) {
      // Still on the lists, but refused. When that is true for a large part of everything, the provider has a problem, not the titles.
      const n = this.db.prepare("SELECT COUNT(*) FILTER (WHERE hidden = 1) hidden, COUNT(*) FILTER (WHERE state <> 'unknown') checked FROM health").get();
      const share = n.hidden / Math.max(1, n.checked);
      if (allowHiding) setSetting(this.db, "hide_limit", Math.min(1, share + 0.1));
      if (n.hidden > 50 && share > getSetting(this.db, "hide_limit", 0.3)) { out.unplayable = hidden.length; hidden = []; }
    }
    const rows = [...gone, ...hidden];
    const drop = this.db.prepare("DELETE FROM file WHERE path = ?");
    for (const row of rows) {
      const full = this.resolve(row.path);
      fs.rmSync(full, { force: true });
      drop.run(row.path);
      out.removed += 1;
      // Only empty folders go, and never a language folder.
      for (let dir = path.dirname(full); path.relative(this.dir, dir).split(path.sep).length > 2; dir = path.dirname(dir)) {
        try { fs.rmdirSync(dir); } catch { break; }
      }
      if (out.removed % 500 === 0) await new Promise(setImmediate);
    }
  }
}
