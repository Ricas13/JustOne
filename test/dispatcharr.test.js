import test from "node:test";
import assert from "node:assert/strict";
import { chooseManagedChannelSurvivor, planDispatcharrInputs, provisionDispatcharrInputs, rankFromName, reconcileDispatcharr } from "../src/dispatcharr.js";
import { config } from "../src/config.js";

test("Dispatcharr reconciler reads JustOne stream rank", () => {
  assert.equal(rankFromName("BBC One [JO:007] [HD]"), 7);
  assert.ok(rankFromName("BBC One") > 1000000);
});

class FakeClient {
  constructor({ accounts = [], epg = [] } = {}) {
    this.accounts = structuredClone(accounts);
    this.epg = structuredClone(epg);
    this.calls = [];
    this.nextId = 100;
  }
  async list(path) {
    if (path === "/api/m3u/accounts/") return this.accounts;
    if (path === "/api/epg/sources/") return this.epg;
    throw new Error(`unexpected list ${path}`);
  }
  async request(path, { method = "GET", body } = {}) {
    this.calls.push({ path, method, body });
    if (path === "/api/m3u/accounts/" && method === "POST") {
      const row = { ...body, id: this.nextId++ };
      this.accounts.push(row);
      return row;
    }
    if (path === "/api/epg/sources/" && method === "POST") {
      const row = { ...body, id: this.nextId++ };
      this.epg.push(row);
      return row;
    }
    const m3uPatch = /^\/api\/m3u\/accounts\/(\d+)\/$/.exec(path);
    if (m3uPatch && method === "PATCH") return { ...body, id: Number(m3uPatch[1]) };
    const epgPatch = /^\/api\/epg\/sources\/(\d+)\/$/.exec(path);
    if (epgPatch && method === "PATCH") return { ...body, id: Number(epgPatch[1]) };
    if (/^\/api\/m3u\/refresh\/\d+\/$/.test(path) && method === "POST") return { success: true };
    if (path === "/api/epg/import/" && method === "POST") return { success: true };
    throw new Error(`unexpected request ${method} ${path}`);
  }
}

class FakeReconcileClient {
  constructor({ channels = [], streams = [], groups = [], logos = [] } = {}) {
    this.channels = structuredClone(channels);
    this.streams = structuredClone(streams);
    this.groups = structuredClone(groups);
    this.logos = structuredClone(logos);
    this.calls = [];
  }
  async list(path) {
    if (path === "/api/channels/channels/") return this.channels;
    if (path.startsWith("/api/channels/streams/")) return this.streams;
    if (path === "/api/channels/groups/") return this.groups;
    if (path === "/api/channels/logos/") return this.logos;
    throw new Error(`unexpected list ${path}`);
  }
  async request(path, { method = "GET", body } = {}) {
    this.calls.push({ path, method, body });
    throw new Error(`unexpected request in preview ${method} ${path}`);
  }
}

const state = {
  sources: [
    { id: "src_a", name: "Provider A - Line 1", enabled: true, maxStreams: 1, priority: 10 },
    { id: "src_b", name: "Provider B - Line 1", enabled: true, maxStreams: 2, priority: 20 },
  ],
};

test("Dispatcharr input preview creates one managed M3U per source plus canonical EPG", async () => {
  const client = new FakeClient();
  const result = await planDispatcharrInputs(state, { client });
  assert.equal(result.safe.counts["m3u:create"], 2);
  assert.equal(result.safe.counts["epg:create"], 1);
  const epgCreate = result.actions.find((row) => row.type === "epg" && row.action === "create");
  assert.equal(epgCreate.desired.refresh_interval, config.dispatcharr.epgRefreshHours);
  assert.equal(result.safe.actions.some((row) => String(row.internalPath).includes("key=")), false);
  assert.ok(result.safe.actions.some((row) => row.internalPath === "/m3u/source/src_a.m3u"));
  assert.ok(result.safe.actions.some((row) => row.internalPath === "/epg/guide.xml"));
});

test("Dispatcharr input preview updates only JustOne-managed accounts and reports name conflicts", async () => {
  const client = new FakeClient({
    accounts: [
      {
        id: 7,
        name: "JustOne | Provider A - Line 1",
        server_url: "http://old/m3u.m3u",
        max_streams: 9,
        is_active: true,
        account_type: "STD",
        refresh_interval: 0,
        stale_stream_days: 7,
        priority: 10,
        custom_properties: { justone_managed: true, justone_role: "filtered_m3u", justone_source_id: "src_a" },
      },
      { id: 8, name: "JustOne | Provider B - Line 1", custom_properties: {} },
    ],
  });
  const result = await planDispatcharrInputs(state, { client });
  assert.ok(result.safe.actions.some((row) => row.type === "m3u" && row.action === "update" && row.sourceId === "src_a"));
  assert.ok(result.safe.actions.some((row) => row.type === "m3u" && row.action === "conflict" && row.sourceId === "src_b"));
});

test("provision apply creates inputs and queues M3U/EPG refresh jobs", async () => {
  const client = new FakeClient();
  const previous = process.env.DISPATCHARR_APPLY_ENABLED;
  if (previous !== "true") {
    await assert.rejects(
      () => provisionDispatcharrInputs(state, { apply: true, refresh: true, client }),
      /apply is disabled/i,
    );
    return;
  }
  const result = await provisionDispatcharrInputs(state, { apply: true, refresh: true, client });
  assert.equal(result.refreshActions.filter((row) => row.type === "m3u-refresh").length, 2);
  assert.equal(result.refreshActions.filter((row) => row.type === "epg-refresh").length, 1);
});

test("global channel policy allows foreign DLHD static references", async () => {
  const snapshot = {
    channels: [
      { referenceKind:"channel", tvgId:"justone.channel.bbc-one", name:"BBC One UK", group:"TV | UK", number:1000, variants:[{url:"x"}] },
      { referenceKind:"channel", tvgId:"justone.channel.eurosport-greece", name:"EuroSport 1 Greece", group:"TV | Greece", number:4000, variants:[{url:"y"}] },
    ],
  };
  const client = new FakeReconcileClient({
    streams: [
      { id:11, tvg_id:"justone.channel.bbc-one", name:"BBC One [JO:000]" },
      { id:12, tvg_id:"justone.channel.eurosport-greece", name:"Eurosport [JO:000]" },
    ],
    groups: [{ id:1, name:"TV | UK" }],
  });
  const result = await reconcileDispatcharr(snapshot, { apply:false, client });
  assert.equal(result.readyForApply, true);
  assert.equal(result.counts["policy-violation"] || 0, 0);
  assert.ok(result.actions.some((row) => row.action === "create" && row.tvgId === "justone.channel.eurosport-greece"));
});



test("an explicitly narrowed country policy still blocks foreign static references", async () => {
  const previous = [...(config.dlhd.staticCountries || [])];
  config.dlhd.staticCountries = ["GB", "PT", "US"];
  try {
    const snapshot = {
      channels: [
        { referenceKind:"channel", tvgId:"justone.channel.bbc-one", name:"BBC One UK", group:"TV | UK", number:1000, variants:[{url:"x"}] },
        { referenceKind:"channel", tvgId:"justone.channel.eurosport-greece", name:"EuroSport 1 Greece", group:"TV | Greece", number:4000, variants:[{url:"y"}] },
      ],
    };
    const client = new FakeReconcileClient({
      streams: [
        { id:11, tvg_id:"justone.channel.bbc-one", name:"BBC One [JO:000]" },
        { id:12, tvg_id:"justone.channel.eurosport-greece", name:"Eurosport [JO:000]" },
      ],
      groups: [{ id:1, name:"TV | UK" }],
    });
    const result = await reconcileDispatcharr(snapshot, { apply:false, client });
    assert.equal(result.readyForApply, false);
    assert.equal(result.counts["policy-violation"], 1);
    assert.ok(result.actions.some((row) => row.action === "policy-violation" && row.country === "GR"));
  } finally {
    config.dlhd.staticCountries = previous;
  }
});

test("channel preview is not ready while desired JustOne streams have not been imported", async () => {
  const snapshot = {
    channels: [
      { referenceKind:"event", tvgId:"justone.event.new-game", name:"New Game", group:"Events | Football", number:90000, variants:[{url:"x"}] },
    ],
  };
  const result = await reconcileDispatcharr(snapshot, { apply:false, client:new FakeReconcileClient() });
  assert.equal(result.readyForApply, false);
  assert.equal(result.counts["waiting-for-streams"], 1);
  assert.match(result.blockers.join(" "), /waiting for Dispatcharr stream import/i);
});

test("channel preview expires stale events but keeps unknown static orphans non-destructive", async () => {
  const snapshot = {
    channels: [
      { referenceKind:"event", tvgId:"justone.event.current", name:"Current Game", group:"Events | Football", number:90000, variants:[{url:"x"}] },
    ],
  };
  const client = new FakeReconcileClient({
    channels: [
      { id:21, tvg_id:"justone.event.old", name:"Old Game", streams:[31] },
      { id:22, tvg_id:"justone.channel.unknown", name:"Mystery Channel", streams:[32] },
      { id:23, tvg_id:"justone.channel.tnt-argentina", name:"TNT Sports Argentina", streams:[33] },
    ],
    streams: [{ id:30, tvg_id:"justone.event.current", name:"Current Game [JO:000]" }],
    groups: [{ id:1, name:"Events | Football" }],
  });
  const result = await reconcileDispatcharr(snapshot, { apply:false, client });
  assert.equal(result.readyForApply, true);
  assert.ok(result.actions.some((row) => row.action === "delete-stale-event" && row.id === 21));
  assert.ok(result.actions.some((row) => row.action === "orphan-static" && row.id === 22));
  assert.ok(result.actions.some((row) => row.action === "orphan-static" && row.id === 23));
  assert.equal(result.actions.some((row) => row.action === "delete-policy-static" && row.id === 23), false);
});


class MutableReconcileClient extends FakeReconcileClient {
  constructor(options = {}) {
    super(options);
    this.nextId = 1000;
  }

  async request(path, { method = "GET", body } = {}) {
    this.calls.push({ path, method, body });
    if (path === "/api/channels/channels/" && method === "POST") {
      const row = { ...body, id: this.nextId++ };
      this.channels.push(row);
      return row;
    }
    const match = /^\/api\/channels\/channels\/(\d+)\/$/.exec(path);
    if (match && method === "PATCH") {
      const id = Number(match[1]);
      const index = this.channels.findIndex((row) => Number(row.id) === id);
      if (index < 0) throw new Error(`missing channel ${id}`);
      this.channels[index] = { ...this.channels[index], ...body };
      return this.channels[index];
    }
    if (match && method === "DELETE") {
      const id = Number(match[1]);
      this.channels = this.channels.filter((row) => Number(row.id) !== id);
      return null;
    }
    if (path === "/api/channels/groups/" && method === "POST") {
      const row = { ...body, id: this.nextId++ };
      this.groups.push(row);
      return row;
    }
    if (path === "/api/channels/logos/" && method === "POST") {
      const row = { ...body, id: this.nextId++ };
      this.logos.push(row);
      return row;
    }
    throw new Error(`unexpected request ${method} ${path}`);
  }
}

test("duplicate managed channels are repairable rather than blocking reconciliation", async () => {
  const snapshot = {
    channels: [
      { referenceKind:"channel", tvgId:"justone.channel.viaplay-sports-2-uk", name:"Viaplay Sports 2 UK", group:"TV | UK", number:1200, variants:[{url:"x"}] },
    ],
  };
  const client = new FakeReconcileClient({
    channels: [
      { id:41, tvg_id:"justone.channel.viaplay-sports-2-uk", name:"Old copy", channel_number:1200, channel_group_id:1, streams:[11] },
      { id:42, tvg_id:"justone.channel.viaplay-sports-2-uk", name:"Current copy", channel_number:1200, channel_group_id:1, streams:[11,12], epg_data_id:77 },
    ],
    streams: [
      { id:11, tvg_id:"justone.channel.viaplay-sports-2-uk", name:"Viaplay Sports 2 UK [JO:001]" },
      { id:12, tvg_id:"justone.channel.viaplay-sports-2-uk", name:"Viaplay Sports 2 UK [JO:002]" },
    ],
    groups: [{ id:1, name:"TV | UK" }],
  });

  const result = await reconcileDispatcharr(snapshot, { apply:false, client });
  assert.equal(result.readyForApply, true);
  assert.equal(result.blockers.length, 0);
  assert.equal(result.counts["merge-duplicate-managed-channel"], 1);
  const merge = result.actions.find((row) => row.action === "merge-duplicate-managed-channel");
  assert.equal(merge.id, 42);
  assert.deepEqual(merge.duplicateIds, [41]);
});

test("managed duplicate survivor prefers EPG mapping, then stream coverage, then stable lowest id", () => {
  assert.equal(chooseManagedChannelSurvivor([
    { id:1, streams:[1,2,3] },
    { id:9, streams:[1], epg_data_id:55 },
  ]).id, 9);
  assert.equal(chooseManagedChannelSurvivor([
    { id:7, streams:[1] },
    { id:8, streams:[1,2] },
  ]).id, 8);
  assert.equal(chooseManagedChannelSurvivor([
    { id:5, streams:[1] },
    { id:3, streams:[1] },
  ]).id, 3);
});

test("apply updates duplicate survivor before deleting redundant managed channels", async () => {
  const previousApply = config.dispatcharr.applyEnabled;
  config.dispatcharr.applyEnabled = true;
  try {
    const snapshot = {
      channels: [
        { referenceKind:"channel", tvgId:"justone.channel.viaplay-sports-2-uk", name:"Viaplay Sports 2 UK", group:"TV | UK", number:1200, variants:[{url:"x"}] },
      ],
    };
    const client = new MutableReconcileClient({
      channels: [
        { id:41, tvg_id:"justone.channel.viaplay-sports-2-uk", name:"Duplicate A", channel_number:1200, channel_group_id:1, streams:[11] },
        { id:42, tvg_id:"justone.channel.viaplay-sports-2-uk", name:"Duplicate B", channel_number:1200, channel_group_id:1, streams:[11], epg_data_id:77 },
      ],
      streams: [
        { id:11, tvg_id:"justone.channel.viaplay-sports-2-uk", name:"Viaplay Sports 2 UK [JO:001]" },
        { id:12, tvg_id:"justone.channel.viaplay-sports-2-uk", name:"Viaplay Sports 2 UK [JO:002]" },
      ],
      groups: [{ id:1, name:"TV | UK" }],
    });

    const result = await reconcileDispatcharr(snapshot, { apply:true, client });
    assert.equal(result.readyForApply, true);
    assert.equal(client.channels.length, 1);
    assert.equal(client.channels[0].id, 42);
    assert.equal(client.channels[0].name, "Viaplay Sports 2 UK");
    assert.deepEqual(client.channels[0].streams, [11,12]);
    assert.equal(client.channels[0].epg_data_id, 77);

    const patchIndex = client.calls.findIndex((row) => row.method === "PATCH" && row.path === "/api/channels/channels/42/");
    const deleteIndex = client.calls.findIndex((row) => row.method === "DELETE" && row.path === "/api/channels/channels/41/");
    assert.ok(patchIndex >= 0);
    assert.ok(deleteIndex > patchIndex);
  } finally {
    config.dispatcharr.applyEnabled = previousApply;
  }
});

test("duplicate cleanup never deletes anything if survivor update fails", async () => {
  const previousApply = config.dispatcharr.applyEnabled;
  config.dispatcharr.applyEnabled = true;
  try {
    const snapshot = {
      channels: [
        { referenceKind:"channel", tvgId:"justone.channel.test", name:"Test Channel", group:"TV | UK", number:1201, variants:[{url:"x"}] },
      ],
    };
    const client = new MutableReconcileClient({
      channels: [
        { id:51, tvg_id:"justone.channel.test", name:"Duplicate A", channel_number:1201, channel_group_id:1, streams:[21] },
        { id:52, tvg_id:"justone.channel.test", name:"Duplicate B", channel_number:1201, channel_group_id:1, streams:[21], epg_data_id:88 },
      ],
      streams: [
        { id:21, tvg_id:"justone.channel.test", name:"Test Channel [JO:001]" },
        { id:22, tvg_id:"justone.channel.test", name:"Test Channel [JO:002]" },
      ],
      groups: [{ id:1, name:"TV | UK" }],
    });
    const originalRequest = client.request.bind(client);
    client.request = async (path, options = {}) => {
      if (path === "/api/channels/channels/52/" && options.method === "PATCH") {
        client.calls.push({ path, ...options });
        throw new Error("simulated survivor update failure");
      }
      return originalRequest(path, options);
    };

    await assert.rejects(
      () => reconcileDispatcharr(snapshot, { apply:true, client }),
      /simulated survivor update failure/,
    );
    assert.equal(client.channels.length, 2);
    assert.equal(client.calls.some((row) => row.method === "DELETE"), false);
  } finally {
    config.dispatcharr.applyEnabled = previousApply;
  }
});

test("channel preview deletes expired provider events and, with a full lineup, orphaned static channels", async () => {
  const desired = Array.from({ length: 100 }, (_, i) => ({
    referenceKind: "channel", tvgId: `justone.channel.keep-${i}`, name: `Keep ${i}`, group: "TV | UK", number: 1000 + i, variants: [{ url: "x" }],
  }));
  const client = new FakeReconcileClient({
    channels: [
      { id: 1, tvg_id: "justone.pevent.old", name: "Old provider event", streams: [] },
      { id: 2, tvg_id: "justone.channel.espn-usa", name: "ESPN USA", streams: [] },
      { id: 3, tvg_id: "other.channel", name: "Not managed", streams: [] },
    ],
    streams: desired.map((c, i) => ({ id: 100 + i, tvg_id: c.tvgId, name: `${c.name} [JO:000]` })),
    groups: [{ id: 1, name: "TV | UK" }],
  });
  const result = await reconcileDispatcharr({ channels: desired }, { apply: false, client });
  assert.ok(result.actions.some((row) => row.action === "delete-stale-event" && row.id === 1));
  assert.ok(result.actions.some((row) => row.action === "delete-orphan-static" && row.id === 2));
  assert.equal(result.actions.some((row) => row.id === 3), false);
});
