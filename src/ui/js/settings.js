import { $, api, data, esc, formModal, icon, minutesLabel, num, reload, requestAdminKey, toast, adminKey } from "./core.js";

export default {
  id: "settings", title: "Settings", icon: "sliders", subtitle: "Access, account checks and read-only environment",
  mount(root, ctx) {
    ctx.setActions("");
    root.innerHTML = `<div class="stack" id="set"></div>`;
    const render = () => {
      const st = data.settings, cfg = data.refreshConfig, h = data.health;
      $("#set", root).innerHTML = `
      <section class="grid g-2">
        <div class="card"><div class="card-head"><div><h2>Provider account checks</h2><p>Xtream player API metadata: expiry, status and connections. Independent of playlist downloads.</p></div></div>
          ${st ? `<form id="acct-form" class="stack" novalidate>
            <div class="field-grid">
              <label class="field"><span>Check interval (minutes)</span><input name="accountRefreshMinutes" type="number" min="0" max="10080" value="${esc(st.accountRefreshMinutes)}"><small>0 disables scheduled checks. Currently ${esc(minutesLabel(st.accountRefreshMinutes))}.</small></label><span></span>
              <label class="field"><span>Amber warning (days left)</span><input name="amber" type="number" min="2" value="${esc(st.accountWarnings.amber)}"><small>8 to this many days: amber.</small></label>
              <label class="field"><span>Orange warning (days left)</span><input name="orange" type="number" min="1" value="${esc(st.accountWarnings.orange)}"><small>1 to this many days: orange. Under 24h: red.</small></label>
            </div><div class="callout bad" id="acct-err" hidden></div>
            <div class="row"><button class="btn primary" type="submit">Save</button></div></form>` : `<p class="muted">${esc(data.errors.settings || "Loading…")}</p>`}</div>
        <div class="card"><div class="card-head"><div><h2>Channel scans</h2><p>JustOne scans at these times, not at every restart. A scan missed while it was off runs at the next start.</p></div></div>
          ${st ? `<form id="scan-form" class="stack" novalidate>
            <label class="field"><span>Scan times (${esc(cfg?.scanTimeZone || "")})</span><input name="scanTimes" value="${esc(st.scanTimes.join(", "))}" placeholder="05:00, 13:00, 21:00"><small>The first one of the day downloads your lists again. The others use the downloaded lists and pick up new sports events. Empty: only when you press Refresh catalogue.</small></label>
            <div class="callout bad" id="scan-err" hidden></div>
            <div class="row"><button class="btn primary" type="submit">Save</button></div></form>` : `<p class="muted">${esc(data.errors.settings || "Loading…")}</p>`}</div>
        <div class="card"><div class="card-head"><div><h2>Admin access</h2><p>The admin key is held in this browser tab only.</p></div></div>
          <div class="row"><span class="badge ${adminKey() ? "green" : "grey"}">${adminKey() ? "Key set" : "No key"}</span><button class="btn" id="set-key">${icon("key")} ${adminKey() ? "Change key" : "Set key"}</button></div></div>
      </section>
      <section class="card"><div class="card-head"><div><h2>Environment</h2><p>Read-only values from the running container. Change them in the compose file or <span class="mono">.env</span>.</p></div></div>
        <dl class="kv">
          <dt>Time zone of the scans</dt><dd>${esc(cfg?.scanTimeZone || "—")}</dd>
          <dt>Provider cache max age</dt><dd>${esc(cfg ? minutesLabel(cfg.providerCacheMaxAgeMinutes) : "—")}</dd>
          <dt>Dispatcharr auto-sync</dt><dd>${cfg?.dispatcharrAutoSyncEnabled ? "Enabled" : "Disabled"}</dd>
          <dt>Native stream proxy</dt><dd>${h?.streamProxy?.enabled ? "Enabled" : "Disabled"}</dd></dl></section>`;
    };
    root.addEventListener("submit", async (e) => {
      if (e.target.id === "scan-form") {
        e.preventDefault();
        const err = $("#scan-err", root);
        err.hidden = true;
        try {
          await api("/api/settings", { method: "PUT", body: { scanTimes: e.target.elements.scanTimes.value } });
          document.activeElement?.blur();
          await reload(["settings", "refreshConfig"]);
          toast("Scan times saved.");
        } catch (error) { err.textContent = error.message; err.hidden = false; }
        return;
      }
      if (e.target.id !== "acct-form") return;
      e.preventDefault();
      const f = e.target.elements, err = $("#acct-err", root);
      err.hidden = true;
      try {
        await api("/api/settings", { method: "PUT", body: { accountRefreshMinutes: Number(f.accountRefreshMinutes.value), accountWarnings: { amber: Number(f.amber.value), orange: Number(f.orange.value) } } });
        await reload(["settings", "providers"]);
        toast("Settings saved.");
      } catch (error) { err.textContent = error.message; err.hidden = false; }
    });
    root.addEventListener("click", async (e) => {
      if (e.target.closest("#set-key")) { if (await requestAdminKey()) { toast("Admin key saved."); await reload(); } }
    });
    render();
    return { update: () => { if (!root.contains(document.activeElement) || document.activeElement.tagName === "BUTTON") render(); }, destroy: () => {} };
  },
};
