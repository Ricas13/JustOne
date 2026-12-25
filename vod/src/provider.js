// Catalogue calls to the provider. None of them uses a stream connection.
export class ProviderError extends Error {}

const MAX_INDEX = 1024 * 1024 * 1024;

async function readJson(response, limit) {
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > limit) throw new ProviderError("answer too large");
    parts.push(part);
  }
  const text = Buffer.concat(parts).toString("utf8");
  try { return JSON.parse(text); } catch { throw new ProviderError("unusable answer"); }
}

// Errors carry a short reason only: fetch errors can contain the address and with it the login.
export async function callProvider(login, action, params = {}, { userAgent, timeoutMs = 20000, limit = 32 * 1024 * 1024 } = {}) {
  const url = new URL(`${login.server_url.replace(/\/+$/, "")}/player_api.php`);
  for (const [k, v] of Object.entries({ username: login.username, password: login.password, action, ...params })) url.searchParams.set(k, v);
  try {
    const response = await fetch(url, { headers: { "user-agent": userAgent }, signal: AbortSignal.timeout(timeoutMs) });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new ProviderError(`answer ${response.status}`);
    }
    return await readJson(response, limit);
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(error.name === "TimeoutError" ? "no answer in time" : "not reachable");
  }
}

export async function fetchIndex(login, kind, options) {
  const rows = await callProvider(login, kind === "movie" ? "get_vod_streams" : "get_series", {}, { ...options, timeoutMs: 5 * 60_000, limit: MAX_INDEX });
  if (!Array.isArray(rows)) throw new ProviderError("unusable answer");
  return rows;
}

export async function fetchAdultCategories(login, kind, options) {
  const rows = await callProvider(login, kind === "movie" ? "get_vod_categories" : "get_series_categories", {}, options);
  return new Set((Array.isArray(rows) ? rows : []).filter((x) => /\b(?:adults?|xxx|porn\w*|18\s*\+)(?!\w)|\+\s*18\b/i.test(String(x?.category_name))).map((x) => String(x.category_id)));
}

const object = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});

export async function fetchMovie(login, id, options) {
  const data = object(await callProvider(login, "get_vod_info", { vod_id: id }, options));
  return { info: object(data.info), data: object(data.movie_data) };
}

export async function fetchSeries(login, id, options) {
  const data = object(await callProvider(login, "get_series_info", { series_id: id }, options));
  const groups = data.episodes && typeof data.episodes === "object" ? Object.entries(data.episodes) : [];
  const episodes = [];
  for (const [season, rows] of groups) {
    for (const row of Array.isArray(rows) ? rows : Object.values(object(rows))) {
      const s = Number(row?.season ?? (Array.isArray(data.episodes) ? row?.season : season)), e = Number(row?.episode_num);
      if (row?.id == null || !Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e < 0) continue;
      episodes.push({ id: String(row.id), season: s, episode: e, title: String(row.title ?? ""), ext: row.container_extension });
    }
  }
  return { info: object(data.info), episodes };
}
