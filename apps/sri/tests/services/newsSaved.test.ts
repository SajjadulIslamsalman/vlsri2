import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { CAL_KEY, NEWS_KEY, loadSavedCalendar, loadSavedHeadlines, saveCalendar, saveHeadlines, whyOf } from "../../src/services/newsSaved.ts";
import { _resetMemoryStore } from "../../src/utils/safeStorage.ts";

const mem = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: { getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null), setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } } });
afterEach(() => { mem.clear(); _resetMemoryStore(); });

const ev = (o: Record<string, unknown> = {}) => ({ time: "2026-11-30T13:30:00.000Z", timeMs: Date.UTC(2026, 10, 30, 13, 30), title: "NFP", currency: "USD", impact: "High", forecast: "180K", previous: "150K", ...o });
const cal = (events: unknown[]) => ({ events, source: "faireconomy.media", fetchedAt: "2026-11-27T10:00:00.000Z", stale: false, serverTime: "2026-11-27T10:00:00.000Z" }) as never;
const item = (o: Record<string, unknown> = {}) => ({ id: "google:1", title: "Gold climbs as dollar slips", source: "Reuters", url: "https://x.test/1", publishedAt: "2026-11-27T09:00:00.000Z", summary: "", provider: "google", ...o }) as never;

test("calendar: a saved copy comes back with its age; nothing saved gives null", () => {
  assert.equal(loadSavedCalendar(), null);
  saveCalendar(cal([ev(), ev({ title: "CPI" })]), 1_000);
  const s = loadSavedCalendar()!;
  assert.equal(s.at, 1_000);
  assert.deepEqual(s.data.events.map((e) => e.title), ["NFP", "CPI"]);
});

test("calendar: one copy per selection (the News Center's list and each market's own list)", () => {
  saveCalendar(cal([ev()]), 1, "ALL");
  saveCalendar(cal([ev({ title: "Only gold" })]), 2, "XAUUSD");
  assert.deepEqual(loadSavedCalendar("ALL")!.data.events.map((e) => e.title), ["NFP"]);
  assert.deepEqual(loadSavedCalendar("XAUUSD")!.data.events.map((e) => e.title), ["Only gold"]);
  assert.equal(loadSavedCalendar("EURUSD"), null);
});

test("calendar: an empty answer is never saved over a good copy; damaged rows and damaged storage are ignored", () => {
  saveCalendar(cal([ev()]), 1);
  saveCalendar(cal([]), 2);
  assert.equal(loadSavedCalendar()!.at, 1);
  mem.set(CAL_KEY, JSON.stringify({ ALL: { at: 5, data: { events: [ev(), null, 7, { title: "x" }, ev({ impact: "Huge" })] } } }));
  assert.equal(loadSavedCalendar()!.data.events.length, 1);
  mem.set(CAL_KEY, "not json"); assert.equal(loadSavedCalendar(), null);
  mem.set(CAL_KEY, JSON.stringify({ ALL: { at: "x", data: {} } })); assert.equal(loadSavedCalendar(), null);
  mem.set(CAL_KEY, JSON.stringify({ at: 5, data: { events: [ev()] } })); assert.equal(loadSavedCalendar(), null, "a copy in the first, single-slot format is ignored, not misread");
});

test("headlines: saved per selection, validated, and only the most recent selections are kept", () => {
  assert.equal(loadSavedHeadlines("ALL"), null);
  saveHeadlines("ALL", [item(), item({ id: "g2", title: "Gold holds" })], 10);
  saveHeadlines("XAUUSD", [item()], 20);
  assert.equal(loadSavedHeadlines("ALL")!.data.length, 2);
  assert.equal(loadSavedHeadlines("XAUUSD")!.at, 20);
  saveHeadlines("EMPTY", [], 30);
  assert.equal(loadSavedHeadlines("EMPTY"), null);
  for (let i = 0; i < 20; i++) saveHeadlines(`M${i}`, [item({ id: `m${i}` })], 100 + i);
  assert.equal(Object.keys(JSON.parse(mem.get(NEWS_KEY)!)).length, 14);
  assert.equal(loadSavedHeadlines("ALL"), null, "the oldest selections are dropped");
  assert.ok(loadSavedHeadlines("M19"));
});

test("headlines: rows without a title or a real time are dropped, damaged storage gives null", () => {
  mem.set(NEWS_KEY, JSON.stringify({ ALL: { at: 1, data: [item(), { title: "", publishedAt: "2026-11-27T09:00:00Z" }, { title: "no time" }, { title: "bad time", publishedAt: "soon" }, null] } }));
  assert.equal(loadSavedHeadlines("ALL")!.data.length, 1);
  mem.set(NEWS_KEY, "[1,2]"); assert.equal(loadSavedHeadlines("ALL"), null);
  mem.set(NEWS_KEY, "garbage"); assert.equal(loadSavedHeadlines("ALL"), null);
});

test("whyOf pulls the reason out of an error message", () => {
  assert.equal(whyOf("News is unavailable right now (Google News: HTTP 429 · Yahoo Finance: timeout). No headlines were invented."), "Google News: HTTP 429 · Yahoo Finance: timeout");
  assert.equal(whyOf("The economic calendar is unavailable right now (HTTP 429). No events were invented."), "HTTP 429");
  assert.equal(whyOf("Cannot reach the server. Check your internet connection."), null);
  assert.equal(whyOf(null), null);
});
