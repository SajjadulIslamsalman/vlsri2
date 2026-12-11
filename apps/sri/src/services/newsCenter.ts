/**
 * The News Center's filtering, grouping and time helpers. Pure: the zone offset and "now" are passed in, so everything is
 * tested in Node. `tzOffsetMin` is minutes AHEAD of UTC (Bangladesh +360); in the browser: -new Date().getTimezoneOffset().
 * One offset is used for the whole range, so the single week of a daylight-saving change can be off by an hour.
 */
import type { CalendarEvent, CalendarImpact } from "../server/calendar.ts";

export type PeriodKey = "TODAY" | "TOMORROW" | "WEEK" | "NEXT_WEEK" | "ALL";
export const PERIODS: PeriodKey[] = ["TODAY", "TOMORROW", "WEEK", "NEXT_WEEK", "ALL"];
export const IMPACT_ORDER: CalendarImpact[] = ["High", "Medium", "Low", "Holiday"];

export interface NewsFilters {
  /** the levels that are shown */
  impacts: CalendarImpact[];
  /** empty = every currency */
  currencies: string[];
  period: PeriodKey;
  /** only events that touch the selected asset */
  mine: boolean;
  query: string;
  hidePast: boolean;
}

export const DEFAULT_FILTERS: NewsFilters = { impacts: [...IMPACT_ORDER], currencies: [], period: "WEEK", mine: false, query: "", hidePast: false };

const DAY = 86_400_000;
const MIN = 60_000;

/** local midnight (as a UTC timestamp) of the day that contains `ms` */
export function dayStartMs(ms: number, tzOffsetMin: number): number {
  const off = tzOffsetMin * MIN;
  return Math.floor((ms + off) / DAY) * DAY - off;
}

/** Monday 00:00 local of the week that contains `ms` */
export function weekStartMs(ms: number, tzOffsetMin: number): number {
  const d0 = dayStartMs(ms, tzOffsetMin);
  const localDay = Math.floor((d0 + tzOffsetMin * MIN) / DAY); // days since 1970-01-01 of the LOCAL date
  const mondayBased = (((localDay + 3) % 7) + 7) % 7; // 1970-01-01 was a Thursday
  return d0 - mondayBased * DAY;
}

/** [from, to) in UTC ms */
export function periodRange(p: PeriodKey, nowMs: number, tzOffsetMin: number): [number, number] {
  const d0 = dayStartMs(nowMs, tzOffsetMin);
  if (p === "TODAY") return [d0, d0 + DAY];
  if (p === "TOMORROW") return [d0 + DAY, d0 + 2 * DAY];
  if (p === "WEEK") {
    const w = weekStartMs(nowMs, tzOffsetMin);
    return [w, w + 7 * DAY];
  }
  if (p === "NEXT_WEEK") {
    const w = weekStartMs(nowMs, tzOffsetMin) + 7 * DAY;
    return [w, w + 7 * DAY];
  }
  return [-Infinity, Infinity];
}

export function applyFilters(events: CalendarEvent[], f: NewsFilters, ctx: { nowMs: number; tzOffsetMin: number; myCurrencies: string[] }): CalendarEvent[] {
  const [from, to] = periodRange(f.period, ctx.nowMs, ctx.tzOffsetMin);
  const q = f.query.trim().toLowerCase();
  return events.filter((e) => {
    if (!f.impacts.includes(e.impact)) return false;
    if (f.currencies.length > 0 && !f.currencies.includes(e.currency)) return false;
    if (e.timeMs < from || e.timeMs >= to) return false;
    if (f.mine && !ctx.myCurrencies.includes(e.currency)) return false;
    if (f.hidePast && e.timeMs < ctx.nowMs) return false;
    if (q && !`${e.title} ${e.currency}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

/** Events grouped by local day, in time order. */
export function groupByDay(events: CalendarEvent[], tzOffsetMin: number): Array<{ dayStartMs: number; events: CalendarEvent[] }> {
  const sorted = [...events].sort((a, b) => a.timeMs - b.timeMs);
  const out: Array<{ dayStartMs: number; events: CalendarEvent[] }> = [];
  for (const e of sorted) {
    const d = dayStartMs(e.timeMs, tzOffsetMin);
    const last = out[out.length - 1];
    if (last && last.dayStartMs === d) last.events.push(e);
    else out.push({ dayStartMs: d, events: [e] });
  }
  return out;
}

const RANK: Record<CalendarImpact, number> = { Holiday: 0, Low: 1, Medium: 2, High: 3 };

/** The next event that has not happened yet and is at least `minImpact`. */
export function nextEvent(events: CalendarEvent[], nowMs: number, minImpact: CalendarImpact = "High"): CalendarEvent | null {
  let best: CalendarEvent | null = null;
  for (const e of events) {
    if (e.timeMs <= nowMs || RANK[e.impact] < RANK[minImpact]) continue;
    if (!best || e.timeMs < best.timeMs) best = e;
  }
  return best;
}

const CCY_ORDER = ["USD", "EUR", "GBP", "JPY", "AUD", "CAD", "NZD", "CHF", "CNY"];
/** the currencies present in the events: the majors first in the usual order, others alphabetically */
export function availableCurrencies(events: CalendarEvent[]): string[] {
  const present = [...new Set(events.map((e) => e.currency))];
  const rank = (c: string) => (CCY_ORDER.includes(c) ? CCY_ORDER.indexOf(c) : 100);
  return present.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function impactCounts(events: CalendarEvent[]): Record<CalendarImpact, number> {
  const out: Record<CalendarImpact, number> = { High: 0, Medium: 0, Low: 0, Holiday: 0 };
  for (const e of events) out[e.impact]++;
  return out;
}

/** "in 2h 15m", "in 40m", "in 3d 4h", "now", "15m ago", "2h ago" */
export function relativeTime(targetMs: number, nowMs: number): string {
  const diff = targetMs - nowMs;
  const abs = Math.abs(diff);
  if (abs < MIN) return "now";
  const d = Math.floor(abs / DAY);
  const h = Math.floor((abs % DAY) / 3_600_000);
  const m = Math.floor((abs % 3_600_000) / MIN);
  const text = d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
  return diff > 0 ? `in ${text}` : `${text} ago`;
}
