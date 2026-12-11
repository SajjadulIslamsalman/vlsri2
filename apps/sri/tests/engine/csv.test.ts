import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCsvCandles, parseTimestamp } from "../../src/engine/index.ts";

const T = (iso: string) => Math.floor(Date.parse(iso) / 1000);

test("parseTimestamp: unix seconds / milliseconds / ISO / MT5 / D.M.Y / M/D/Y / offsets", () => {
  assert.equal(parseTimestamp("1700000000"), 1700000000);
  assert.equal(parseTimestamp("1700000000000"), 1700000000);
  assert.equal(parseTimestamp("2024-01-02"), T("2024-01-02T00:00:00Z"));
  assert.equal(parseTimestamp("2024-01-02 03:04:05"), T("2024-01-02T03:04:05Z"));
  assert.equal(parseTimestamp("2024-01-02T03:04:05Z"), T("2024-01-02T03:04:05Z"));
  assert.equal(parseTimestamp("2024-01-02T03:04:05+06:00"), T("2024-01-01T21:04:05Z"));
  assert.equal(parseTimestamp("2024-01-02T03:04:05-0500"), T("2024-01-02T08:04:05Z"));
  assert.equal(parseTimestamp("2024.01.02", "03:04:00"), T("2024-01-02T03:04:00Z"));
  assert.equal(parseTimestamp("02.01.2024 03:04:05.000"), T("2024-01-02T03:04:05Z"));
  assert.equal(parseTimestamp("01/02/2024 03:04"), T("2024-01-02T03:04:00Z"));
  for (const bad of ["", "abc", "2024-13-01", "2024-01-32", "2024-01-01 25:00", "-5", "0"]) {
    assert.equal(parseTimestamp(bad), null, bad);
  }
});

test("generic CSV with a header, unix seconds, volume", () => {
  const r = parseCsvCandles("time,open,high,low,close,volume\n1700000000,1,2,0.5,1.5,100\n1700003600,1.5,2.5,1,2,\n");
  assert.equal(r.skipped, 0);
  assert.deepEqual(r.candles, [
    { time: 1700000000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 },
    { time: 1700003600, open: 1.5, high: 2.5, low: 1, close: 2 },
  ]);
});

test("Yahoo export (Adj Close must not be mistaken for Close)", () => {
  const r = parseCsvCandles("Date,Open,High,Low,Close,Adj Close,Volume\n2024-01-03,10,12,9,11,5,1000\n2024-01-02,9,10,8,9.5,4,900\n");
  assert.equal(r.candles.length, 2);
  assert.deepEqual(
    r.candles.map((c) => [c.time, c.close]),
    [
      [T("2024-01-02T00:00:00Z"), 9.5],
      [T("2024-01-03T00:00:00Z"), 11],
    ],
    "sorted ascending, Close column used",
  );
});

test("MetaTrader 5 tab-separated export with separate <DATE> and <TIME> columns", () => {
  const text = [
    "<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\t<SPREAD>",
    "2024.01.02\t03:00:00\t2060.50\t2062.10\t2059.80\t2061.90\t1200\t0\t25",
    "2024.01.02\t04:00:00\t2061.90\t2063.00\t2061.00\t2062.40\t900\t0\t25",
  ].join("\r\n");
  const r = parseCsvCandles(text);
  assert.equal(r.candles.length, 2);
  assert.equal(r.candles[0].time, T("2024-01-02T03:00:00Z"));
  assert.equal(r.candles[1].high, 2063);
  assert.equal(r.candles[0].volume, 1200);
});

test("semicolon files with decimal commas, BOM, quotes and blank lines", () => {
  const text = '﻿"Date";"Open";"High";"Low";"Close"\n\n"2024-01-02 03:00";"1,0845";"1,0860";"1,0830";"1,0850"\n';
  const r = parseCsvCandles(text);
  assert.deepEqual(r.candles, [{ time: T("2024-01-02T03:00:00Z"), open: 1.0845, high: 1.086, low: 1.083, close: 1.085 }]);
});

test("header-less numeric files are read as time,open,high,low,close[,volume]", () => {
  const r = parseCsvCandles("1700000000,1,2,0.5,1.5\n1700003600,1.5,2.5,1,2\n");
  assert.equal(r.candles.length, 2);
  assert.match(r.format, /no header/);
});

test("bad rows are skipped and counted; duplicates collapse; junk never throws", () => {
  const text = "time,open,high,low,close\n1700000000,1,2,0.5,1.5\nnot-a-time,1,2,1,1\n1700003600,x,2,1,1\n1700000000,1,2.2,0.5,1.6\n";
  const r = parseCsvCandles(text);
  assert.equal(r.skipped, 2);
  assert.equal(r.candles.length, 1);
  assert.equal(r.candles[0].high, 2.2, "later duplicate wins");
  assert.equal(parseCsvCandles("").candles.length, 0);
  assert.match(parseCsvCandles("foo,bar\n1,2\n").format, /./);
  assert.equal(parseCsvCandles("date,price\n2024-01-01,5\n").candles.length, 0, "no OHLC columns => nothing usable");
});
