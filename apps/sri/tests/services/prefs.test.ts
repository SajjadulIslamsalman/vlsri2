import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizePrefs, DEFAULT_PREFS } from "../../src/services/prefs.ts";

test("defaults when nothing or junk is stored", () => {
  assert.deepEqual(sanitizePrefs(null), DEFAULT_PREFS);
  assert.deepEqual(sanitizePrefs("x"), DEFAULT_PREFS);
  assert.deepEqual(sanitizePrefs({ aiOn: "yes", alerts: 5, newsLead: 7 }), DEFAULT_PREFS);
});
test("keeps valid switches and a valid news lead time", () => {
  const p = sanitizePrefs({ aiOn: false, bubbleOn: false, alerts: { tp: false, headline: true }, newsLead: 30 });
  assert.equal(p.aiOn, false);
  assert.equal(p.bubbleOn, false);
  assert.equal(p.alerts.tp, false);
  assert.equal(p.alerts.sl, true);
  assert.equal(p.alerts.headline, true);
  assert.equal(p.newsLead, 30);
});
