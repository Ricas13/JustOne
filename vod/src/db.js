import { mkdirSync } from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS catalogue (id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS source (              -- one IPTV list
  id TEXT PRIMARY KEY, name TEXT NOT NULL, ord INTEGER NOT NULL, enabled INTEGER NOT NULL,
  catalogue_id INTEGER REFERENCES catalogue(id), movies INTEGER, series INTEGER,
  episodes_ok INTEGER NOT NULL DEFAULT 0, synced_at INTEGER, error TEXT);
CREATE TABLE IF NOT EXISTS entry (               -- one film or series as a provider lists it
  id INTEGER PRIMARY KEY, catalogue_id INTEGER NOT NULL, kind TEXT NOT NULL, remote_id TEXT NOT NULL,
  raw TEXT NOT NULL, lang TEXT NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL, year INTEGER,
  uhd INTEGER NOT NULL, poster TEXT, ext TEXT, added INTEGER, modified TEXT, adult INTEGER NOT NULL,
  run INTEGER NOT NULL, missing_since INTEGER, pick REAL NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'new', reason TEXT, title_id TEXT, checked TEXT, checked_at INTEGER,
  UNIQUE (catalogue_id, kind, remote_id));
CREATE INDEX IF NOT EXISTS entry_pick ON entry(kind, pick) WHERE state = 'new';
CREATE INDEX IF NOT EXISTS entry_group ON entry(kind, lang, key);
CREATE INDEX IF NOT EXISTS entry_title ON entry(title_id) WHERE title_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS entry_missing ON entry(missing_since) WHERE missing_since IS NOT NULL;
CREATE INDEX IF NOT EXISTS entry_held ON entry(state) WHERE state NOT IN ('new', 'ok');
CREATE TABLE IF NOT EXISTS absent (              -- in the shared catalogue, but not on this list
  source_id TEXT NOT NULL, kind TEXT NOT NULL, remote_id TEXT NOT NULL,
  PRIMARY KEY (source_id, kind, remote_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS health (              -- does the provider really send it
  entry_id INTEGER PRIMARY KEY REFERENCES entry(id), state TEXT NOT NULL, refused_since INTEGER,
  hidden INTEGER NOT NULL DEFAULT 0, checked_at INTEGER NOT NULL, next_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS health_next ON health(next_at);
CREATE INDEX IF NOT EXISTS health_state ON health(state, hidden);
CREATE TABLE IF NOT EXISTS title (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, lang TEXT NOT NULL, key TEXT NOT NULL,
  tmdb_id INTEGER, name TEXT NOT NULL, year INTEGER, folder TEXT NOT NULL, basis TEXT NOT NULL,
  created_at INTEGER NOT NULL, UNIQUE (kind, lang, folder));
CREATE UNIQUE INDEX IF NOT EXISTS title_tmdb ON title(kind, lang, tmdb_id) WHERE tmdb_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS playable (            -- a film or an episode; its id is permanent
  id TEXT PRIMARY KEY, title_id TEXT NOT NULL REFERENCES title(id),
  season INTEGER NOT NULL DEFAULT -1, episode INTEGER NOT NULL DEFAULT -1, name TEXT,
  UNIQUE (title_id, season, episode));
CREATE TABLE IF NOT EXISTS stream (              -- what can be played for it
  playable_id TEXT NOT NULL REFERENCES playable(id), entry_id INTEGER NOT NULL REFERENCES entry(id),
  remote_id TEXT NOT NULL, ext TEXT NOT NULL, rank INTEGER NOT NULL, size INTEGER,
  PRIMARY KEY (playable_id, entry_id, remote_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS stream_entry ON stream(entry_id);
CREATE TABLE IF NOT EXISTS file (
  path TEXT PRIMARY KEY, playable_id TEXT NOT NULL UNIQUE, title_id TEXT NOT NULL,
  root TEXT NOT NULL, written_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS file_recent ON file(root, written_at);
CREATE INDEX IF NOT EXISTS file_title ON file(title_id);
`;

export const databasePath = (dataDir) => path.join(dataDir, "vod.db");

export function openWriter(dataDir) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(databasePath(dataDir));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  return db;
}

// Playback only reads, so a long import can never hold it up.
export function openReader(dataDir) {
  const db = new DatabaseSync(databasePath(dataDir), { readOnly: true });
  db.exec("PRAGMA busy_timeout = 2000;");
  return db;
}

export function transaction(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function getSetting(db, key, fallback = null) {
  const row = db.prepare("SELECT value FROM setting WHERE key = ?").get(key);
  return row ? JSON.parse(row.value) : fallback;
}
export function setSetting(db, key, value) {
  db.prepare("INSERT INTO setting VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
}

export const newId = () => crypto.randomBytes(12).toString("hex");
