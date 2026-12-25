// Reads the lists from JustOne. Read-only.
export async function loadProviders({ justoneUrl, key }) {
  let response;
  try {
    response = await fetch(`${justoneUrl}/internal/vod/providers`, { headers: { "x-vod-key": key }, signal: AbortSignal.timeout(15000) });
  } catch { throw new Error("JustOne is not reachable"); }
  if (response.status !== 200) throw new Error(`JustOne answered ${response.status} to the request for its lists`);
  const { sources } = await response.json();
  return sources;
}
