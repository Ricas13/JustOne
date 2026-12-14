import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDlhdReference,
  filterSourceRowsByDlhd,
  parse247Html,
  parseProtectedSchedule,
  parseScheduleHtml,
} from "../src/dlhd.js";

test("parses 24/7 channels", () => {
  const html = '<a href="/watch.php?id=35"><div class="card__title">BBC One UK</div></a><a href="/watch.php?id=36"><div class="card__title">Sky Sports Football UK</div></a>';
  assert.deepEqual(parse247Html(html).map((x) => x.name), ["BBC One UK", "Sky Sports Football UK"]);
});

test("24/7 parser prefers nearby card title over generic watch-link text", () => {
  const html = '<div class="card"><a href="/watch.php?id=35"><span>Watch Now</span></a><div class="card__title">BBC One UK</div></div>';
  assert.deepEqual(parse247Html(html).map((x) => x.name), ["BBC One UK"]);
});

test("24/7 parser resolves a title that appears before the channel link", () => {
  const html = '<div class="card"><div class="card__title">BBC Four UK</div><a href="/watch.php?id=37"><span>Watch Now</span></a></div>';
  assert.deepEqual(parse247Html(html).map((x) => x.name), ["BBC Four UK"]);
});

test("24/7 parser does not borrow an adjacent card title", () => {
  const html = [
    '<div class="card"><div class="card__title">BBC One UK</div><a href="/watch.php?id=35">Watch Now</a></div>',
    '<div class="card"><a href="/watch.php?id=36">Watch Now</a><div class="card__title">RTP 1 Portugal</div></div>',
    '<div class="card"><div class="card__title">ESPN USA</div><a href="/watch.php?id=37">Watch Now</a></div>',
  ].join('');
  assert.deepEqual(parse247Html(html).map((x) => [x.id, x.name]), [
    ["35", "BBC One UK"],
    ["36", "RTP 1 Portugal"],
    ["37", "ESPN USA"],
  ]);
});

test("DLHD static references retain global country metadata and friendly groups", () => {
  const reference = buildDlhdReference({ channels: [
    { id:"35", name:"BBC One UK" },
    { id:"80", name:"RTP 1 Portugal" },
    { id:"99", name:"ESPN USA" },
    { id:"120", name:"Canal+ Foot France" },
    { id:"121", name:"beIN Sports 2 Malaysia" },
  ] });
  assert.deepEqual(reference.channels.map((x) => [x.country, x.group]), [
    ["GB", "TV | UK"],
    ["PT", "TV | PT"],
    ["US", "TV | USA"],
    ["FR", "TV | France"],
    ["MY", "TV | Malaysia"],
  ]);
});

test("events carried by a normal DLHD channel become linear schedule metadata, not duplicate event channels", () => {
  const schedule = {
    events: [{
      id:"evt-1", title:"Arsenal vs Chelsea", category:"Football", start:1000, end:2000,
      channels:[{ id:"66", name:"Sky Sports Football UK" }],
    }],
  };
  const reference = buildDlhdReference({
    channels: [{ id:"66", name:"Sky Sports Football UK" }],
    schedule,
  });
  assert.equal(reference.events.length, 0);
  assert.equal(reference.linearEvents.length, 1);
  assert.equal(reference.linearEvents[0].linkedStaticChannels[0].name, "Sky Sports Football UK");
});

test("standalone PPV/event-stream schedule entries remain event channels", () => {
  const schedule = {
    events: [{
      id:"evt-ppv", title:"UFC 400", category:"PPV Events", start:1000, end:2000,
      channels:[{ id:"9000", name:"Event PPV" }],
    }],
  };
  const reference = buildDlhdReference({
    channels: [{ id:"66", name:"Sky Sports Football UK" }],
    schedule,
  });
  assert.equal(reference.linearEvents.length, 0);
  assert.equal(reference.events.length, 1);
  assert.equal(reference.events[0].name, "UFC 400");
});

test("parses public schedule events and linked channels", () => {
  const html = `<div>Sunday 13th Sep 2026 - Schedule Time UK GMT</div><div class="card__meta">All Soccer Events ⚽</div><span>11:00</span><div class="schedule__eventTitle">England - Championship : Sheffield United vs Wolverhampton Wanderers</div><a href="/watch.php?id=66">Sky Sports Football UK</a><a href="/watch.php?id=134">Event Stream</a>`;
  const out = parseScheduleHtml(html);
  assert.equal(out.events.length, 1);
  assert.equal(out.events[0].channels[0].name, "Sky Sports Football UK");
  assert.ok(out.events[0].start);
});

test("protected schedule parser reads channels and channels2", () => {
  const out = parseProtectedSchedule({ data: { "Sunday 13th Sep 2026": { Football: [{ time: "11:00", event: "A vs B", channels: [{ channel_name: "Sky Sports Football UK", channel_id: "66" }], channels2: [{ channel_name: "Alt", channel_id: "77" }] }] } } });
  assert.equal(out.events[0].channels.length, 2);
});

test("filters IPTV rows to DLHD channel and event catalogue", () => {
  const schedule = parseScheduleHtml(`<div>Sunday 13th Sep 2026 - Schedule Time UK GMT</div><div class="card__meta">Football</div><span>11:00</span><div class="schedule__eventTitle">Sheffield United vs Wolverhampton Wanderers</div><a href="/watch.php?id=66">Sky Sports Football UK</a>`);
  const reference = buildDlhdReference({ channels: [{ id: "35", name: "BBC One UK" }], schedule });
  const sourceRows = [
    { source: { id: "a" }, row: { name: "UK| BBC 1 FHD", tvgName: "BBC 1 FHD" } },
    { source: { id: "a" }, row: { name: "Sky Sports Football HD", tvgName: "Sky Sports Football UK" } },
    { source: { id: "a" }, row: { name: "Random Shopping TV" } },
  ];
  const filtered = filterSourceRowsByDlhd(sourceRows, reference);
  assert.equal(filtered.matchedInputRows, 2);
  assert.equal(filtered.rows.filter((x) => x.reference.kind === "channel").length, 1);
  assert.equal(filtered.rows.filter((x) => x.reference.kind === "event").length, 1);
  assert.equal(filtered.unmatchedReferences.length, 0);
});

// Markup copied from the live daddylivetv.top 24/7 page (names in the link's title attribute).
const dlcLink = (id, name) => `<a href="https://daddylivetv.top/watch.php?dlc=${id}" title="${name} live stream" target="_blank" rel="noopener"><span>${name} <span class="liveBadge" title="Channel - Matchora" style="background:#0f3460">▶</span></span></a>`;
const dlcPage = (items, total, extra = "") => `<div class="channelsGrid" id="channelsGrid">${items.map(([id, name]) => dlcLink(id, name)).join("")}</div>
  <div class="loadMoreWrap" id="loadMoreWrap" data-offset="${items.length}" data-step="2" data-endpoint="https://daddylivetv.top/channels-more.php?list=list19">
    <span class="loadMoreInfo" id="loadMoreInfo">Showing <b>${items.length}</b> of ${total} channels</span></div>${extra}`;

test("parse247Html reads dlc links and takes the name from the title attribute", async () => {
  const { parse247Html } = await import("../src/dlhd.js");
  const rows = parse247Html(dlcPage([[14947, "Benfica TV"], [14978, "BTV 1"], [14717, "ALL Women&#039;S Sports"], [14784, "At&amp;T Sportsnet Southwest"]], 4), "https://daddylivetv.top");
  assert.deepEqual(rows.map((r) => [r.id, r.name]), [
    ["14947", "Benfica TV"], ["14978", "BTV 1"], ["14717", "ALL Women'S Sports"], ["14784", "At&T Sportsnet Southwest"],
  ]);
});

test("parseLoadMoreInfo reads the endpoint, step and advertised total", async () => {
  const { parseLoadMoreInfo } = await import("../src/dlhd.js");
  const info = parseLoadMoreInfo(dlcPage([[1, "A"], [2, "B"]], 2647));
  assert.equal(info.total, 2647);
  assert.equal(info.step, 2);
  assert.equal(info.endpoint, "https://daddylivetv.top/channels-more.php?list=list19");
});

test("fetchChannelCatalogue follows load-more (HTML and JSON replies) until the total is reached", async () => {
  const { fetchChannelCatalogue } = await import("../src/dlhd.js");
  const first = dlcPage([[1, "Alpha"], [2, "Beta"]], 6);
  const calls = [];
  const fetchText = async (url) => {
    calls.push(new URL(url).searchParams.get("offset"));
    return calls.length === 1
      ? [3, 4].map((id) => dlcLink(id, `Chan ${id}`)).join("")
      : JSON.stringify({ html: [5, 6].map((id) => dlcLink(id, `Chan ${id}`)).join("") });
  };
  const rows = await fetchChannelCatalogue(first, "https://daddylivetv.top", fetchText);
  assert.deepEqual(rows.map((r) => r.id), ["1", "2", "3", "4", "5", "6"]);
  assert.deepEqual(calls, ["2", "4"]);
});

test("a partial channel list is rejected instead of replacing the full one", async () => {
  const { fetchChannelCatalogue } = await import("../src/dlhd.js");
  const first = dlcPage([[1, "Alpha"], [2, "Beta"]], 2647);
  await assert.rejects(fetchChannelCatalogue(first, "https://daddylivetv.top", async () => "<html>nothing</html>"), /incomplete: 2 of 2647 channels.*nothing/);
  const noEndpoint = first.replace(/data-endpoint="[^"]*"/, "");
  await assert.rejects(fetchChannelCatalogue(noEndpoint, "https://daddylivetv.top", async () => ""), /no load-more endpoint/);
});

test("a page with no load-more block is returned as is", async () => {
  const { fetchChannelCatalogue } = await import("../src/dlhd.js");
  const rows = await fetchChannelCatalogue('<a href="/watch.php?id=35"><div class="card__title">BBC One UK</div></a>', "https://dlive.sx", async () => { throw new Error("must not fetch"); });
  assert.equal(rows[0].name, "BBC One UK");
});

test("fetchChannelCatalogue copes with a server that caps each reply below the requested limit", async () => {
  const { fetchChannelCatalogue } = await import("../src/dlhd.js");
  const all = Array.from({ length: 11 }, (_, i) => [100 + i, `Chan ${i}`]);
  const first = dlcPage(all.slice(0, 3), 11).replace('data-step="2"', 'data-step="5"');
  const requests = [];
  // Mirrors daddylivetv.top: `limit` is ignored above 4 rows, replies are JSON with hasMore.
  const fetchText = async (url) => {
    const offset = Number(new URL(url).searchParams.get("offset"));
    requests.push(offset);
    const slice = all.slice(offset, offset + 4);
    return JSON.stringify({ html: slice.map(([id, name]) => dlcLink(id, name)).join(""), total: 11, loaded: Math.min(11, offset + slice.length), hasMore: offset + slice.length < 11 });
  };
  const rows = await fetchChannelCatalogue(first, "https://daddylivetv.top", fetchText);
  assert.equal(rows.length, 11);
  assert.deepEqual(rows.map((r) => r.id), all.map(([id]) => String(id)));
  assert.deepEqual(requests, [3, 7]);
});
