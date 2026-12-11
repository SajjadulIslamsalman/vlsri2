/**
 * Background refresh of the last real price per asset.
 *
 * One cycle asks the market-data service for every asset's last quote (a few at a time, each request has its own
 * timeout) and stores the answers in the PriceBook. A failed refresh keeps the previous real price - the book's
 * status turns "stale" by itself - and is logged without flooding the log. Cycles never overlap, and a throwing
 * callback can neither stop the cycle nor count as a failed refresh.
 */
import type { AssetSymbol } from "../types.ts";
import { ASSET_LIST } from "./assets.ts";
import type { Quote } from "./marketData.ts";
import { errorMessage } from "./net.ts";
import type { PriceBook } from "./priceBook.ts";

export interface PriceFeedDeps {
  getQuote: (asset: AssetSymbol) => Promise<Quote>;
  book: PriceBook;
  now: () => number;
  /** called for every fresh quote (e.g. to keep a legacy price map in step) */
  onQuote?: (q: Quote) => void;
  /** called at the end of every completed cycle (e.g. to push ticks to WebSocket clients) */
  onCycle?: (result: CycleResult) => void;
  log?: (msg: string) => void;
  /** simultaneous requests, default 4 */
  concurrency?: number;
  assets?: AssetSymbol[];
}

export interface CycleResult {
  updated: AssetSymbol[];
  failed: AssetSymbol[];
}

export function createPriceFeed(deps: PriceFeedDeps) {
  const assets = deps.assets ?? ASSET_LIST;
  const concurrency = Math.max(1, Math.floor(deps.concurrency ?? 4));
  const log = deps.log ?? (() => {});
  let running = false;

  /** Run one refresh cycle. Returns null (and does nothing) when the previous cycle is still running. */
  async function syncOnce(): Promise<CycleResult | null> {
    if (running) return null;
    running = true;
    const result: CycleResult = { updated: [], failed: [] };
    try {
      const queue = [...assets];
      const worker = async () => {
        for (let a = queue.shift(); a !== undefined; a = queue.shift()) {
          const before = deps.book.snapshot(a, deps.now()).consecutiveFailures;
          let q: Quote;
          try {
            q = await deps.getQuote(a);
          } catch (e) {
            const n = deps.book.fail(a);
            result.failed.push(a);
            // first failure, then every 20th: enough to notice, not enough to flood the log
            if (n === 1 || n % 20 === 0) log(`[PRICE] ${a} refresh failed (${n} in a row): ${errorMessage(e)}`);
            continue;
          }
          deps.book.update(q, deps.now());
          result.updated.push(a);
          if (before > 0) log(`[PRICE] ${a} recovered after ${before} failed refresh(es)`);
          try {
            deps.onQuote?.(q);
          } catch (e) {
            log(`[PRICE] onQuote handler failed: ${errorMessage(e)}`);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, assets.length) }, worker));
      try {
        deps.onCycle?.(result);
      } catch (e) {
        log(`[PRICE] onCycle handler failed: ${errorMessage(e)}`);
      }
      return result;
    } finally {
      running = false;
    }
  }

  /** Start periodic refreshing; returns a function that stops it. */
  function start(intervalMs: number): () => void {
    const run = () => {
      syncOnce().catch((e) => log(`[PRICE] cycle failed: ${errorMessage(e)}`));
    };
    run();
    const timer = setInterval(run, intervalMs);
    return () => clearInterval(timer);
  }

  return { syncOnce, start };
}

export type PriceFeed = ReturnType<typeof createPriceFeed>;
