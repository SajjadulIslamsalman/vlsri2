import test from "node:test";
import assert from "node:assert/strict";
import { parseInline, parseBlocks } from "../../src/services/richText.ts";

test("bold and code are split out, raw asterisks disappear", () => {
  assert.deepEqual(parseInline("I am **SRI AI** and `RSI` is 84"), [{ t: "I am " }, { t: "SRI AI", b: true }, { t: " and " }, { t: "RSI", c: true }, { t: " is 84" }]);
  assert.deepEqual(parseInline("2 * 3 = 6"), [{ t: "2 * 3 = 6" }]);
});
test("blocks: heading, list items (* - 1.), paragraph, blanks dropped", () => {
  const b = parseBlocks("### Title\n\n* **A:** one\n- two\n1. three\nplain");
  assert.deepEqual(b.map((x) => x.kind), ["h", "li", "li", "li", "p"]);
  assert.equal((b[1] as any).segs[0].b, true);
});
test("no HTML is produced from markup-looking text", () => {
  assert.deepEqual(parseInline("<b>x</b>"), [{ t: "<b>x</b>" }]);
});
