/**
 * Spike risk and macro note computed ONLY from real inputs: closed candles and the real economic calendar.
 * Everything is a fixed, inspectable rule. Nothing here is a probability of profit or a price forecast; the one
 * "frequency" figure is a plain count over the candles that were actually loaded.
 */
import type { Candle } from "../engine/types.ts";
import type { CalendarEvent } from "../server/calendar.ts";

export interface SpikeStats {
  /** share (0-100) of the sampled candles whose true range exceeded 1.5x the average of the 14 candles before them */
  spikeFrequencyPct: number;
  /** where the current ATR(14) sits among the sampled ATR(14) values, 0-100 */
  atrPercentile: number;
  atr: number;
  sample: number;
}

const tr = (c: Candle, prevClose: number) => Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));

export function spikeStats(candles: Candle[]): SpikeStats | null {
  if (candles.length < 40) return null;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) trs.push(tr(candles[i], candles[i - 1].close));
  const atrs: number[] = [];
  let spikes = 0, counted = 0;
  for (let i = 14; i < trs.length; i++) {
    const avg = trs.slice(i - 14, i).reduce((a, b) => a + b, 0) / 14;
    atrs.push(avg);
    if (avg > 0) { counted++; if (trs[i] > 1.5 * avg) spikes++; }
  }
  const cur = atrs[atrs.length - 1];
  const below = atrs.filter((a) => a <= cur).length;
  return { spikeFrequencyPct: counted ? Math.round((spikes / counted) * 100) : 0, atrPercentile: Math.round((below / atrs.length) * 100), atr: cur, sample: counted };
}

export interface MacroRisk {
  score: number;
  /** minutes to the next event, null when none this week */
  nextEventMin: number | null;
  nextEvent: CalendarEvent | null;
  recentEvent: CalendarEvent | null;
  eventPoints: number;
  volPoints: number;
  stats: SpikeStats | null;
  note: string;
}

/** `events` must already be filtered to the asset's currencies and to High impact. */
export function macroRisk(events: CalendarEvent[], stats: SpikeStats | null, bias: string | null, nowMs: number): MacroRisk {
  const upcoming = events.filter((e) => e.timeMs > nowMs).sort((a, b) => a.timeMs - b.timeMs);
  const recent = events.filter((e) => e.timeMs <= nowMs && nowMs - e.timeMs <= 2 * 3600_000).sort((a, b) => b.timeMs - a.timeMs);
  const nextEvent = upcoming[0] ?? null;
  const recentEvent = recent[0] ?? null;
  const nextMin = nextEvent ? Math.round((nextEvent.timeMs - nowMs) / 60_000) : null;
  let eventPoints = 0;
  if (recentEvent) eventPoints = 25;
  if (nextMin !== null) eventPoints = Math.max(eventPoints, nextMin <= 60 ? 50 : nextMin <= 240 ? 30 : nextMin <= 1440 ? 15 : 0);
  const volPoints = stats ? Math.round(stats.atrPercentile / 2) : 0;
  const score = Math.min(100, eventPoints + volPoints);

  const parts: string[] = [];
  if (nextEvent && nextMin !== null) parts.push(`Next high-impact event: ${nextEvent.currency} ${nextEvent.title} in ${nextMin >= 60 ? `${Math.floor(nextMin / 60)}h ${nextMin % 60}m` : `${nextMin}m`} (forecast ${nextEvent.forecast}, previous ${nextEvent.previous}).`);
  else parts.push("No high-impact event is scheduled for this market in the rest of this week's calendar.");
  if (recentEvent) parts.push(`${recentEvent.currency} ${recentEvent.title} was released within the last 2 hours, so volatility may still be elevated.`);
  if (stats) parts.push(`Current ATR is at the ${stats.atrPercentile}th percentile of the last ${stats.sample} candles; ${stats.spikeFrequencyPct}% of those candles spiked above 1.5x their recent average range.`);
  if (bias) parts.push(`Chart structure (1h, rule-based): ${bias}.`);
  if (nextMin !== null && nextMin <= 60) parts.push("Rule: avoid fresh market-order entries just before the release; use limit orders and expect slippage.");
  return { score, nextEventMin: nextMin, nextEvent, recentEvent, eventPoints, volPoints, stats, note: parts.join(" ") };
}
