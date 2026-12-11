/**
 * Browser-side client for the market-data endpoints. The fetch function is injectable so the logic can be tested
 * in Node. Every failure becomes an `ApiError` with a message that is safe to show; nothing is ever fabricated.
 */
import type { OhlcResponse } from "../server/marketData.ts";
import type { NewsResult } from "../server/news.ts";
import type { CalendarResponse } from "../server/calendar.ts";
import type { SentimentFeeds } from "../server/sentimentFeeds.ts";
import type { PriceSnapshot } from "../server/priceBook.ts";
import type { AssetSymbol, TimeframeLabel } from "../types.ts";
import { getAppFetch, getLocalApp } from "../data/runtime.ts";
import type { FcCandle } from "../server/forecastStore.ts";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export type FetchLike = (url: string, init?: { signal?: AbortSignal; method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

// the website uses a plain same-origin fetch; the installed app answers on the phone (see data/runtime.ts)
const defaultFetch: FetchLike = (url, init) => getAppFetch()(url, init);

async function getJson<T>(url: string, f: FetchLike, signal?: AbortSignal): Promise<T> {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await f(url, { signal });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") throw e;
    throw new ApiError("Cannot reach the server. Check your internet connection.", 0);
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) {
    const msg =
      body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : `Server error (HTTP ${res.status})`;
    throw new ApiError(msg, res.status);
  }
  if (body === null || typeof body !== "object") throw new ApiError("Unexpected response from the server.", res.status);
  return body as T;
}

export function fetchOhlc(
  asset: AssetSymbol,
  tf: TimeframeLabel,
  opts: { limit?: number; signal?: AbortSignal; fetchFn?: FetchLike } = {}
): Promise<OhlcResponse> {
  const q = new URLSearchParams({ asset, tf, limit: String(opts.limit ?? 300) });
  return getJson<OhlcResponse>(`/api/ohlc?${q}`, opts.fetchFn ?? defaultFetch, opts.signal);
}

export function fetchNews(
  asset: AssetSymbol,
  opts: { limit?: number; maxAgeHours?: number; signal?: AbortSignal; fetchFn?: FetchLike } = {}
): Promise<NewsResult & { serverTime: string }> {
  const q = new URLSearchParams({ asset, limit: String(opts.limit ?? 20) });
  if (opts.maxAgeHours) q.set("maxAgeHours", String(opts.maxAgeHours));
  return getJson(`/api/news?${q}`, opts.fetchFn ?? defaultFetch, opts.signal);
}

export function fetchPrices(
  opts: { signal?: AbortSignal; fetchFn?: FetchLike } = {}
): Promise<{ serverTime: string; prices: Record<string, PriceSnapshot> }> {
  return getJson("/api/prices", opts.fetchFn ?? defaultFetch, opts.signal);
}

export function fetchCalendar(
  asset: AssetSymbol | null,
  opts: { impact?: "High" | "Medium" | "Low" | "Holiday"; weeks?: 1 | 2; currencies?: string[]; signal?: AbortSignal; fetchFn?: FetchLike } = {}
): Promise<CalendarResponse> {
  const q = new URLSearchParams({ impact: opts.impact ?? "High" });
  if (asset) q.set("asset", asset);
  if (opts.weeks === 2) q.set("weeks", "2");
  if (opts.currencies && opts.currencies.length > 0) q.set("currency", opts.currencies.join(","));
  return getJson<CalendarResponse>(`/api/calendar?${q}`, opts.fetchFn ?? defaultFetch, opts.signal);
}

export interface ForecastResponse {
  status: "ready" | "unavailable";
  asset: string;
  tf: string;
  intervalSec?: number;
  /** open time (unix s) of the last closed candle the forecast was made from */
  asOfSec?: number;
  predLen?: number;
  model?: string;
  ageSec?: number;
  stale?: boolean;
  paths?: FcCandle[][];
}

/** Kronos forecast paths for (asset, timeframe); status "unavailable" until the forecast job has posted one. */
export function fetchForecast(
  asset: AssetSymbol,
  tf: TimeframeLabel,
  opts: { signal?: AbortSignal; fetchFn?: FetchLike } = {}
): Promise<ForecastResponse> {
  const q = new URLSearchParams({ asset, tf });
  return getJson<ForecastResponse>(`/api/forecast?${q}`, opts.fetchFn ?? defaultFetch, opts.signal);
}

export function fetchSentimentFeeds(
  asset: AssetSymbol,
  tf: TimeframeLabel,
  opts: { signal?: AbortSignal; fetchFn?: FetchLike } = {}
): Promise<SentimentFeeds> {
  const q = new URLSearchParams({ asset, tf });
  return getJson<SentimentFeeds>(`/api/sentiment-feeds?${q}`, opts.fetchFn ?? defaultFetch, opts.signal);
}

export interface WebSearchResponse {
  success: boolean;
  query: string;
  hits: Array<{ title: string; snippet: string; url: string; source: string; kind: "web" | "wiki" | "news" }>;
  errors: string[];
  fetchedAt: string;
}

export function fetchWebSearch(
  query: string,
  opts: { signal?: AbortSignal; fetchFn?: FetchLike } = {}
): Promise<WebSearchResponse> {
  return getJson<WebSearchResponse>(`/api/web-search?${new URLSearchParams({ q: query })}`, opts.fetchFn ?? defaultFetch, opts.signal);
}
