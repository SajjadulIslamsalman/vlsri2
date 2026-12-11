/**
 * The Sentiment page's data, computed from REAL inputs only (closed candles through the deterministic engine, and the
 * real economic calendar). Same shape the page always used, so its design is unchanged; each dial is bound to a
 * measurable quantity and the ones that have no public data source (retail positioning) are null.
 */
import type { MarketSentimentData, RedFolderEvent } from "../types.ts";
import type { OhlcResponse } from "../server/marketData.ts";
import type { CalendarEvent } from "../server/calendar.ts";
import { buildReportView } from "./technicalReport.ts";
import { macroRisk, spikeStats } from "./macroRisk.ts";

export interface RealGauges {
  /** ATR(14) percentile among the loaded candles (0-100) */
  volPct: number;
  /** |RSI-50|*2, how stretched momentum is (0-100) */
  panicPct: number;
  /** atan((EMAfast-EMAslow)/ATR) in degrees, -90..90 */
  pathAngle: number;
  /** no public feed exists: always null */
  retailPct: null;
  isAccum: boolean;
  isDist: boolean;
  /** one factual sentence about the structure on the chosen timeframe */
  structureText: string;
}

export function buildRealSentiment(ohlc: OhlcResponse, events: CalendarEvent[], nowMs: number): { data: MarketSentimentData; gauges: RealGauges } | null {
  const view = buildReportView(ohlc, Math.floor(nowMs / 1000));
  const r = view.report;
  if (r.status !== "OK") return null;
  const stats = spikeStats(ohlc.candles);
  const risk = macroRisk(events.filter((e) => e.impact === "High"), stats, r.bias, nowMs);
  const rsi = r.rsi ?? 50;
  const slope = r.emaFast != null && r.emaSlow != null && r.atr ? (r.emaFast - r.emaSlow) / r.atr : 0;
  const pathAngle = Math.max(-90, Math.min(90, Math.round((Math.atan(slope) * 180) / Math.PI)));
  const label = r.bias === "BULLISH" ? "BULLISH STRUCTURE" : r.bias === "BEARISH" ? "BEARISH STRUCTURE" : "NEUTRAL STRUCTURE";
  const redFolderEvents: RedFolderEvent[] = events
    .filter((e) => e.impact === "High" && e.timeMs > nowMs)
    .slice(0, 5)
    .map((e) => ({ title: `${e.currency} ${e.title}`, impact: "RED FOLDER", forecast: e.forecast, prior: e.previous, countdownSeconds: Math.round((e.timeMs - nowMs) / 1000), details: `Scheduled ${e.time.slice(0, 16).replace("T", " ")} UTC.` }));
  const structureText = `Structure is ${r.structure.trend} (${r.structure.swingPattern}); ${r.structure.pdZone ? `price is in the ${r.structure.pdZone} zone;` : "premium/discount zone is undetermined;"} RSI ${rsi.toFixed(0)}.`;
  const data: MarketSentimentData = {
    bias: r.bias,
    biasStrength: Math.min(10, Math.abs(r.confluence.net)),
    institutionalAction: label,
    retailSentimentRatio: 0,
    fearAndGreedIndex: Math.round(rsi),
    crowdState: rsi >= 70 ? "OVERBOUGHT (RSI)" : rsi <= 30 ? "OVERSOLD (RSI)" : "NEUTRAL (RSI)",
    panicRate: Math.min(100, Math.round(Math.abs(rsi - 50) * 2)),
    fomoSpeed: stats ? stats.spikeFrequencyPct : 0,
    institutionsOutlook: risk.note,
    newsBulletins: [],
    redFolderEvents,
  };
  const gauges: RealGauges = {
    volPct: stats ? stats.atrPercentile : 0,
    panicPct: data.panicRate,
    pathAngle,
    retailPct: null,
    isAccum: r.bias === "BULLISH",
    isDist: r.bias === "BEARISH",
    structureText,
  };
  return { data, gauges };
}
