// Films and TV. Only loaded when the service is configured (VOD_KEY).
import { $, ago, api, badge, confirmModal, esc, formModal, icon, modal, num, toast } from "./core.js";

const kpi = (label, value, sub = "") => `<div class="card kpi"><div class="k">${esc(label)}</div><div class="v">${value}</div>${sub ? `<div class="muted">${esc(sub)}</div>` : ""}</div>`;
const when = (ms) => (ms ? ago(new Date(ms).toISOString()) : "never");

export default {
  id: "vod", title: "Films & TV", icon: "film", subtitle: "Library built from your lists, played through Dispatcharr",
  mount(root, ctx) {
    root.innerHTML = `<div class="stack" id="vod"><div class="card empty">Loading…</div></div>`;
    ctx.setActions("");
    let timer = null, alive = true, s = null, held = [];
    const call = (path, method = "GET", body) => api(`/api/vod${path}`, { method, body });

    function render() {
      const p = s.playback, set = s.settings, names = new Map(s.sources.map((x) => [x.id, x.name]));
      const connected = p.lists.filter((x) => x.usable).length, heldCount = s.held.reduce((n, x) => n + x.n, 0);
      const tooFew = connected > 0 && p.mostFilms === 0;
      $("#vod", root).innerHTML = `
      ${s.error ? `<div class="callout bad">Building: ${esc(s.error)}</div>` : ""}
      ${p.error ? `<div class="callout bad">Playback: ${esc(p.error)}</div>` : ""}
      ${s.busy ? `<div class="callout">Reading a large list, so the library numbers below can be a few minutes old. Films keep playing.</div>` : ""}
      ${s.lastPublish?.blocked ? `<div class="callout warn">${num(s.lastPublish.blocked)} files would be removed because their titles left your lists. That is a lot at once, so nothing was removed. <button class="btn" data-do="removal">Remove them</button></div>` : ""}
      ${s.lastPublish?.unplayable ? `<div class="callout warn">Your provider refuses an unusually large part of the library, so ${num(s.lastPublish.unplayable)} files were left in place. If this lasts for days, you can hide them. They come back when they work again. <button class="btn" data-do="hide">Hide them</button></div>` : ""}
      ${tooFew ? `<div class="callout warn">Your ${num(p.total)} connections are all kept for Live TV (${num(set.livePeak)} at its busiest and ${num(set.spare)} spare), so no film can start. Add lists, or lower these numbers in Settings.</div>` : ""}
      <div class="grid g-kpi">
        ${kpi("Films in the library", num(s.published.movies), `aim ${num(set.targetMovies)} of ${num(s.index.movies)}`)}
        ${kpi("Series in the library", num(s.published.series), `aim ${num(set.targetSeries)} of ${num(s.index.series)}`)}
        ${kpi("Episodes", num(s.published.episodes))}
        ${kpi("Held back", num(heldCount), "not certain enough")}
        ${kpi("Films possible at once", num(p.mostFilms), `${num(p.films)} playing, ${num(p.live)} live, ${num(p.free)} of ${num(p.total)} free`)}
      </div>
      <section class="grid g-2">
        <div class="card"><div class="card-head"><div><h2>Library</h2><p>${esc(set.running ? s.activity : "Stopped. Nothing is read or written.")}</p></div>${badge(set.running ? "green" : "grey", set.running ? "Running" : "Stopped")}</div>
          <div class="row"><button class="btn ${set.running ? "" : "primary"}" data-do="run">${icon("power")} ${set.running ? "Stop" : "Start"}</button><button class="btn" data-do="settings">${icon("sliders")} Settings</button><button class="btn" data-do="sync" ${set.running ? "" : "disabled"}>${icon("refresh")} Read lists now</button></div>
          <dl class="kv"><dt>Lists last read</dt><dd>${esc(when(s.lastSync))}</dd><dt>Languages</dt><dd>${esc(set.languages || "all")}</dd><dt>Titles checked with TMDB</dt><dd>${s.tmdb ? "yes" : "no, TMDB_API_KEY is not set"}</dd><dt>Checked if they play</dt><dd>${set.checking ? `${num(s.health.checked)} of ${num(s.health.total)}, ${esc(s.checker)}` : "off"}</dd><dt>Refused by the provider</dt><dd>${num(s.health.hidden)} hidden, ${num(s.health.once)} waiting for a second check</dd><dt>Adult titles left out</dt><dd>${num(s.index.adult)}</dd></dl></div>
        <div class="card"><div class="card-head"><div><h2>Dispatcharr</h2><p>Films use the same connections and the same count as Live TV.</p></div>${badge(connected ? "green" : "grey", connected ? `${connected} connected` : "Not connected")}</div>
          <div class="row"><button class="btn ${connected ? "" : "primary"}" data-do="connect">${icon("network")} Connect lists</button></div>
          ${p.lists.filter((x) => !x.usable).map((x) => `<p class="muted">${esc(names.get(x.source) || x.source)}: ${esc(x.reason)}</p>`).join("")}
          ${p.viewers.map((v) => `<p><strong>${esc(v.title)}</strong> <span class="muted">from ${esc(names.get(v.source) || "—")}${v.paused ? ", paused" : ""}</span></p>`).join("") || `<p class="muted">Nobody is watching a film.</p>`}
          ${p.problems?.length ? `<p><strong>Did not play</strong></p>${p.problems.slice(0, 8).map((x) => `<p class="muted">${esc(x.title)}: ${esc(x.reason)}, ${esc(when(x.at))}</p>`).join("")}` : ""}</div>
      </section>
      <div class="table-wrap"><table><thead><tr><th>List</th><th class="r">Films</th><th class="r">Series</th><th>Episodes</th><th>Last read</th></tr></thead><tbody>${
        s.sources.map((x) => `<tr><td><strong>${esc(x.name)}</strong>${x.error ? `<span class="sub">${esc(x.error)}</span>` : ""}</td><td class="r num">${num(x.movies ?? NaN)}</td><td class="r num">${num(x.series ?? NaN)}</td><td>${x.episodes_ok ? "same numbering" : "not used"}</td><td>${esc(when(x.synced_at))}</td></tr>`).join("") || `<tr><td colspan="5" class="empty">No lists read yet.</td></tr>`}</tbody></table></div>
      <section class="grid g-2">
        <div class="card"><div class="card-head"><div><h2>Folders for the media server</h2><p>Add each folder to a library of its own type: Films or TV.</p></div></div>${s.folders.length ? `<div class="table-wrap"><table><tbody>${s.folders.map((x) => `<tr><td class="mono">${esc(x.root)}</td><td class="r num">${num(x.titles)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">None yet.</p>`}</div>
        <div class="card"><div class="card-head"><div><h2>Held back</h2><p>These need a clearer ID, name or year. They are not guessed.</p></div><button class="btn" data-do="recheck" ${heldCount ? "" : "disabled"}>Check again</button></div>
          ${s.held.map((x) => `<p>${num(x.n)} × ${esc(x.reason)}</p>`).join("") || `<p class="muted">None.</p>`}
          ${held.slice(0, 20).map((x) => `<p class="muted">${esc(x.raw)}: ${esc(x.reason)}</p>`).join("")}</div>
      </section>`;
    }

    async function tick(force = false) {
      clearTimeout(timer);
      try {
        const next = await call("/status");
        if (!next.held.length) held = []; else if (!next.busy) held = await call("/held?limit=20").catch(() => held);
        s = next;
        if (alive && (force || !root.querySelector("button:focus"))) render();
      } catch (e) { if (alive) $("#vod", root).innerHTML = `<div class="callout bad">${esc(e.message)}</div>`; }
      if (alive) timer = setTimeout(tick, document.hidden ? 60000 : 5000);
    }

    const actions = {
      run: async () => { await call("/settings", "PUT", { running: !s.settings.running }); },
      sync: async () => { await call("/sync", "POST", {}); toast("Reading the lists. This can take a few minutes."); },
      recheck: async () => { const r = await call("/recheck", "POST", {}); toast(`${num(r.reset)} titles will be checked again.`); },
      removal: async () => { if (await confirmModal({ title: "Remove files", message: `Remove ${num(s.lastPublish.blocked)} library files whose titles left your lists?`, confirmLabel: "Remove", danger: true })) await call("/allow-removal", "POST", {}); },
      hide: async () => { if (await confirmModal({ title: "Hide files", message: `Hide ${num(s.lastPublish.unplayable)} files that your provider refuses to send?`, confirmLabel: "Hide", danger: true })) await call("/allow-hiding", "POST", {}); },
      settings: async () => {
        const set = s.settings;
        await formModal({
          title: "Films and TV", description: "Raising a number adds titles. Lowering it stops growth but removes nothing.",
          fields: [
            { name: "targetMovies", label: "Films wanted", type: "number", min: 0, value: set.targetMovies, required: true },
            { name: "targetSeries", label: "Series wanted", type: "number", min: 0, value: set.targetSeries, required: true },
            { name: "languages", label: "Languages", value: set.languages, wide: true, hint: `Empty means all. Most common: ${s.languages.slice(0, 12).map((x) => x.lang).join(", ") || "none read yet"}` },
            { name: "checking", label: "Hide titles the provider refuses", type: "select", value: set.checking ? "on" : "off", options: [{ value: "on", label: "On" }, { value: "off", label: "Off" }], hint: "Checks one title per second while nobody is watching" },
            { name: "checkFirst", label: "Check these languages first", value: set.checkFirst },
            { name: "livePeak", label: "Connections kept for Live TV", type: "number", min: 0, value: set.livePeak, required: true, hint: "0 shares everything, first come first served" },
            { name: "spare", label: "Extra connections kept free", type: "number", min: 0, value: set.spare, required: true, hint: "Optional. 2 makes failed channel changes less likely" },
          ],
          submit: (v) => call("/settings", "PUT", { ...v, checking: v.checking === "on", targetMovies: Number(v.targetMovies), targetSeries: Number(v.targetSeries), livePeak: Number(v.livePeak), spare: Number(v.spare) }),
        });
      },
      connect: async () => {
        const plan = await call("/connect", "POST", { apply: false });
        const rows = plan.lists.map((x) => `<p><strong>${esc(x.name || x.source)}</strong>: ${esc(x.result)}</p>`).join("") || "<p>No lists found.</p>";
        const ok = await modal({ title: "Connect lists to Dispatcharr", submitLabel: "Connect", body: `<p>This adds one film account per list in Dispatcharr and joins it with the Live TV account of the same login, so both share one connection count. Lists you add later are connected automatically.</p>${rows}` });
        if (!ok) return;
        const done = await call("/connect", "POST", { apply: true });
        toast(done.lists.map((x) => `${x.name || x.source}: ${x.result}`).join(" · "));
      },
    };
    root.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-do]");
      if (!button || !s) return;
      button.disabled = true;
      try { await actions[button.dataset.do](); } catch (e) { toast(e.message, { bad: true }); }
      button.disabled = false;
      button.blur();
      await tick(true);
    });
    tick(true);
    return { update() {}, destroy() { alive = false; clearTimeout(timer); } };
  },
};
