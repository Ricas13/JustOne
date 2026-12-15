import { $, api, badge, confirmModal, data, esc, formModal, icon, num, pager, pagerHtml, reload, toast, runRefresh } from "./core.js";

function hostOf(url) { try { return new URL(url).host; } catch { return "guide"; } }

export default {
  id: "epg", title: "EPG & Matching", icon: "calendar", subtitle: "Guide inputs, coverage and DLHD matching",
  mount(root, ctx) {
    const ui = { tab: "static", q: "", page: 1, size: 50 };
    ctx.setActions(`<button class="btn primary" id="g-add">${icon("plus")} Add guide</button>`);
    root.innerHTML = `<div class="stack" id="epg"></div>`;

    const cell = (k, v) => `<div class="card kpi"><div class="k">${esc(k)}</div><div class="v" style="font-size:1.3rem">${esc(typeof v === "string" ? v : num(v))}</div></div>`;

    function render() {
      const snap = data.catalog;
      const d = snap?.dlhdStatus || {};
      const e = snap?.epgCoverage || {};
      const guides = data.guides || [];
      const status = new Map((snap?.guideStatus || []).map((g) => [g.id, g]));
      const scheduled = d.linearEvents ?? d.linearScheduleEvents ?? 0;
      const warnings = [];
      if (d.channelsError) warnings.push(`DLHD channels: ${d.channelsError}`);
      if (d.scheduleError) warnings.push(`DLHD schedule: ${d.scheduleError}`);
      for (const m of d.eventCalendar?.errors || []) warnings.push(`Event calendar: ${m}`);
      if (d.lineupFallback) warnings.push("Using built-in UK/PT/US lineups (DLHD unavailable, nothing saved)");
      if (d.retainedChannels) warnings.push("Using last-known-good DLHD channel list");
      if (d.retainedSchedule) warnings.push("Using last-known-good DLHD schedule");
      if (snap?.guideProtection?.preservedLastKnownGood) warnings.push(`Last-known-good guide preserved (${snap.guideProtection.failedGuides} upstream guide(s) failed)`);
      const unmatched = (d.unmatchedReferences || []).filter((x) => x.kind === (ui.tab === "static" ? "channel" : "event") && (!ui.q || `${x.name} ${x.group}`.toLowerCase().includes(ui.q)));
      const info = pager({ total: unmatched.length, page: ui.page, size: ui.size });
      ui.page = info.page;
      const active = $("#u-q", root) === document.activeElement;
      const prevQ = ui.q;

      $("#epg", root).innerHTML = `
      <section class="grid g-kpi">${[["Real future guide data", e.realGuideChannels ?? 0], ["Placeholder only", e.placeholderOnlyChannels ?? 0], ["Missing guide", e.missingChannels ?? 0], ["Under 24h horizon", e.under24Hours ?? 0], ["Median horizon", e.horizonHours?.median != null ? `${e.horizonHours.median}h` : "n/a"], ["Events kept in EPG", scheduled]].map(([k, v]) => cell(k, v)).join("")}</section>

      <section class="card"><div class="card-head"><div><h2>Provider &amp; guide inputs</h2><p>Canonical EPG is built from these. Xtream XMLTV is auto-detected from standard get.php playlists; lower priority wins. Removing an auto guide disables it for that source.</p></div></div>
        <div class="table-wrap"><table><thead><tr><th scope="col">Guide</th><th scope="col">Host</th><th scope="col" class="r">Priority</th><th scope="col">Status</th><th scope="col" class="r">Channels</th><th scope="col" class="r">Actions</th></tr></thead><tbody>${
          guides.map((g) => { const s = status.get(g.id); return `<tr data-id="${esc(g.id)}"><td><strong>${esc(g.name)}</strong>${g.auto ? ` ${badge("green", "Auto", { plain: true })}` : ""}</td><td class="muted">${esc(hostOf(g.url))}</td><td class="r num">${esc(g.priority ?? 100)}</td><td>${!s ? badge("grey", "Not loaded") : s.ok ? badge(s.stale ? "amber" : "green", s.stale ? "Stale cache" : s.cached ? "Cached" : "Loaded") : `${badge("red", "Failed")}<span class="sub tone-red" title="${esc(s.error)}">${esc((s.error || "").slice(0, 60))}</span>`}</td><td class="r num">${s?.ok ? num(s.channels) : "—"}</td><td><div class="actions"><button class="icon-btn danger" data-del="${esc(g.id)}" title="${g.auto ? "Disable" : "Remove"}" aria-label="${g.auto ? "Disable" : "Remove"} ${esc(g.name)}">${icon("trash")}</button></div></td></tr>`; }).join("")
          || `<tr><td colspan="6" class="empty">No guides configured.</td></tr>`}</tbody></table></div></section>

      <section class="card"><div class="card-head"><div><h2>DLHD matching diagnostics</h2><p>All DLHD 24/7 channels are eligible. UK, Portugal and USA are ordered first; scheduled events already carried by a normal channel stay in that channel's EPG.</p></div></div>
        <div class="grid g-kpi">${[["Reference normal channels", d.referenceChannels ?? d.channels ?? 0], ["Target normal channels", d.targetChannelReferences ?? 0], ["Matched normal channels", d.matchedChannelReferences ?? 0], ["Standalone event refs", d.referenceEvents ?? d.events ?? 0], ["Matched standalone events", d.matchedEventReferences ?? 0], ["Provider rows scanned", d.sourceRows ?? 0], ["Provider rows matched", d.matchedInputRows ?? 0], ["Stream mappings", d.outputMappings ?? 0], ["EPG-assisted mappings", d.epgAssistedMappings ?? 0], ["Calendar events", d.eventCalendar?.events ?? 0]].map(([k, v]) => cell(k, v)).join("")}</div>
        <div style="height:12px"></div>
        ${snap && !d.enabled ? `<div class="callout">DLHD matching is disabled (DLHD_FILTER_ENABLED=false).</div>` : warnings.map((w) => `<div class="callout bad" style="margin-bottom:6px">${esc(w)}</div>`).join("") || `<div class="callout good">Reference loaded without reported errors.</div>`}
      </section>

      <section class="card"><div class="card-head"><div><h2>Unmatched DLHD references</h2><p>${num((d.unmatchedReferences || []).length)} listed (the list is capped at 1,500). Most are regional pay channels or club streams your providers do not carry. Run <span class="mono">node src/unmatched-report.js</span> in the container for provider-name suggestions.</p></div></div>
        <div class="toolbar"><div class="row" role="tablist"><button class="btn sm ${ui.tab === "static" ? "primary" : ""}" data-tab="static" role="tab" aria-selected="${ui.tab === "static"}">Normal channels</button><button class="btn sm ${ui.tab === "event" ? "primary" : ""}" data-tab="event" role="tab" aria-selected="${ui.tab === "event"}">Events</button></div>
          <label class="search">${icon("search")}<input id="u-q" type="search" placeholder="Filter unmatched" value="${esc(prevQ)}" aria-label="Filter unmatched references"></label></div>
        <div class="table-wrap"><table><thead><tr><th scope="col">Name</th><th scope="col">Group</th></tr></thead><tbody>${
          unmatched.slice(info.from, info.to).map((x) => `<tr><td>${esc(x.name)}</td><td class="muted">${esc(x.group || "—")}</td></tr>`).join("") || `<tr><td colspan="2" class="empty">${ui.tab === "static" ? "All target static channels matched." : "All listed events matched."}</td></tr>`}</tbody></table></div>${pagerHtml(info, unmatched.length)}
      </section>`;
      if (active) { const el = $("#u-q", root); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    }

    async function addGuide() {
      const done = await formModal({
        title: "Add guide", submitLabel: "Add guide", fields: [
          { name: "name", label: "Name", required: true, placeholder: "UK Guide" },
          { name: "url", label: "XMLTV URL", type: "url", required: true, wide: true, placeholder: "https://example.com/guide.xml" },
          { name: "priority", label: "Priority (lower wins)", type: "number", value: 10 },
        ],
        submit: async (v) => { await api("/api/guides", { method: "POST", body: { name: v.name.trim(), url: v.url.trim(), priority: Number(v.priority || 10), enabled: true } }); },
      });
      if (done) { await reload(["guides"]); toast("Guide added. Refreshing catalogue…"); runRefresh("/api/refresh", "Catalogue refresh").catch((e) => toast(e.message, { bad: true })); }
    }
    ctx.onAction("g-add", addGuide);
    root.addEventListener("input", (e) => { if (e.target.id === "u-q") { ui.q = e.target.value.trim().toLowerCase(); ui.page = 1; render(); } });
    root.addEventListener("click", async (e) => {
      const tab = e.target.closest("[data-tab]");
      if (tab) { ui.tab = tab.dataset.tab; ui.page = 1; render(); return; }
      const pg = e.target.closest("[data-page]");
      if (pg) { ui.page += pg.dataset.page === "next" ? 1 : -1; render(); return; }
      const del = e.target.closest("[data-del]");
      if (del) {
        const g = (data.guides || []).find((x) => x.id === del.dataset.del);
        if (!g || !(await confirmModal({ title: g.auto ? "Disable guide" : "Remove guide", message: `${g.auto ? "Disable" : "Remove"} ${g.name}?`, confirmLabel: g.auto ? "Disable" : "Remove", danger: true }))) return;
        try {
          await api(`/api/guides/${encodeURIComponent(g.id)}`, { method: "DELETE" });
          await reload(["guides"]);
          toast("Guide removed or disabled. Refreshing catalogue…");
          runRefresh("/api/refresh", "Catalogue refresh").catch((err) => toast(err.message, { bad: true }));
        } catch (err) { toast(err.message, { bad: true }); }
      }
    });
    render();
    return { update: () => { if (document.activeElement?.id !== "u-q") render(); }, destroy: () => {} };
  },
};
