import assert from "node:assert/strict";
import test from "node:test";
import { config } from "../src/config.js";
import { connectVod, forwardToVod, vodKeyAllowed, vodProviders } from "../src/vod.js";

test("the VOD key must be set and equal", () => {
  assert.equal(vodKeyAllowed("", ""), false);
  assert.equal(vodKeyAllowed(undefined, "secret"), false);
  assert.equal(vodKeyAllowed("secre", "secret"), false);
  assert.equal(vodKeyAllowed("secret", "secret"), true);
});

test("only lists with an Xtream login can offer films", () => {
  const { sources } = vodProviders({ sources: [
    { id: "a", name: "A", url: "http://tv.test:8080/sub/get.php?username=u&password=p%26&type=m3u_plus" },
    { id: "b", name: "B", url: "http://tv.test/list.m3u", enabled: false },
  ] });
  assert.deepEqual(sources, [
    { id: "a", name: "A", enabled: true, login: { server_url: "http://tv.test:8080/sub", username: "u", password: "p&" } },
    { id: "b", name: "B", enabled: false, login: null },
  ]);
});

test("a wrong service key is not mistaken for a wrong admin key", async () => {
  const answer = await forwardToVod("GET", "/status", null, { fetchImpl: async () => ({ status: 401, json: async () => ({}) }) });
  assert.equal(answer.status, 502);
  assert.equal((await forwardToVod("GET", "/status", null, { fetchImpl: async () => { throw new Error("http://secret"); } })).body.error.includes("secret"), false);
});

test("connecting needs the plugin installed and switched on", async () => {
  const forward = async (method, path, body) => ({ status: 200, body: { method, path, ...body } });
  const client = (plugins) => ({ request: async () => ({ plugins }) });
  await assert.rejects(connectVod({}, { client: client([]), forward }), /not installed/);
  await assert.rejects(connectVod({}, { client: client([{ key: "justone_vod_bridge", enabled: false }]), forward }), /not switched on/);
  const ready = client([{ key: "justone_vod_bridge", enabled: true, settings: { key: config.vod.key } }]);
  assert.deepEqual(await connectVod({ apply: "yes" }, { client: ready, forward }), { method: "POST", path: "/connect", apply: false });
});
