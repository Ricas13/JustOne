// Shared helpers for the JustOne admin UI: API client, formatting, icons, modals, toasts, data store.
const KEY_NAME = "justone_admin_key";

export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  playlist: '<path d="M3 6h13M3 12h13M3 18h8"/><circle cx="18" cy="17" r="3"/><path d="M21 17V8l-3-1"/>',
  tv: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/>',
  calendar: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 10h18M8 2v4M16 2v4"/>',
  network: '<circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M12 7.5v4M12 11.5H5v5M12 11.5h7v5"/>',
  sliders: '<path d="M4 6h8M18 6h2M4 12h2M12 12h8M4 18h10M20 18h0"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  activity: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14-4M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14 4M20 20v-4h-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
  power: '<path d="M12 3v9"/><path d="M6.3 6.3a8 8 0 1 0 11.4 0"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.01"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  chevL: '<path d="M15 5l-7 7 7 7"/>',
  chevR: '<path d="M9 5l7 7-7 7"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
};
export const icon = (name) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ""}</svg>`;

/* ---------- formatting ---------- */
export const num = (v) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString() : "—");
export function bytes(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0, x = n;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i += 1; }
  return `${x >= 100 || i === 0 ? Math.round(x) : x.toFixed(1)} ${units[i]}`;
}
export function dateOnly(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "—";
}
export function dateTime(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
}
export function ago(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "never";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
export function minutesLabel(v) {
  const n = Number(v || 0);
  if (!n) return "off";
  if (n % 1440 === 0) return `${n / 1440} day${n === 1440 ? "" : "s"}`;
  if (n % 60 === 0) return `${n / 60} hour${n === 60 ? "" : "s"}`;
  return `${n} min`;
}
export const badge = (tone, label, { plain = false } = {}) => `<span class="badge ${esc(tone)}${plain ? " plain" : ""}">${esc(label)}</span>`;
export const pct = (a, b) => (Number(b) > 0 ? Math.min(100, Math.round((Number(a) / Number(b)) * 100)) : 0);

/* ---------- API ---------- */
export const adminKey = () => sessionStorage.getItem(KEY_NAME) || "";
export const setAdminKey = (v) => (v ? sessionStorage.setItem(KEY_NAME, v) : sessionStorage.removeItem(KEY_NAME));
let keyPrompt = null;

export async function api(path, opts = {}) {
  const run = async () => {
    const headers = { ...(opts.headers || {}), "X-Admin-Key": adminKey() };
    if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    const response = await fetch(path, { ...opts, headers, body: opts.body && typeof opts.body !== "string" ? JSON.stringify(opts.body) : opts.body });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  };
  let { response, data } = await run();
  if (response.status === 401) {
    keyPrompt ||= requestAdminKey().finally(() => { keyPrompt = null; });
    if (await keyPrompt) ({ response, data } = await run());
  }
  if (!response.ok) throw Object.assign(new Error(data.error || `HTTP ${response.status}`), { status: response.status, data });
  return data;
}

export async function requestAdminKey() {
  const values = await formModal({
    title: "Admin key",
    description: "Enter the JustOne ADMIN_KEY. It is kept for this browser tab only.",
    submitLabel: "Save key",
    fields: [{ name: "key", label: "ADMIN_KEY", type: "password", value: adminKey(), required: true, autocomplete: "current-password" }],
  });
  if (!values) return false;
  setAdminKey(values.key.trim());
  return true;
}

/* ---------- toasts ---------- */
export function toast(message, { bad = false, ms = 5200 } = {}) {
  const root = $("#toasts");
  const el = document.createElement("div");
  el.className = `toast ${bad ? "bad" : "good"}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => el.remove(), bad ? ms * 1.6 : ms);
}

/* ---------- modals ---------- */
let modalSeq = 0;
function focusables(root) {
  return $$('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])', root).filter((el) => !el.hidden);
}

// Generic modal. `render` returns inner body HTML; `onSubmit(form)` may return false to keep it open.
export function modal({ title, body = "", submitLabel = "OK", cancelLabel = "Cancel", danger = false, wide = false, hideCancel = false, onOpen, onSubmit } = {}) {
  return new Promise((resolve) => {
    const root = $("#modal-root");
    const previous = document.activeElement;
    const id = `m${++modalSeq}`;
    const back = document.createElement("div");
    back.className = "modal-back";
    back.innerHTML = `<form class="modal${wide ? " wide" : ""}" role="dialog" aria-modal="true" aria-labelledby="${id}-t" novalidate>
      <header><h2 id="${id}-t">${esc(title)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">${icon("x")}</button></header>
      <div class="body">${body}<div class="callout bad" data-error hidden></div></div>
      <footer>${hideCancel ? "" : `<button type="button" class="btn" data-close>${esc(cancelLabel)}</button>`}<button type="submit" class="btn ${danger ? "danger" : "primary"}">${esc(submitLabel)}</button></footer></form>`;
    root.appendChild(back);
    const form = $("form", back);
    const close = (value) => { back.remove(); previous?.focus?.(); resolve(value); };
    back.addEventListener("mousedown", (event) => { if (event.target === back) close(null); });
    back.addEventListener("click", (event) => { if (event.target.closest("[data-close]")) close(null); });
    back.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.stopPropagation(); close(null); return; }
      if (event.key !== "Tab") return;
      const items = focusables(form);
      if (!items.length) return;
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const errorBox = $("[data-error]", form);
      errorBox.hidden = true;
      const submit = $('button[type="submit"]', form);
      submit.disabled = true;
      try {
        const result = onSubmit ? await onSubmit(form) : true;
        if (result === false) return;
        close(result === undefined ? true : result);
      } catch (error) {
        errorBox.textContent = error.message;
        errorBox.hidden = false;
      } finally {
        submit.disabled = false;
      }
    });
    onOpen?.(form);
    (form.querySelector("[autofocus]") || focusables(form).find((el) => !el.matches("[data-close]")) || form).focus();
  });
}

export function confirmModal({ title, message, confirmLabel = "Confirm", danger = false, detail = "" }) {
  return modal({
    title, submitLabel: confirmLabel, danger,
    body: `<p>${esc(message)}</p>${detail ? `<p class="muted">${esc(detail)}</p>` : ""}`,
  }).then((v) => v === true);
}

function fieldHtml(f) {
  const id = `f_${f.name}`;
  const common = `id="${id}" name="${esc(f.name)}"${f.required ? " required" : ""}${f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : ""}${f.autocomplete ? ` autocomplete="${esc(f.autocomplete)}"` : ' autocomplete="off"'}`;
  let control;
  if (f.type === "textarea") control = `<textarea ${common} rows="${f.rows || 6}" spellcheck="false">${esc(f.value ?? "")}</textarea>`;
  else if (f.type === "select") control = `<select ${common}>${f.options.map((o) => `<option value="${esc(o.value)}"${String(o.value) === String(f.value) ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select>`;
  else control = `<input ${common} type="${esc(f.type || "text")}" value="${esc(f.value ?? "")}"${f.min != null ? ` min="${f.min}"` : ""}${f.max != null ? ` max="${f.max}"` : ""}${f.step != null ? ` step="${f.step}"` : ""}>`;
  return `<label class="field${f.wide ? " wide" : ""}" for="${id}"><span>${esc(f.label)}</span>${control}${f.hint ? `<small>${esc(f.hint)}</small>` : ""}</label>`;
}

// Form modal. Resolves with an object of values, or null when cancelled. `validate(values)` may throw.
export function formModal({ title, description = "", fields, submitLabel = "Save", wide = false, validate, submit }) {
  return modal({
    title, submitLabel, wide,
    body: `${description ? `<p class="muted">${esc(description)}</p>` : ""}<div class="field-grid">${fields.map(fieldHtml).join("")}</div>`,
    onSubmit: async (form) => {
      const values = {};
      for (const f of fields) {
        const el = form.elements[f.name];
        values[f.name] = el ? el.value : "";
        if (f.required && !String(values[f.name]).trim()) {
          el.focus();
          throw new Error(`${f.label} is required.`);
        }
      }
      validate?.(values);
      if (submit) await submit(values);
      return values;
    },
  });
}

/* ---------- reactive data store ---------- */
const listeners = new Set();
export const data = { health: null, catalog: null, providers: null, guides: null, refreshConfig: null, settings: null, errors: {} };
export const onData = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const emit = () => listeners.forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } });

async function load(key, path, { quiet = true } = {}) {
  try {
    data[key] = await api(path);
    delete data.errors[key];
  } catch (error) {
    data.errors[key] = error.message;
    if (!quiet) throw error;
  }
}
export const loaders = {
  health: () => load("health", "/health"),
  catalog: () => load("catalog", "/api/catalog"),
  providers: () => load("providers", "/api/providers"),
  guides: () => load("guides", "/api/guides"),
  refreshConfig: () => load("refreshConfig", "/api/refresh/config"),
  settings: () => load("settings", "/api/settings"),
};
export async function reload(keys = Object.keys(loaders)) {
  await Promise.all(keys.map((k) => loaders[k]()));
  emit();
}

// Light polling: /health is cheap and tells us when the catalogue changed; the heavy snapshot
// is only re-downloaded when its generation time moves. Provider account checks never run from here.
let pollTimer = null;
export function startPolling() {
  const tick = async () => {
    const previous = data.catalog?.generatedAt;
    await loaders.health();
    if (data.health?.generatedAt && data.health.generatedAt !== previous) await loaders.catalog();
    if (!document.hidden) await loaders.providers();
    emit();
    const running = data.health?.refresh?.running || data.providers?.accountRefreshRunning;
    pollTimer = setTimeout(tick, document.hidden ? 60_000 : running ? 2000 : 20_000);
  };
  clearTimeout(pollTimer);
  pollTimer = setTimeout(tick, 2000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { clearTimeout(pollTimer); pollTimer = setTimeout(tick, 300); } });
}

export function refreshProgressText(s) {
  const p = s?.progress || {};
  if (!s?.running) return s?.lastError ? `Refresh failed: ${s.lastError}` : "Idle";
  if (s.phase === "loading-dlhd") return "Refreshing DLHD reference…";
  if (s.phase === "scanning-source" || s.phase === "source-error") {
    return `Playlist ${p.sourceIndex || "?"}/${p.sourcesTotal || "?"}: ${s.currentSource || "playlist"}${p.sourceInput ? ` via ${p.sourceInput}` : ""} · ${num(p.rows ?? 0)} rows · ${num(p.matchedInputRows ?? 0)} matched`;
  }
  return `Refreshing: ${s.phase || "working"}…`;
}
export function refreshFraction(s) {
  const p = s?.progress || {};
  if (!s?.running) return null;
  if (p.sourcesTotal) return Math.min(0.95, Math.max(0.03, ((p.sourceIndex || 1) - 1) / p.sourcesTotal + 0.4 / p.sourcesTotal));
  return null;
}

// Starts a catalogue/provider refresh, then follows it until finished.
export async function runRefresh(path, label) {
  const start = await api(path, { method: "POST" });
  toast(start.started ? `${label} started.` : "A refresh is already running; following it.");
  await reload(["health"]);
  while (true) {
    await sleep(1500);
    const status = await api("/api/refresh/status");
    data.health = { ...(data.health || {}), refresh: status };
    emit();
    if (!status.running) {
      await reload();
      if (status.lastError) throw new Error(status.lastError);
      return status;
    }
  }
}

export async function copyText(value) {
  try { await navigator.clipboard.writeText(value); return true; } catch { /* fall through */ }
  const ta = document.createElement("textarea");
  ta.value = value; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  ta.remove();
  return ok;
}

export function pager({ total, page, size }) {
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(1, page), pages);
  return { page: p, pages, from: total ? (p - 1) * size : 0, to: Math.min(total, p * size) };
}
export function pagerHtml(info, total) {
  return `<div class="pager"><span class="num">${total ? `${num(info.from + 1)}–${num(info.to)} of ${num(total)}` : "No rows"}</span>
    <span class="row"><button class="btn sm" data-page="prev" ${info.page <= 1 ? "disabled" : ""}>${icon("chevL")} Prev</button>
    <span class="num">Page ${info.page} / ${info.pages}</span>
    <button class="btn sm" data-page="next" ${info.page >= info.pages ? "disabled" : ""}>Next ${icon("chevR")}</button></span></div>`;
}
