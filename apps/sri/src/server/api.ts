/**
 * Framework-free request handlers for the market-data endpoints, so status codes and error bodies can be
 * unit-tested without Express. server.ts only translates `ApiResult` into `res.status(...).json(...)`.
 *
 *   GET /api/ohlc?asset=XAUUSD&tf=1h&limit=300   closed candles (+ the forming one separately) with source metadata
 *   GET /api/news?asset=XAUUSD&limit=20          real headlines with source, link and publication time
 *   GET /api/prices                              last real price per asset with a freshness status
 *   GET /api/forecast?asset=XAUUSD&tf=1h         Kronos forecast paths posted by the forecast job (or status "unavailable")
 *
 * Failure policy: when a source is down the answer is an error (502) that says so, never made-up data.
 */
import type { MarketData } from "./marketData.ts";
import { MarketDataError, parseOhlcQuery } from "./marketData.ts";
import { errorMessage } from "./net.ts";
import type { NewsService } from "./news.ts";
import { NewsError, describeNewsFailure, parseNewsQuery } from "./news.ts";
import type { PriceBook } from "./priceBook.ts";
import type { createCalendarService } from "./calendar.ts";
import type { createSentimentFeeds } from "./sentimentFeeds.ts";
import type { ForecastStore } from "./forecastStore.ts";
import { isAssetSymbol } from "./assets.ts";
import { normalizeTf } from "./marketData.ts";
import { filterEvents, parseCalendarQuery } from "./calendar.ts";

export interface ApiResult {
  status: number;
  body: unknown;
}

export interface MarketApiDeps {
  market: MarketData;
  news: NewsService;
  book: PriceBook;
  calendar?: ReturnType<typeof createCalendarService>;
  feeds?: ReturnType<typeof createSentimentFeeds>;
  forecasts?: ForecastStore;
  now: () => number;
  log?: (msg: string) => void;
}

export function createMarketApi(deps: MarketApiDeps) {
  const log = deps.log ?? (() => {});

  async function ohlc(query: Record<string, unknown>): Promise<ApiResult> {
    const q = parseOhlcQuery(query);
    // `in` narrows the union both with and without strictNullChecks (the project's tsconfig is not strict)
    if ("error" in q) return { status: 400, body: { error: q.error } };
    try {
      return { status: 200, body: await deps.market.getOhlc(q.asset, q.tf, q.limit) };
    } catch (e) {
      if (e instanceof MarketDataError) {
        return {
          status: 502,
          body: { error: "Market data is unavailable right now. No candles were invented.", attempts: e.attempts },
        };
      }
      log(`[API /ohlc] unexpected error: ${errorMessage(e)}`);
      return { status: 500, body: { error: "Internal error while loading candles" } };
    }
  }

  async function news(query: Record<string, unknown>): Promise<ApiResult> {
    const q = parseNewsQuery(query);
    if ("error" in q) return { status: 400, body: { error: q.error } };
    try {
      const r = await deps.news.getNews(q.asset, { limit: q.limit, maxAgeHours: q.maxAgeHours });
      return { status: 200, body: { ...r, serverTime: new Date(deps.now()).toISOString() } };
    } catch (e) {
      if (e instanceof NewsError) {
        const why = describeNewsFailure(e.providers);
        return {
          status: 502,
          body: { error: `News is unavailable right now${why ? ` (${why})` : ""}. No headlines were invented.`, providers: e.providers },
        };
      }
      log(`[API /news] unexpected error: ${errorMessage(e)}`);
      return { status: 500, body: { error: "Internal error while loading news" } };
    }
  }

  function prices(): ApiResult {
    const now = deps.now();
    return { status: 200, body: { serverTime: new Date(now).toISOString(), prices: deps.book.all(now) } };
  }

  async function calendar(query: Record<string, unknown>): Promise<ApiResult> {
    const q = parseCalendarQuery(query);
    if ("error" in q) return { status: 400, body: { error: q.error } };
    if (!deps.calendar) return { status: 503, body: { error: "Economic calendar is not configured." } };
    try {
      const r = await deps.calendar.get({ nextWeek: q.weeks === 2 });
      return { status: 200, body: { ...r, events: filterEvents(r.events, q.asset, q.minImpact, q.currencies) } };
    } catch (e) {
      log(`[API /calendar] ${errorMessage(e)}`);
      const why = errorMessage(e).slice(0, 80);
      return { status: 502, body: { error: `The economic calendar is unavailable right now${why ? ` (${why})` : ""}. No events were invented.` } };
    }
  }

  async function sentimentFeeds(query: Record<string, unknown>): Promise<ApiResult> {
    const asset = typeof query.asset === "string" ? query.asset.toUpperCase() : "";
    const tf = normalizeTf(query.tf ?? "15m");
    if (!isAssetSymbol(asset)) return { status: 400, body: { error: `Unknown asset "${asset}"` } };
    if (!tf) return { status: 400, body: { error: "Unknown timeframe" } };
    if (!deps.feeds) return { status: 503, body: { error: "Sentiment feeds are not configured." } };
    try {
      return { status: 200, body: await deps.feeds.get(asset, tf) };
    } catch (e) {
      log(`[API /sentiment-feeds] ${errorMessage(e)}`);
      return { status: 500, body: { error: "Internal error while loading sentiment feeds" } };
    }
  }

  /** "unavailable" is a normal answer (the forecast job has not posted yet), not an error */
  function forecast(query: Record<string, unknown>): ApiResult {
    const asset = typeof query.asset === "string" ? query.asset.toUpperCase() : "";
    const tf = normalizeTf(query.tf ?? "15m");
    if (!isAssetSymbol(asset)) return { status: 400, body: { error: `Unknown asset "${asset}"` } };
    if (!tf) return { status: 400, body: { error: "Unknown timeframe" } };
    const f = deps.forecasts?.get(asset, tf);
    if (!f) return { status: 200, body: { status: "unavailable", asset, tf } };
    return { status: 200, body: { status: "ready", ...f } };
  }

  return { ohlc, news, prices, calendar, sentimentFeeds, forecast };
}

export type MarketApi = ReturnType<typeof createMarketApi>;
