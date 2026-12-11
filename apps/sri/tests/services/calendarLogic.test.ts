import { test } from "node:test";
import assert from "node:assert/strict";
import { countdown, toRows } from "../../src/services/calendarLogic.ts";
import { fetchCalendar, type FetchLike } from "../../src/services/api.ts";

const ev = (min: number) => ({ title: "x", currency: "USD", impact: "High" as const, timeMs: min * 60_000, time: "", forecast: "-", previous: "-" });

test("rows: states and 6h cut-off", () => {
  const r = toRows([ev(-400), ev(-5), ev(30), ev(300)], 0);
  assert.deepEqual(r.map((x) => x.state), ["released", "soon", "upcoming"]);
});

test("countdown format", () => {
  assert.equal(countdown(-1), "released");
  assert.equal(countdown(3725), "01h 02m 05s");
  assert.equal(countdown(90000), "1d 01h 00m");
});

test("fetchCalendar builds the query", async () => {
  let u = "";
  const f: FetchLike = async (x) => { u = x; return { ok: true, status: 200, json: async () => ({ events: [] }) }; };
  await fetchCalendar("EURUSD", { fetchFn: f });
  assert.equal(u, "/api/calendar?impact=High&asset=EURUSD");
});
