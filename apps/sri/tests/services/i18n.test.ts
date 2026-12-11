import test from "node:test";
import assert from "node:assert/strict";
import { translate, languageInstruction } from "../../src/services/i18n.ts";

test("English is never changed", () => {
  assert.equal(translate("Log in", "en"), "Log in");
  assert.equal(languageInstruction("en"), "");
});
test("exact phrases keep surrounding whitespace", () => {
  assert.equal(translate("  Log in\n", "bn"), "  লগইন\n");
});
test("sentences inside longer text and dynamic sentences with numbers", () => {
  assert.match(translate("⚠ High-impact news. Spreads widen around releases.", "bn"), /স্প্রেড বাড়ে/);
  assert.equal(translate("RSI(14) is overbought (84.0): long entries are late / stretched", "bn"), "RSI(14) ওভারবট (84.0): লং এন্ট্রি দেরিতে / টানটান অবস্থায়");
  assert.match(translate("Nearest bullish fair value gap is 2.92 ATR away (limit 2.5): wait for price to approach it", "bn"), /2\.92 ATR/);
  assert.match(translate("Of 94 computable strategies 7 say BUY and 1 say SELL (needs a lead of 5)", "bn"), /7টি BUY ও 1টি SELL/);
});
test("unknown text, tool names and numbers stay as they are", () => {
  for (const s of ["SCANNER", "XAUUSD 2043.12", "Order Block (OB) Validation", ""]) assert.equal(translate(s, "bn"), s);
});
test("Bengali instruction keeps terms and numbers in English", () => {
  const i = languageInstruction("bn");
  assert.match(i, /Bengali/); assert.match(i, /ALL numbers/);
});
test("welcome question pattern", () => {
  assert.equal(translate("How can I assist your order block evaluations on **XAUUSD** today?", "bn"), "আজ **XAUUSD**-এর order block বিশ্লেষণে কীভাবে সাহায্য করতে পারি?");
});
