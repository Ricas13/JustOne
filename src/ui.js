// Serves the admin single-page app (src/ui/**). Static files only: no CDN, no build step.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "ui");
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8" };

function collect(dir, base = "") {
  const out = new Map();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = path.posix.join(base, entry.name);
    if (entry.isDirectory()) { for (const [k, v] of collect(path.join(dir, entry.name), rel)) out.set(k, v); }
    else if (TYPES[path.extname(entry.name)]) out.set(rel, { body: fs.readFileSync(path.join(dir, entry.name), "utf8"), type: TYPES[path.extname(entry.name)] });
  }
  return out;
}

const assets = collect(root);
export const ADMIN_HTML = assets.get("index.html").body;
export const ADMIN_ASSETS = assets;

// Maps a request path (/admin, /admin/app.css, /admin/js/core.js) to an asset, or null.
export function adminAsset(requestPath) {
  const rel = requestPath.replace(/^\/admin\/?/, "") || "index.html";
  if (rel.includes("..")) return null;
  return assets.get(rel) || null;
}
