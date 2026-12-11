/**
 * The market-data "server", running on the phone.
 *
 * It is the same code the Express server uses (src/server/*), wired the same way as in server.ts, but with the phone's
 * native HTTP as the transport. The screens keep calling the same /api/... paths through services/api.ts; in the
 * installed app those calls are answered here, in-process, instead of travelling to a hosted server.
 *
 * Nothing is simulated: when a source is down the answer is the same honest 502 the server would give.
 */
import { readRulesLocal } from "./rulesLocal.ts";
import type { AppFetchInit, LocalAnswer } from "./appFetch.ts";
import type { SocketLike } from "./browserSocket.ts";
import { createMarketApi, type ApiResult } from "../server/api.ts";
import { ASSET_LIST } from "../server/assets.ts";
import { createBinanceStream } from "../server/binanceStream.ts";
import { createCalendarService } from "../server/calendar.ts";
import { createForecastStore } from "../server/forecastStore.ts";
import { createMarketData } from "../server/marketData.ts";
import { createHttp, errorMessage, type Transport } from "../server/net.ts";
import { createNewsService, withNewsFallback } from "../server/news.ts";
import { createPriceFeed } from "../server/priceFeed.ts";
import { PriceBook, type TickMessage } from "../server/priceBook.ts";
import { createSentimentFeeds } from "../server/sentimentFeeds.ts";
import { createPostJson, createTradingViewQuotes } from "../server/tradingViewQuote.ts";
import { createWebSearch } from "../server/webSearch.ts";
import type { AssetSymbol } from "../types.ts";

export interface LocalAppDeps {
  transport: Transport;
  now?: () => number;
  /** WebSocket factory (see browserSocket.ts). Omit to skip the real-time Binance stream. */
  connectSocket?: (url: string) => SocketLike;
  /**
   * Address of the published Kronos forecasts file (JSON, written by the "Kronos forecast" GitHub workflow). The phone downloads
   * it directly, so forecasts need no server either. Omit it and the forecast panel simply says "no forecast", as before.
   */
  forecastUrl?: string;
  log?: (m: string) => void;
}

/** Quotes are refreshed this often while a screen that shows prices is open. */
export const POLL_MS = 10_000;
/** The published forecasts file is looked at this often (the job that writes it runs hourly). */
export const FORECAST_REFRESH_MS = 5 * 60_000;

export function createLocalApp(deps: LocalAppDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const http = createHttp(deps.transport);
  const tv = createTradingViewQuotes({ post: createPostJson(deps.transport), now });
  const market = createMarketData({ fetchJson: http.fetchJson, primaryQuote: (a) => tv.getQuote(a), now, log });
  // Google News first; Yahoo Finance headlines only when Google gave nothing (a second host, so one blocked source does not empty the screen)
  const news = withNewsFallback(
    createNewsService({ fetchJson: http.fetchJson, fetchText: http.fetchText, now, keys: {}, log }),
    createNewsService({ fetchJson: http.fetchJson, fetchText: http.fetchText, now, keys: {}, only: ["yahoo"], log }),
  );
  const calendar = createCalendarService({ fetchJson: http.fetchJson, now });
  const feeds = createSentimentFeeds({ fetchJson: http.fetchJson, now });
  const search = createWebSearch({ fetchJson: http.fetchJson, fetchText: http.fetchText, now });
  const book = new PriceBook();
  const forecasts = createForecastStore({ now });
  const api = createMarketApi({ market, news, book, calendar, feeds, forecasts, now, log });

  // ── Kronos forecasts: a static JSON file published by GitHub Actions; downloaded here, validated by the same store the server uses ──
  let forecastCheckedAt = -Infinity;
  let forecastLoading: Promise<void> | null = null;
  function loadForecasts(): Promise<void> {
    if (!deps.forecastUrl || now() - forecastCheckedAt < FORECAST_REFRESH_MS) return Promise.resolve();
    if (!forecastLoading) {
      forecastLoading = (async () => {
        try {
          const payload = await http.fetchJson(deps.forecastUrl as string, { timeoutMs: 12_000 });
          const at = Number((payload as { generatedAtMs?: unknown } | null)?.generatedAtMs);
          forecasts.ingest(payload, { computedAtMs: Number.isFinite(at) ? at : undefined });
          forecastCheckedAt = now();
        } catch (e) {
          forecastCheckedAt = now() - FORECAST_REFRESH_MS + 60_000; // not published yet or offline: look again in a minute
          log(`[LOCAL forecast] ${errorMessage(e)}`);
        } finally {
          forecastLoading = null;
        }
      })();
    }
    return forecastLoading;
  }

  const routes: Record<string, (q: Record<string, unknown>) => Promise<ApiResult> | ApiResult> = {
    "/api/ohlc": (q) => api.ohlc(q),
    "/api/news": (q) => api.news(q),
    "/api/calendar": (q) => api.calendar(q),
    "/api/sentiment-feeds": (q) => api.sentimentFeeds(q),
    "/api/prices": () => api.prices(),
    "/api/forecast": async (q) => { await loadForecasts(); return api.forecast(q); }, // "unavailable" until a forecasts file is published
    "/api/web-search": async (q) => {
      const r = await search.search(q.q);
      return { status: 200, body: { success: r.hits.length > 0, ...r } };
    },
    // no cloud AI and no server key in the installed app
    "/api/config": () => ({ status: 200, body: { cloudAi: false, vision: false, push: false } }),
  };

  /** POST routes: the few server routes that take a body. They run on the phone with the user's own key. */
  const postRoutes: Record<string, (body: unknown, headers: Record<string, string>) => Promise<ApiResult>> = {
    "/api/rules/read": (body, headers) => readRulesLocal({ transport: deps.transport }, body, headers["x-gemini-key"]),
  };

  /** Answers an /api/... request exactly as the server would. */
  async function handle(rawUrl: string, init?: AppFetchInit): Promise<LocalAnswer> {
    let u: URL;
    try { u = new URL(rawUrl, "http://localhost"); } catch { return { handled: false, status: 400, body: { error: "bad url" } }; }
    if ((init?.method ?? "GET").toUpperCase() === "POST") {
      const post = postRoutes[u.pathname];
      if (!post) return { handled: false, status: 404, body: { error: "not served on this device" } };
      let body: unknown = null;
      try { body = init?.body ? JSON.parse(init.body) : null; } catch { return { handled: true, status: 400, body: { error: "The request body is not valid JSON." } }; }
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(init?.headers ?? {})) headers[k.toLowerCase()] = String(v);
      try {
        const r = await post(body, headers);
        return { handled: true, status: r.status, body: r.body };
      } catch (e) {
        log(`[LOCAL ${u.pathname}] ${errorMessage(e)}`);
        return { handled: true, status: 500, body: { error: "Internal error" } };
      }
    }
    const route = routes[u.pathname];
    if (!route) return { handled: false, status: 404, body: { error: "not served on this device" } };
    const query: Record<string, unknown> = {};
    u.searchParams.forEach((v, k) => { query[k] = v; });
    try {
      const r = await route(query);
      return { handled: true, status: r.status, body: r.body };
    } catch (e) {
      log(`[LOCAL ${u.pathname}] ${errorMessage(e)}`);
      return { handled: true, status: 500, body: { error: "Internal error while loading data" } };
    }
  }

  // ── live prices: polled sources + real-time Binance bid/ask for crypto, all into one PriceBook ──
  const feed = createPriceFeed({ getQuote: (a) => market.getQuote(a), book, now, log });
  let stopPoll: (() => void) | null = null;
  let binance: ReturnType<typeof createBinanceStream> | null = null;

  function startFeed(intervalMs: number = POLL_MS): void {
    if (stopPoll) return;
    stopPoll = feed.start(intervalMs);
    if (deps.connectSocket) {
      binance = createBinanceStream({
        connect: deps.connectSocket,
        now,
        log,
        onQuote: (q) => book.update(q, now()),
      });
      binance.start();
    }
  }
  function stopFeed(): void {
    stopPoll?.();
    stopPoll = null;
    binance?.stop();
    binance = null;
  }

  /** The asset's current price message (what the server would have pushed over its WebSocket), or null before the first quote. */
  function tick(asset: AssetSymbol): TickMessage | null {
    return book.tick(asset, now());
  }

  return { handle, tick, startFeed, stopFeed, assets: ASSET_LIST };
}

export type LocalApp = ReturnType<typeof createLocalApp>;
