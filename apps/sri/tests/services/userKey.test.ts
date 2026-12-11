import test from "node:test";
import assert from "node:assert/strict";
import { isValidKey, maskKey } from "../../src/services/userKey.ts";
test("key format", () => {
  assert.equal(isValidKey("AIzaSyA1234567890abcdefghijklmnopqrstuv"), true);
  assert.equal(isValidKey(" AIzaSyA1234567890abcdefghijklmnopqrstuv "), true);
  for (const bad of ["", "hello", "AIza", "has space 123456789012345678901234567890"]) assert.equal(isValidKey(bad), false);
});
test("masking hides the middle", () => {
  const m = maskKey("AIzaSyA1234567890abcdefghijklmnopqrstuv");
  assert.ok(m.startsWith("AIza") && m.endsWith("stuv") && !m.includes("1234"));
});
