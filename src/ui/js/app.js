import { $, $$, data, emit, esc, icon, num, onData, refreshProgressText, reload, runRefresh, startPolling, toast, ago } from "./core.js";
import { accountAlerts } from "./account.js";
import overview from "./overview.js";
import providers from "./providers.js";
import catalogue from "./catalogue.js";
import epg from "./epg.js";
import dispatcharr from "./dispatcharr.js";
import settings from "./settings.js";

const VIEWS = [overview, providers, catalogue, epg, dispatcharr, settings];
let streamsView = null;
let vodView = null;
let current = null;
let mounted = null;
const actionHandlers = new Map();

const ctx = {
  navigate: (id) => { location.hash = `#/${id}`; },
  setActions(html) { $("#view-actions").innerHTML = html; actionHandlers.clear(); },
  onAction(id, fn) { actionHandlers.set(id, fn); },
};

function allViews() { return [...VIEWS.slice(0, 5), vodView, streamsView, VIEWS[5]].filter(Boolean); }

function renderNav() {
  const alerts = accountAlerts(data.providers?.providers, data.settings?.accountWarnings?.amber ?? 30).filter((a) => a.acc.state !== "expiring" || (a.acc.daysRemaining ?? 99) <= (data.settings?.accountWarnings?.orange ?? 7));
  $("#nav").innerHTML = allViews().map((v) => `<a class="nav-btn" href="#/${v.id}" ${current?.id === v.id ? 'aria-current="page"' : ""} title="${esc(v.title)}">${icon(v.icon)}<span class="nav-label">${esc(v.title)}</span>${v.id === "providers" && alerts.length ? `<span class="badge-dot" title="${alerts.length} account alert${alerts.length === 1 ? "" : "s"}"></span>` : ""}</a>`).join("");
}

function renderTop() {
  const r = data.health?.refresh;
  const chip = $("#refresh-chip");
  if (chip) chip.innerHTML = r?.running ? `<span class="badge green"><span class="spin"></span>&nbsp;${esc(refreshProgressText(r))}</span>` : data.catalog?.generatedAt ? `<span class="badge plain grey">Updated ${esc(ago(data.catalog.generatedAt))}</span>` : "";
  const btn = $("#refresh-catalog");
  if (btn) btn.disabled = Boolean(r?.running);
}

async function show() {
  const id = (location.hash.match(/^#\/([a-z]+)/) || [])[1] || "overview";
  const view = allViews().find((v) => v.id === id) || overview;
  if (current?.id === view.id && mounted) return;
  mounted?.destroy?.();
  current = view;
  $("#page-title").textContent = view.title;
  $("#page-sub").textContent = view.subtitle || "";
  document.title = `${view.title} · JustOne`;
  const main = $("#main");
  const fresh = main.cloneNode(false);
  main.replaceWith(fresh);
  mounted = view.mount(fresh, ctx);
  renderNav();
  $("#app").classList.remove("nav-open");
  $("#scrim").hidden = true;
  window.scrollTo(0, 0);
}

function buildTop() {
  $("#top-actions").innerHTML = `<span id="refresh-chip"></span><span id="view-actions" class="row"></span><button class="btn primary" id="refresh-catalog">${icon("refresh")} Refresh catalogue</button>`;
  $("#top-actions").addEventListener("click", async (event) => {
    const id = event.target.closest("button")?.id;
    if (id === "refresh-catalog") {
      try {
        const s = await runRefresh("/api/refresh", "Catalogue refresh");
        const sm = s.summary || {};
        toast(`Refresh complete: ${num(sm.staticChannels)} normal channels + ${num(sm.events)} standalone events = ${num(sm.channels)} outputs.`);
      } catch (e) { toast(e.message, { bad: true }); }
    } else if (actionHandlers.has(id)) {
      Promise.resolve(actionHandlers.get(id)()).catch((e) => toast(e.message, { bad: true }));
    }
  });
}

function setupChrome() {
  const app = $("#app");
  const collapse = $("#collapse");
  const paint = () => {
    const c = app.classList.contains("collapsed");
    collapse.innerHTML = `${icon(c ? "chevR" : "chevL")}<span class="nav-label">Collapse</span>`;
    collapse.setAttribute("aria-pressed", String(c));
    collapse.setAttribute("aria-label", c ? "Expand sidebar" : "Collapse sidebar");
  };
  if (localStorage.getItem("justone_nav_collapsed") === "1") app.classList.add("collapsed");
  paint();
  collapse.addEventListener("click", () => { app.classList.toggle("collapsed"); localStorage.setItem("justone_nav_collapsed", app.classList.contains("collapsed") ? "1" : "0"); paint(); });
  $("#menu").innerHTML = icon("menu");
  $("#menu").addEventListener("click", () => { app.classList.add("nav-open"); $("#scrim").hidden = false; });
  $("#scrim").addEventListener("click", () => { app.classList.remove("nav-open"); $("#scrim").hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { app.classList.remove("nav-open"); $("#scrim").hidden = true; } });
}

async function boot() {
  setupChrome();
  buildTop();
  window.addEventListener("hashchange", show);
  onData(() => {
    renderNav();
    renderTop();
    try { mounted?.update?.(); } catch (e) { console.error(e); }
  });
  await show();
  await reload();
  if (data.health?.streamProxy?.enabled && !streamsView) {
    // Native stream monitoring only exists in the UI when the proxy is intentionally enabled.
    streamsView = (await import("./streams.js")).default;
    renderNav();
  }
  if (data.health?.vod?.enabled && !vodView) {
    vodView = (await import("./vod.js")).default;
    renderNav();
    if (location.hash === "#/vod") await show();
  }
  startPolling();
  // Follow a refresh that was already running before this page loaded.
  if (data.health?.refresh?.running) runRefresh("/api/refresh", "Catalogue refresh").catch(() => {});
}
boot().catch((e) => { console.error(e); toast(e.message, { bad: true }); });
