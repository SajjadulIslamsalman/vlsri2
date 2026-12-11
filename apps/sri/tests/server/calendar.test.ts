import { test } from "node:test";
import assert from "node:assert/strict";
import { ASSET_CURRENCIES, createCalendarService, filterEvents, parseCalendar, parseCalendarQuery } from "../../src/server/calendar.ts";
import { ASSET_LIST } from "../../src/server/assets.ts";

const row = (o: Record<string, unknown> = {}) => ({ title: "CPI m/m", country: "USD", date: "2026-10-22T08:30:00-04:00", impact: "High", forecast: "0.3%", previous: "0.2%", ...o });

test("parses rows to UTC, sorts, keeps holidays as impact Holiday, drops junk", () => {
  const ev = parseCalendar([row({ title: "B", date: "2026-10-23T08:30:00-04:00" }), row(), row({ impact: "Holiday", title: "Bank Holiday" }), row({ country: "United States" }), row({ date: "nope" }), row({ impact: "weird" }), null]);
  assert.equal(ev.length, 3);
  assert.deepEqual(ev.map((e) => e.impact).sort(), ["High", "High", "Holiday"]);
  assert.equal(ev.find((e) => e.title === "Bank Holiday")!.impact, "Holiday");
  assert.equal(ev[0].title, "CPI m/m");
  assert.equal(ev[0].time, "2026-10-22T12:30:00.000Z");
  assert.equal(ev[0].forecast, "0.3%");
  assert.equal(parseCalendar([row({ forecast: "", previous: undefined })])[0].previous, "-");
});

test("rejects a feed that is not usable", () => {
  assert.throws(() => parseCalendar({ a: 1 }));
  assert.throws(() => parseCalendar([{ x: 1 }]));
  assert.deepEqual(parseCalendar([]), []);
});

test("filter by asset currency and impact", () => {
  const ev = parseCalendar([row(), row({ country: "EUR", title: "ECB" }), row({ country: "JPY", title: "BOJ" }), row({ impact: "Low", title: "minor" })]);
  assert.deepEqual(filterEvents(ev, "EURUSD", "High").map((e) => e.title).sort(), ["CPI m/m", "ECB"]);
  assert.equal(filterEvents(ev, "XAUUSD", "Low").length, 2);
  assert.equal(filterEvents(ev, null, "High").length, 3);
  assert.ok("error" in parseCalendarQuery({ asset: "FOO" }));
});

test("service caches, then serves stale on failure", async () => {
  let t = 0, calls = 0, fail = false;
  const svc = createCalendarService({ now: () => t, fetchJson: async () => { calls++; if (fail) throw new Error("down"); return [row()]; } });
  const a = await svc.get(); await svc.get();
  assert.equal(calls, 1); assert.equal(a.stale, false);
  t += 11 * 60_000; fail = true;
  const b = await svc.get();
  assert.equal(b.stale, true); assert.equal(b.events.length, 1);
  t += 7 * 3600_000;
  await assert.rejects(svc.get());
});


test("Holiday rows rank below Low: every normal query leaves them out, impact=holiday brings everything", () => {
  const ev = parseCalendar([row(), row({ impact: "Low", title: "minor" }), row({ impact: "Holiday", title: "Bank Holiday" })]);
  for (const lvl of ["High", "Medium", "Low"] as const) assert.ok(filterEvents(ev, null, lvl).every((e) => e.impact !== "Holiday"), lvl);
  assert.equal(filterEvents(ev, null, "Holiday").length, 3);
  const q = parseCalendarQuery({ impact: "holiday" });
  assert.ok(!("error" in q) && q.minImpact === "Holiday");
});

test("every asset has its currencies (GBPJPY used to be missing, so the News tab failed for it)", () => {
  for (const a of ASSET_LIST) assert.ok(ASSET_CURRENCIES[a]?.length > 0, a);
  assert.deepEqual(ASSET_CURRENCIES.GBPJPY, ["GBP", "JPY"]);
  const q = parseCalendarQuery({ asset: "gbpjpy" });
  assert.ok(!("error" in q) && q.asset === "GBPJPY");
  const ev = parseCalendar([row({ country: "GBP", title: "BOE" }), row({ country: "JPY", title: "BOJ" }), row({ country: "EUR", title: "ECB" })]);
  assert.deepEqual(filterEvents(ev, "GBPJPY", "High").map((e) => e.title).sort(), ["BOE", "BOJ"]);
});

test("query: weeks and currency are parsed defensively", () => {
  let q = parseCalendarQuery({ weeks: "2", currency: "usd, eur ,xx,toolong, jpy" });
  assert.ok(!("error" in q));
  if (!("error" in q)) { assert.equal(q.weeks, 2); assert.deepEqual(q.currencies, ["USD", "EUR", "JPY"]); }
  q = parseCalendarQuery({ weeks: "9", currency: "" });
  if (!("error" in q)) { assert.equal(q.weeks, 1); assert.equal(q.currencies, null); }
  const ev = parseCalendar([row(), row({ country: "EUR", title: "ECB" }), row({ country: "JPY", title: "BOJ" })]);
  assert.deepEqual(filterEvents(ev, null, "High", ["EUR", "JPY"]).map((e) => e.title).sort(), ["BOJ", "ECB"]);
});

test("service: next week is merged only when asked, sorted, and its failure never breaks this week", async () => {
  const urls: string[] = [];
  const thisWeek = [row({ title: "Mon", date: "2026-10-19T08:30:00-04:00" })];
  const nextWeek = [row({ title: "NextMon", date: "2026-10-26T08:30:00-04:00" })];
  let nextOk = true;
  const fetchJson = async (u: string) => { urls.push(u); if (u.includes("nextweek")) { if (!nextOk) throw new Error("404"); return nextWeek; } return thisWeek; };
  const logs: string[] = [];
  const svc = createCalendarService({ fetchJson: fetchJson as never, now: () => Date.UTC(2026, 9, 20), log: (m) => logs.push(m) });
  assert.deepEqual((await svc.get()).events.map((e) => e.title), ["Mon"]);
  assert.ok(urls.every((u) => u.includes("thisweek")), "next week is not requested unless asked");
  assert.deepEqual((await svc.get({ nextWeek: true })).events.map((e) => e.title), ["Mon", "NextMon"]);
  assert.ok(urls.some((u) => u.endsWith("ff_calendar_nextweek.json")));
  // a second service whose next-week file fails
  nextOk = false;
  const svc2 = createCalendarService({ fetchJson: fetchJson as never, now: () => Date.UTC(2026, 9, 20), log: (m) => logs.push(m) });
  assert.deepEqual((await svc2.get({ nextWeek: true })).events.map((e) => e.title), ["Mon"]);
  assert.ok(logs.some((l) => /next week is not available/.test(l)));
  // a custom feed address has no next-week sibling
  const urls3: string[] = [];
  const svc3 = createCalendarService({ fetchJson: (async (u: string) => { urls3.push(u); return thisWeek; }) as never, now: () => 1, url: "https://example.test/cal.json" });
  await svc3.get({ nextWeek: true });
  assert.deepEqual(urls3, ["https://example.test/cal.json"]);
});

test("the same weekly file is tried on the CDN host when the main host fails (a phone shares its address, the rate limit hits often)", async () => {
  const seen: string[] = [];
  const svc = createCalendarService({
    now: () => Date.UTC(2026, 9, 20),
    fetchJson: async (u: string) => { seen.push(u); if (u.includes("//nfs.")) throw new Error("HTTP 429"); return [row()]; },
  });
  const r = await svc.get();
  assert.equal(r.events.length, 1);
  assert.deepEqual(seen, ["https://nfs.faireconomy.media/ff_calendar_thisweek.json", "https://cdn-nfs.faireconomy.media/ff_calendar_thisweek.json"]);
});

test("if both hosts fail, the FIRST failure is reported; a custom feed address is never rewritten", async () => {
  const bad = createCalendarService({ now: () => 0, fetchJson: async (u: string) => { throw new Error(u.includes("cdn-") ? "cdn down" : "HTTP 429"); } });
  await assert.rejects(bad.get(), /HTTP 429/);
  const seen: string[] = [];
  const custom = createCalendarService({ now: () => 0, url: "https://my.example/cal_thisweek.json", fetchJson: async (u: string) => { seen.push(u); throw new Error("nope"); } });
  await assert.rejects(custom.get(), /nope/);
  assert.deepEqual(seen, ["https://my.example/cal_thisweek.json"]);
});
