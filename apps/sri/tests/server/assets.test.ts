import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ASSET_LIST, SERVER_ASSETS, isAssetSymbol } from "../../src/server/assets.ts";

test("isAssetSymbol accepts exactly the registered symbols - not other cases, not inherited property names", () => {
  for (const a of ASSET_LIST) assert.equal(isAssetSymbol(a), true, a);
  for (const bad of ["xauusd", "constructor", "toString", "__proto__", "hasOwnProperty", "", " XAUUSD", "XAUUSD ", 5, null, undefined, {}, ["XAUUSD"]]) {
    assert.equal(isAssetSymbol(bad), false, String(bad));
  }
});

test("the server's asset list is exactly the client's AssetSymbol union (src/types.ts)", () => {
  const src = readFileSync(new URL("../../src/types.ts", import.meta.url), "utf8");
  const m = /export type AssetSymbol\s*=\s*([^;]+);/.exec(src);
  assert.ok(m, "AssetSymbol type not found");
  const declared = [...m![1].matchAll(/"([A-Z]+)"/g)].map((x) => x[1]).sort();
  assert.deepEqual([...ASSET_LIST].sort(), declared);
});

test("registry integrity: complete, consistent data for every asset", () => {
  for (const a of ASSET_LIST) {
    const x = SERVER_ASSETS[a];
    assert.equal(x.symbol, a);
    assert.ok(x.yahoo.length >= 1, `${a}: at least one Yahoo symbol`);
    assert.ok(x.yahooProxy.every((s) => x.yahoo.includes(s)), `${a}: proxies must be listed Yahoo symbols`);
    assert.ok(!x.yahooProxy.includes(x.yahoo[0]), `${a}: the preferred (first) symbol is the spot instrument`);
    assert.match(x.twelve, /^[A-Z]{3}\/[A-Z]{3}$/, `${a}: Twelve Data symbol`);
    assert.ok(x.newsQuery.length > 3, `${a}: news query`);
    assert.ok(x.polygonTicker.length > 3, `${a}: polygon ticker`);
    assert.ok(x.assumedSpread > 0, `${a}: spread`);
    assert.ok(x.keywords.length >= 2 && x.keywords.every((k) => k === k.toLowerCase() && k.trim() === k && k.length >= 2), `${a}: keywords are lower-case words`);
    assert.ok(["crypto", "forex", "metal"].includes(x.category));
    assert.ok(["general", "forex", "crypto"].includes(x.finnhubCategory));
  }
});

test("metals fall back to COMEX futures and say so; spot instruments are never flagged as proxies", () => {
  assert.deepEqual(SERVER_ASSETS.XAUUSD.yahoo, ["XAUUSD=X", "GC=F"]);
  assert.deepEqual(SERVER_ASSETS.XAUUSD.yahooProxy, ["GC=F"]);
  assert.deepEqual(SERVER_ASSETS.XAGUSD.yahooProxy, ["SI=F"]);
  for (const a of ASSET_LIST) if (a !== "XAUUSD" && a !== "XAGUSD") assert.deepEqual(SERVER_ASSETS[a].yahooProxy, [], a);
});
