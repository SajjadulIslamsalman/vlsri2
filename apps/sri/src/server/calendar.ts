/**
 * Real economic calendar (central-bank decisions, CPI, jobs data...) from the free public weekly feed
 * published by Forex Factory's data partner (https://nfs.faireconomy.media). Events keep the provider's own title,
 * currency, impact, forecast and previous values; nothing is generated. Each event carries its UTC timestamp.
 *
 * The feed is unofficial and rate-limited, so the weekly file is cached for 10 minutes and, when a refresh fails,
 * the last good copy is served (flagged stale) for up to 6 hours. A different feed with the same JSON shape can be
 * set with CALENDAR_URL.
 */
import type { AssetSymbol } from "../types.ts";
import { AsyncCache, errorMessage } from "./net.ts";
import type { FetchJson } from "./net.ts";

export const CALENDAR_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
/** The provider also serves the same files from a CDN host. A phone shares its mobile-network address with many others, so the main host's rate limit is hit often. */
export const CALENDAR_ALT_HOST: [string, string] = ["//nfs.faireconomy.media/", "//cdn-nfs.faireconomy.media/"];
export type Impact = "High" | "Medium" | "Low";
/** "Holiday" = a bank holiday / non-economic row: no data release, but thin liquidity and wider spreads in that currency's markets */
export type CalendarImpact = Impact | "Holiday";

export interface CalendarEvent {
  title: string;
  currency: string;
  impact: CalendarImpact;
  /** UTC ISO timestamp */
  time: string;
  timeMs: number;
  forecast: string;
  previous: string;
}

/** Which currencies move an asset. USD news moves everything quoted in dollars, gold and crypto included. */
export const ASSET_CURRENCIES: Record<AssetSymbol, string[]> = {
  XAUUSD: ["USD"], XAGUSD: ["USD"], BTCUSD: ["USD"], ETHUSD: ["USD"], SOLUSD: ["USD"],
  EURUSD: ["USD", "EUR"], GBPUSD: ["USD", "GBP"], USDJPY: ["USD", "JPY"], AUDUSD: ["USD", "AUD"], USDCAD: ["USD", "CAD"],
  // this pair was missing, so the News tab failed with "Unknown asset" whenever GBPJPY was selected
  GBPJPY: ["GBP", "JPY"],
};

const IMPACTS: Record<string, CalendarImpact> = {
  high: "High", medium: "Medium", low: "Low", holiday: "Holiday", "non-economic": "Holiday", none: "Holiday",
};

/** Tolerant parser: drops rows that lack a valid title / currency / date / known impact. Holiday rows are kept as impact "Holiday". */
export function parseCalendar(json: unknown): CalendarEvent[] {
  if (!Array.isArray(json)) throw new Error("Calendar feed is not a list");
  const out: CalendarEvent[] = [];
  for (const r of json) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const impact = typeof o.impact === "string" ? IMPACTS[o.impact.trim().toLowerCase()] : undefined;
    const timeMs = typeof o.date === "string" ? Date.parse(o.date) : NaN;
    const title = typeof o.title === "string" ? o.title.trim() : "";
    const currency = typeof o.country === "string" ? o.country.trim().toUpperCase() : "";
    if (!impact || !Number.isFinite(timeMs) || !title || !/^[A-Z]{3}$/.test(currency)) continue;
    out.push({
      title, currency, impact, timeMs, time: new Date(timeMs).toISOString(),
      forecast: typeof o.forecast === "string" && o.forecast.trim() ? o.forecast.trim() : "-",
      previous: typeof o.previous === "string" && o.previous.trim() ? o.previous.trim() : "-",
    });
  }
  if (json.length > 0 && out.length === 0) throw new Error("Calendar feed had no usable rows");
  return out.sort((a, b) => a.timeMs - b.timeMs);
}

export interface CalendarResponse {
  events: CalendarEvent[];
  source: string;
  fetchedAt: string;
  stale: boolean;
  serverTime: string;
}

export function createCalendarService(deps: { fetchJson: FetchJson; now: () => number; url?: string; log?: (m: string) => void }) {
  const cache = new AsyncCache<CalendarEvent[]>(deps.now, 4);
  const url = deps.url ?? CALENDAR_URL;
  // the provider publishes next week's file next to this week's; a custom CALENDAR_URL without "thisweek" has no such sibling
  const nextUrl = url.includes("thisweek") ? url.replace("thisweek", "nextweek") : null;

  /** Same file, other host: tried only when the first request failed, and only for the provider's own host. */
  async function load(u: string): Promise<CalendarEvent[]> {
    try {
      return parseCalendar(await deps.fetchJson(u, { timeoutMs: 10_000 }));
    } catch (e) {
      if (!u.includes(CALENDAR_ALT_HOST[0])) throw e;
      deps.log?.(`[calendar] ${errorMessage(e)}: trying the CDN host`);
      try {
        return parseCalendar(await deps.fetchJson(u.replace(CALENDAR_ALT_HOST[0], CALENDAR_ALT_HOST[1]), { timeoutMs: 10_000 }));
      } catch {
        throw e; // report the first failure: it is the one that explains the problem
      }
    }
  }

  /** `nextWeek: true` also merges next week's events (a failure there is logged and ignored: this week is still served). */
  async function get(opts: { nextWeek?: boolean } = {}): Promise<CalendarResponse> {
    const r = await cache.get("week", {
      ttlMs: 10 * 60_000,
      staleOnErrorMs: 6 * 3600_000,
      load: () => load(url),
    });
    let events = r.value;
    if (opts.nextWeek && nextUrl) {
      try {
        const n = await cache.get("nextweek", {
          ttlMs: 30 * 60_000,
          staleOnErrorMs: 6 * 3600_000,
          load: () => load(nextUrl),
        });
        events = [...events, ...n.value].sort((a, b) => a.timeMs - b.timeMs);
      } catch (e) {
        deps.log?.(`[calendar] next week is not available: ${errorMessage(e)}`);
      }
    }
    const now = deps.now();
    return {
      events, source: "faireconomy.media (Forex Factory weekly calendar)",
      fetchedAt: new Date(now - r.ageMs).toISOString(), stale: r.stale, serverTime: new Date(now).toISOString(),
    };
  }
  return { get };
}

export interface CalendarQuery {
  asset: AssetSymbol | null;
  minImpact: CalendarImpact;
  /** 2 = this week and next week */
  weeks: 1 | 2;
  /** only these currencies (null = all) */
  currencies: string[] | null;
}

/**
 * asset (optional), impact = the lowest level to include (High by default; "Holiday" = everything), weeks = 1 | 2,
 * currency = comma separated ISO codes.
 */
export function parseCalendarQuery(q: Record<string, unknown>): CalendarQuery | { error: string } {
  const asset = typeof q.asset === "string" ? q.asset.toUpperCase() : "";
  if (asset && !(asset in ASSET_CURRENCIES)) return { error: `Unknown asset "${asset}"` };
  const mi = typeof q.impact === "string" ? IMPACTS[q.impact.toLowerCase()] : undefined;
  const currencies = typeof q.currency === "string" && q.currency.trim()
    ? q.currency.split(",").map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{3}$/.test(c)).slice(0, 12)
    : [];
  return {
    asset: (asset || null) as AssetSymbol | null,
    minImpact: mi ?? "High",
    weeks: String(q.weeks ?? "") === "2" ? 2 : 1,
    currencies: currencies.length > 0 ? currencies : null,
  };
}

const RANK: Record<CalendarImpact, number> = { Holiday: 0, Low: 1, Medium: 2, High: 3 };
export function filterEvents(events: CalendarEvent[], asset: AssetSymbol | null, minImpact: CalendarImpact, currencies: string[] | null = null): CalendarEvent[] {
  const cur = asset ? ASSET_CURRENCIES[asset] : null;
  return events.filter((e) => RANK[e.impact] >= RANK[minImpact] && (!cur || cur.includes(e.currency)) && (!currencies || currencies.includes(e.currency)));
}
