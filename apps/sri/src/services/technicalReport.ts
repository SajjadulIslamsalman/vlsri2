/**
 * Candles from /api/ohlc -> deterministic TechnicalReport. Pure: same input, same output.
 * The server already returns only CLOSED candles; `nowSec` lets the engine drop one that slipped through.
 */
import { analyzeMarket, type TechnicalReport } from "../engine/index.ts";
import type { OhlcResponse } from "../server/marketData.ts";

export interface ReportView {
  report: TechnicalReport;
  /** true when the series is not the spot instrument (e.g. futures standing in for spot gold) */
  proxy: boolean;
  stale: boolean;
  source: string;
  symbol: string;
  /** seconds since the newest closed candle OPENED, null if unknown */
  lastClosedAgeSec: number | null;
}

export function buildReportView(data: OhlcResponse, nowSec: number): ReportView {
  const report = analyzeMarket(data.candles, undefined, { intervalSec: data.intervalSec, nowSec });
  const last = data.meta.lastClosedTime;
  return {
    report,
    proxy: data.meta.proxy,
    stale: data.meta.stale,
    source: data.meta.source,
    symbol: data.meta.symbol,
    lastClosedAgeSec: last == null ? null : Math.max(0, nowSec - last),
  };
}

/** Confluence net score -> the label stored in the journal. It is a checklist grade, not a probability. */
export function gradeLabel(net: number): string {
  const n = Math.abs(net);
  if (n >= 6) return "A (strong confluence)";
  if (n >= 4) return "B (good confluence)";
  if (n >= 3) return "C (minimum confluence)";
  return "No setup";
}

export function formatAge(sec: number | null): string {
  if (sec == null) return "unknown";
  if (sec < 90) return `${Math.round(sec)}s ago`;
  if (sec < 5400) return `${Math.round(sec / 60)}m ago`;
  if (sec < 172800) return `${Math.round(sec / 3600)}h ago`;
  return `${Math.round(sec / 86400)}d ago`;
}
