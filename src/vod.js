// JustOne's side of the films and TV service: hands it the lists, and passes admin requests on.
import crypto from "node:crypto";
import { config } from "./config.js";
import { DispatcharrClient } from "./dispatcharr.js";
import { deriveXtreamPlayerApiUrl } from "./xtream-account.js";

const BRIDGE = "justone_vod_bridge";
const digest = (value) => crypto.createHash("sha256").update(String(value ?? "")).digest();

export function vodKeyAllowed(given, key = config.vod.key) {
  return Boolean(key) && crypto.timingSafeEqual(digest(given), digest(key));
}

export function vodProviders(state) {
  const sources = (state.sources || []).map((source) => {
    const api = deriveXtreamPlayerApiUrl(source.url);
    let login = null;
    if (api) {
      const url = new URL(api);
      login = {
        server_url: `${url.origin}${url.pathname.replace(/\/player_api\.php$/, "")}`,
        username: url.searchParams.get("username"), password: url.searchParams.get("password"),
      };
    }
    return { id: String(source.id), name: String(source.name || ""), enabled: source.enabled !== false, login };
  });
  return { sources };
}

export async function forwardToVod(method, path, body, { fetchImpl = fetch } = {}) {
  let response;
  try {
    response = await fetchImpl(`${config.vod.url}/api${path}`, {
      method, headers: { "x-vod-key": config.vod.key, "content-type": "application/json" },
      body: body === null ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(75000),
    });
  } catch {
    return { status: 502, body: { error: "The films and TV service is not reachable. Is its container running?" } };
  }
  const data = await response.json().catch(() => ({ error: "unusable answer" }));
  // 401 would make the page ask for the admin key, which is not the problem here.
  if (response.status === 401) return { status: 502, body: { error: "The films and TV service uses a different VOD_KEY." } };
  return { status: response.status, body: data };
}

// Gives the plugin its key, then lets the service create its accounts in Dispatcharr.
export async function connectVod(input, { client = new DispatcharrClient(), forward = forwardToVod } = {}) {
  const { plugins } = await client.request("/api/plugins/plugins/");
  const plugin = (plugins || []).find((x) => x.key === BRIDGE);
  if (!plugin) throw new Error("The plugin \"JustOne VOD bridge\" is not installed in Dispatcharr yet.");
  if (!plugin.enabled) throw new Error("The plugin \"JustOne VOD bridge\" is installed in Dispatcharr but not switched on yet.");
  if (plugin.settings?.key !== config.vod.key) {
    await client.request(`/api/plugins/plugins/${BRIDGE}/settings/`, { method: "POST", body: { settings: { ...plugin.settings, key: config.vod.key } } });
    await new Promise((resolve) => setTimeout(resolve, 6000)); // the plugin rereads its key every 5 seconds
  }
  const answer = await forward("POST", "/connect", { apply: input?.apply === true });
  if (answer.status !== 200) throw new Error(answer.body?.error || `HTTP ${answer.status}`);
  return answer.body;
}
