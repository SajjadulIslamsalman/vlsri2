import test from "node:test";
import assert from "node:assert/strict";
import { decideVisionAccess, parseOwnGeminiKey, VISION_DISABLED_MESSAGE, VISION_LOGIN_MESSAGE } from "../../src/server/visionAccess.ts";
import { isAdminUser, parseAdminEmails } from "../../src/server/adminAccess.ts";

const KEY = "AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q"; // right shape, not a real key

test("an anonymous caller without their own key cannot use the server's Gemini key", () => {
  const r = decideVisionAccess({ visionEnabled: true, ownKey: "", uid: null });
  assert.deepEqual(r, { ok: false, status: 401, code: "login-required", error: VISION_LOGIN_MESSAGE });
});

test("a signed-in user may use the server key", () => {
  assert.deepEqual(decideVisionAccess({ visionEnabled: true, ownKey: "", uid: "u1" }), { ok: true, keySource: "server" });
});

test("a caller with their own key is allowed (their key pays), signed in or not", () => {
  assert.deepEqual(decideVisionAccess({ visionEnabled: true, ownKey: KEY, uid: null }), { ok: true, keySource: "own" });
  assert.deepEqual(decideVisionAccess({ visionEnabled: false, ownKey: KEY, uid: null }), { ok: true, keySource: "own" });
});

test("with the server key off and no own key the answer is the old 503 text", () => {
  assert.deepEqual(decideVisionAccess({ visionEnabled: false, ownKey: "", uid: "u1" }), {
    ok: false, status: 503, code: "vision-disabled", error: VISION_DISABLED_MESSAGE,
  });
  assert.match(VISION_DISABLED_MESSAGE, /GEMINI_API_KEY/);
});

test("parseOwnGeminiKey keeps the shape rule the route always had", () => {
  assert.equal(parseOwnGeminiKey(KEY), KEY);
  assert.equal(parseOwnGeminiKey(`  ${KEY}  `), KEY);
  assert.equal(parseOwnGeminiKey("short"), "");
  assert.equal(parseOwnGeminiKey("has spaces inside the key value 1234567890"), "");
  assert.equal(parseOwnGeminiKey(undefined), "");
  assert.equal(parseOwnGeminiKey(["x"]), "");
  assert.equal(parseOwnGeminiKey("a".repeat(201)), "");
});

test("admin: needs a verified e-mail that is on the list", () => {
  const admins = parseAdminEmails(" Boss@Example.com, second@example.com ,, ");
  assert.deepEqual(admins, ["boss@example.com", "second@example.com"]);
  assert.equal(isAdminUser({ email: "BOSS@example.com", email_verified: true }, admins), true);
  assert.equal(isAdminUser({ email: "boss@example.com", email_verified: false }, admins), false);
  assert.equal(isAdminUser({ email: "boss@example.com" }, admins), false);
  assert.equal(isAdminUser({ email: "other@example.com", email_verified: true }, admins), false);
  assert.equal(isAdminUser(undefined, admins), false);
  assert.equal(isAdminUser({ email: "", email_verified: true }, admins), false);
});

test("admin: with no ADMIN_EMAILS configured nobody is an admin", () => {
  assert.deepEqual(parseAdminEmails(undefined), []);
  assert.equal(isAdminUser({ email: "boss@example.com", email_verified: true }, []), false);
});
