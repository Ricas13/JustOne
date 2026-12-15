import { $, api, ago, badge, confirmModal, data, esc, icon, num, reload, sleep, toast } from "./core.js";

function metrics(counts, preferred = []) {
  const entries = Object.entries(counts || {}).filter(([, v]) => Number(v) > 0);
  entries.sort((a, b) => {
    const ai = preferred.indexOf(a[0]), bi = preferred.indexOf(b[0]);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi) || a[0].localeCompare(b[0]);
  });
  return entries.map(([k, v]) => `<div class="card kpi"><div class="v" style="font-size:1.25rem">${esc(num(v))}</div><div class="k">${esc(k.replaceAll("-", " ").replaceAll(":", " · "))}</div></div>`).join("")
    || `<p class="muted">Nothing to change.</p>`;
}

function applySummary(preview) {
  const counts = preview?.counts || {};
  const parts = [];
  for (const [key, label] of [["create", "create"], ["update", "update"], ["merge-duplicate-managed-channel", "merge duplicate channels"], ["delete-stale-event", "delete stale events"], ["delete-orphan-static", "delete orphan channels"], ["delete-policy-static", "delete policy statics"], ["map-epg", "map EPG"]]) {
    if (Number(counts[key] || 0)) parts.push(`${counts[key]} ${label}`);
  }
  return parts.join(", ") || "no channel changes";
}

export default {
  id: "dispatcharr", title: "Dispatcharr", icon: "network", subtitle: "Filtered inputs, channel reconciliation and sync status",
  mount(root, ctx) {
    const s = { inputs: null, channels: null, auto: null, busyInputs: false, busyChannels: false, loading: false, errors: {} };
    ctx.setActions(`<button class="btn" id="d-check">${icon("refresh")} Check sync</button>`);
    root.innerHTML = `<div class="stack" id="dsp"></div>`;

    const gateInputs = () => {
      const d = s.inputs;
      if (s.errors.inputs) return `<div class="callout bad">${esc(s.errors.inputs)}</div>`;
      if (!d) return `<div class="callout">${s.loading ? "Checking Dispatcharr inputs…" : "Run an input preview."}</div>`;
      const actions = d.actions || [];
      const conflicts = actions.filter((x) => x.action === "conflict");
      const changes = actions.filter((x) => ["create", "update", "disable"].includes(x.action));
      if (d.applyEnabled !== true) return `<div class="callout">Read-only: <span class="mono">DISPATCHARR_APPLY_ENABLED=false</span>. Preview is available but changes cannot be pushed.</div>`;
      if (conflicts.length) return `<div class="callout bad">${conflicts.length} naming conflict${conflicts.length === 1 ? "" : "s"} must be resolved before provisioning.</div>`;
      return changes.length ? `<div class="callout good">${changes.length} input change${changes.length === 1 ? "" : "s"} ready to provision.</div>` : `<div class="callout good">Filtered M3Us and canonical EPG inputs are already in sync.</div>`;
    };
    const gateChannels = () => {
      const d = s.channels;
      if (s.errors.channels) return `<div class="callout bad">${esc(s.errors.channels)}</div>`;
      if (!d) return `<div class="callout">${s.loading ? "Checking imported streams, channels and EPG…" : "Run a channel preview."}</div>`;
      if (d.applyEnabled !== true) return `<div class="callout">Read-only: <span class="mono">DISPATCHARR_APPLY_ENABLED=false</span>. Preview is available but reconciliation cannot be applied.</div>`;
      if (d.readyForApply) return `<div class="callout good">Channel catalogue and EPG are ready to reconcile.</div>`;
      return `<div class="callout bad">Sync blocked. ${esc((d.blockers || []).join(" · "))}</div>`;
    };
    const autoCard = () => {
      const a = data.health?.dispatcharrAutoSync || s.auto;
      const enabled = data.refreshConfig?.dispatcharrAutoSyncEnabled;
      if (!enabled) return `<div class="callout">Automatic Dispatcharr push is disabled.</div>`;
      if (a?.running) return `<div class="callout good">Automatic sync running: ${esc(a.phase || "working")}${a.reason ? ` · ${esc(a.reason)}` : ""}</div>`;
      if (a?.phase === "failed" && a.lastError) return `<div class="callout bad">Last automatic sync failed: ${esc(a.lastError)}</div>`;
      if (a?.phase === "complete") return `<div class="callout good">Automatic sync healthy${a.finishedAt ? ` · last completed ${esc(ago(a.finishedAt))}` : ""}.</div>`;
      return `<div class="callout">Automatic sync enabled; waiting for the next successful JustOne refresh.</div>`;
    };

    function render() {
      const di = s.inputs, dc = s.channels;
      const canProvision = di?.applyEnabled === true && !(di.actions || []).some((x) => x.action === "conflict") && !s.busyInputs;
      const canApply = dc?.applyEnabled === true && dc.readyForApply === true && !s.busyChannels;
      $("#dsp", root).innerHTML = `
      <section class="card"><div class="card-head"><div><h2>Automatic synchronisation</h2><p>JustOne owns catalogue construction and filtered feeds. Dispatcharr imports those feeds, brokers playback and serves Jellyfin.</p></div></div>${autoCard()}</section>
      <section class="grid g-2">
        <div class="card"><div class="card-head"><div><h2>Filtered inputs</h2><p>Make Dispatcharr use JustOne's per-provider filtered M3Us and canonical EPG, not the raw provider playlists.</p></div></div>
          ${gateInputs()}<div class="grid g-kpi" style="margin-top:12px">${metrics(di?.counts, ["m3u:create", "m3u:update", "m3u:disable", "m3u:unchanged", "epg:create", "epg:update", "epg:unchanged"])}</div>
          <div class="row" style="margin-top:14px"><button class="btn" id="d-prev-in">Preview inputs</button><button class="btn primary" id="d-prov" ${canProvision ? "" : "disabled"}>${s.busyInputs ? "Provisioning…" : "Provision + refresh"}</button></div></div>
        <div class="card"><div class="card-head"><div><h2>Channels + EPG</h2><p>Reconcile canonical channels, stream ordering, groups, logos and EPG mappings after Dispatcharr finishes importing the filtered feeds.</p></div></div>
          ${gateChannels()}<div class="grid g-kpi" style="margin-top:12px">${metrics(dc?.counts, ["create", "update", "unchanged", "merge-duplicate-managed-channel", "map-epg", "epg-unchanged", "waiting-for-streams", "waiting-for-epg", "delete-stale-event", "delete-orphan-static", "duplicate-epg-entry"])}</div>
          <div class="row" style="margin-top:14px"><button class="btn" id="d-prev-ch">Preview channel sync</button><button class="btn primary" id="d-apply" ${canApply ? "" : "disabled"}>${s.busyChannels ? "Applying…" : "Apply channel sync"}</button></div></div>
      </section>
      <details class="fold"><summary>Detailed sync actions</summary><div class="grid g-2" style="margin-top:10px"><div><h3>Input actions</h3><pre class="code">${esc(JSON.stringify(di?.actions || [], null, 2))}</pre></div><div><h3>Channel / EPG actions</h3><pre class="code">${esc(JSON.stringify(dc?.actions || [], null, 2))}</pre></div></div></details>`;
    }

    async function previewInputs() {
      try { s.inputs = await api("/api/dispatcharr/inputs/preview"); delete s.errors.inputs; }
      catch (e) { s.inputs = null; s.errors.inputs = e.message; }
      render();
      return s.inputs;
    }
    async function previewChannels() {
      try { s.channels = await api("/api/dispatcharr/preview"); delete s.errors.channels; }
      catch (e) { s.channels = null; s.errors.channels = e.message; }
      render();
      return s.channels;
    }
    async function checkAll(quiet = false) {
      s.loading = true; render();
      await Promise.all([previewInputs(), previewChannels()]);
      s.loading = false; render();
      if (!quiet) { (s.inputs && s.channels) ? toast("Dispatcharr sync status refreshed.") : toast("Dispatcharr status is incomplete. Check the reported errors.", { bad: true }); }
    }

    async function provision() {
      if (s.busyInputs) return;
      s.busyInputs = true; render();
      try {
        const fresh = await previewInputs();
        if (!fresh) return;
        if (fresh.applyEnabled !== true) { toast("Dispatcharr sync is read-only. Set DISPATCHARR_APPLY_ENABLED=true to allow provisioning.", { bad: true }); return; }
        const conflicts = (fresh.actions || []).filter((x) => x.action === "conflict");
        if (conflicts.length) { toast(`Provisioning blocked by ${conflicts.length} naming conflict${conflicts.length === 1 ? "" : "s"}.`, { bad: true }); return; }
        const changing = (fresh.actions || []).filter((x) => ["create", "update", "disable"].includes(x.action));
        if (!(await confirmModal({ title: "Provision filtered inputs", message: "Provision JustOne filtered inputs in Dispatcharr?", detail: "This creates or updates the JustOne-managed M3U accounts and canonical EPG, then asks Dispatcharr to refresh them. Raw provider credentials remain in JustOne.", confirmLabel: "Provision + refresh" }))) return;
        const result = await api("/api/dispatcharr/inputs/provision", { method: "POST", body: { apply: true, refresh: true } });
        toast(result.note || `Dispatcharr inputs provisioned. ${changing.length} change${changing.length === 1 ? "" : "s"} applied.`);
        await previewInputs();
      } catch (e) { toast(e.message, { bad: true }); }
      finally { s.busyInputs = false; render(); }
    }

    async function waitApply() {
      while (true) {
        const st = await api("/api/dispatcharr/reconcile/status");
        if (st.running) { await sleep(1500); continue; }
        if (st.lastError) throw new Error(st.lastError);
        return st;
      }
    }
    async function apply() {
      if (s.busyChannels) return;
      s.busyChannels = true; render();
      try {
        const fresh = await api("/api/dispatcharr/preview");
        s.channels = fresh; render();
        if (fresh.applyEnabled !== true) { toast("Dispatcharr sync is read-only. Set DISPATCHARR_APPLY_ENABLED=true to allow reconciliation.", { bad: true }); return; }
        if (!fresh.readyForApply) { toast(`Dispatcharr sync blocked: ${(fresh.blockers || []).join("; ") || "preview is not ready"}`, { bad: true }); return; }
        if (!(await confirmModal({ title: "Apply channel sync", message: "Apply the canonical JustOne catalogue to Dispatcharr?", detail: `${applySummary(fresh)}. Stale standalone event channels listed for deletion will be removed. Scheduled events carried on normal channels remain EPG-only.`, confirmLabel: "Apply", danger: true }))) return;
        const started = await api("/api/dispatcharr/reconcile", { method: "POST", body: { apply: true } });
        toast(started.started ? "Dispatcharr reconciliation started…" : "A reconciliation is already running; following it…");
        const finished = await waitApply();
        toast(finished.result?.note || "Dispatcharr catalogue reconciliation applied.");
        await previewChannels();
      } catch (e) { toast(e.message, { bad: true }); await previewChannels(); }
      finally { s.busyChannels = false; render(); }
    }
    // Resume a reconciliation that was started before the page was reloaded.
    async function resume() {
      try {
        const st = await api("/api/dispatcharr/reconcile/status");
        if (!st.running) return;
        s.busyChannels = true; render();
        toast("Dispatcharr reconciliation is still running…");
        const finished = await waitApply();
        toast(finished.result?.note || "Dispatcharr catalogue reconciliation applied.");
        s.busyChannels = false; await previewChannels();
      } catch (e) { s.busyChannels = false; toast(e.message, { bad: true }); render(); }
    }

    ctx.onAction("d-check", () => checkAll());
    root.addEventListener("click", (e) => {
      const id = e.target.closest("button")?.id;
      if (id === "d-prev-in") previewInputs();
      else if (id === "d-prev-ch") previewChannels();
      else if (id === "d-prov") provision();
      else if (id === "d-apply") apply();
    });
    render();
    checkAll(true).then(resume);
    return { update: () => { if (!s.loading) render(); }, destroy: () => {} };
  },
};
