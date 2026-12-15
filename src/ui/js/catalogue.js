import { $, badge, data, esc, icon, num, pager, pagerHtml, dateTime, ago } from "./core.js";

function epgState(c) {
  const e = c.epg;
  if (c.referenceKind === "event") return { key: "event", tone: "grey", label: "Event" };
  if (!e) return { key: "none", tone: "red", label: "No guide" };
  if (e.generated === "dlhd-linear-schedule") return { key: "dlhd", tone: "amber", label: "DLHD schedule" };
  if (e.guideId && Number(e.realFutureProgrammes || 0) > 0) return { key: "real", tone: Number(e.horizonHours) < 12 ? "orange" : "green", label: `Guide · ${Math.round(Number(e.horizonHours) || 0)}h` };
  if (e.guideId && Number(e.placeholderFutureProgrammes || 0) > 0) return { key: "placeholder", tone: "amber", label: "Placeholder" };
  return { key: "empty", tone: "red", label: "Empty guide" };
}

export default {
  id: "catalogue", title: "Catalogue", icon: "tv", subtitle: "Published channels and their sources",
  mount(root, ctx) {
    const ui = { q: "", kind: "", quality: "", epg: "", page: 1, size: 50 };
    ctx.setActions("");
    root.innerHTML = `<div class="stack"><div class="grid g-kpi" id="c-kpi"></div>
      <div class="toolbar">
        <label class="search">${icon("search")}<input id="c-q" type="search" placeholder="Search channels or groups" aria-label="Search channels"></label>
        <select id="c-kind" aria-label="Kind"><option value="">All kinds</option><option value="channel">Normal channels</option><option value="event">Standalone events</option></select>
        <select id="c-quality" aria-label="Best quality"><option value="">Any quality</option><option>UHD</option><option>FHD</option><option>HD</option><option>SD</option><option>UNKNOWN</option></select>
        <select id="c-epg" aria-label="Guide state"><option value="">Any guide state</option><option value="real">Guide data</option><option value="dlhd">DLHD schedule</option><option value="placeholder">Placeholder only</option><option value="empty">Empty</option><option value="none">No guide</option></select>
      </div><div id="c-table"></div></div>`;

    function render() {
      const snap = data.catalog;
      if (!snap) { $("#c-table", root).innerHTML = `<div class="card empty">${esc(data.errors.catalog || "Loading catalogue…")}</div>`; return; }
      const all = snap.channels || [];
      const events = all.filter((c) => c.referenceKind === "event").length;
      const sources = new Set(all.flatMap((c) => (c.variants || []).map((v) => v.sourceId)));
      const variants = all.reduce((n, c) => n + (c.variants?.length || 0), 0);
      $("#c-kpi", root).innerHTML = [["Published", num(all.length), "tv"], ["Normal channels", num(all.length - events), "grid"], ["Standalone events", num(events), "film"], ["Stream variants", num(variants), "playlist"], ["Contributing playlists", num(sources.size), "network"]]
        .map(([k, v, i]) => `<div class="card kpi"><div class="k">${icon(i)}${esc(k)}</div><div class="v">${v}</div><div class="s">${k === "Published" && snap.generatedAt ? esc(`built ${ago(snap.generatedAt)}`) : "&nbsp;"}</div></div>`).join("");
      const list = all.filter((c) => {
        if (ui.q && !`${c.name} ${c.group}`.toLowerCase().includes(ui.q)) return false;
        if (ui.kind === "event" && c.referenceKind !== "event") return false;
        if (ui.kind === "channel" && c.referenceKind === "event") return false;
        if (ui.quality && (c.variants?.[0]?.quality || "UNKNOWN") !== ui.quality) return false;
        if (ui.epg && epgState(c).key !== ui.epg) return false;
        return true;
      });
      const info = pager({ total: list.length, page: ui.page, size: ui.size });
      ui.page = info.page;
      $("#c-table", root).innerHTML = `<div class="table-wrap"><table><thead><tr><th scope="col" class="r">#</th><th scope="col">Channel</th><th scope="col">Group</th><th scope="col">Kind</th><th scope="col">Best quality</th><th scope="col" class="r">Variants</th><th scope="col" class="r">Playlists</th><th scope="col">Guide</th></tr></thead><tbody>${
        list.slice(info.from, info.to).map((c) => { const s = epgState(c); const v = c.variants || []; return `<tr><td class="r num faint">${esc(c.number)}</td><td><strong>${esc(c.name)}</strong></td><td>${esc(c.group || "—")}</td><td>${c.referenceKind === "event" ? badge("amber", "Event", { plain: true }) : badge("grey", "Channel", { plain: true })}</td><td>${esc(v[0]?.quality || "—")}</td><td class="r num">${num(v.length)}</td><td class="r num">${num(new Set(v.map((x) => x.sourceId)).size)}</td><td>${badge(s.tone, s.label)}</td></tr>`; }).join("")
        || `<tr><td colspan="8" class="empty">${all.length ? "No channels match these filters." : "The catalogue is empty. Add a playlist and refresh."}</td></tr>`}</tbody></table></div>${pagerHtml(info, list.length)}`;
    }
    root.addEventListener("input", (e) => { if (e.target.id === "c-q") { ui.q = e.target.value.trim().toLowerCase(); ui.page = 1; render(); } });
    root.addEventListener("change", (e) => {
      const map = { "c-kind": "kind", "c-quality": "quality", "c-epg": "epg" };
      if (map[e.target.id]) { ui[map[e.target.id]] = e.target.value; ui.page = 1; render(); }
    });
    root.addEventListener("click", (e) => { const pg = e.target.closest("[data-page]"); if (pg) { ui.page += pg.dataset.page === "next" ? 1 : -1; render(); } });
    render();
    return { update: render, destroy: () => {} };
  },
};
