import { test } from "node:test";
import assert from "node:assert/strict";
import { affectedAssets, alsoMoves, classifyHeadline, eventCategory, eventHint, strongerMoves } from "../../src/services/newsImpact.ts";

const moves = (r: { asset: string; move: string }[]) => r.map((x) => `${x.asset}:${x.move}`).sort();

test("USD news touches gold, silver, crypto and every dollar pair; the other currencies touch their own pairs", () => {
  assert.deepEqual(affectedAssets("USD").sort(), ["AUDUSD", "BTCUSD", "ETHUSD", "EURUSD", "GBPUSD", "SOLUSD", "USDCAD", "USDJPY", "XAGUSD", "XAUUSD"]);
  assert.deepEqual(affectedAssets("GBP").sort(), ["GBPJPY", "GBPUSD"]);
  assert.deepEqual(affectedAssets("JPY").sort(), ["GBPJPY", "USDJPY"]);
  assert.deepEqual(affectedAssets("NZD"), [], "no NZD pair in the app");
  assert.match(alsoMoves("USD"), /Treasury yields/);
  assert.match(alsoMoves("NZD"), /NZD crosses/);
  assert.match(alsoMoves("xyz"), /XYZ pairs/);
});

test("a stronger USD: gold, crypto and the pairs quoted in dollars fall, the pairs with USD first rise", () => {
  assert.deepEqual(moves(strongerMoves("USD")), ["AUDUSD:DOWN", "BTCUSD:DOWN", "ETHUSD:DOWN", "EURUSD:DOWN", "GBPUSD:DOWN", "SOLUSD:DOWN", "USDCAD:UP", "USDJPY:UP", "XAGUSD:DOWN", "XAUUSD:DOWN"]);
  assert.deepEqual(moves(strongerMoves("EUR")), ["EURUSD:UP"]);
  assert.deepEqual(moves(strongerMoves("JPY")), ["GBPJPY:DOWN", "USDJPY:DOWN"]);
  assert.deepEqual(moves(strongerMoves("GBP")), ["GBPJPY:UP", "GBPUSD:UP"]);
  assert.deepEqual(moves(strongerMoves("CAD")), ["USDCAD:DOWN"]);
});

test("categories from real calendar titles", () => {
  const c = (t: string, imp?: "Holiday") => eventCategory(t, imp);
  assert.equal(c("FOMC Statement"), "RATE");
  assert.equal(c("Federal Funds Rate"), "RATE");
  assert.equal(c("ECB Press Conference"), "RATE");
  assert.equal(c("Official Bank Rate"), "RATE");
  assert.equal(c("Cash Rate"), "RATE");
  assert.equal(c("CPI m/m"), "INFLATION");
  assert.equal(c("Core PCE Price Index m/m"), "INFLATION");
  assert.equal(c("Non-Farm Employment Change"), "JOBS");
  assert.equal(c("Unemployment Rate"), "JOBS");
  assert.equal(c("Unemployment Claims"), "JOBS");
  assert.equal(c("Final GDP q/q"), "GROWTH");
  assert.equal(c("Retail Sales m/m"), "GROWTH");
  assert.equal(c("ISM Manufacturing PMI"), "GROWTH");
  assert.equal(c("Trade Balance"), "TRADE");
  assert.equal(c("Fed Chair Powell Speaks"), "SPEECH");
  assert.equal(c("Crude Oil Inventories"), "OTHER");
  assert.equal(c("Bank Holiday", "Holiday"), "HOLIDAY");
  assert.equal(c("Good Friday"), "OTHER");
});

test("hint: higher-than-forecast CPI strengthens USD (gold and EURUSD fall, USDJPY rises); lower is the opposite", () => {
  const h = eventHint({ title: "CPI m/m", currency: "USD", impact: "High" });
  assert.equal(h.kind, "HIGHER_STRONGER");
  assert.ok(moves(h.ifHigher).includes("XAUUSD:DOWN") && moves(h.ifHigher).includes("USDJPY:UP"));
  assert.ok(moves(h.ifLower).includes("XAUUSD:UP") && moves(h.ifLower).includes("USDJPY:DOWN"));
  assert.equal(h.ifHigher.length, h.assets.length);
});

test("hint: unemployment and jobless claims read the other way round (higher = weaker currency)", () => {
  const h = eventHint({ title: "Unemployment Claims", currency: "USD", impact: "Medium" });
  assert.equal(h.kind, "LOWER_STRONGER");
  assert.ok(moves(h.ifHigher).includes("XAUUSD:UP"), "more claims -> weaker USD -> gold up");
  assert.ok(moves(h.ifLower).includes("XAUUSD:DOWN"));
  assert.equal(eventHint({ title: "Employment Change", currency: "AUD" }).kind, "HIGHER_STRONGER");
});

test("hint: speeches carry no direction (volatility only); holidays warn about thin liquidity", () => {
  const s = eventHint({ title: "Fed Chair Powell Speaks", currency: "USD", impact: "High" });
  assert.equal(s.kind, "VOLATILITY");
  assert.deepEqual([s.ifHigher, s.ifLower], [[], []]);
  assert.ok(s.assets.includes("XAUUSD"));
  const hol = eventHint({ title: "Bank Holiday", currency: "JPY", impact: "Holiday" });
  assert.equal(hol.kind, "HOLIDAY");
  assert.deepEqual(hol.assets.sort(), ["GBPJPY", "USDJPY"]);
});

test("headlines: impact and affected markets from keywords", () => {
  const a = classifyHeadline("Fed holds rates steady, Powell signals cuts later this year");
  assert.equal(a.impact, "High");
  assert.deepEqual(a.currencies, ["USD"]);
  assert.ok(a.assets.includes("XAUUSD") && a.assets.includes("EURUSD"));

  const b = classifyHeadline("UK inflation falls to 3.2%, BoE rate cut bets rise");
  assert.equal(b.impact, "High");
  assert.deepEqual(b.currencies, ["GBP"]);
  assert.deepEqual(b.assets, ["GBPUSD", "GBPJPY"]);

  const c = classifyHeadline("Gold hits record high as dollar slides");
  assert.equal(c.impact, "Medium");
  assert.ok(c.assets.includes("XAUUSD"));

  const d = classifyHeadline("Oil jumps as OPEC+ extends output cuts");
  assert.equal(d.impact, "Medium");
  assert.deepEqual(d.currencies, ["CAD"]);
  assert.deepEqual(d.assets, ["USDCAD"]);

  const e = classifyHeadline("Bitcoin ETF inflows climb for a fifth day");
  assert.deepEqual(e.assets, ["BTCUSD"]);

  const f = classifyHeadline("Apple unveils a new phone at its autumn event");
  assert.deepEqual(f, { impact: "Low", currencies: [], assets: [] });
});

test("headlines: whole words only (no false hits inside other words), and a summary can add context", () => {
  assert.equal(classifyHeadline("A warning about the new warehouse").impact, "Low");
  assert.equal(classifyHeadline("Shopping season starts early", "central bank holds rates").impact, "Low", "'rates' alone is not an interest-rate decision");
  assert.equal(classifyHeadline("Markets wait", "The Fed is expected to cut interest rates").impact, "High");
  assert.deepEqual(classifyHeadline("Crypto market slides").assets, ["BTCUSD", "ETHUSD", "SOLUSD"]);
});
