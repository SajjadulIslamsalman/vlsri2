import type { Candle } from "./types.ts";
import { normalizeCandles } from "./candles.ts";

export interface CsvParseResult {
  candles: Candle[];
  /** data rows that could not be read (bad numbers / unparseable time) */
  skipped: number;
  /** what was detected, e.g. "header: time,open,high,low,close" */
  format: string;
}

const HEADER_WORDS = ["open", "high", "low", "close", "date", "time", "timestamp", "datetime", "o", "h", "l", "c"];

function detectDelimiter(line: string): string {
  const counts: Array<[string, number]> = [
    ["\t", (line.match(/\t/g) ?? []).length],
    [";", (line.match(/;/g) ?? []).length],
    [",", (line.match(/,/g) ?? []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

const clean = (s: string): string => s.trim().replace(/^["']|["']$/g, "").trim();
const normName = (s: string): string => clean(s).toLowerCase().replace(/[<>]/g, "").replace(/[\s_]+/g, " ").trim();

/**
 * Parse one timestamp into unix SECONDS (UTC). Accepts:
 *   unix seconds / milliseconds, "2024-01-02", "2024-01-02 03:04[:05[.678]]", ISO with "T" and Z / +hh:mm,
 *   MT5 "2024.01.02" (+ separate time column), "02.01.2024 03:04:05.000" (D.M.Y), "01/02/2024 03:04" (M/D/Y).
 * Anything without an explicit offset is read as UTC. Returns null when unreadable.
 */
export function parseTimestamp(dateStr: string, timeStr = ""): number | null {
  const d = clean(dateStr);
  const t = clean(timeStr);
  if (d === "") return null;
  if (t === "" && /^-?\d+(\.\d+)?$/.test(d)) {
    const v = Number(d);
    if (!Number.isFinite(v) || v <= 0) return null;
    return v > 1e11 ? Math.floor(v / 1000) : Math.floor(v);
  }
  const full = t === "" ? d : `${d} ${t}`;
  let y: number, mo: number, da: number;
  let m = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/.exec(full);
  if (m) {
    y = +m[1];
    mo = +m[2];
    da = +m[3];
  } else if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(full))) {
    da = +m[1];
    mo = +m[2];
    y = +m[3];
  } else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(full))) {
    mo = +m[1];
    da = +m[2];
    y = +m[3];
  } else {
    return null;
  }
  const rest = full.slice(m[0].length);
  let hh = 0,
    mi = 0,
    ss = 0;
  const tm = /(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?/.exec(rest);
  if (tm) {
    hh = +tm[1];
    mi = +tm[2];
    ss = tm[3] ? +tm[3] : 0;
  }
  if (mo < 1 || mo > 12 || da < 1 || da > 31 || hh > 23 || mi > 59 || ss > 60) return null;
  let ms = Date.UTC(y, mo - 1, da, hh, mi, ss);
  const tz = /(Z|[+-]\d{2}:?\d{2})\s*$/.exec(rest);
  if (tz && tz[1] !== "Z") {
    const sign = tz[1][0] === "-" ? -1 : 1;
    const digits = tz[1].slice(1).replace(":", "");
    ms -= sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4))) * 60_000;
  }
  const out = Math.floor(ms / 1000);
  return Number.isFinite(out) ? out : null;
}

/**
 * Read candles from CSV text. Understands generic `time,open,high,low,close[,volume]`, Yahoo exports
 * (`Date,Open,High,Low,Close,Adj Close,Volume`), MetaTrader 5 exports (`<DATE> <TIME> <OPEN> ...`,
 * tab separated) and header-less numeric files (time,open,high,low,close[,volume]).
 * Delimiter (comma / semicolon / tab) is detected. The result is sorted, de-duplicated and cleaned.
 */
export function parseCsvCandles(text: string): CsvParseResult {
  const lines = text
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (lines.length === 0) return { candles: [], skipped: 0, format: "empty" };

  const delim = detectDelimiter(lines[0]);
  const firstCells = lines[0].split(delim).map(normName);
  const hasHeader = firstCells.some((c) => HEADER_WORDS.includes(c));

  let iDate = 0,
    iTime = -1,
    iO = 1,
    iH = 2,
    iL = 3,
    iC = 4,
    iV = 5;
  let start = 0;
  let format = "no header: time,open,high,low,close[,volume]";
  if (hasHeader) {
    start = 1;
    const find = (...names: string[]) => firstCells.findIndex((c) => names.includes(c));
    iO = find("open", "o");
    iH = find("high", "h");
    iL = find("low", "l");
    iC = find("close", "c");
    iV = find("volume", "vol", "tickvol", "tick volume", "tick_volume", "real volume");
    const iDateCol = find("date", "datetime", "timestamp", "time", "gmt time", "local time", "open time");
    const iTimeCol = find("time");
    if (iDateCol === -1 || iO === -1 || iH === -1 || iL === -1 || iC === -1) {
      return { candles: [], skipped: lines.length - 1, format: `unrecognised header: ${firstCells.join(",")}` };
    }
    iDate = iDateCol;
    // MT5 style: a separate DATE and TIME column
    iTime = iTimeCol !== -1 && iTimeCol !== iDateCol && firstCells.includes("date") ? iTimeCol : -1;
    if (iTime !== -1) iDate = firstCells.indexOf("date");
    format = `header: ${firstCells.join(",")}`;
  }

  const rows: Candle[] = [];
  let skipped = 0;
  for (let li = start; li < lines.length; li++) {
    const cells = lines[li].split(delim);
    const time = parseTimestamp(cells[iDate] ?? "", iTime !== -1 ? (cells[iTime] ?? "") : "");
    const num = (i: number) => {
      if (i < 0) return Number.NaN;
      let raw = clean(cells[i] ?? "");
      if (raw === "") return Number.NaN;
      if (delim !== ",") {
        // semicolon / tab files: "1,0845" is a decimal comma, "4,012.50" has a thousands comma
        raw = /^-?\d+,\d+$/.test(raw) ? raw.replace(",", ".") : raw.replace(/,/g, "");
      }
      return Number(raw);
    };
    const open = num(iO);
    const high = num(iH);
    const low = num(iL);
    const close = num(iC);
    if (time === null || ![open, high, low, close].every(Number.isFinite)) {
      skipped++;
      continue;
    }
    const c: Candle = { time, open, high, low, close };
    const v = num(iV);
    if (Number.isFinite(v)) c.volume = v;
    rows.push(c);
  }
  return { candles: normalizeCandles(rows), skipped, format };
}
