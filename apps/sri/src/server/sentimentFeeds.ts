/**
 * Real measured inputs for the Sentiment dials. Each one comes from a public data source; when a source cannot be
 * reached or does not cover the asset, that dial gets `null` and an honest reason, never a made-up number.
 *
 *   volume        Yahoo chart volume of the most liquid real instrument (spot crypto, COMEX gold/silver futures,
 *                 CME currency futures for FX). FX spot has no volume, so the futures volume stands in (labelled).
 *   fear          Crypto Fear & Greed (alternative.me) for crypto; CBOE VIX (Yahoo ^VIX) for everything else.
 *   positioning   Retail crowd: Binance global long/short ACCOUNT ratio for crypto (live); otherwise the CFTC
 *                 Commitments of Traders non-reportable (small trader) positions (weekly, dated).
 *                 Smart money: CFTC non-commercial (large speculator) net position (weekly, dated).
 */
import type { AssetSymbol } from "../types.ts";
import { AsyncCache, errorMessage } from "./net.ts";
import type { FetchJson } from "./net.ts";

export const VOLUME_SYMBOL: Partial<Record<AssetSymbol, { symbol: string; note: string }>> = {
  BTCUSD: { symbol: "BTC-USD", note: "spot crypto volume" },
  ETHUSD: { symbol: "ETH-USD", note: "spot crypto volume" },
  SOLUSD: { symbol: "SOL-USD", note: "spot crypto volume" },
  XAUUSD: { symbol: "GC=F", note: "COMEX gold futures volume" },
  XAGUSD: { symbol: "SI=F", note: "COMEX silver futures volume" },
  EURUSD: { symbol: "6E=F", note: "CME euro futures volume (FX spot has none)" },
  GBPUSD: { symbol: "6B=F", note: "CME pound futures volume (FX spot has none)" },
  USDJPY: { symbol: "6J=F", note: "CME yen futures volume (FX spot has none)" },
  AUDUSD: { symbol: "6A=F", note: "CME Australian dollar futures volume (FX spot has none)" },
  USDCAD: { symbol: "6C=F", note: "CME Canadian dollar futures volume (FX spot has none)" },
};

/** CFTC contract market code, and whether the futures are quoted the opposite way round to the pair. */
export const COT_MARKET: Partial<Record<AssetSymbol, { code: string; name: string; invert: boolean }>> = {
  XAUUSD: { code: "088691", name: "Gold (COMEX)", invert: false },
  XAGUSD: { code: "084691", name: "Silver (COMEX)", invert: false },
  EURUSD: { code: "099741", name: "Euro FX (CME)", invert: false },
  GBPUSD: { code: "096742", name: "British pound (CME)", invert: false },
  AUDUSD: { code: "232741", name: "Australian dollar (CME)", invert: false },
  USDJPY: { code: "097741", name: "Japanese yen (CME)", invert: true },
  USDCAD: { code: "090741", name: "Canadian dollar (CME)", invert: true },
  BTCUSD: { code: "133741", name: "Bitcoin (CME)", invert: false },
};

const BINANCE_PAIR: Partial<Record<AssetSymbol, string>> = { BTCUSD: "BTCUSDT", ETHUSD: "ETHUSDT", SOLUSD: "SOLUSDT" };

const num = (x: unknown): number => (typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" ? Number(x) : Number.NaN);
const fin = (x: number) => Number.isFinite(x);

// ───────────── volume ─────────────
export interface VolumeStats {
  source: string;
  symbol: string;
  note: string;
  /** percentile (0-100) of the last closed bar's volume among the sampled closed bars */
  percentile: number;
  /** last closed bar volume / average of the 20 before it */
  relative: number;
  /** share (0-100) of the last 20 bars' volume that traded in up-bars */
  buyShare: number;
  lastBarTime: number;
  sample: number;
}
const YF_INTERVAL: Record<string, { interval: string; range: string; aggSec?: number }> = {
  "1m": { interval: "1m", range: "5d" }, "5m": { interval: "5m", range: "5d" }, "15m": { interval: "15m", range: "5d" },
  "30m": { interval: "30m", range: "1mo" }, "1h": { interval: "60m", range: "1mo" }, "4h": { interval: "60m", range: "3mo", aggSec: 14400 },
  Daily: { interval: "1d", range: "1y" },
};
const TF_SEC: Record<string, number> = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, Daily: 86400 };

interface Bar { t: number; o: number; c: number; v: number }

export function parseYahooVolume(json: unknown): Bar[] {
  const r = (json as any)?.chart?.result?.[0];
  const ts: unknown = r?.timestamp, q = r?.indicators?.quote?.[0];
  if (!Array.isArray(ts) || !q) throw new Error("Yahoo volume response has no data");
  const bars: Bar[] = [];
  for (let i = 0; i < ts.length; i++) {
    const t = num(ts[i]), o = num(q.open?.[i]), c = num(q.close?.[i]), v = num(q.volume?.[i]);
    if (fin(t) && fin(o) && fin(c) && fin(v) && v >= 0) bars.push({ t, o, c, v });
  }
  return bars;
}

function aggregate(bars: Bar[], sec: number): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    const k = Math.floor(b.t / sec) * sec, last = out[out.length - 1];
    if (last && last.t === k) { last.c = b.c; last.v += b.v; } else out.push({ t: k, o: b.o, c: b.c, v: b.v });
  }
  return out;
}

/** `nowSec` decides which bar is still forming (dropped). Needs >= 30 closed bars with real volume. */
export function volumeStats(bars: Bar[], tfSec: number, nowSec: number, meta: { symbol: string; note: string }): VolumeStats {
  const closed = bars.filter((b) => b.t + tfSec <= nowSec - 5);
  const withVol = closed.filter((b) => b.v > 0);
  if (closed.length < 30 || withVol.length < 0.8 * closed.length) throw new Error("No usable volume in this feed");
  const last = closed[closed.length - 1], hist = closed.slice(-100);
  const below = hist.filter((b) => b.v <= last.v).length;
  const prev20 = closed.slice(-21, -1), avg = prev20.reduce((a, b) => a + b.v, 0) / prev20.length;
  const last20 = closed.slice(-20), tot = last20.reduce((a, b) => a + b.v, 0);
  const up = last20.filter((b) => b.c >= b.o).reduce((a, b) => a + b.v, 0);
  return {
    source: "Yahoo Finance", symbol: meta.symbol, note: meta.note,
    percentile: Math.round((below / hist.length) * 100), relative: avg > 0 ? Number((last.v / avg).toFixed(2)) : 0,
    buyShare: tot > 0 ? Math.round((up / tot) * 100) : 50, lastBarTime: last.t, sample: hist.length,
  };
}

// ───────────── fear ─────────────
export interface FearReading {
  /** 0-100, higher = more fear */
  fearPct: number;
  source: string;
  label: string;
  raw: number;
  asOf: string;
}
export function parseCryptoFearGreed(json: unknown): FearReading {
  const d = (json as any)?.data?.[0];
  const v = num(d?.value), ts = num(d?.timestamp);
  if (!fin(v) || v < 0 || v > 100) throw new Error("Fear & Greed response is not valid");
  return { fearPct: Math.round(100 - v), source: "Crypto Fear & Greed Index (alternative.me)", label: String(d?.value_classification ?? ""), raw: v, asOf: fin(ts) ? new Date(ts * 1000).toISOString() : "" };
}
/** VIX 12 (calm) -> 0 %, VIX 35+ (panic) -> 100 %, linear in between. */
export const vixToFearPct = (vix: number) => Math.round(Math.max(0, Math.min(100, ((vix - 12) / (35 - 12)) * 100)));
export function parseVix(json: unknown, nowMs: number): FearReading {
  const r = (json as any)?.chart?.result?.[0];
  const p = num(r?.meta?.regularMarketPrice), t = num(r?.meta?.regularMarketTime);
  if (!fin(p) || p <= 0 || p > 200) throw new Error("VIX response is not valid");
  return { fearPct: vixToFearPct(p), source: "CBOE VIX (Yahoo Finance ^VIX)", label: `VIX ${p.toFixed(1)}`, raw: p, asOf: fin(t) ? new Date(t * 1000).toISOString() : new Date(nowMs).toISOString() };
}

// ───────────── positioning ─────────────
export interface RetailPosition { longPct: number; source: string; asOf: string; live: boolean }
export interface SmartMoney { netPct: number; longPct: number; source: string; asOf: string; weekChangePct: number | null }

export function parseBinanceRatio(json: unknown): RetailPosition {
  const d = Array.isArray(json) ? json[json.length - 1] : null;
  const l = num(d?.longAccount), s = num(d?.shortAccount), ts = num(d?.timestamp);
  if (!fin(l) || !fin(s) || l + s <= 0) throw new Error("Binance ratio response is not valid");
  return { longPct: Math.round((l / (l + s)) * 100), source: "Binance futures: share of accounts long vs short", asOf: fin(ts) ? new Date(ts).toISOString() : "", live: true };
}

export function parseCot(rows: unknown, invert: boolean, name: string): { retail: RetailPosition; smart: SmartMoney } {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error("CFTC response is empty");
  const f = (r: any) => ({ nl: num(r.nonrept_positions_long_all), ns: num(r.nonrept_positions_short_all), cl: num(r.noncomm_positions_long_all), cs: num(r.noncomm_positions_short_all), d: String(r.report_date_as_yyyy_mm_dd ?? "").slice(0, 10) });
  const a = f(rows[0]);
  if (![a.nl, a.ns, a.cl, a.cs].every(fin) || a.nl + a.ns <= 0 || a.cl + a.cs <= 0) throw new Error("CFTC row is not valid");
  const flip = (l: number, s: number) => (invert ? [s, l] : [l, s]);
  const [rl, rs] = flip(a.nl, a.ns), [sl, ss] = flip(a.cl, a.cs);
  const net = (l: number, s: number) => Math.round(((l - s) / (l + s)) * 100);
  let wk: number | null = null;
  if (rows.length > 1) { const b = f(rows[1]); if ([b.cl, b.cs].every(fin) && b.cl + b.cs > 0) { const [bl, bs] = flip(b.cl, b.cs); wk = net(sl, ss) - net(bl, bs); } }
  const src = `CFTC Commitments of Traders, ${name}`;
  return {
    retail: { longPct: Math.round((rl / (rl + rs)) * 100), source: `${src} - non-reportable (small) traders, weekly`, asOf: a.d, live: false },
    smart: { netPct: net(sl, ss), longPct: Math.round((sl / (sl + ss)) * 100), source: `${src} - non-commercial (large speculators), weekly`, asOf: a.d, weekChangePct: wk },
  };
}

// ───────────── service ─────────────
export interface FeedResult<T> { data: T | null; error: string | null }
export interface SentimentFeeds {
  asset: AssetSymbol;
  tf: string;
  volume: FeedResult<VolumeStats>;
  fear: FeedResult<FearReading>;
  retail: FeedResult<RetailPosition>;
  smart: FeedResult<SmartMoney>;
  serverTime: string;
}

export function createSentimentFeeds(deps: { fetchJson: FetchJson; now: () => number }) {
  const cache = new AsyncCache<unknown>(deps.now, 100);
  const cached = <T,>(key: string, ttlMs: number, load: () => Promise<T>) => cache.get(key, { ttlMs, load: load as () => Promise<unknown>, staleOnErrorMs: ttlMs * 6 }).then((r) => r.value as T);
  const attempt = async <T,>(fn: () => Promise<T>): Promise<FeedResult<T>> => { try { return { data: await fn(), error: null }; } catch (e) { return { data: null, error: errorMessage(e) }; } };
  const J = (url: string) => deps.fetchJson(url, { timeoutMs: 9000 });

  async function volume(asset: AssetSymbol, tf: string): Promise<VolumeStats> {
    const meta = VOLUME_SYMBOL[asset], cfg = YF_INTERVAL[tf];
    if (!meta) throw new Error("No real volume source covers this market");
    if (!cfg) throw new Error("Unsupported timeframe");
    return cached(`vol:${asset}:${tf}`, 30_000, async () => {
      const json = await J(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(meta.symbol)}?interval=${cfg.interval}&range=${cfg.range}&includePrePost=false`);
      let bars = parseYahooVolume(json);
      if (cfg.aggSec) bars = aggregate(bars, cfg.aggSec);
      return volumeStats(bars, TF_SEC[tf], deps.now() / 1000, meta);
    });
  }

  async function fear(asset: AssetSymbol): Promise<FearReading> {
    if (asset === "BTCUSD" || asset === "ETHUSD" || asset === "SOLUSD")
      return cached("fear:crypto", 30 * 60_000, async () => parseCryptoFearGreed(await J("https://api.alternative.me/fng/?limit=1")));
    return cached("fear:vix", 5 * 60_000, async () => parseVix(await J("https://query1.finance.yahoo.com/v8/finance/chart/%5EVIX?interval=1d&range=5d"), deps.now()));
  }

  const cot = (asset: AssetSymbol) => {
    const m = COT_MARKET[asset];
    if (!m) return Promise.reject(new Error("No CFTC report covers this market"));
    return cached(`cot:${m.code}`, 6 * 3600_000, async () => {
      const q = new URLSearchParams({ cftc_contract_market_code: m.code, $order: "report_date_as_yyyy_mm_dd DESC", $limit: "2" });
      return parseCot(await J(`https://publicreporting.cftc.gov/resource/6dca-aqww.json?${q}`), m.invert, m.name);
    });
  };

  async function retail(asset: AssetSymbol): Promise<RetailPosition> {
    const pair = BINANCE_PAIR[asset];
    if (pair) {
      try {
        return await cached(`bn:${pair}`, 60_000, async () => parseBinanceRatio(await J(`https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=${pair}&period=5m&limit=1`)));
      } catch { /* fall through to CFTC */ }
    }
    return (await cot(asset)).retail;
  }

  async function get(asset: AssetSymbol, tf: string): Promise<SentimentFeeds> {
    const [v, f, r, s] = await Promise.all([attempt(() => volume(asset, tf)), attempt(() => fear(asset)), attempt(() => retail(asset)), attempt(async () => (await cot(asset)).smart)]);
    return { asset, tf, volume: v, fear: f, retail: r, smart: s, serverTime: new Date(deps.now()).toISOString() };
  }
  return { get };
}
