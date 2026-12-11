/**
 * Last price per asset from TradingView's public quote endpoint (the same prices the chart on screen shows).
 * One request answers every asset and is shared for a few seconds. If a symbol is "delayed" it is NOT used, so the
 * caller falls back to the older source instead of showing a late price as live. All failures throw; nothing is invented.
 */
import type { AssetSymbol } from "../types.ts";
import type { Quote } from "./marketData.ts";
import { webTransport, type Transport } from "./net.ts";

export const TV_SYMBOLS: Record<string, string> = {
  XAUUSD: "OANDA:XAUUSD", XAGUSD: "OANDA:XAGUSD",
  BTCUSD: "BITSTAMP:BTCUSD", ETHUSD: "BITSTAMP:ETHUSD", SOLUSD: "COINBASE:SOLUSD",
  EURUSD: "OANDA:EURUSD", GBPUSD: "OANDA:GBPUSD", USDJPY: "OANDA:USDJPY",
  AUDUSD: "OANDA:AUDUSD", USDCAD: "OANDA:USDCAD", GBPJPY: "OANDA:GBPJPY",
};

export type PostJson = (url: string, body: unknown, timeoutMs: number) => Promise<unknown>;

export function parseScan(json: unknown): Map<string, { price: number; mode: string }> {
  const out = new Map<string, { price: number; mode: string }>();
  const rows = (json as any)?.data;
  if (!Array.isArray(rows)) return out;
  for (const r of rows) {
    const price = Array.isArray(r?.d) ? Number(r.d[0]) : NaN;
    const mode = Array.isArray(r?.d) && typeof r.d[1] === "string" ? r.d[1] : "";
    if (typeof r?.s === "string" && Number.isFinite(price) && price > 0) out.set(r.s, { price, mode });
  }
  return out;
}

export function createTradingViewQuotes(deps: { post: PostJson; now: () => number; cacheMs?: number }) {
  const cacheMs = deps.cacheMs ?? 4000;
  let cache: { at: number; rows: Map<string, { price: number; mode: string }> } | null = null;
  let inflight: Promise<Map<string, { price: number; mode: string }>> | null = null;

  async function load() {
    if (cache && deps.now() - cache.at < cacheMs) return cache.rows;
    if (!inflight) {
      inflight = deps.post("https://scanner.tradingview.com/global/scan", {
        symbols: { tickers: Object.values(TV_SYMBOLS) },
        columns: ["close", "update_mode"],
      }, 6000).then((j) => {
        const rows = parseScan(j);
        if (rows.size === 0) throw new Error("no prices in response");
        cache = { at: deps.now(), rows };
        return rows;
      }).finally(() => { inflight = null; });
    }
    return inflight;
  }

  async function getQuote(asset: AssetSymbol): Promise<Quote> {
    const sym = TV_SYMBOLS[asset];
    if (!sym) throw new Error("no symbol");
    const row = (await load()).get(sym);
    if (!row) throw new Error("symbol missing");
    if (/delayed/i.test(row.mode)) throw new Error("delayed");
    return { asset, price: row.price, asOfMs: deps.now(), source: "tradingview", symbol: sym, proxy: false };
  }
  return { getQuote };
}

/** POST helper on top of any transport (server: global fetch; installed app: the phone's native HTTP). */
export function createPostJson(transport: Transport): PostJson {
  return async (url, body, timeoutMs) => {
    const res = await transport({
      url,
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0", Origin: "https://www.tradingview.com" },
      json: body,
      timeoutMs,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
}

export const postJson: PostJson = createPostJson(webTransport);
