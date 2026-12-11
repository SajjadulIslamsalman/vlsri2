import { test } from "node:test";
import assert from "node:assert/strict";
import { addTombstones, dedupeLegacy, diffForSync, fingerprint, fromCloud, isSyncableId, mergeJournals, toCloud } from "../../src/services/journalSync.ts";
import type { JournalRecord } from "../../src/types.ts";

const T0 = Date.UTC(2026, 9, 19, 12, 0, 0);
const rec = (id: string, over: Partial<JournalRecord> = {}): JournalRecord => ({
  id, asset: "XAUUSD", timestamp: new Date(T0), timeframe: "15m", strategyConfluences: "Order Block", entryPrice: 2350, stopLoss: 2340,
  takeProfit: 2370, probabilityLabel: "HIGH", outcome: "PENDING", ...over,
});

test("ids: only what the Firestore rules accept can be synced", () => {
  assert.equal(isSyncableId("A1B2C3"), true);
  assert.equal(isSyncableId("SQL-12"), true);
  assert.equal(isSyncableId(""), false);
  assert.equal(isSyncableId("a/b"), false);
  assert.equal(isSyncableId("x".repeat(129)), false);
  assert.equal(isSyncableId(5), false);
});

test("toCloud satisfies the rules (userId, asset <= 32) and never contains undefined", () => {
  const c = toCloud(rec("A1"), "uid-1", 99);
  assert.equal(c.userId, "uid-1");
  assert.ok(c.asset.length <= 32);
  assert.equal(c.updatedAtMs, 99);
  assert.ok(!("yieldAm" in c), "an unset yield is omitted, not undefined");
  assert.ok(Object.values(c).every((v) => v !== undefined));
  assert.equal(toCloud(rec("A1", { yieldAm: 1.5 }), "u", 1).yieldAm, 1.5);
  assert.equal(toCloud(rec("A1", { asset: ("X".repeat(40)) as any }), "u", 1).asset.length, 32);
});

test("fromCloud(toCloud(x)) gives the same record back", () => {
  const r = rec("A1", { outcome: "WIN", yieldAm: 2, isArchived: true, strategyConfluences: "FVG [auto: take profit hit]" });
  const back = fromCloud("A1", toCloud(r, "u", 1))!;
  assert.equal(fingerprint(back), fingerprint(r));
  assert.ok(back.timestamp instanceof Date);
});

test("fromCloud rejects unusable documents and repairs bad fields", () => {
  assert.equal(fromCloud("bad/id", { asset: "XAUUSD" }), null);
  assert.equal(fromCloud("A1", null), null);
  assert.equal(fromCloud("A1", { asset: 5 }), null);
  const r = fromCloud("A1", { asset: "XAUUSD", outcome: "MAYBE", probabilityLabel: "??", entryPrice: "abc", timestampMs: "nope" })!;
  assert.equal(r.outcome, "PENDING");
  assert.equal(r.probabilityLabel, "LOW");
  assert.equal(r.entryPrice, 0);
  assert.ok(Number.isFinite(r.timestamp.getTime()));
});

test("dedupeLegacy drops the server copy of a trade made on this phone and keeps its result", () => {
  const phone = rec("A1B2C3");
  const server = rec("SQL-7", { timestamp: new Date(T0 + 2000), outcome: "WIN" });
  const other = rec("SQL-8", { entryPrice: 1900, stopLoss: 1890, takeProfit: 1920, outcome: "LOSS" });
  const out = dedupeLegacy([server, phone, other]);
  assert.deepEqual(out.map((r) => r.id).sort(), ["A1B2C3", "SQL-8"]);
  assert.equal(out.find((r) => r.id === "A1B2C3")!.outcome, "WIN", "the phone entry adopts the result only the server copy had");
  assert.equal(out.find((r) => r.id === "SQL-8")!.outcome, "LOSS", "a server entry with no twin is kept");
});

test("dedupeLegacy never merges different trades: another price or a different time stays separate", () => {
  const out = dedupeLegacy([rec("A1"), rec("SQL-1", { entryPrice: 2351 }), rec("SQL-2", { timestamp: new Date(T0 + 3_600_000) })]);
  assert.equal(out.length, 3);
});

test("login merge: restore from account, upload what is only here, adopt a result found elsewhere", () => {
  const local = [rec("L1"), rec("BOTH"), rec("PEND")];
  const cloud = [rec("C1", { timestamp: new Date(T0 + 1000) }), rec("BOTH"), rec("PEND", { outcome: "WIN" })];
  const r = mergeJournals(local, cloud, new Set());
  assert.deepEqual(r.merged.map((x) => x.id).sort(), ["BOTH", "C1", "L1", "PEND"]);
  assert.equal(r.merged.find((x) => x.id === "PEND")!.outcome, "WIN");
  assert.deepEqual(r.toUpload.map((x) => x.id), ["L1"], "BOTH is identical, PEND was taken from the account");
  assert.deepEqual(r.toDelete, []);
});

test("login merge: the phone wins when both differ, and the account is brought up to date", () => {
  const r = mergeJournals([rec("X", { isArchived: true })], [rec("X")], new Set());
  assert.equal(r.merged[0].isArchived, true);
  assert.deepEqual(r.toUpload.map((x) => x.id), ["X"]);
});

test("a deleted entry is not restored; it is deleted from the account instead", () => {
  const r = mergeJournals([rec("KEEP")], [rec("KEEP"), rec("GONE")], new Set(["GONE"]));
  assert.deepEqual(r.merged.map((x) => x.id), ["KEEP"]);
  assert.deepEqual(r.toDelete, ["GONE"]);
});

test("merging twice changes nothing (no duplicates, no repeated uploads)", () => {
  const local = [rec("A"), rec("B", { timestamp: new Date(T0 + 5) })];
  const first = mergeJournals(local, [], new Set());
  const second = mergeJournals(first.merged, first.merged, new Set());
  assert.equal(second.merged.length, 2);
  assert.deepEqual(second.toUpload, []);
});

test("merged list is newest first", () => {
  const r = mergeJournals([rec("OLD")], [rec("NEW", { timestamp: new Date(T0 + 10_000) })], new Set());
  assert.deepEqual(r.merged.map((x) => x.id), ["NEW", "OLD"]);
});

test("live sync: only changed entries are uploaded; removed ones are deleted", () => {
  const a = rec("A"), b = rec("B");
  const first = diffForSync(new Map(), [a, b]);
  assert.deepEqual(first.upserts.map((x) => x.id), ["A", "B"]);
  const idle = diffForSync(first.next, [a, b]);
  assert.deepEqual(idle.upserts, []);
  assert.deepEqual(idle.deletes, []);
  const changed = diffForSync(first.next, [{ ...a, outcome: "WIN" }]);
  assert.deepEqual(changed.upserts.map((x) => x.id), ["A"]);
  assert.deepEqual(changed.deletes, ["B"]);
});

test("live sync skips ids the rules would reject", () => {
  const d = diffForSync(new Map(), [rec("ok-1"), rec("")]);
  assert.deepEqual(d.upserts.map((x) => x.id), ["ok-1"]);
});

test("tombstones: newest kept, no repeats, capped", () => {
  assert.deepEqual(addTombstones(["a", "b"], ["b", "c"]), ["a", "b", "c"]);
  assert.equal(addTombstones(Array.from({ length: 499 }, (_, i) => `i${i}`), ["x", "y", "z"]).length, 500);
  assert.equal(addTombstones([], ["z"], 3)[0], "z");
});
