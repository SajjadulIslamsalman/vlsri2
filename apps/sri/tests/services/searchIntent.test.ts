import test from "node:test";
import assert from "node:assert/strict";
import { needsSearch, searchQueryFor, formatSources } from "../../src/services/searchIntent.ts";

test("greetings never search", () => {
  assert.equal(needsSearch("hello", "GENERAL"), false);
  assert.equal(needsSearch("ধন্যবাদ", "TRADING"), false);
});
test("fresh facts search in both modes", () => {
  assert.equal(needsSearch("what is the latest news on gold today", "TRADING"), true);
  assert.equal(needsSearch("আজকের আবহাওয়া কেমন", "GENERAL"), true);
});
test("questions about the engine report stay local in trading mode", () => {
  assert.equal(needsSearch("why is this setup a sell", "TRADING"), false);
});
test("unknown strategy names are looked up", () => {
  assert.equal(needsSearch("what is the Wyckoff spring pattern", "TRADING"), true);
});
test("long general questions search only in general mode", () => {
  assert.equal(needsSearch("tell me about the capital of Australia please", "GENERAL"), true);
  assert.equal(needsSearch("tell me about the capital of Australia please", "TRADING"), false);
});
test("trading queries get market context", () => {
  assert.match(searchQueryFor("Wyckoff spring?", "TRADING", "XAUUSD"), /trading XAUUSD/);
  assert.equal(searchQueryFor("capital of Peru", "GENERAL"), "capital of Peru");
});
test("formatSources numbers and caps", () => {
  const t = formatSources([{ title: "A", snippet: "x", source: "s" }, { title: "B", snippet: "y".repeat(900), source: "s" }]);
  assert.match(t, /^\[1\] A \(s\): x/);
  assert.equal(t.includes("[2]"), false);
  assert.equal(formatSources([]), "");
});

import { brandName, GENERAL_SYSTEM_PROMPT, TRADING_CHAT_PROMPT, SYSTEM_PROMPT } from "../../src/ai/local/prompt.ts";
test("assistant is branded SRI AI", () => {
  assert.equal(brandName("I am Qwen3-0.6B by Alibaba Cloud"), "I am SRI AI by the SRI team");
  for (const p of [GENERAL_SYSTEM_PROMPT, TRADING_CHAT_PROMPT, SYSTEM_PROMPT]) assert.match(p, /Your name is SRI AI/);
});
