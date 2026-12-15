// Native stream monitoring. Only loaded when the stream proxy is enabled (see app.js).
import { $, api, bytes, data, esc, icon, num } from "./core.js";

export default {
  id: "streams", title: "Streams", icon: "activity", subtitle: "Live relays served by the native stream proxy",
  mount(root, ctx) {
    ctx.setActions("");
    root.innerHTML = `<div class="stack" id="st"><div class="card empty">Loading…</div></div>`;
    let timer = null, alive = true;
    async function tick() {
      try {
        const s = await api("/api/streams");
        const relays = s.relays || [];
        $("#st", root).innerHTML = `<div class="grid g-kpi"><div class="card kpi"><div class="k">Active relays</div><div class="v">${num(relays.length)}</div></div><div class="card kpi"><div class="k">Viewers</div><div class="v">${num(relays.reduce((n, r) => n + (r.viewers || 0), 0))}</div></div></div>
          <div class="table-wrap"><table><thead><tr><th>Channel</th><th>Status</th><th>Source</th><th>Quality</th><th class="r">Viewers</th><th class="r">Bitrate</th><th class="r">Data</th></tr></thead><tbody>${
            relays.map((r) => `<tr><td><strong>${esc(r.channelName)}</strong></td><td>${esc(r.status)}</td><td>${esc(r.sourceName || "—")}<span class="sub">${esc(r.upstreamHost || "")}</span></td><td>${esc(r.quality || "—")}</td><td class="r num">${num(r.viewers)}</td><td class="r num">${esc(r.bitrateMbps)} Mbps</td><td class="r num">${esc(bytes(r.bytes))}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">No active relays.</td></tr>`}</tbody></table></div>`;
      } catch (e) { $("#st", root).innerHTML = `<div class="callout bad">${esc(e.message)}</div>`; }
      if (alive) timer = setTimeout(tick, 3000);
    }
    tick();
    return { update() {}, destroy() { alive = false; clearTimeout(timer); } };
  },
};
