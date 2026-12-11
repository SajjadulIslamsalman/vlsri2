/**
 * Last-known REAL price per asset, with an honest freshness status.
 *
 * Nothing is simulated: prices only change when a provider returned a new quote. If the feed stops, the last
 * price is kept but its status turns "stale" so the UI can say so instead of pretending to be live.
 *
 *   live         fetched within FEED_FRESH_MS and the market itself traded within QUIET_AFTER_MS
 *   quiet        the feed works but the last trade is older than QUIET_AFTER_MS (market closed / no trades)
 *   stale        no successful fetch for more than FEED_FRESH_MS (feed problem)
 *   unavailable  no price has ever been received
 */
import type { AssetSymbol } from "../types.ts";
import { ASSET_LIST, SERVER_ASSETS } from "./assets.ts";
import type { Quote } from "./marketData.ts";

export type PriceStatus = "live" | "quiet" | "stale" | "unavailable";

export const FEED_FRESH_MS = 90_000;
export const QUIET_AFTER_MS = 300_000;

interface Entry {
  price: number;
  asOfMs: number;
  fetchedAtMs: number;
  source: string;
  symbol: string;
  proxy: boolean;
  bid?: number;
  ask?: number;
}

/** A streamed quote this recent is not overwritten by a slower polled one. */
export const STREAM_PRIORITY_MS = 20_000;

export interface PriceSnapshot {
  asset: AssetSymbol;
  price: number | null;
  /** market time of the price (ISO) */
  asOf: string | null;
  /** when we last got a quote (ISO) */
  fetchedAt: string | null;
  /** seconds since the market time of the price */
  ageSec: number | null;
  status: PriceStatus;
  source: string | null;
  symbol: string | null;
  /** true when the quote is a futures contract standing in for spot */
  proxy: boolean;
  consecutiveFailures: number;
}

/** Message pushed to WebSocket clients (superset of the old simulated TICK, so existing clients keep working). */
export interface TickMessage {
  type: "TICK";
  asset: AssetSymbol;
  price: number;
  bid: number;
  ask: number;
  spread: number;
  /** bid/ask are drawn around the last price using a typical spread: the feed has no order book */
  spreadAssumed: boolean;
  /** market time of the price, ms */
  ts: number;
  fetchedAt: number;
  status: PriceStatus;
  source: string;
  symbol: string;
  proxy: boolean;
}

const clean = (x: number) => Number(x.toPrecision(12));

export class PriceBook {
  private entries = new Map<AssetSymbol, Entry>();
  private failures = new Map<AssetSymbol, number>();

  update(q: Quote, fetchedAtMs: number): void {
    const cur = this.entries.get(q.asset);
    if (cur && cur.source === "binance" && q.source !== "binance" && fetchedAtMs - cur.fetchedAtMs < STREAM_PRIORITY_MS) {
      this.failures.set(q.asset, 0); // the stream is healthy; a slower poll must not replace it with older data
      return;
    }
    this.entries.set(q.asset, {
      bid: q.bid,
      ask: q.ask,
      price: q.price,
      asOfMs: q.asOfMs,
      fetchedAtMs,
      source: q.source,
      symbol: q.symbol,
      proxy: q.proxy,
    });
    this.failures.set(q.asset, 0);
  }

  /** Records a failed refresh; returns the new consecutive-failure count. */
  fail(asset: AssetSymbol): number {
    const n = (this.failures.get(asset) ?? 0) + 1;
    this.failures.set(asset, n);
    return n;
  }

  lastPrice(asset: AssetSymbol): number | null {
    return this.entries.get(asset)?.price ?? null;
  }

  status(asset: AssetSymbol, nowMs: number): PriceStatus {
    const e = this.entries.get(asset);
    if (!e) return "unavailable";
    if (nowMs - e.fetchedAtMs > FEED_FRESH_MS) return "stale";
    if (nowMs - e.asOfMs > QUIET_AFTER_MS) return "quiet";
    return "live";
  }

  snapshot(asset: AssetSymbol, nowMs: number): PriceSnapshot {
    const e = this.entries.get(asset);
    return {
      asset,
      price: e ? e.price : null,
      asOf: e ? new Date(e.asOfMs).toISOString() : null,
      fetchedAt: e ? new Date(e.fetchedAtMs).toISOString() : null,
      ageSec: e ? Math.max(0, Math.round((nowMs - e.asOfMs) / 1000)) : null,
      status: this.status(asset, nowMs),
      source: e ? e.source : null,
      symbol: e ? e.symbol : null,
      proxy: e ? e.proxy : false,
      consecutiveFailures: this.failures.get(asset) ?? 0,
    };
  }

  all(nowMs: number): PriceSnapshot[] {
    return ASSET_LIST.map((a) => this.snapshot(a, nowMs));
  }

  /** WebSocket message for the asset's current price, or null if no price has been received yet. */
  tick(asset: AssetSymbol, nowMs: number): TickMessage | null {
    const e = this.entries.get(asset);
    if (!e) return null;
    const real = e.bid !== undefined && e.ask !== undefined && e.ask >= e.bid;
    const spread = real ? clean((e.ask as number) - (e.bid as number)) : SERVER_ASSETS[asset].assumedSpread;
    return {
      type: "TICK",
      asset,
      price: e.price,
      bid: real ? (e.bid as number) : clean(e.price - spread / 2),
      ask: real ? (e.ask as number) : clean(e.price + spread / 2),
      spread,
      spreadAssumed: !real,
      ts: e.asOfMs,
      fetchedAt: e.fetchedAtMs,
      status: this.status(asset, nowMs),
      source: e.source,
      symbol: e.symbol,
      proxy: e.proxy,
    };
  }
}
