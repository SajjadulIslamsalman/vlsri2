import { test } from "node:test";
import assert from "node:assert/strict";
import { createLauncher } from "../../src/agent/launcher.ts";
import { parseJournal, selectedAssetFrom } from "../../src/agent/appData.ts";

const cap = (over: Record<string, unknown> = {}, plugin: Record<string, unknown> | null = {}) => ({
  isNativePlatform: () => true,
  Plugins: plugin === null ? {} : { AppLauncher: { canOpenUrl: async () => ({ value: true }), openUrl: async () => ({ completed: true }), ...plugin } },
  ...over,
}) as any;

test("launcher: an allowlisted package is checked for, then opened, with exactly that package", async () => {
  const seen: string[] = [];
  const launch = createLauncher(() => cap({}, { canOpenUrl: async (o: any) => { seen.push("can:" + o.url); return { value: true }; }, openUrl: async (o: any) => { seen.push("open:" + o.url); return { completed: true }; } }));
  assert.deepEqual(await launch("net.metaquotes.metatrader5"), { ok: true });
  assert.deepEqual(seen, ["can:net.metaquotes.metatrader5", "open:net.metaquotes.metatrader5"]);
});

test("launcher: any other package, URL or junk is refused WITHOUT touching the plugin", async () => {
  let touched = 0;
  const launch = createLauncher(() => cap({}, { canOpenUrl: async () => { touched++; return { value: true }; }, openUrl: async () => { touched++; return {}; } }));
  for (const bad of ["com.android.chrome", "https://evil.example", "tel:112", "com.tradingview.tradingviewapp.evil", "", "intent://x#Intent;end", "net.metaquotes.metatrader5 "]) {
    const r = await launch(bad);
    assert.equal(r.ok, false, bad);
  }
  assert.equal(touched, 0);
});

test("launcher: not the installed app, no plugin, not installed, plugin error, or the phone says no: each is a plain reason", async () => {
  const pkg = "com.tradingview.tradingviewapp";
  const reasons = await Promise.all([
    createLauncher(() => null)(pkg),
    createLauncher(() => cap({ isNativePlatform: () => false }))(pkg),
    createLauncher(() => cap({}, null))(pkg),
    createLauncher(() => cap({}, { canOpenUrl: async () => ({ value: false }) }))(pkg),
    createLauncher(() => cap({}, { canOpenUrl: async () => { throw new Error("x"); } }))(pkg),
    createLauncher(() => cap({}, { openUrl: async () => ({ completed: false }) }))(pkg),
  ]);
  for (const r of reasons) assert.equal(r.ok, false);
  const msgs = reasons.map((r) => (r.ok ? "" : r.reason));
  assert.match(msgs[0], /installed Android app/);
  assert.match(msgs[1], /installed Android app/);
  assert.match(msgs[2], /cannot open other apps/);
  assert.match(msgs[3], /not installed/);
  assert.match(msgs[4], /could not open/);
  assert.match(msgs[5], /did not open/);
});

test("selected asset: a real symbol is kept, anything else falls back to XAUUSD", () => {
  assert.equal(selectedAssetFrom("BTCUSD"), "BTCUSD");
  for (const bad of [null, undefined, "", "btcusd", "DOGEUSD", "<script>", "__proto__"]) assert.equal(selectedAssetFrom(bad as any), "XAUUSD");
});

test("journal reader: keeps well-formed, non-archived records only, and survives damaged storage", () => {
  const good = { id: "a", asset: "XAUUSD", timeframe: "15m", entryPrice: 100, stopLoss: 90, takeProfit: 130, outcome: "WIN", timestamp: "2026-01-01" };
  const raw = JSON.stringify([
    good,
    { ...good, isArchived: true },
    { ...good, outcome: "MAYBE" },
    { ...good, entryPrice: "100" },
    { ...good, stopLoss: -1 },
    { ...good, takeProfit: null },
    null, 5, "x",
    { ...good, outcome: "PENDING", asset: "A".repeat(50) },
  ]);
  const j = parseJournal(raw);
  assert.equal(j.length, 2);
  assert.deepEqual(j[0], { asset: "XAUUSD", timeframe: "15m", entryPrice: 100, stopLoss: 90, takeProfit: 130, outcome: "WIN" });
  assert.equal(j[1].asset.length, 12);
  for (const bad of [null, undefined, "", "{not json", "{}", "5", '"x"']) assert.deepEqual(parseJournal(bad as any), []);
  assert.equal(parseJournal(JSON.stringify(Array.from({ length: 900 }, () => good))).length, 500);
});
