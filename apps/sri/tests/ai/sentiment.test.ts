import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregate, dedupeHeadlines, titleKey, toneOf, toProbs, type Probs } from "../../src/ai/local/sentiment.ts";

const P = (positive: number, negative: number, neutral = 1 - positive - negative): Probs => ({ positive, negative, neutral });
const NOW = Date.UTC(2026, 9, 20, 12, 0, 0);
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

test("toProbs normalises top_k:null output, nested or flat, any label case", () => {
  assert.deepEqual(toProbs([[{ label: "positive", score: 0.6 }, { label: "negative", score: 0.1 }, { label: "neutral", score: 0.3 }]]), { positive: 0.6, negative: 0.1, neutral: 0.3 });
  const p = toProbs([{ label: "Positive", score: 3 }, { label: "NEGATIVE", score: 1 }])!;
  assert.equal(p.positive, 0.75); assert.equal(p.negative, 0.25); assert.equal(p.neutral, 0);
});
test("toProbs rejects garbage", () => {
  for (const x of [null, undefined, "x", [], [{}], [{ label: "weird", score: 1 }], [{ label: "positive", score: NaN }], [{ label: "positive", score: -1 }], [{ label: "positive", score: 0 }]]) assert.equal(toProbs(x), null);
});
test("toneOf picks the top class; ties favour neutral", () => {
  assert.equal(toneOf(P(0.7, 0.1)), "POSITIVE");
  assert.equal(toneOf(P(0.1, 0.7)), "NEGATIVE");
  assert.equal(toneOf(P(0.2, 0.2)), "NEUTRAL");
  assert.equal(toneOf({ positive: 0.4, negative: 0.2, neutral: 0.4 }), "NEUTRAL");
});
test("titleKey drops the trailing outlet and punctuation", () => {
  assert.deepEqual(titleKey("Gold rises as dollar slips - Reuters"), titleKey("Gold rises as dollar slips"));
  assert.deepEqual(titleKey("Gold, rises: dollar SLIPS!"), ["dollar", "gold", "rises", "slips"]);
});
test("dedupe collapses near-identical headlines, keeps the earliest, leaves distinct ones", () => {
  const items = [
    { title: "Gold rises as dollar slips on Fed hopes - Reuters", publishedAt: ago(1), id: "late" },
    { title: "Gold rises as dollar slips on Fed hopes", publishedAt: ago(2), id: "early" },
    { title: "Bitcoin falls below key support", publishedAt: ago(3), id: "btc" },
    { title: "Gold rises as dollar slips on Fed hopes - Bloomberg", publishedAt: ago(0.5), id: "later" },
  ];
  const out = dedupeHeadlines(items);
  assert.deepEqual(out.map((x) => x.id), ["early", "btc"]); // newest first among the kept ones
});
test("dedupe output is newest first and does not mutate the input", () => {
  const items = [{ title: "alpha beta gamma delta", publishedAt: ago(5) }, { title: "omega sigma kappa lambda", publishedAt: ago(1) }];
  const copy = structuredClone(items);
  const out = dedupeHeadlines(items);
  assert.equal(out[0].title, "omega sigma kappa lambda");
  assert.deepEqual(items, copy);
});
test("a different story sharing a few words is not merged", () => {
  const out = dedupeHeadlines([{ title: "Gold price rises on weak dollar", publishedAt: ago(1) }, { title: "Gold price falls on strong dollar", publishedAt: ago(2) }]);
  assert.equal(out.length, 2);
});
test("aggregate needs 3 headlines", () => {
  const a = aggregate([{ publishedAt: ago(1), probs: P(0.9, 0.05) }, { publishedAt: ago(2), probs: P(0.9, 0.05) }], NOW);
  assert.equal(a.label, "INSUFFICIENT"); assert.equal(a.score, null); assert.equal(a.n, 2);
});
test("aggregate weights recent headlines more (6 h half-life)", () => {
  const a = aggregate([
    { publishedAt: ago(0), probs: P(0.9, 0.05) },
    { publishedAt: ago(0), probs: P(0.9, 0.05) },
    { publishedAt: ago(48), probs: P(0.02, 0.95) },
    { publishedAt: ago(48), probs: P(0.02, 0.95) },
    { publishedAt: ago(48), probs: P(0.02, 0.95) },
  ], NOW);
  assert.equal(a.label, "POSITIVE");
  const flat = aggregate([
    { publishedAt: ago(0), probs: P(0.9, 0.05) }, { publishedAt: ago(0), probs: P(0.9, 0.05) },
    { publishedAt: ago(0), probs: P(0.02, 0.95) }, { publishedAt: ago(0), probs: P(0.02, 0.95) }, { publishedAt: ago(0), probs: P(0.02, 0.95) },
  ], NOW);
  assert.equal(flat.label, "NEGATIVE");
});
test("aggregate exact numbers, threshold and counts", () => {
  const items = [0, 0, 0].map(() => ({ publishedAt: ago(0), probs: P(0.6, 0.4, 0) }));
  const a = aggregate(items, NOW);
  assert.ok(Math.abs(a.score! - 0.2) < 1e-12);
  assert.equal(a.label, "POSITIVE");
  assert.deepEqual(a.counts, { POSITIVE: 3, NEGATIVE: 0, NEUTRAL: 0 });
  const edge = aggregate([0, 0, 0].map(() => ({ publishedAt: ago(0), probs: P(0.575, 0.425, 0) })), NOW);
  assert.ok(Math.abs(edge.score! - 0.15) < 1e-12);
  assert.equal(edge.label, "MIXED", "exactly at the threshold is not enough");
});
test("aggregate skips bad timestamps and treats future ones as age 0", () => {
  const a = aggregate([
    { publishedAt: "garbage", probs: P(0.9, 0.05) },
    { publishedAt: ago(-1), probs: P(0.9, 0.05) }, { publishedAt: ago(0), probs: P(0.9, 0.05) }, { publishedAt: ago(1), probs: P(0.9, 0.05) },
  ], NOW);
  assert.equal(a.n, 3);
  assert.equal(a.label, "POSITIVE");
});
