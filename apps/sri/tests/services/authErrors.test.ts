import test from "node:test";
import assert from "node:assert/strict";
import { authErrorMessage, validateCredentials } from "../../src/services/authErrors.ts";
test("auth messages", () => {
  assert.match(authErrorMessage("auth/invalid-credential"), /wrong/);
  assert.match(authErrorMessage("auth/operation-not-allowed"), /not enabled in Firebase/);
  assert.equal(authErrorMessage("auth/popup-closed-by-user"), "");
  assert.equal(authErrorMessage("auth/user-cancelled"), "");
  assert.match(authErrorMessage("auth/unauthorized-domain"), /Authorized domains/);
  assert.match(authErrorMessage(undefined), /Could not sign in/);
});
test("credential validation", () => {
  assert.ok(validateCredentials("bad", "123456", true));
  assert.ok(validateCredentials("a@b.co", "123", true));
  assert.equal(validateCredentials("a@b.co", "123456", true), null);
  assert.equal(validateCredentials("a@b.co", "1", false), null);
});

import { parseActionLink } from "../../src/services/authErrors.ts";
test("unknown codes are shown so the problem can be found", () => {
  assert.match(authErrorMessage("auth/something-new"), /auth\/something-new/);
  assert.match(authErrorMessage("auth/requests-from-referer-https://x-are-blocked."), /blocked/i);
  assert.equal(authErrorMessage(undefined), "Could not sign in. Please try again.");
});
test("action links", () => {
  assert.deepEqual(parseActionLink("?mode=resetPassword&oobCode=abc&apiKey=k"), { mode: "resetPassword", code: "abc" });
  assert.equal(parseActionLink("?mode=other&oobCode=abc"), null);
  assert.equal(parseActionLink(""), null);
});
