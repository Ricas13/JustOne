import {
  $, $$, api, badge, bytes, ago, confirmModal, copyText, data, esc, formModal, icon, modal, num, onData, pager, pagerHtml,
  reload, runRefresh, toast,
} from "./core.js";
import { ACCOUNT_STATE_LABEL, accountBadge, checkedCell, expiryCell, remainingCell } from "./account.js";

const HEALTH_ORDER = { error: 0, pending: 1, healthy: 2, disabled: 3 };
const HEALTH_TONE = { healthy: "green", error: "red", pending: "grey", disabled: "grey" };
const HEALTH_LABEL = { healthy: "Healthy", error: "Error", pending: "Not refreshed", disabled: "Disabled" };
const EXPIRY_KEY = (p) => {
  const a = p.accountInfo;
  if (a?.info?.expiresAt) return Date.parse(a.info.expiresAt);
  return Number.POSITIVE_INFINITY; // unknown / no expiry sort last when ascending
};
const SORTS = {
  provider: (a, b) => (a.provider || "").localeCompare(b.provider || "") || (a.account || "").localeCompare(b.account || ""),
  expiry: (a, b) => EXPIRY_KEY(a) - EXPIRY_KEY(b) || SORTS.provider(a, b),
  health: (a, b) => HEALTH_ORDER[a.health] - HEALTH_ORDER[b.health] || SORTS.provider(a, b),
  priority: (a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0) || SORTS.provider(a, b),
};
const COLS = [
  ["provider", "Provider", true], ["account", "Account / line"], ["health", "Playlist health", true], ["acct", "Account status"],
  ["expiry", "Expiry", true], ["remaining", "Remaining"], ["active", "Active", false, "r"], ["pmax", "Provider max", false, "r"],
  ["jmax", "JustOne max", false, "r"], ["priority", "Priority", true, "r"], ["matched", "Rows matched", false, "r"],
  ["cache", "Cached", false, "r"], ["refreshed", "Playlist refreshed"], ["checked", "Account checked"],
];

export default {
  id: "providers", title: "Provider Playlists", icon: "playlist",
  subtitle: "Playlists, subscription health and filtered feeds",
  mount(root, ctx) {
    const ui = { q: "", health: "", acct: "", enabled: "", sort: "provider", dir: 1, page: 1, size: 25, selected: new Set() };
    root.innerHTML = `<div class="stack">
      <div class="toolbar" id="p-tools">
        <label class="search">${icon("search")}<input id="p-q" type="search" placeholder="Search provider, line or host" aria-label="Search playlists"></label>
        <select id="p-health" aria-label="Playlist health"><option value="">All health</option><option value="healthy">Healthy</option><option value="error">Error</option><option value="pending">Not refreshed</option><option value="disabled">Disabled</option></select>
        <select id="p-acct" aria-label="Account status"><option value="">All accounts</option><option value="active">Active</option><option value="expiring">Expiring</option><option value="expired">Expired</option><option value="problem">Auth failed / banned</option><option value="no_expiry">No expiry</option><option value="unknown">Unknown</option><option value="unsupported">Unsupported</option></select>
        <select id="p-sort" aria-label="Sort by"><option value="provider">Sort: provider</option><option value="expiry">Sort: expiry date</option><option value="health">Sort: health</option><option value="priority">Sort: priority</option></select>
        <span class="grow" style="flex:1"></span>
        <button class="btn" id="p-bulk">${icon("upload")} Bulk import</button>
        <button class="btn primary" id="p-add">${icon("plus")} Add playlist</button>
      </div>
      <div class="toolbar" id="p-actions">
        <button class="btn" id="p-acc-all">${icon("user")} Refresh accounts</button>
        <button class="btn" id="p-acc-sel" hidden></button>
        <button class="btn" id="p-dl">${icon("refresh")} Download playlists now</button>
        <span class="muted" id="p-note"></span>
      </div>
      <div id="p-table"></div>
    </div>`;

    const q = $("#p-q", root);
    const rows = () => {
      const list = (data.providers?.providers || []).filter((p) => {
        const hay = `${p.name} ${p.provider} ${p.account} ${p.host}`.toLowerCase();
        if (ui.q && !hay.includes(ui.q)) return false;
        if (ui.health && p.health !== ui.health) return false;
        const s = p.accountInfo?.state;
        if (ui.acct === "problem") { if (s !== "auth_failed" && s !== "disabled") return false; }
        else if (ui.acct && s !== ui.acct) return false;
        return true;
      });
      return list.sort((a, b) => SORTS[ui.sort](a, b) * ui.dir);
    };

    function render() {
      const all = data.providers?.providers;
      const host = $("#p-table", root);
      if (!all) { host.innerHTML = `<div class="card empty">${data.errors.providers ? esc(data.errors.providers) : "Loading playlists…"}</div>`; return; }
      const list = rows();
      const info = pager({ total: list.length, page: ui.page, size: ui.size });
      ui.page = info.page;
      const pageRows = list.slice(info.from, info.to);
      const refreshing = data.providers?.accountRefreshRunning;
      $("#p-note", root).textContent = refreshing ? "Checking provider accounts…" : `${num(all.length)} playlist${all.length === 1 ? "" : "s"} · ${num(all.filter((p) => p.accountInfo?.info).length)} with account info`;
      const selBtn = $("#p-acc-sel", root);
      selBtn.hidden = ui.selected.size === 0;
      selBtn.innerHTML = `${icon("user")} Refresh ${ui.selected.size} selected`;
      $("#p-acc-all", root).disabled = Boolean(refreshing);
      selBtn.disabled = Boolean(refreshing);
      const th = ([key, label, sortable, cls]) => `<th class="${sortable ? "sortable" : ""} ${cls || ""}${key === "provider" ? " sticky-col" : ""}" data-sort="${sortable ? key : ""}" ${sortable && ui.sort === key ? `aria-sort="${ui.dir > 0 ? "ascending" : "descending"}"` : ""} scope="col">${esc(label)}</th>`;
      host.innerHTML = `<div class="table-wrap"><table><thead><tr><th scope="col"><input type="checkbox" id="p-all" aria-label="Select page" ${pageRows.length && pageRows.every((p) => ui.selected.has(p.id)) ? "checked" : ""}></th>${COLS.map(th).join("")}<th class="r" scope="col">Actions</th></tr></thead><tbody>${
        pageRows.map((p) => rowHtml(p)).join("") || `<tr><td colspan="${COLS.length + 2}" class="empty">${all.length ? "No playlists match these filters." : "No playlists yet. Add your first provider playlist."}</td></tr>`
      }</tbody></table></div>${pagerHtml(info, list.length)}`;
    }

    function rowHtml(p) {
      const a = p.accountInfo;
      const i = a?.info;
      const st = p.status;
      const matched = st && st.matched != null ? `${num(st.matched)}<span class="sub">of ${num(st.rows)} rows</span>` : '<span class="faint">—</span>';
      const acctBadge = p.xtream ? accountBadge(a) : badge("grey", "Unsupported");
      return `<tr data-id="${esc(p.id)}"${p.enabled ? "" : ' style="opacity:.62"'}>
        <td><input type="checkbox" data-sel="${esc(p.id)}" aria-label="Select ${esc(p.name)}" ${ui.selected.has(p.id) ? "checked" : ""}></td>
        <td class="sticky-col"><strong>${esc(p.provider || p.name)}</strong><span class="sub">${esc(p.host)}</span></td>
        <td>${esc(p.account || "—")}</td>
        <td>${badge(HEALTH_TONE[p.health], HEALTH_LABEL[p.health])}${p.error ? `<span class="sub tone-red" title="${esc(p.error)}">${esc(p.error.slice(0, 42))}</span>` : ""}</td>
        <td>${acctBadge}</td>
        <td>${p.xtream ? expiryCell(a) : '<span class="faint">—</span>'}</td>
        <td>${p.xtream ? remainingCell(a) : '<span class="faint">—</span>'}</td>
        <td class="r num">${i?.activeConnections != null ? num(i.activeConnections) : "—"}</td>
        <td class="r num">${i?.maxConnections != null ? num(i.maxConnections) : "—"}</td>
        <td class="r num">${num(p.maxStreams)}</td>
        <td class="r num">${esc(p.priority ?? "—")}</td>
        <td class="r num">${matched}</td>
        <td class="r num">${p.cache?.bytes ? `${esc(bytes(p.cache.bytes))}<span class="sub">${num(p.cache.rows)} rows</span>` : "—"}</td>
        <td>${p.cache?.cachedAt ? esc(ago(p.cache.cachedAt)) : '<span class="faint">never</span>'}</td>
        <td>${p.xtream ? checkedCell(a) : '<span class="faint">n/a</span>'}</td>
        <td><div class="actions">
          <button class="icon-btn" data-act="account" title="Refresh account info" aria-label="Refresh account info for ${esc(p.name)}" ${p.xtream ? "" : "disabled"}>${icon("user")}</button>
          <button class="icon-btn" data-act="copy" title="Copy filtered M3U URL" aria-label="Copy filtered M3U URL for ${esc(p.name)}" ${p.outputUrl ? "" : "disabled"}>${icon("copy")}</button>
          <button class="icon-btn" data-act="edit" title="Edit" aria-label="Edit ${esc(p.name)}">${icon("edit")}</button>
          <button class="icon-btn" data-act="toggle" title="${p.enabled ? "Disable" : "Enable"}" aria-label="${p.enabled ? "Disable" : "Enable"} ${esc(p.name)}">${icon("power")}</button>
          <button class="icon-btn danger" data-act="remove" title="Remove" aria-label="Remove ${esc(p.name)}">${icon("trash")}</button>
        </div></td></tr>`;
    }

    const follow = (message) => {
      toast(message);
      runRefresh("/api/refresh", "Catalogue refresh").catch((e) => toast(e.message, { bad: true }));
    };
    const provider = (id) => data.providers.providers.find((p) => p.id === id);
    const fetchSources = () => api("/api/sources");

    const sourceFields = (row = {}, { adding = false } = {}) => [
      { name: "url", label: "M3U URL", type: "url", value: row.url || "", required: true, wide: true, placeholder: "https://provider.example/get.php?username=…&password=…&type=m3u_plus", hint: adding ? "Xtream-style get.php URLs also enable automatic account and EPG detection." : "" },
      { name: "name", label: "Name", value: row.name || "", placeholder: adding ? "Optional" : "" },
      { name: "provider", label: "Provider / family", value: row.provider || "", placeholder: adding ? "Automatic from host" : "" },
      { name: "account", label: "Account / line", value: row.account || "", placeholder: adding ? "Automatic" : "" },
      { name: "maxStreams", label: "Max connections (JustOne)", type: "number", min: 1, value: row.maxStreams ?? 1 },
      { name: "priority", label: "Priority (lower first)", type: "number", value: row.priority ?? "", placeholder: adding ? "Automatic" : "" },
    ];
    const payloadFrom = (v) => {
      const out = { url: v.url.trim() };
      for (const k of ["name", "provider", "account"]) if (v[k].trim()) out[k] = v[k].trim();
      if (String(v.maxStreams).trim()) out.maxStreams = String(v.maxStreams).trim();
      if (String(v.priority).trim()) out.priority = String(v.priority).trim();
      return out;
    };

    async function addPlaylist() {
      const done = await formModal({
        title: "Add playlist", submitLabel: "Add playlist", wide: true, fields: sourceFields({}, { adding: true }),
        submit: async (v) => { await api("/api/sources", { method: "POST", body: payloadFrom(v) }); },
      });
      if (done) { await reload(["providers", "guides"]); follow("Playlist added. Refreshing catalogue…"); }
    }
    async function bulkImport() {
      const done = await modal({
        title: "Bulk import playlists", submitLabel: "Import", wide: true,
        body: `<p class="muted">One URL per line, or <b>Name | URL</b>. Duplicates are skipped.</p><label class="field"><span>Playlists</span><textarea name="text" rows="9" placeholder="https://provider-a.example/list.m3u&#10;Provider B line 1 | https://provider-b.example/get.php?…"></textarea></label>`,
        onSubmit: async (form) => {
          const text = form.elements.text.value.trim();
          if (!text) throw new Error("Paste at least one playlist URL.");
          const result = await api("/api/sources/bulk", { method: "POST", body: { text } });
          if (!result.counts.added) throw new Error(`No playlists added. ${result.counts.skipped} skipped${result.skipped[0] ? ` (${result.skipped[0].reason})` : ""}.`);
          return result;
        },
      });
      if (done?.counts) {
        await reload(["providers", "guides"]);
        follow(`Added ${done.counts.added} playlist${done.counts.added === 1 ? "" : "s"}${done.counts.skipped ? `, ${done.counts.skipped} skipped` : ""}.`);
      }
    }
    async function editPlaylist(id) {
      const row = (await fetchSources()).find((s) => s.id === id);
      if (!row) return;
      const done = await formModal({
        title: `Edit ${row.name}`, submitLabel: "Save changes", wide: true, fields: sourceFields(row),
        submit: async (v) => { await api(`/api/sources/${encodeURIComponent(id)}`, { method: "PATCH", body: payloadFrom(v) }); },
      });
      if (done) { await reload(["providers", "guides"]); follow("Playlist updated. Refreshing catalogue…"); }
    }
    async function togglePlaylist(p) {
      await api(`/api/sources/${encodeURIComponent(p.id)}`, { method: "PATCH", body: { enabled: !p.enabled } });
      await reload(["providers", "guides"]);
      follow(p.enabled ? "Playlist disabled." : "Playlist enabled.");
    }
    async function removePlaylist(p) {
      if (!(await confirmModal({ title: "Remove playlist", message: `Remove ${p.name}?`, detail: "The playlist and its cached copy are no longer used. Channels sourced only from it leave the catalogue on the next refresh.", confirmLabel: "Remove", danger: true }))) return;
      await api(`/api/sources/${encodeURIComponent(p.id)}`, { method: "DELETE" });
      ui.selected.delete(p.id);
      await reload(["providers", "guides"]);
      follow("Playlist removed.");
    }
    async function refreshAccounts(ids) {
      const result = await api("/api/accounts/refresh", { method: "POST", body: ids ? { ids } : {} });
      toast(result.started ? "Checking provider accounts…" : "An account check is already running.");
      await reload(["providers"]);
    }
    async function refreshOne(p) {
      toast(`Checking ${p.name}…`);
      await api(`/api/sources/${encodeURIComponent(p.id)}/account/refresh`, { method: "POST" });
      await reload(["providers"]);
    }
    async function downloadNow() {
      if (!(await confirmModal({ title: "Download playlists", message: "Download all enabled provider playlists now?", detail: "These files can be hundreds of MB each. Account information is not affected.", confirmLabel: "Download" }))) return;
      runRefresh("/api/refresh/providers", "Provider refresh").then((s) => {
        const sm = s.summary || {};
        toast(`Refresh complete: ${num(sm.staticChannels)} normal channels + ${num(sm.events)} standalone events.`);
      }).catch((e) => toast(e.message, { bad: true }));
    }
    const guard = (fn) => (...args) => Promise.resolve(fn(...args)).catch((e) => toast(e.message, { bad: true }));

    root.addEventListener("input", (e) => {
      if (e.target.id === "p-q") { ui.q = e.target.value.trim().toLowerCase(); ui.page = 1; render(); }
    });
    root.addEventListener("change", (e) => {
      const t = e.target;
      if (t.id === "p-health") ui.health = t.value;
      else if (t.id === "p-acct") ui.acct = t.value;
      else if (t.id === "p-sort") { ui.sort = t.value; ui.dir = 1; }
      else if (t.id === "p-all") { for (const el of $$("[data-sel]", root)) { t.checked ? ui.selected.add(el.dataset.sel) : ui.selected.delete(el.dataset.sel); } }
      else if (t.dataset.sel) { t.checked ? ui.selected.add(t.dataset.sel) : ui.selected.delete(t.dataset.sel); }
      else return;
      if (!t.dataset.sel && t.id !== "p-all") ui.page = 1;
      render();
    });
    root.addEventListener("click", guard(async (e) => {
      const th = e.target.closest("th[data-sort]");
      if (th?.dataset.sort) { ui.dir = ui.sort === th.dataset.sort ? -ui.dir : 1; ui.sort = th.dataset.sort; $("#p-sort", root).value = ui.sort; render(); return; }
      const pg = e.target.closest("[data-page]");
      if (pg) { ui.page += pg.dataset.page === "next" ? 1 : -1; render(); return; }
      const btn = e.target.closest("[data-act]");
      if (btn) {
        const p = provider(btn.closest("tr").dataset.id);
        if (!p) return;
        if (btn.dataset.act === "account") await refreshOne(p);
        else if (btn.dataset.act === "edit") await editPlaylist(p.id);
        else if (btn.dataset.act === "toggle") await togglePlaylist(p);
        else if (btn.dataset.act === "remove") await removePlaylist(p);
        else if (btn.dataset.act === "copy") toast((await copyText(p.outputUrl)) ? "Filtered M3U URL copied." : "Could not copy automatically.", { bad: false });
        return;
      }
      const id = e.target.closest("button")?.id;
      if (id === "p-add") await addPlaylist();
      else if (id === "p-bulk") await bulkImport();
      else if (id === "p-acc-all") await refreshAccounts(null);
      else if (id === "p-acc-sel") await refreshAccounts([...ui.selected]);
      else if (id === "p-dl") await downloadNow();
    }));

    ctx.setActions("");
    render();
    return { update: render, destroy: () => {} };
  },
};
