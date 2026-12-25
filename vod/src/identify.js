// Decides which film or series an entry is. Uncertain ones are held back with a reason, never guessed.
import { compareKey, posterFile, similarity, yearIn } from "./names.js";

const positiveId = (value) => (/^[1-9]\d{0,9}$/.test(String(value ?? "").trim()) ? Number(value) : null);

export function providerFacts(info, data = {}) {
  return {
    tmdbId: positiveId(info.tmdb_id) || positiveId(info.tmdb) || positiveId(data.tmdb_id) || positiveId(data.tmdb),
    year: yearIn(info.releasedate || info.releaseDate || info.release_date) || yearIn(data.year) || yearIn(info.year),
    names: [info.name, info.o_name, info.title].filter((x) => typeof x === "string" && x.trim()),
    poster: posterFile(info.movie_image) || posterFile(info.cover_big) || posterFile(info.cover),
  };
}

const near = (a, b) => !a || !b || Math.abs(a - b) <= 1;

// Without TMDB access: the provider's ID counts only while nothing it says contradicts the title.
export function decide(entry, facts) {
  if (!entry.key) return { state: "held", reason: "no readable name" };
  const year = facts.year || entry.year;
  if (facts.tmdbId) {
    if (!near(entry.year, facts.year)) return { state: "held", reason: "provider details give another year" };
    return { state: "ok", tmdbId: facts.tmdbId, name: entry.name, year: entry.year || year, basis: "provider" };
  }
  // Name and year are enough for the media server to look the title up by itself.
  if (year && near(entry.year, facts.year)) return { state: "ok", tmdbId: null, name: entry.name, year: entry.year || year, basis: "name" };
  return { state: "held", reason: year ? "provider details give another year" : "no ID and no year" };
}

export class Tmdb {
  constructor({ key, url, fetchImpl = fetch }) { Object.assign(this, { key, url, fetch: fetchImpl }); }

  async get(path, params = {}) {
    const url = new URL(`${this.url}${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const bearer = this.key.length > 60;
    if (!bearer) url.searchParams.set("api_key", this.key);
    for (let attempt = 0; ; attempt += 1) {
      let response;
      try {
        response = await this.fetch(url, { headers: bearer ? { authorization: `Bearer ${this.key}` } : {}, signal: AbortSignal.timeout(15000) });
      } catch { throw new Error("TMDB not reachable"); }
      if (response.status === 404) return null;
      if (response.status === 429 && attempt < 5) { await new Promise((k) => setTimeout(k, 2000 * (attempt + 1))); continue; }
      if (response.status !== 200) throw new Error(`TMDB answer ${response.status}`);
      return response.json();
    }
  }

  static read(kind, row) {
    const list = (x, field) => (x?.[field] || x?.results || []);
    return {
      id: row.id,
      name: kind === "movie" ? row.title : row.name,
      names: [row.title, row.original_title, row.name, row.original_name,
        ...list(row.alternative_titles, "titles").map((x) => x.title),
        ...list(row.translations, "translations").map((x) => x.data?.title || x.data?.name)].filter(Boolean),
      year: yearIn(kind === "movie" ? row.release_date : row.first_air_date),
      poster: String(row.poster_path || "").replace(/^\//, "") || null,
    };
  }

  // TMDB is an independent check: the ID must lead to a title with the same name, or the same poster.
  async verify(entry, facts) {
    const kind = entry.kind === "movie" ? "movie" : "tv";
    const posters = [entry.poster, facts.poster].filter(Boolean);
    const agrees = (t) => {
      const year = near(entry.year || facts.year, t.year);
      const name = t.names.some((n) => compareKey(n) === entry.key);
      const poster = posters.includes(t.poster);
      return (name && year) || (poster && (year || name)) || (year && Boolean(entry.year) && t.names.some((n) => similarity(n, entry.name) === 1 && similarity(entry.name, n) === 1 && entry.name.split(" ").length > 2));
    };
    const accept = (t) => ({ state: "ok", tmdbId: t.id, name: t.name || entry.name, year: t.year || entry.year || facts.year, basis: "tmdb" });
    if (facts.tmdbId) {
      const row = await this.get(`/${kind}/${facts.tmdbId}`, { append_to_response: "alternative_titles,translations" });
      if (row) {
        const t = Tmdb.read(kind, row);
        if (agrees(t)) return accept(t);
      }
    }
    const year = entry.year || facts.year;
    const found = await this.get(`/search/${kind}`, { query: entry.name, ...(year ? { [kind === "movie" ? "year" : "first_air_date_year"]: year } : {}) });
    const rows = (found?.results || []).map((row) => Tmdb.read(kind, row));
    const byPoster = rows.filter((t) => posters.includes(t.poster));
    if (byPoster.length === 1) return accept(byPoster[0]);
    const byName = rows.filter((t) => year && t.year === year && t.names.some((n) => compareKey(n) === entry.key));
    if (byName.length === 1) return accept(byName[0]);
    if (facts.tmdbId) return { state: "held", reason: "provider ID belongs to another title" };
    return decide(entry, { ...facts, tmdbId: null });
  }
}
