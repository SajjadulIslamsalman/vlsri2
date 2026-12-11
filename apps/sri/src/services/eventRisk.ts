import type { CalendarEvent } from "../server/calendar.ts";

export interface EventWarning {
  level: "none" | "soon" | "just_released";
  title: string;
  currency: string;
  minutes: number; // minutes until (positive) or since (negative) the event
}

/** High-impact event within 60 min ahead, or released within the last 30 min: wait for volatility to settle. */
export function eventWarning(events: CalendarEvent[], nowMs: number): EventWarning {
  let best: EventWarning = { level: "none", title: "", currency: "", minutes: 0 };
  let bestAbs = Infinity;
  for (const e of events) {
    if (e.impact !== "High") continue;
    const min = Math.round((e.timeMs - nowMs) / 60000);
    const soon = min >= 0 && min <= 60;
    const recent = min < 0 && min >= -30;
    if (!soon && !recent) continue;
    if (Math.abs(min) < bestAbs) {
      bestAbs = Math.abs(min);
      best = { level: soon ? "soon" : "just_released", title: e.title, currency: e.currency, minutes: min };
    }
  }
  return best;
}

/** High-impact events starting within `leadMin` minutes that have not been announced yet. Pure. */
export function dueEvents(events: CalendarEvent[], nowMs: number, announced: ReadonlySet<string>, leadMin = 15): Array<{ id: string; title: string; currency: string; minutes: number }> {
  const out: Array<{ id: string; title: string; currency: string; minutes: number }> = [];
  for (const e of events) {
    if (e.impact !== "High") continue;
    const min = Math.round((e.timeMs - nowMs) / 60000);
    if (min < 0 || min > leadMin) continue;
    const id = `${e.timeMs}|${e.currency}|${e.title}`;
    if (!announced.has(id)) out.push({ id, title: e.title, currency: e.currency, minutes: min });
  }
  return out;
}

/**
 * Why a new signal should wait because of news, or null. Around a high-impact release spreads widen and candles spike, so a
 * signal made then is much less reliable. `allow` is the trader's explicit "trade through the news" choice.
 */
export function newsBlockReason(w: EventWarning, allow: boolean): string | null {
  if (allow || w.level === "none") return null;
  const when = w.level === "soon" ? `in ${w.minutes} min` : `${-w.minutes} min ago`;
  return `High-impact news (${w.currency} ${w.title}) ${when}: signals are paused around releases because spreads widen and candles spike. Wait for the candle after the release to close, or tick "Trade through the news" to override.`;
}
