import type { Candle } from "../../src/engine/index.ts";
import type { FetchJson, FetchOptions } from "../../src/server/net.ts";

/** Manually advanced wall clock (ms). */
export function fakeClock(startMs: number) {
  let t = startMs;
  return {
    now: () => t,
    advance(ms: number) {
      t += ms;
    },
    set(ms: number) {
      t = ms;
    },
  };
}

/** n candles ending at `lastOpenSec` (inclusive), `stepSec` apart. Price pattern is a pure function of the open time. */
export function patternSeries(n: number, lastOpenSec: number, stepSec: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < n; i++) {
    const time = lastOpenSec - (n - 1 - i) * stepSec;
    // price depends on the HOUR number, so resampled values can be checked by hand
    const h = Math.floor(time / 3600);
    const open = 1000 + h;
    out.push({ time, open, high: open + 5, low: open - 3, close: open + 1 });
  }
  return out;
}

/** Yahoo `v8/finance/chart` payload for the given candles. */
export function yahooPayload(
  candles: Array<Candle | null>,
  meta: Record<string, unknown> = {},
  tsOverride?: Array<number | null>,
): unknown {
  const rows = candles.map((c, i) => ({ c, t: tsOverride ? tsOverride[i] : c ? c.time : 0 }));
  return {
    chart: {
      result: [
        {
          meta: { symbol: "XAUUSD=X", currency: "USD", regularMarketPrice: 4012.5, regularMarketTime: 1_760_875_800, ...meta },
          timestamp: rows.map((r) => r.t),
          indicators: {
            quote: [
              {
                open: rows.map((r) => (r.c ? r.c.open : null)),
                high: rows.map((r) => (r.c ? r.c.high : null)),
                low: rows.map((r) => (r.c ? r.c.low : null)),
                close: rows.map((r) => (r.c ? r.c.close : null)),
                volume: rows.map((r) => (r.c ? r.c.volume ?? 0 : null)),
              },
            ],
          },
        },
      ],
      error: null,
    },
  };
}

export const yahooError = (code = "Not Found", description = "No data found, symbol may be delisted") => ({
  chart: { result: null, error: { code, description } },
});

const pad = (n: number) => String(n).padStart(2, "0");

/** Twelve Data `time_series` payload (newest first, all numbers as strings, UTC datetimes). */
export function twelvePayload(candles: Candle[], opts: { daily?: boolean; symbol?: string } = {}): unknown {
  const values = [...candles]
    .sort((a, b) => b.time - a.time)
    .map((c) => {
      const d = new Date(c.time * 1000);
      const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
      return {
        datetime: opts.daily ? date : `${date} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`,
        open: c.open.toFixed(5),
        high: c.high.toFixed(5),
        low: c.low.toFixed(5),
        close: c.close.toFixed(5),
        ...(c.volume !== undefined ? { volume: String(c.volume) } : {}),
      };
    });
  return {
    meta: { symbol: opts.symbol ?? "XAU/USD", interval: "1h", currency: "USD", exchange_timezone: "UTC", type: "Physical Currency" },
    values,
    status: "ok",
  };
}

export interface Call {
  url: string;
  opts?: FetchOptions;
}

/**
 * A scripted fetchJson. `routes` are tried in order; the first whose `match` is a substring of the URL answers.
 * A route's `reply` may be a value, an Error (rejected) or a function of the call.
 */
export function scriptedFetch(
  routes: Array<{ match: string; reply: unknown | Error | ((c: Call) => unknown) }>,
): { fetchJson: FetchJson; calls: Call[] } {
  const calls: Call[] = [];
  const fetchJson: FetchJson = async (url, opts) => {
    const call = { url, opts };
    calls.push(call);
    const route = routes.find((r) => url.includes(r.match));
    if (!route) throw new Error(`no route for ${url}`);
    const reply = typeof route.reply === "function" ? (route.reply as (c: Call) => unknown)(call) : route.reply;
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { fetchJson, calls };
}

/** Let all pending microtasks run. */
export const tick = () => new Promise<void>((r) => setImmediate(r));
