import test from "node:test";
import assert from "node:assert/strict";
import {
  accountCredentialKey, classifyAccount, createAccountManager, deriveXtreamPlayerApiUrl,
  fetchAccountInfo, normaliseAccountInfo, normaliseWarningDays,
} from "../src/xtream-account.js";

const NOW = Date.parse("2026-06-01T12:00:00Z");
const days = (n) => String(Math.floor((NOW + n * 86_400_000) / 1000));
const okReply = (user_info) => ({ ok: true, status: 200, text: async () => JSON.stringify({ user_info }), body: null });

test("player API URL keeps scheme, port and installation subdirectory", () => {
  assert.equal(
    deriveXtreamPlayerApiUrl("https://provider.example/get.php?username=USER&password=PASS&type=m3u_plus"),
    "https://provider.example/player_api.php?username=USER&password=PASS",
  );
  assert.equal(
    deriveXtreamPlayerApiUrl("http://p.example:8080/panel/playlist.php?username=u&password=p"),
    "http://p.example:8080/panel/player_api.php?username=u&password=p",
  );
  assert.equal(deriveXtreamPlayerApiUrl("https://x.example/list.m3u"), "");
  assert.equal(deriveXtreamPlayerApiUrl("https://x.example/get.php?username=u"), "");
  assert.equal(deriveXtreamPlayerApiUrl("not a url"), "");
});

test("credential key is shared by identical credentials and differs otherwise", () => {
  const a = "https://p.example/get.php?username=u&password=p&type=m3u";
  const b = "https://p.example/get.php?password=p&username=u&output=ts";
  assert.equal(accountCredentialKey(a), accountCredentialKey(b));
  assert.notEqual(accountCredentialKey(a), accountCredentialKey("https://p.example/get.php?username=u&password=other"));
  assert.equal(accountCredentialKey("https://p.example/x.m3u"), "");
});

test("user_info is normalised from strings or numbers", () => {
  const { supported, info } = normaliseAccountInfo({ user_info: {
    auth: 1, status: "Active", exp_date: "1893456000", active_cons: "2", max_connections: 4, created_at: 1600000000, is_trial: "0",
  } });
  assert.equal(supported, true);
  assert.equal(info.auth, true);
  assert.equal(info.expiresAt, "2030-01-01T00:00:00.000Z");
  assert.equal(info.activeConnections, 2);
  assert.equal(info.maxConnections, 4);
  assert.equal(info.isTrial, false);
  assert.equal(info.noExpiry, false);
  assert.equal(normaliseAccountInfo({ foo: 1 }).supported, false);
});

test("missing or malformed expiry is never read as unlimited; explicit null is", () => {
  const missing = normaliseAccountInfo({ user_info: { auth: 1, status: "Active" } }).info;
  const garbage = normaliseAccountInfo({ user_info: { auth: 1, status: "Active", exp_date: "soon" } }).info;
  const zero = normaliseAccountInfo({ user_info: { auth: 1, status: "Active", exp_date: "0" } }).info;
  const explicit = normaliseAccountInfo({ user_info: { auth: 1, status: "Active", exp_date: null } }).info;
  for (const info of [missing, garbage, zero]) {
    assert.equal(info.noExpiry, false);
    assert.equal(classifyAccount({ outcome: "ok", info }, { now: NOW }).state, "unknown");
  }
  assert.equal(garbage.expiryMalformed, true);
  assert.equal(classifyAccount({ outcome: "ok", info: explicit }, { now: NOW }).label, "No expiry");
});

test("expiry thresholds: green, amber, orange, red, expired", () => {
  const tone = (offsetDays, extra = {}) => classifyAccount(
    { outcome: "ok", info: { auth: true, status: "Active", expiresAt: new Date(NOW + offsetDays * 86_400_000).toISOString(), ...extra } },
    { now: NOW },
  );
  assert.equal(tone(60).tone, "green");
  assert.equal(tone(31).tone, "green");
  assert.equal(tone(30).tone, "amber");
  assert.equal(tone(8).tone, "amber");
  assert.equal(tone(7).tone, "orange");
  assert.equal(tone(1).tone, "orange");
  assert.equal(tone(0.5).tone, "red");
  assert.equal(tone(0.5).state, "expiring");
  assert.equal(tone(-1).state, "expired");
  assert.equal(tone(-1).tone, "red");
  assert.equal(tone(10, { status: "Banned" }).state, "disabled");
  assert.equal(tone(10, { auth: false }).state, "auth_failed");
});

test("thresholds are configurable and sanitised", () => {
  assert.deepEqual(normaliseWarningDays({ amber: 45, orange: 10 }), { amber: 45, orange: 10 });
  assert.deepEqual(normaliseWarningDays({ amber: 5, orange: 9 }), { amber: 30, orange: 7 });
  const record = { outcome: "ok", info: { auth: true, status: "Active", expiresAt: new Date(NOW + 40 * 86_400_000).toISOString() } };
  assert.equal(classifyAccount(record, { now: NOW, warn: { amber: 45, orange: 10 } }).tone, "amber");
});

test("fetchAccountInfo maps HTTP and payload outcomes without throwing or leaking credentials", async () => {
  const url = "https://p.example/get.php?username=secretuser&password=secretpass";
  const reply = (status, body) => async () => ({ ok: status < 400, status, text: async () => body, body: null });
  assert.equal((await fetchAccountInfo(url, { fetchImpl: reply(200, JSON.stringify({ user_info: { auth: 1, exp_date: "1893456000", status: "Active" } })) })).outcome, "ok");
  assert.equal((await fetchAccountInfo(url, { fetchImpl: reply(200, JSON.stringify({ user_info: { auth: 0 } })) })).outcome, "auth_failed");
  assert.equal((await fetchAccountInfo(url, { fetchImpl: reply(401, "") })).outcome, "auth_failed");
  assert.equal((await fetchAccountInfo(url, { fetchImpl: reply(200, "<html>nope</html>") })).outcome, "unsupported");
  assert.equal((await fetchAccountInfo(url, { fetchImpl: reply(200, "{}") })).outcome, "unsupported");
  assert.equal((await fetchAccountInfo(url, { fetchImpl: reply(503, "") })).outcome, "unavailable");
  const failed = await fetchAccountInfo(url, { fetchImpl: async () => { throw new Error("connect to https://p.example/player_api.php?username=secretuser&password=secretpass failed"); } });
  assert.equal(failed.outcome, "unavailable");
  assert.doesNotMatch(JSON.stringify(failed), /secretuser|secretpass/);
  assert.equal((await fetchAccountInfo("https://p.example/list.m3u")).outcome, "unsupported");
});

function managerWith(sources, fetchImpl, { store = {}, settings = {}, now = () => NOW } = {}) {
  const state = { sources, settings };
  return {
    store,
    manager: createAccountManager({
      loadState: async () => structuredClone(state),
      loadAccounts: async () => structuredClone(store),
      saveAccounts: async (next) => { for (const k of Object.keys(store)) delete store[k]; Object.assign(store, next); },
      fetchImpl, concurrency: 2, now,
    }),
  };
}
const src = (id, user, extra = {}) => ({ id, name: id, url: `https://p.example/get.php?username=${user}&password=pw`, ...extra });

test("manager dedupes identical credentials and bounds concurrency", async () => {
  let calls = 0; let active = 0; let peak = 0;
  const fetchImpl = async () => {
    calls += 1; active += 1; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 10));
    active -= 1;
    return okReply({ auth: 1, status: "Active", exp_date: days(40) });
  };
  const { manager, store } = managerWith([src("a", "u1"), src("b", "u1"), src("c", "u2"), src("d", "u3"), { id: "e", name: "e", url: "https://x.example/list.m3u" }], fetchImpl);
  await manager.refresh().done;
  assert.equal(calls, 3);
  assert.ok(peak <= 2);
  assert.equal(store.a.info.maxConnections ?? null, null);
  assert.equal(store.a.lastSuccessAt, store.b.lastSuccessAt);
  assert.equal(store.e.outcome, "unsupported");
  const listed = await manager.list();
  assert.equal(listed.accounts.a.state, "active");
  assert.equal(listed.accounts.e.state, "unsupported");
});

test("transient failure keeps last-known-good and marks it stale", async () => {
  let fail = false;
  const fetchImpl = async () => {
    if (fail) throw new Error("socket hang up");
    return okReply({ auth: 1, status: "Active", exp_date: days(20) });
  };
  const { manager, store } = managerWith([src("a", "u1")], fetchImpl);
  await manager.refresh().done;
  const good = store.a.lastSuccessAt;
  fail = true;
  await manager.refresh().done;
  assert.equal(store.a.lastSuccessAt, good);
  assert.equal(store.a.info.status, "Active");
  assert.equal(store.a.lastError, "socket hang up");
  const view = (await manager.list()).accounts.a;
  assert.equal(view.stale, true);
  assert.equal(view.tone, "amber");
});

test("scheduled refresh only touches due accounts; changed credentials are always due", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return okReply({ auth: 1, status: "Active", exp_date: days(40) }); };
  let clock = NOW;
  const { manager, store } = managerWith([src("a", "u1")], fetchImpl, { now: () => clock });
  await manager.refreshDue().done;
  assert.equal(calls, 1);
  clock += 60 * 60_000;
  await manager.refreshDue().done;
  assert.equal(calls, 1, "not due after one hour with a six hour interval");
  clock += 6 * 60 * 60_000;
  await manager.refreshDue().done;
  assert.equal(calls, 2);
  store.a.credKey = "changed";
  await manager.refreshDue().done;
  assert.equal(calls, 3);
});

test("an unreachable account API never throws out of the manager", async () => {
  const { manager } = managerWith([src("a", "u1")], async () => { throw new Error("boom"); });
  const run = manager.refresh();
  await assert.doesNotReject(run.done);
  assert.equal((await manager.list()).accounts.a.outcome, "unavailable");
});
