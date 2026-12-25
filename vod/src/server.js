import crypto from "node:crypto";
import http from "node:http";

const same = (a, b) => { const x = crypto.createHash("sha256").update(String(a)).digest(), y = crypto.createHash("sha256").update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };

function json(res, status, body) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": data.length, "cache-control": "no-store" });
  res.end(data);
}
async function body(req) {
  const parts = [];
  let size = 0;
  for await (const x of req) { size += x.length; if (size > 65536) throw new Error("request too large"); parts.push(x); }
  const value = parts.length ? JSON.parse(Buffer.concat(parts).toString("utf8")) : {};
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function createServer({ key, gateway, api, log = console.log }) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      const play = /^\/v\/([0-9a-f]{24})\/([0-9a-f]{32})\.[a-z0-9]{2,5}$/.exec(url.pathname);
      if (play) return ["GET", "HEAD"].includes(req.method) ? await gateway.handle(req, res, play[1], play[2]) : json(res, 405, { error: "not allowed" });
      if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true });
      if (!url.pathname.startsWith("/api/")) return json(res, 404, { error: "not found" });
      if (!key || !same(req.headers["x-vod-key"] || "", key)) return json(res, 401, { error: "invalid key" });
      const run = api[`${req.method} ${url.pathname}`];
      if (!run) return json(res, 404, { error: "not found" });
      return json(res, 200, await run(req.method === "GET" ? Object.fromEntries(url.searchParams) : await body(req)));
    } catch (error) {
      if (res.headersSent) return res.destroy();
      if (!error.bridge && !(error instanceof SyntaxError)) log(`VOD request: ${error.message}`);
      return json(res, error instanceof SyntaxError ? 400 : 502, { error: error.message });
    }
  });
}
