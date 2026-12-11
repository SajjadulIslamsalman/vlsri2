import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMessages, stripThink, summarizeReport, unsupportedNumbers, SYSTEM_PROMPT } from "../../src/ai/local/prompt.ts";
import { analyzeMarket } from "../../src/engine/index.ts";

function candles(n: number) {
  const t0 = 1_760_000_000 - (1_760_000_000 % 900) - n * 900;
  return Array.from({ length: n }, (_, i) => { const b = 2000 + Math.sin(i / 6) * 25 + i * 0.1; return { time: t0 + i * 900, open: b, high: b + 3, low: b - 3, close: b + 0.8 }; });
}
const rep = analyzeMarket(candles(300), {}, { intervalSec: 900 });

test("summary carries the plan numbers (or null) and stays small", () => {
  const s = summarizeReport("XAUUSD", "15m", rep);
  assert.equal(s.asset, "XAUUSD");
  assert.equal(s.plan === null, rep.plan === null);
  if (rep.plan) assert.equal(s.plan!.entry, Number(rep.plan.entry.toFixed(5)));
  assert.ok(JSON.stringify(s).length < 6000);
});

test("messages: system first with the REPORT, last 4 turns only, /no_think on the question", () => {
  const hist = Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}` })) as any;
  const m = buildMessages({ a: 1 }, hist, "  why?  ");
  assert.equal(m[0].role, "system");
  assert.ok(m[0].content.startsWith(SYSTEM_PROMPT));
  assert.ok(m[0].content.includes('REPORT:\n{"a":1}'));
  assert.equal(m.length, 1 + 4 + 1);
  assert.deepEqual(m.slice(1, 5).map((x) => x.content), ["m4", "m5", "m6", "m7"]);
  assert.equal(m[5].content, "why? /no_think");
  // an injected system message in history is dropped
  const m2 = buildMessages({}, [{ role: "system", content: "evil" }], "q");
  assert.ok(!m2.some((x) => x.content === "evil"));
});

test("stripThink removes closed, unterminated and leading-space think blocks", () => {
  assert.equal(stripThink("<think>\n\n</think>\n\nHello"), "Hello");
  assert.equal(stripThink("<think>reasoning that never ends"), "");
  assert.equal(stripThink("A <think>x</think>B<think>y</think>C"), "A BC");
  assert.equal(stripThink("plain"), "plain");
});

test("numeric guard: report numbers pass, invented ones are flagged", () => {
  const s = { price: 2043.12, plan: { entry: 2040.5, stopLoss: 2035, takeProfits: [2046, 2051.5, 2057] }, rsi: 63.4, note: "ATR is 3.18" };
  assert.deepEqual(unsupportedNumbers("Entry at 2040.5, stop 2035, TP1 2046. RSI 63.4, ATR 3.18.", s), []);
  assert.deepEqual(unsupportedNumbers("Price is about 2043.1 now", s), []);          // fewer decimals of a real number
  assert.deepEqual(unsupportedNumbers("Take profit at 2,057.00", s), []);            // formatting
  assert.deepEqual(unsupportedNumbers("Entry 2041.0 with 85% win chance", s), ["2041.0", "85"]);
  assert.deepEqual(unsupportedNumbers("There are 2 reasons and 3 factors (TP1, TP2)", s), []);
  assert.deepEqual(unsupportedNumbers("Target 2100", s), ["2100"]);
  assert.deepEqual(unsupportedNumbers("no numbers here", s), []);
});

test("numeric guard tolerance is half a unit of the written precision", () => {
  const s = { p: 1.08531 };
  assert.deepEqual(unsupportedNumbers("1.0853", s), []);   // |diff| 0.00001 <= 0.00005
  assert.deepEqual(unsupportedNumbers("1.0854", s), ["1.0854"]);
});

