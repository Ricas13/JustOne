import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

test("adding a playlist fetches account info in the background; providers API never leaks credentials", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "justone-accounts-"));
  process.env.DATA_DIR = dataDir;
  process.env.ADMIN_KEY = "k";
  process.env.DLHD_FILTER_ENABLED = "false";
  process.env.EVENT_CALENDAR_ENABLED = "false";
  const exp = Math.floor(Date.now() / 1000) + 5 * 86400;
  let apiHits = 0;
  const provider = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname.endsWith("player_api.php")) {
      apiHits += 1;
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ user_info: { auth: 1, status: "Active", exp_date: String(exp), active_cons: "1", max_connections: "3" } }));
    }
    res.writeHead(404); res.end();
  });
  const providerPort = await listen(provider);
  const { createAdminServer, accountManager } = await import("../src/server.js");
  const admin = createAdminServer();
  const port = await listen(admin);
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    admin.close(); provider.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const call = async (p, opts = {}) => {
    const r = await fetch(base + p, { ...opts, headers: { "x-admin-key": "k", "content-type": "application/json", ...(opts.headers || {}) }, body: opts.body && JSON.stringify(opts.body) });
    return { status: r.status, body: await r.json() };
  };

  assert.equal((await fetch(`${base}/api/providers`)).status, 401);
  const added = await call("/api/sources", { method: "POST", body: { url: `http://127.0.0.1:${providerPort}/get.php?username=u1&password=topsecret&type=m3u_plus` } });
  assert.equal(added.status, 201);
  await accountManager.refresh().done; // joins the background run or performs one
  const { body } = await call("/api/providers");
  const row = body.providers[0];
  assert.equal(row.accountInfo.state, "expiring");
  assert.equal(row.accountInfo.tone, "orange");
  assert.equal(row.accountInfo.info.maxConnections, 3);
  assert.equal(row.accountInfo.info.activeConnections, 1);
  assert.equal(row.xtream, true);
  assert.doesNotMatch(JSON.stringify(body), /topsecret/);
  assert.ok(apiHits >= 1);

  const before = apiHits;
  await call("/api/providers"); await call("/api/providers");
  assert.equal(apiHits, before, "UI polling must not call the provider");

  const single = await call(`/api/sources/${added.body.id}/account/refresh`, { method: "POST" });
  assert.equal(single.status, 200);
  assert.equal(single.body.account.state, "expiring");
  assert.equal((await call("/api/sources/nope/account/refresh", { method: "POST" })).status, 404);

  assert.equal((await call("/api/settings", { method: "PUT", body: { accountWarnings: { amber: 3, orange: 7 } } })).status, 400);
  assert.equal((await call("/api/settings", { method: "PUT", body: { accountRefreshMinutes: -1 } })).status, 400);
  const saved = await call("/api/settings", { method: "PUT", body: { accountRefreshMinutes: 60, accountWarnings: { amber: 45, orange: 10 } } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body, { accountRefreshMinutes: 60, accountWarnings: { amber: 45, orange: 10 }, scanTimes: ["05:00", "13:00", "21:00"] });
  assert.equal((await call("/api/settings", { method: "PUT", body: { scanTimes: "25:00" } })).status, 400);
  assert.deepEqual((await call("/api/settings", { method: "PUT", body: { scanTimes: "6:30, 20:00" } })).body.scanTimes, ["06:30", "20:00"]);

  const page = await fetch(`${base}/admin`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /JustOne/);
  assert.equal((await fetch(`${base}/admin/js/core.js`)).status, 200);
  assert.equal((await fetch(`${base}/admin/%2e%2e/server.js`)).status, 404);
});
