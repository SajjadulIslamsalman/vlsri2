/**
 * Real-time crypto quotes from Binance's public market-data WebSocket (no API key).
 *
 * The `bookTicker` stream pushes the best bid/ask every time the top of the order book changes, so BTC/ETH/SOL get
 * a genuine tick-by-tick price with a REAL bid/ask (not an assumed spread). The quoted instrument is the USDT pair
 * (USDT is used as a USD stand-in, which is also how the symbol is reported). Nothing is invented: if the socket is
 * down the PriceBook simply falls back to the polled quote and its status turns stale by itself.
 */
import type { AssetSymbol } from "../types.ts";
import type { Quote } from "./marketData.ts";
import { errorMessage } from "./net.ts";

export const BINANCE_PAIRS: Partial<Record<AssetSymbol, string>> = {
  BTCUSD: "BTCUSDT",
  ETHUSD: "ETHUSDT",
  SOLUSD: "SOLUSDT",
};

export const DEFAULT_BINANCE_WS = "wss://data-stream.binance.vision";

export function streamUrl(base: string = DEFAULT_BINANCE_WS): string {
  const names = Object.values(BINANCE_PAIRS).map((p) => `${(p as string).toLowerCase()}@bookTicker`);
  return `${base.replace(/\/+$/, "")}/stream?streams=${names.join("/")}`;
}

/** Parses one combined-stream frame into a quote, or null when it is not a valid bookTicker message. */
export function parseBookTicker(raw: unknown, nowMs: number): Quote | null {
  let msg: any = raw;
  if (typeof raw === "string") {
    try { msg = JSON.parse(raw); } catch { return null; }
  }
  const d = msg && typeof msg === "object" && msg.data && typeof msg.data === "object" ? msg.data : msg;
  if (!d || typeof d !== "object" || typeof d.s !== "string") return null;
  const asset = (Object.keys(BINANCE_PAIRS) as AssetSymbol[]).find((a) => BINANCE_PAIRS[a] === d.s.toUpperCase());
  if (!asset) return null;
  const bid = Number(d.b);
  const ask = Number(d.a);
  if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0 || ask < bid) return null;
  return {
    asset,
    price: Number(((bid + ask) / 2).toPrecision(12)),
    asOfMs: nowMs, // bookTicker carries no event time; the frame was just received
    source: "binance",
    symbol: d.s.toUpperCase(),
    proxy: false,
    bid,
    ask,
  };
}

interface SocketLike {
  on(ev: string, fn: (...a: any[]) => void): unknown;
  close(): void;
  terminate?: () => void;
}

export interface BinanceStreamDeps {
  connect: (url: string) => SocketLike;
  onQuote: (q: Quote) => void;
  now: () => number;
  log?: (m: string) => void;
  url?: string;
  /** minimum ms between emitted quotes per asset (the stream can send hundreds per second), default 250 */
  throttleMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
}

export const nextBackoff = (attempt: number): number => Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));

export function createBinanceStream(deps: BinanceStreamDeps) {
  const log = deps.log ?? (() => {});
  const throttle = deps.throttleMs ?? 250;
  const timer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const lastEmit = new Map<AssetSymbol, number>();
  let attempt = 0;
  let stopped = false;
  let sock: SocketLike | null = null;

  function open(): void {
    if (stopped) return;
    let s: SocketLike;
    try {
      s = deps.connect(deps.url ?? streamUrl());
    } catch (e) {
      log(`[BINANCE] connect failed: ${errorMessage(e)}`);
      return retry();
    }
    sock = s;
    s.on("open", () => { attempt = 0; log("[BINANCE] real-time stream connected"); });
    s.on("message", (data: unknown) => {
      const q = parseBookTicker(typeof data === "string" ? data : String(data), deps.now());
      if (!q) return;
      const last = lastEmit.get(q.asset) ?? 0;
      if (q.asOfMs - last < throttle) return;
      lastEmit.set(q.asset, q.asOfMs);
      try { deps.onQuote(q); } catch (e) { log(`[BINANCE] handler failed: ${errorMessage(e)}`); }
    });
    s.on("error", (e: unknown) => { log(`[BINANCE] socket error: ${errorMessage(e)}`); });
    let closed = false;
    s.on("close", () => {
      if (closed) return;
      closed = true;
      if (sock === s) sock = null;
      retry();
    });
  }

  function retry(): void {
    if (stopped) return;
    const ms = nextBackoff(attempt++);
    timer(open, ms);
  }

  return {
    start(): void { stopped = false; open(); },
    stop(): void { stopped = true; try { sock?.close(); } catch { /* ignore */ } },
  };
}
