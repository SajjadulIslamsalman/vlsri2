import { test } from "node:test";
import assert from "node:assert/strict";
import { WELCOME_KEY, clearSeen, looksLikeEmail, markSeen, nextAfterAuth, readSeen, welcomeDecision } from "../../src/services/welcome.ts";

const base = { seen: false, signedIn: false, authLoading: false, actionLink: false };

test("a brand-new visitor sees the welcome screen", () => {
  assert.equal(welcomeDecision(base), "show");
});

test("while Firebase is still deciding who is signed in, a new visitor gets a blank wait (no flash of the app or of the welcome)", () => {
  assert.equal(welcomeDecision({ ...base, authLoading: true }), "wait");
});

test("a returning visitor never waits and never sees it again, even while auth loads", () => {
  assert.equal(welcomeDecision({ ...base, seen: true }), "hide");
  assert.equal(welcomeDecision({ ...base, seen: true, authLoading: true }), "hide");
});

test("a signed-in user and a password-reset link are never covered", () => {
  assert.equal(welcomeDecision({ ...base, signedIn: true }), "hide");
  assert.equal(welcomeDecision({ ...base, signedIn: true, authLoading: true }), "hide");
  assert.equal(welcomeDecision({ ...base, actionLink: true }), "hide");
  assert.equal(welcomeDecision({ ...base, actionLink: true, authLoading: true }), "hide");
});

test("sign-in marks it seen; an explicit sign-out brings it back; nothing happens while loading", () => {
  assert.equal(nextAfterAuth(false, true, false), "mark-seen");
  assert.equal(nextAfterAuth(true, false, false), "clear-seen");
  assert.equal(nextAfterAuth(false, false, false), "none");
  assert.equal(nextAfterAuth(true, true, false), "mark-seen");
  assert.equal(nextAfterAuth(false, true, true), "none");
  assert.equal(nextAfterAuth(true, false, true), "none", "a sign-out seen mid-load is not trusted");
});

test("storage wrapper: read/mark/clear, tolerant of a store that throws", () => {
  const m = new Map<string, string>();
  const kv = { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => { m.set(k, v); }, remove: (k: string) => { m.delete(k); } };
  assert.equal(readSeen(kv), false);
  markSeen(kv);
  assert.equal(m.get(WELCOME_KEY), "1");
  assert.equal(readSeen(kv), true);
  clearSeen(kv);
  assert.equal(readSeen(kv), false);
  // no remove(): falls back to writing "0"
  const m2 = new Map<string, string>([[WELCOME_KEY, "1"]]);
  const kv2 = { get: (k: string) => m2.get(k) ?? null, set: (k: string, v: string) => { m2.set(k, v); } };
  clearSeen(kv2);
  assert.equal(readSeen(kv2), false);
  const broken = { get: () => { throw new Error("denied"); }, set: () => { throw new Error("denied"); } };
  assert.equal(readSeen(broken), false);
  assert.doesNotThrow(() => { markSeen(broken); clearSeen(broken); });
});

test("looksLikeEmail: catches obvious typos, accepts normal addresses", () => {
  assert.equal(looksLikeEmail("trader@example.com"), true);
  assert.equal(looksLikeEmail("  trader@example.com "), true);
  assert.equal(looksLikeEmail("trader@example"), false);
  assert.equal(looksLikeEmail("trader example.com"), false);
  assert.equal(looksLikeEmail(""), false);
});
