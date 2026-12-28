import { $, api, badge, dateTime, ago, data, esc, icon, minutesLabel, num, pct, refreshFraction, refreshProgressText, toast } from "./core.js";
import { accountAlerts, accountBadge, remainingCell } from "./account.js";

const kpi = (label, value, sub, ic) => `<div class="card kpi"><div class="k">${icon(ic)}${esc(label)}</div><div class="v">${value}</div><div class="s">${sub || "&nbsp;"}</div></div>`;
const meter = (label, a, b, note) => {
  const p = pct(a, b);
  return `<div class="meter"><div class="top"><span>${esc(label)}</span><span class="num muted">${num(a)} / ${num(b)} · ${p}%</span></div><div class="bar${p < 50 ? " warn" : ""}"><i style="width:${p}%"></i></div>${note ? `<small class="faint">${esc(note)}</small>` : ""}</div>`;
};

function pipeline(snap, provs, cfg, health) {
  const enabled = provs.filter((p) => p.enabled).length;
  const proxied = health?.streamProxy?.masterEnabled === true;
  const disp = cfg?.dispatcharrAutoSyncEnabled === true;
  const nodes = [
    ["Provider playlists", `${num(enabled)} enabled of ${num(provs.length)}`, true],
    ["JustOne", `${num(snap?.channels?.length || 0)} outputs · match, dedupe, order, EPG`, true],
    ...(proxied ? [["Stream proxy", "JustOne relays playback to Jellyfin", true]] : [["Dispatcharr", disp ? "Auto-sync on · imports and brokers playback" : "Imports and brokers playback", disp]]),
    ["Jellyfin", proxied ? "Plays the JustOne master M3U" : "Consumes Dispatcharr output", false],
  ];
  return `<div class="pipeline" role="img" aria-label="Delivery pipeline: ${nodes.map((n) => n[0]).join(" to ")}">${nodes.map((n, i) => `${i ? `<div class="pipe-arrow">${icon("arrow")}</div>` : ""}<div class="pipe-node${n[2] ? " on" : ""}"><b>${esc(n[0])}</b><span>${esc(n[1])}</span></div>`).join("")}</div>`;
}

function dispatcharrCard(cfg, auto) {
  if (!cfg?.dispatcharrAutoSyncEnabled) return `<div class="callout">Automatic Dispatcharr push is disabled.</div>`;
  if (auto?.running) return `<div class="callout good">Syncing: ${esc(auto.phase || "working")}${auto.reason ? ` · ${esc(auto.reason)}` : ""}</div>`;
  if (auto?.phase === "failed" && auto.lastError) return `<div class="callout bad">Last sync failed: ${esc(auto.lastError)}</div>`;
  if (auto?.phase === "complete") return `<div class="callout good">Healthy${auto.finishedAt ? ` · last completed ${esc(ago(auto.finishedAt))}` : ""}</div>`;
  return `<div class="callout">Enabled — waiting for the next successful JustOne refresh.</div>`;
}

export default {
  id: "overview", title: "Overview", icon: "grid", subtitle: "Catalogue, providers and delivery at a glance",
  mount(root, ctx) {
    ctx.setActions("");
    root.innerHTML = `<div class="stack" id="ov"></div>`;
    root.addEventListener("click", (e) => { const go = e.target.closest("[data-go]"); if (go) { e.preventDefault(); ctx.navigate(go.dataset.go); } });

    function render() {
      const snap = data.catalog;
      const provs = data.providers?.providers || [];
      const health = data.health;
      const cfg = data.refreshConfig;
      const settings = data.settings;
      const refresh = health?.refresh;
      const d = snap?.dlhdStatus || {};
      const e = snap?.epgCoverage || {};
      const all = snap?.channels || [];
      const events = all.filter((c) => c.referenceKind === "event").length;
      const normal = all.length - events;
      const scheduled = d.linearEvents ?? d.linearScheduleEvents ?? 0;
      const enabled = provs.filter((p) => p.enabled);
      const counts = { healthy: 0, error: 0, pending: 0, disabled: 0 };
      for (const p of provs) counts[p.health] += 1;
      const warnAmber = settings?.accountWarnings?.amber ?? 30;
      const alerts = accountAlerts(provs, warnAmber);
      const fraction = refreshFraction(refresh);
      const lastCheck = provs.map((p) => p.accountInfo?.lastAttemptAt).filter(Boolean).sort().at(-1);

      $("#ov", root).innerHTML = `
      <section class="grid g-kpi" aria-label="Key figures">
        ${kpi("Published channels", num(all.length), "outputs in the catalogue", "tv")}
        ${kpi("Normal channels", num(normal), `${num(d.targetChannelReferences ?? 0)} DLHD targets`, "grid")}
        ${kpi("Standalone events", num(events), "published as event channels", "film")}
        ${kpi("Provider playlists", `${num(enabled.length)}<span class="muted" style="font-size:1rem"> / ${num(provs.length)}</span>`, "enabled / configured", "playlist")}
        ${kpi("Provider rows matched", num(d.matchedInputRows ?? 0), `of ${num(d.sourceRows ?? 0)} scanned`, "check")}
        ${kpi("Events retained in EPG", num(scheduled), "carried on normal channels", "calendar")}
      </section>

      <section class="grid g-main">
        <div class="card">
          <div class="card-head"><div><h2>Catalogue refresh</h2><p>${snap?.generatedAt ? `Last refresh ${esc(ago(snap.generatedAt))} · ${esc(dateTime(snap.generatedAt))}` : "No catalogue has been built yet."}</p></div>${refresh?.running ? badge("green", "Running") : refresh?.lastError ? badge("red", "Failed") : badge("grey", "Idle")}</div>
          ${refresh?.running ? `<div class="meter"><div class="top"><span>${esc(refreshProgressText(refresh))}</span></div><div class="bar"><i style="width:${Math.round((fraction ?? 0.08) * 100)}%"></i></div></div>` : refresh?.lastError ? `<div class="callout bad">${esc(refresh.lastError)}</div>` : `<p class="muted">${refresh?.summary ? `Last run produced ${num(refresh.summary.staticChannels)} normal channels and ${num(refresh.summary.events)} standalone events.` : "Idle."}</p>`}
          <div style="height:14px"></div>
          ${meter("EPG with real future data", e.realGuideChannels ?? 0, e.staticChannels ?? normal, e.horizonHours ? `Median horizon ${e.horizonHours.median}h` : "")}
          ${meter("DLHD normal channels matched", d.matchedChannelReferences ?? 0, d.targetChannelReferences ?? 0)}
          ${meter("DLHD standalone events matched", d.matchedEventReferences ?? 0, d.targetEventReferences ?? 0)}
        </div>
        <div class="card">
          <div class="card-head"><div><h2>Provider health</h2><p>Playlist download and matching status</p></div><a href="#/providers" data-go="providers" class="btn sm">Open</a></div>
          <div class="row" style="margin-bottom:10px">${badge("green", `${counts.healthy} healthy`)}${counts.error ? badge("red", `${counts.error} error`) : ""}${counts.pending ? badge("grey", `${counts.pending} not refreshed`) : ""}${counts.disabled ? badge("grey", `${counts.disabled} disabled`) : ""}</div>
          <div class="list">${provs.filter((p) => p.health === "error").slice(0, 5).map((p) => `<div class="li"><div class="grow"><div class="t">${esc(p.name)}</div><small class="tone-red">${esc((p.error || "failed").slice(0, 90))}</small></div></div>`).join("") || `<p class="muted">${provs.length ? "No playlist errors." : "No playlists configured yet."}</p>`}</div>
        </div>
      </section>

      <section class="card"><div class="card-head"><div><h2>Delivery pipeline</h2><p>Scheduled events already carried on a normal channel remain EPG programmes only; only standalone / PPV-style events become event channels.</p></div></div>${pipeline(snap, provs, cfg, health)}</section>

      <section class="card" id="alerts">
        <div class="card-head"><div><h2>Provider account alerts</h2><p>Expired, failed and expiring within ${warnAmber} days · most urgent first${lastCheck ? ` · last check ${esc(ago(lastCheck))}` : ""}</p></div><a href="#/providers" data-go="providers" class="btn sm">Manage</a></div>
        ${alerts.length ? `<div class="list">${alerts.map(({ provider: p, acc }) => `<div class="li">${accountBadge(acc)}<div class="grow"><div class="t"><strong>${esc(p.provider || p.name)}</strong> <span class="muted">${esc(p.account || "")}</span></div><small class="faint">${acc.info?.expiresAt ? `Expires ${esc(new Date(acc.info.expiresAt).toLocaleDateString())}` : esc(acc.lastError || "")}</small></div><span>${remainingCell(acc)}</span></div>`).join("")}</div>`
          : `<div class="callout good">${provs.some((p) => p.accountInfo?.info) ? `No subscriptions need attention in the next ${warnAmber} days.` : "No account information yet. Xtream-style playlists are checked automatically."}</div>`}
      </section>

      <section class="grid g-2">
        <div class="card"><div class="card-head"><div><h2>Dispatcharr synchronisation</h2><p>Full push after every successful JustOne refresh</p></div><a href="#/dispatcharr" data-go="dispatcharr" class="btn sm">Open</a></div>${dispatcharrCard(cfg, health?.dispatcharrAutoSync)}</div>
        <div class="card"><div class="card-head"><div><h2>Automatic refresh schedules</h2><p>Channel scans run at fixed times, not at every restart. Change them in Settings.</p></div></div>
          <dl class="kv"><dt>Channel scans</dt><dd>${esc(cfg ? cfg.scanTimes.join(", ") || "Off" : "—")}</dd>
          <dt>Next scan</dt><dd>${esc(cfg?.nextScan ? new Date(cfg.nextScan).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "—")}</dd>
          <dt>Provider accounts</dt><dd>${esc(settings ? minutesLabel(settings.accountRefreshMinutes) : "—")}</dd>
          <dt>Dispatcharr EPG fallback</dt><dd>${cfg ? `${esc(cfg.dispatcharrEpgRefreshHours || 24)} h` : "—"}</dd></dl></div>
      </section>`;
    }
    render();
    return { update: render, destroy: () => {} };
  },
};
