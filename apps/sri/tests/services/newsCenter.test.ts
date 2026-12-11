import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FILTERS, applyFilters, availableCurrencies, dayStartMs, groupByDay, impactCounts, nextEvent, periodRange, relativeTime, weekStartMs,
  type NewsFilters,
} from "../../src/services/newsCenter.ts";
import type { CalendarEvent, CalendarImpact } from "../../src/server/calendar.ts";

const BD = 360; // Bangladesh: UTC+6
const ev = (title: string, currency: string, impact: CalendarImpact, iso: string): CalendarEvent => {
  const timeMs = Date.parse(iso);
  return { title, currency, impact, timeMs, time: new Date(timeMs).toISOString(), forecast: "-", previous: "-" };
};
// Wed 2026-10-21 10:00 in Dhaka = 04:00 UTC
const NOW = Date.parse("2026-10-21T04:00:00Z");

const events = [
  ev("Mon CPI", "USD", "High", "2026-10-19T12:30:00Z"),
  ev("Tue Rate", "GBP", "Medium", "2026-10-20T08:00:00Z"),
  ev("Wed morning", "EUR", "Low", "2026-10-21T01:00:00Z"), // 07:00 Dhaka, already past
  ev("Wed NFP", "USD", "High", "2026-10-21T12:30:00Z"), // 18:30 Dhaka
  ev("Late Wed (Thu in Dhaka)", "JPY", "Low", "2026-10-21T19:00:00Z"), // 01:00 Thu Dhaka
  ev("Thu Holiday", "JPY", "Holiday", "2026-10-22T00:00:00Z"),
  ev("Fri GDP", "USD", "High", "2026-10-23T12:30:00Z"),
  ev("Next Mon", "EUR", "High", "2026-10-26T09:00:00Z"),
];
const ctx = { nowMs: NOW, tzOffsetMin: BD, myCurrencies: ["USD"] };
const titles = (list: CalendarEvent[]) => list.map((e) => e.title);
const f = (o: Partial<NewsFilters> = {}): NewsFilters => ({ ...DEFAULT_FILTERS, ...o });

test("local day and week boundaries follow the zone (Dhaka midnight is 18:00 UTC the day before)", () => {
  assert.equal(dayStartMs(NOW, BD), Date.parse("2026-10-20T18:00:00Z"));
  assert.equal(dayStartMs(NOW, 0), Date.parse("2026-10-21T00:00:00Z"));
  assert.equal(dayStartMs(NOW, -300), Date.parse("2026-10-20T05:00:00Z")); // New York (EST, UTC-5)
  assert.equal(weekStartMs(NOW, BD), Date.parse("2026-10-18T18:00:00Z"), "Monday 00:00 in Dhaka");
  assert.equal(weekStartMs(Date.parse("2026-10-25T20:00:00Z"), BD), Date.parse("2026-10-25T18:00:00Z"), "Sunday 02:00 Dhaka on Mon 26th is the new week");
  assert.equal(weekStartMs(Date.parse("2026-10-25T17:59:00Z"), BD), Date.parse("2026-10-18T18:00:00Z"), "Sunday 23:59 Dhaka is still the old week");
});

test("periods: today / tomorrow / this week / next week / all", () => {
  assert.deepEqual(titles(applyFilters(events, f({ period: "TODAY" }), ctx)), ["Wed morning", "Wed NFP", "Late Wed (Thu in Dhaka)"].filter((t) => t !== "Late Wed (Thu in Dhaka)"));
  assert.deepEqual(titles(applyFilters(events, f({ period: "TOMORROW" }), ctx)), ["Late Wed (Thu in Dhaka)", "Thu Holiday"]);
  assert.deepEqual(titles(applyFilters(events, f({ period: "WEEK" }), ctx)), titles(events).slice(0, 7));
  assert.deepEqual(titles(applyFilters(events, f({ period: "NEXT_WEEK" }), ctx)), ["Next Mon"]);
  assert.equal(applyFilters(events, f({ period: "ALL" }), ctx).length, events.length);
  assert.deepEqual(periodRange("ALL", NOW, BD), [-Infinity, Infinity]);
});

test("impact chips, currency chips, my-asset, search and hide-past all combine", () => {
  assert.deepEqual(titles(applyFilters(events, f({ period: "ALL", impacts: ["High"] }), ctx)), ["Mon CPI", "Wed NFP", "Fri GDP", "Next Mon"]);
  assert.deepEqual(titles(applyFilters(events, f({ period: "ALL", impacts: ["Holiday"] }), ctx)), ["Thu Holiday"]);
  assert.deepEqual(titles(applyFilters(events, f({ period: "ALL", currencies: ["EUR", "GBP"] }), ctx)), ["Tue Rate", "Wed morning", "Next Mon"]);
  assert.deepEqual(titles(applyFilters(events, f({ period: "ALL", mine: true }), ctx)), ["Mon CPI", "Wed NFP", "Fri GDP"]);
  assert.deepEqual(titles(applyFilters(events, f({ period: "ALL", query: "  nfp " }), ctx)), ["Wed NFP"]);
  assert.deepEqual(titles(applyFilters(events, f({ period: "ALL", query: "jpy" }), ctx)), ["Late Wed (Thu in Dhaka)", "Thu Holiday"], "the currency code is searchable too");
  assert.deepEqual(titles(applyFilters(events, f({ period: "WEEK", hidePast: true }), ctx)), ["Wed NFP", "Late Wed (Thu in Dhaka)", "Thu Holiday", "Fri GDP"]);
  assert.deepEqual(titles(applyFilters(events, f({ period: "ALL", impacts: [] }), ctx)), [], "no level ticked shows nothing");
});

test("groupByDay uses the local day, in time order", () => {
  const g = groupByDay(applyFilters(events, f({ period: "WEEK" }), ctx).reverse(), BD);
  assert.deepEqual(g.map((d) => new Date(d.dayStartMs).toISOString()), [
    "2026-10-18T18:00:00.000Z", "2026-10-19T18:00:00.000Z", "2026-10-20T18:00:00.000Z", "2026-10-21T18:00:00.000Z", "2026-10-22T18:00:00.000Z",
  ]);
  assert.deepEqual(g[2].events.map((e) => e.title), ["Wed morning", "Wed NFP"]);
  assert.deepEqual(g[3].events.map((e) => e.title), ["Late Wed (Thu in Dhaka)", "Thu Holiday"], "01:00 Thursday in Dhaka belongs to Thursday");
});

test("nextEvent: the first not-yet-happened event at or above the level", () => {
  assert.equal(nextEvent(events, NOW)?.title, "Wed NFP");
  assert.equal(nextEvent(events, NOW, "Low")?.title, "Wed NFP");
  assert.equal(nextEvent(events, NOW, "Holiday")?.title, "Wed NFP");
  assert.equal(nextEvent(events, Date.parse("2026-10-27T00:00:00Z")), null);
  assert.equal(nextEvent([ev("x", "USD", "Low", "2026-10-22T00:00:00Z")], NOW, "High"), null);
});

test("currency list: majors first in the usual order, then the rest alphabetically; counts per level", () => {
  const list = [ev("a", "CHF", "Low", "2026-10-21T00:00:00Z"), ev("b", "USD", "High", "2026-10-21T00:00:00Z"), ev("c", "ZAR", "Low", "2026-10-21T00:00:00Z"), ev("d", "EUR", "High", "2026-10-21T00:00:00Z"), ev("e", "BRL", "Low", "2026-10-21T00:00:00Z"), ev("f", "USD", "Holiday", "2026-10-21T00:00:00Z")];
  assert.deepEqual(availableCurrencies(list), ["USD", "EUR", "CHF", "BRL", "ZAR"]);
  assert.deepEqual(impactCounts(list), { High: 2, Medium: 0, Low: 3, Holiday: 1 });
});

test("relativeTime reads naturally in both directions", () => {
  assert.equal(relativeTime(NOW + 30_000, NOW), "now");
  assert.equal(relativeTime(NOW + 40 * 60_000, NOW), "in 40m");
  assert.equal(relativeTime(NOW + (2 * 60 + 15) * 60_000, NOW), "in 2h 15m");
  assert.equal(relativeTime(NOW + (3 * 24 + 4) * 3_600_000, NOW), "in 3d 4h");
  assert.equal(relativeTime(NOW - 15 * 60_000, NOW), "15m ago");
  assert.equal(relativeTime(NOW - 5 * 3_600_000, NOW), "5h 0m ago");
});
