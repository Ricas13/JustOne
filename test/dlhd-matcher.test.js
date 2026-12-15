import test from "node:test";
import assert from "node:assert/strict";
import { createDlhdMatcher, isEventLikeRow } from "../src/dlhd-matcher.js";
import { mappingAllowedForCountries } from "../src/catalog.js";

const reference = {
  channels: [
    { id:"bbc", kind:"channel", name:"BBC One UK", aliases:["BBC One UK"] },
    { id:"bbc4", kind:"channel", name:"BBC Four UK", aliases:["BBC Four UK"] },
    { id:"rtp", kind:"channel", name:"RTP 1 Portugal", aliases:["RTP 1 Portugal"] },
    { id:"tvi", kind:"channel", name:"TVI Reality Portugal", aliases:["TVI Reality Portugal"] },
    { id:"eleven1", kind:"channel", name:"Eleven Sports 1 Portugal", aliases:["Eleven Sports 1 Portugal"] },
    { id:"daznuk", kind:"channel", name:"DAZN 1 UK", aliases:["DAZN 1 UK"] },
    { id:"espn", kind:"channel", name:"ESPN USA", aliases:["ESPN USA"] },
    { id:"bravo", kind:"channel", name:"Bravo USA", aliases:["Bravo USA"] },
    { id:"fox", kind:"channel", name:"FOX USA", aliases:["FOX USA"] },
    { id:"crime", kind:"channel", name:"Crime+ Investigation USA", aliases:["Crime+ Investigation USA"] },
    { id:"id", kind:"channel", name:"Investigation Discovery (ID USA)", aliases:["Investigation Discovery (ID USA)"] },
    { id:"racer", kind:"channel", name:"Racer TV USA", aliases:["Racer TV USA"] },
    { id:"spectrum", kind:"channel", name:"Spectrum SportsNet USA", aliases:["Spectrum SportsNet USA"] },
    { id:"tudn", kind:"channel", name:"TUDN USA", aliases:["TUDN USA"] },
    { id:"sky", kind:"channel", name:"Sky Sports Main Event UK", aliases:["Sky Sports Main Event UK"] },
    { id:"skyaction", kind:"channel", name:"Sky Sports Action UK", aliases:["Sky Sports Action UK"] },
    { id:"skyscifi", kind:"channel", name:"Sky Cinema Sci-Fi Horror UK", aliases:["Sky Cinema Sci-Fi Horror UK"] },
    { id:"canal", kind:"channel", name:"Canal Plus France", aliases:["Canal Plus France"] },
    { id:"benfica", kind:"channel", name:"Benfica TV PT", aliases:["Benfica TV PT"] },
    { id:"tnt1", kind:"channel", name:"TNT Sports 1 UK", aliases:["TNT Sports 1 UK"] },
    { id:"via1", kind:"channel", name:"Viaplay Sports 1 UK", aliases:["Viaplay Sports 1 UK"] },
    { id:"abcny", kind:"channel", name:"ABC NY USA", aliases:["ABC NY USA"] },
    { id:"cbsny", kind:"channel", name:"CBSNY USA", aliases:["CBSNY USA"] },
    { id:"nbcny", kind:"channel", name:"NBCNY USA", aliases:["NBCNY USA"] },
    { id:"foxny", kind:"channel", name:"FOXNY USA", aliases:["FOXNY USA"] },
    { id:"pix", kind:"channel", name:"CW PIX 11 USA", aliases:["CW PIX 11 USA"] },
    { id:"my9", kind:"channel", name:"MY9TV USA", aliases:["MY9TV USA"] },
    { id:"btn", kind:"channel", name:"BIG TEN Network (BTN USA)", aliases:["BIG TEN Network (BTN USA)"] },
    { id:"mgm", kind:"channel", name:"MGM+ USA / Epix", aliases:["MGM+ USA / Epix"] },
    { id:"gal", kind:"channel", name:"Galavisi贸n USA", aliases:["Galavisi贸n USA"] },
  ],
  events: [
    { id:"evt1", kind:"event", name:"England - Premier League : Arsenal vs Chelsea", aliases:["England - Premier League : Arsenal vs Chelsea","Sky Sports Main Event UK"] },
    { id:"evt2", kind:"event", name:"Scotland - League Cup : Stenhousemuir vs Hearts", aliases:["Scotland - League Cup : Stenhousemuir vs Hearts"] },
    { id:"evt3", kind:"event", name:"Field Hockey : New England College vs UMass Boston", aliases:["Field Hockey : New England College vs UMass Boston"] },
    { id:"evt4", kind:"event", name:"Baseball MLB : Dodgers vs Reds", aliases:["Baseball MLB : Dodgers vs Reds"] },
  ],
};

const allowed = new Set(["GB","PT","US"]);

test("indexed matcher resolves real provider naming variants", () => {
  const matcher = createDlhdMatcher(reference);
  assert.ok(matcher.match({ name:"UK| BBC 1 FHD", group:"UK" }).some((x)=>x.id === "bbc"));
  assert.ok(matcher.match({ name:"PT| RTP 1 FHD", group:"Portugal" }).some((x)=>x.id === "rtp"));
  assert.ok(matcher.match({ name:"US| BRAVO (EAST)", group:"USA" }).some((x)=>x.id === "bravo"));
  assert.ok(matcher.match({ name:"UK| SKY SPORTS MAIN EVENTS HD", group:"UK Sports" }).some((x)=>x.id === "sky"));
});

test("static aliases cover legacy brands, numbering and affiliate callsigns", () => {
  const matcher = createDlhdMatcher(reference);
  const cases = [
    [{ name:"UK| BBC 4 HD", group:"UK" }, "bbc4"],
    [{ name:"PT| BTV 1 HD", group:"Portugal" }, "benfica"],
    [{ name:"UK| TNT SPORTS 01 HD", group:"UK Sports" }, "tnt1"],
    [{ name:"UK| BT SPORT 1 HD", group:"UK Sports" }, "tnt1"],
    [{ name:"UK| PREMIER SPORTS 1 HD", group:"UK Sports" }, "via1"],
    [{ name:"US| WABC 7 HD", group:"USA" }, "abcny"],
    [{ name:"US| WCBS 2 HD", group:"USA" }, "cbsny"],
    [{ name:"US| WNBC 4 HD", group:"USA" }, "nbcny"],
    [{ name:"US| WNYW 5 HD", group:"USA" }, "foxny"],
    [{ name:"US| WPIX 11 HD", group:"USA" }, "pix"],
    [{ name:"US| WWOR 9 HD", group:"USA" }, "my9"],
    [{ name:"US| BTN HD", group:"USA Sports" }, "btn"],
    [{ name:"US| EPIX HD", group:"USA Movies" }, "mgm"],
    [{ name:"US| GALAVISION HD", group:"USA" }, "gal"],
    [{ name:"US| FOX NETWORK HD", group:"USA" }, "fox"],
    [{ name:"US| C&I HD", tvgName:"Crime and Investigation", group:"USA" }, "crime"],
    [{ name:"US| ID NETWORK HD", group:"USA" }, "id"],
    [{ name:"US| MAVTV HD", group:"USA" }, "racer"],
    [{ name:"US| SPECTRUM SPORTS NET HD", group:"USA Sports" }, "spectrum"],
    [{ name:"US| TUDN NETWORK HD", group:"USA Sports" }, "tudn"],
    [{ name:"UK| SKY SPORTS NFL HD", group:"UK Sports" }, "skyaction"],
    [{ name:"UK| SKY CINEMA SCI FI & HORROR HD", group:"UK Movies" }, "skyscifi"],
    [{ name:"PT| TVI REALITY 24/7 HD", group:"Portugal" }, "tvi"],
  ];
  for (const [row, expected] of cases) {
    assert.ok(matcher.match(row).some((x)=>x.id === expected), `${row.name} should match ${expected}`);
  }
});

test("provider tvg-id participates in exact static identity matching", () => {
  const matcher = createDlhdMatcher(reference);
  const cases = [
    [{ name:"UK| PROVIDER SLOT 004", group:"UK", tvgId:"BBCFour.uk" }, "bbc4"],
    [{ name:"PT| PROVIDER SLOT 122", group:"Portugal", tvgId:"TVIReality.pt" }, "tvi"],
    [{ name:"US| PROVIDER SLOT 301", group:"USA", tvgId:"TUDN.us" }, "tudn"],
  ];
  for (const [row, expected] of cases) {
    assert.ok(matcher.match(row).some((x)=>x.id === expected), `${row.tvgId} should match ${expected}`);
  }
});

test("Portugal Eleven Sports safely follows the DAZN 1-5 rebrand", () => {
  const matcher = createDlhdMatcher(reference);
  const pt = matcher.match({ name:"PT| DAZN 1 FHD", group:"Portugal Sports", tvgId:"DAZN1.pt" });
  assert.ok(pt.some((x)=>x.id === "eleven1"));
  assert.ok(!pt.some((x)=>x.id === "daznuk"));

  const uk = matcher.match({ name:"UK| DAZN 1 HD", group:"UK Sports", tvgId:"DAZN1.uk" });
  assert.ok(uk.some((x)=>x.id === "daznuk"));
  assert.ok(!uk.some((x)=>x.id === "eleven1"));
});

test("indexed matcher resolves linked event channels", () => {
  const matcher = createDlhdMatcher(reference);
  const event = matcher.match({ name:"Sky Sports Main Event HD", group:"UK Sports" });
  assert.ok(event.some((x)=>x.id === "evt1"));
});

test("fuzzy event matching accepts two-team v/vs naming differences", () => {
  const matcher = createDlhdMatcher(reference);
  const event = matcher.match({ name:"Arsenal v Chelsea FHD", group:"Live Events" });
  assert.ok(event.some((x)=>x.id === "evt1"));
});

test("event-group matching handles provider team feeds and league abbreviations", () => {
  const matcher = createDlhdMatcher(reference);
  const epl = matcher.match({ name:"UK| EPL : ARSENAL", group:"EU | UK LIVE EVENTS-PPV" });
  assert.ok(epl.some((x)=>x.id === "evt1"));
  const named = matcher.match({ name:"UK| LIVE FOOTBALL 01: Stenhousemuir vs Hearts 7:45pm", group:"EU | UK LIVE EVENTS-PPV" });
  assert.ok(named.some((x)=>x.id === "evt2"));
  assert.equal(isEventLikeRow({ name:"UK| EPL : ARSENAL", group:"EU | UK LIVE EVENTS-PPV" }), true);
});

test("event matching preserves meaningful bracket content from provider feeds", () => {
  const matcher = createDlhdMatcher(reference);
  const flo = matcher.match({
    name:"US| FLO SPORTS 002 [New England College vs UMass_Boston _ Field Hockey (NEC vs UMass_Boston) (2026-09-14 14:00:00)]",
    group:"AM | USA FLO",
  });
  assert.ok(flo.some((x)=>x.id === "evt3"));
});

test("event matching normalizes x separators and embedded start stop timestamps", () => {
  const matcher = createDlhdMatcher(reference);
  const mlb = matcher.match({
    name:"US| MLB LIVE 01 : Dodgers x Reds start:2026-09-14 23:40:00 stop:2026-09-15 06:53:20",
    group:"AM | USA MLB",
  });
  assert.ok(mlb.some((x)=>x.id === "evt4"));
});

test("near-match suggestions identify likely static aliases without auto-merging", () => {
  const matcher = createDlhdMatcher(reference);
  const suggestions = matcher.suggest({ name:"UK| BBC ONE LONDON", group:"UK General" }, { kind:"channel" });
  const bbcOne = suggestions.find((row)=>row.ref.id === "bbc");
  assert.ok(bbcOne, "BBC One should remain a diagnostic suggestion");
  assert.ok(bbcOne.score > 0.4);
});

test("country policy keeps all DLHD events but only GB PT US static channels", () => {
  const matcher = createDlhdMatcher(reference);
  const ukRow = { name:"UK| BBC 1 HD", group:"UK" };
  const ukRef = matcher.match(ukRow).find((x)=>x.id === "bbc");
  assert.equal(mappingAllowedForCountries(ukRow, ukRef, allowed), true);
  const frRow = { name:"Canal Plus France HD", group:"France" };
  const frRef = matcher.match(frRow).find((x)=>x.id === "canal");
  assert.equal(mappingAllowedForCountries(frRow, frRef, allowed), false);
  const eventRow = { name:"Arsenal v Chelsea FHD", group:"Spain Events" };
  const eventRef = matcher.match(eventRow).find((x)=>x.id === "evt1");
  assert.equal(mappingAllowedForCountries(eventRow, eventRef, allowed), true);
});

test("bare BTV rows only match Benfica TV when they are Portuguese", () => {
  const matcher = createDlhdMatcher(reference);
  const ids = (row) => matcher.match(row).map((ref) => ref.id);
  assert.ok(ids({ name:"PT| BTV 1 HD", group:"Portugal" }).includes("benfica"));
  assert.ok(ids({ name:"PT| BTV 1 FHD", group:"Portugal", tvgId:"" }).includes("benfica"));
  for (const name of ["LT| BTV HD", "BG| BTV FHD", "BG| BTV SD", "IN| BTV HD", "BD| BTV HD"]) {
    assert.ok(!ids({ name, group:"International" }).includes("benfica"), name);
  }
  assert.ok(!ids({ name:"LT| BTV HD", tvgId:"btv.lt" }).includes("benfica"));
  assert.ok(ids({ name:"Benfica TV HD", group:"Portugal" }).includes("benfica"));
});

test("country-tagged, league-tagged and callsign references match their provider rows", async () => {
  const { createDlhdMatcher } = await import("../src/dlhd-matcher.js");
  const channel = (id, name) => ({ id, name, kind: "channel", group: "" });
  const matcher = createDlhdMatcher({
    channels: [
      channel("ph", "beIN Sports 1 (PH)"), channel("fi", "Eurosport 1 (FI)"), channel("uk1", "Eurosport 1 (UK)"),
      channel("fox", "FOX 14 EL Paso TX (Kfox)"), channel("nhl", "Boston Bruins (NHL)"), channel("l1", "Bradford City"),
    ],
    events: [],
  });
  const names = (name, group = "x") => matcher.match({ name, group }).map((r) => r.id);
  assert.deepEqual(names("PH| BEIN SPORTS 1 HD"), ["ph"]);
  assert.deepEqual(names("FI| EUROSPORT 1 HD"), ["fi"]);
  assert.deepEqual(names("PT| EUROSPORT 1 HD"), [], "a PT feed must not satisfy the FI/UK references");
  assert.deepEqual(names("FR| BEIN SPORTS 1 HD"), [], "another country's feed must not satisfy (PH)");
  assert.deepEqual(names("US| FOX 14 (KFOX) EL PASO"), ["fox"]);
  assert.deepEqual(names("US| FOX 14 (KXXX) SOMEWHERE"), []);
  assert.deepEqual(names("US| NHL BOSTON BRUINS HD"), ["nhl"]);
  assert.deepEqual(names("UK| L1 : Bradford City"), ["l1"]);
});
