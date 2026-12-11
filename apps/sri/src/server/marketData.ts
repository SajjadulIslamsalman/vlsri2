/**
 * Real market data for the server: OHLC candles and last-price quotes.
 *
 * Sources, in order of preference
 *   1. Twelve Data  - only when a TWELVE_DATA_API_KEY is configured (spot gold/FX/crypto, native 4h)
 *   2. Yahoo Finance chart endpoint (no key; unofficial but widely used)
 *
 * Contract with the rest of the app
 *   - `candles` are CLOSED candles only, ascending, `time` = candle OPEN time in unix seconds (UTC).
 *     The trailing candle that is still forming is returned separately as `forming` and must never be fed to the
 *     analysis engine (closed-candle / no-repaint rule). A candle is only called closed a few seconds after its
 *     interval ends (SETTLE_SEC) so a provider that lags at the boundary cannot hand us a half-finished bar.
 *   - Nothing is ever invented. When no provider can answer, `MarketDataError` is thrown (HTTP 502 upstream).
 *     When a provider fails but an older good copy exists, that copy is returned with `meta.stale = true`.
 *   - 4h candles are built from 1h candles on UTC-aligned boundaries (00, 04, 08, ...). Brokers often use a
 *     different H4 alignment (e.g. 17:00 New York based), so levels can differ slightly from a given broker chart.
 *   - Gold/silver fall back to the COMEX futures (GC=F / SI=F) when Yahoo has no spot quote. That is a proxy
 *     (futures trade at a basis to spot) and is flagged `meta.proxy = true`.
 *
 * No module-level state and no process.env access: everything arrives through `createMarketData(deps)`.
 * The parsers are pure functions and are unit-tested against fixtures shaped like the providers' documented payloads.
 */
import type { Candle } from "../engine/types.ts";
import { TF_SECONDS, closedOnly, intervalSeconds, normalizeCandles, resample } from "../engine/candles.ts";
import type { AssetSymbol } from "../types.ts";
import { ASSET_LIST, SERVER_ASSETS, isAssetSymbol } from "./assets.ts";
import { AsyncCache, errorMessage } from "./net.ts";
import type { FetchJson } from "./net.ts";

// ── constants ────────────────────────────────────────────────────────────────

/** candles kept per (asset, timeframe) in the cache; requests slice from this */
export const FETCH_BARS = 600;
export const DEFAULT_LIMIT = 300;
export const MIN_LIMIT = 10;
export const MAX_LIMIT = FETCH_BARS;
/** a candle counts as closed this many seconds after its interval ends */
export const SETTLE_SEC = 5;
const STALE_ON_ERROR_MS = 30 * 60_000;

const TTL_MS: Record<string, number> = {
  "1m": 15_000,
  "5m": 30_000,
  "10m": 40_000,
  "15m": 45_000,
  "30m": 60_000,
  "1h": 60_000,
  "2h": 90_000,
  "3h": 120_000,
  "4h": 120_000,
  "6h": 180_000,
  "12h": 240_000,
  Daily: 300_000,
  Weekly: 600_000,
};

const YAHOO_INTERVAL: Record<string, string> = {
  "1m": "1m", "5m": "5m", "15m": "15m", "30m": "30m", "1h": "60m", "Daily": "1d", "Weekly": "1wk",
};
/** how far back Yahoo serves each interval (days); requests are clamped to this */
const YAHOO_MAX_DAYS: Record<string, number> = {
  "1m": 7, "5m": 59, "15m": 59, "30m": 59, "1h": 729, "Daily": 36500, "Weekly": 36500,
};
const TWELVE_INTERVAL: Record<string, string> = {
  "1m": "1min", "5m": "5min", "15m": "15min", "30m": "30min", "1h": "1h", "4h": "4h", "Daily": "1day", "Weekly": "1week",
};
/**
 * Frames no provider serves directly: built by merging finer candles on UTC-aligned boundaries (target -> finer frame).
 * 4h is also served natively by Twelve Data when a key is configured (preferred); every other frame here is always merged.
 */
const AGGREGATED: Record<string, string> = { "10m": "5m", "2h": "1h", "3h": "1h", "4h": "1h", "6h": "1h", "12h": "1h" };
/** never ask a provider for more than this many fine candles to build one merged frame (keeps the payload small) */
const MAX_FINE_BARS = 4800;

// ── small typed helpers ──────────────────────────────────────────────────────

type Rec = Record<string, unknown>;
const isRec = (x: unknown): x is Rec => typeof x === "object" && x !== null && !Array.isArray(x);

/** number from a JSON number or numeric string; undefined for anything else (incl. "" and null) */
function toNum(x: unknown): number | undefined {
  if (typeof x === "number") return Number.isFinite(x) ? x : undefined;
  if (typeof x === "string" && x.trim() !== "") {
    const n = Number(x);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

// ── parsers (pure) ───────────────────────────────────────────────────────────

export interface ParsedSeries {
  candles: Candle[];
  symbol: string | null;
}
export interface ParsedYahoo extends ParsedSeries {
  /** meta.regularMarketPrice */
  price: number | null;
  /** meta.regularMarketTime in ms */
  priceTime: number | null;
}

/**
 * Yahoo `v8/finance/chart` payload -> candles (+ last price).
 * Rows with a null in any of open/high/low/close (Yahoo's way of marking "no trading") are dropped.
 * Throws with a short message when Yahoo reports an error or the shape is not recognised.
 */
export function parseYahooChart(json: unknown): ParsedYahoo {
  const chart = isRec(json) ? json.chart : undefined;
  if (!isRec(chart)) throw new Error("unexpected Yahoo response");
  if (chart.error) {
    const err = isRec(chart.error) ? chart.error : {};
    throw new Error(`Yahoo error: ${String(err.code ?? "unknown")} ${String(err.description ?? "").slice(0, 120)}`.trim());
  }
  const result = Array.isArray(chart.result) ? chart.result[0] : undefined;
  if (!isRec(result)) throw new Error("Yahoo returned no result");

  const meta = isRec(result.meta) ? result.meta : {};
  const ts = Array.isArray(result.timestamp) ? result.timestamp : [];
  const indicators = isRec(result.indicators) ? result.indicators : {};
  const quote = Array.isArray(indicators.quote) && isRec(indicators.quote[0]) ? (indicators.quote[0] as Rec) : {};
  const col = (name: string): unknown[] => (Array.isArray(quote[name]) ? (quote[name] as unknown[]) : []);
  const o = col("open"), h = col("high"), l = col("low"), c = col("close"), v = col("volume");

  const raw: Array<Partial<Candle>> = [];
  for (let i = 0; i < ts.length; i++) {
    const time = toNum(ts[i]);
    const row: Partial<Candle> = { time, open: toNum(o[i]), high: toNum(h[i]), low: toNum(l[i]), close: toNum(c[i]) };
    const vol = toNum(v[i]);
    if (vol !== undefined && vol > 0) row.volume = vol; // FX volume is always 0: leave it out
    raw.push(row);
  }

  const price = toNum(meta.regularMarketPrice);
  const t = toNum(meta.regularMarketTime);
  return {
    candles: normalizeCandles(raw),
    symbol: typeof meta.symbol === "string" ? meta.symbol : null,
    price: price !== undefined && price > 0 ? price : null,
    priceTime: t !== undefined && t > 0 ? t * 1000 : null,
  };
}

/** "2026-10-16 14:00:00" | "2026-10-16" | "2026-10-16T14:00:00Z" (always UTC) -> unix seconds, or null */
export function parseUtcDatetime(s: unknown): number | null {
  if (typeof s !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?Z?$/.exec(s.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const hh = m[4] === undefined ? 0 : Number(m[4]);
  const mm = m[5] === undefined ? 0 : Number(m[5]);
  const ss = m[6] === undefined ? 0 : Number(m[6]);
  const ms = Date.UTC(y, mo - 1, d, hh, mm, ss);
  const back = new Date(ms);
  // Date.UTC silently rolls over impossible dates (Feb 31 -> Mar 3): reject those
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || hh > 23 || mm > 59 || ss > 59) return null;
  return ms / 1000;
}

/** Twelve Data `time_series` payload -> candles. Throws on an error payload (HTTP 200 + status:"error"). */
export function parseTwelveData(json: unknown): ParsedSeries {
  if (!isRec(json)) throw new Error("unexpected Twelve Data response");
  if (json.status === "error" || (typeof json.code === "number" && json.code >= 400)) {
    throw new Error(`Twelve Data error ${String(json.code ?? "")}: ${String(json.message ?? "").slice(0, 120)}`.trim());
  }
  if (!Array.isArray(json.values)) throw new Error("Twelve Data returned no values");
  const raw: Array<Partial<Candle>> = [];
  for (const row of json.values) {
    if (!isRec(row)) continue;
    const time = parseUtcDatetime(row.datetime);
    const out: Partial<Candle> = {
      time: time === null ? undefined : time,
      open: toNum(row.open), high: toNum(row.high), low: toNum(row.low), close: toNum(row.close),
    };
    const vol = toNum(row.volume);
    if (vol !== undefined && vol > 0) out.volume = vol;
    raw.push(out);
  }
  const meta = isRec(json.meta) ? json.meta : {};
  return { candles: normalizeCandles(raw), symbol: typeof meta.symbol === "string" ? meta.symbol : null };
}

// ── request validation (pure) ────────────────────────────────────────────────

const TF_ALIASES: Record<string, string> = { daily: "Daily", "1d": "Daily", d: "Daily", weekly: "Weekly", "1w": "Weekly", w: "Weekly", "60m": "1h", "240m": "4h" };

/** Normalise a timeframe label from a query string ("1H" -> "1h", "1d" -> "Daily"); null when unsupported. */
export function normalizeTf(x: unknown): string | null {
  if (typeof x !== "string") return null;
  const k = x.trim().toLowerCase();
  const tf = TF_ALIASES[k] ?? k;
  return intervalSeconds(tf) === null ? null : tf;
}

export type OhlcQuery =
  | { ok: true; asset: AssetSymbol; tf: string; limit: number }
  | { ok: false; error: string };

export function parseOhlcQuery(q: Record<string, unknown>): OhlcQuery {
  const assetRaw = typeof q.asset === "string" ? q.asset.trim().toUpperCase() : "";
  if (!isAssetSymbol(assetRaw)) {
    return { ok: false, error: `unknown asset. Valid: ${ASSET_LIST.join(", ")}` };
  }
  const tf = normalizeTf(q.tf ?? "1h");
  if (tf === null) return { ok: false, error: `unsupported tf. Valid: ${Object.keys(TF_SECONDS).join(", ")}` };
  let limit = DEFAULT_LIMIT;
  if (q.limit !== undefined && q.limit !== "") {
    const n = typeof q.limit === "string" ? Number.parseInt(q.limit, 10) : typeof q.limit === "number" ? Math.trunc(q.limit) : NaN;
    if (!Number.isFinite(n)) return { ok: false, error: "limit must be an integer" };
    limit = Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, n));
  }
  return { ok: true, asset: assetRaw, tf, limit };
}

// ── service ──────────────────────────────────────────────────────────────────

export interface MarketDeps {
  fetchJson: FetchJson;
  /** wall clock in ms */
  now: () => number;
  /** optional preferred quote source tried before Yahoo; any throw falls back to Yahoo */
  primaryQuote?: (asset: AssetSymbol) => Promise<Quote>;
  /** enables the Twelve Data source */
  twelveDataKey?: string;
  log?: (msg: string) => void;
}

export interface Attempt {
  source: "twelvedata" | "yahoo";
  symbol: string;
  ok: boolean;
  error?: string;
}

export class MarketDataError extends Error {
  attempts: Attempt[];
  constructor(message: string, attempts: Attempt[]) {
    super(message);
    this.name = "MarketDataError";
    this.attempts = attempts;
  }
}

export interface OhlcMeta {
  source: "twelvedata" | "yahoo";
  symbol: string;
  /** true when the series is NOT the spot instrument (e.g. gold futures used instead of spot gold) */
  proxy: boolean;
  alignment: "UTC";
  fetchedAt: string;
  serverTime: string;
  /** age of the data in seconds (0 for a fresh fetch) */
  ageSec: number;
  /** true when the provider failed and an older copy is being served */
  stale: boolean;
  count: number;
  /** open time (unix seconds) of the newest closed candle */
  lastClosedTime: number | null;
  attempts: Attempt[];
  note?: string;
}

export interface OhlcResponse {
  asset: AssetSymbol;
  tf: string;
  intervalSec: number;
  candles: Candle[];
  forming: Candle | null;
  meta: OhlcMeta;
}

export interface Quote {
  asset: AssetSymbol;
  price: number;
  /** market time of the price, ms */
  asOfMs: number;
  source: "yahoo" | "binance" | "tradingview";
  symbol: string;
  proxy: boolean;
  /** real top-of-book prices, only when the source has an order book (Binance) */
  bid?: number;
  ask?: number;
}

interface Loaded {
  closed: Candle[];
  forming: Candle | null;
  /**
   * Unix second at which this snapshot stops being right: the first moment a candle that was still open (or not yet
   * settled) when we fetched is finished. null when everything in the snapshot was already final.
   */
  refreshAtSec: number | null;
  source: "twelvedata" | "yahoo";
  symbol: string;
  proxy: boolean;
  fetchedAtMs: number;
  attempts: Attempt[];
}

/** Yahoo range (as period1/period2) wide enough for `bars` candles incl. weekends/holidays, clamped to what Yahoo serves. */
export function yahooPeriod(fineTf: string, bars: number, nowSec: number): { period1: number; period2: number } {
  const sec = intervalSeconds(fineTf) as number;
  const maxDays = YAHOO_MAX_DAYS[fineTf] ?? 59;
  const wantDays = Math.ceil((bars * sec) / 86400 * 1.5) + 2; // 1.5x: weekends + holidays
  const days = Math.min(maxDays, wantDays);
  return { period1: Math.floor(nowSec - days * 86400), period2: Math.floor(nowSec) + 60 };
}

export function createMarketData(deps: MarketDeps) {
  const cache = new AsyncCache<Loaded>(deps.now, 200);
  const log = deps.log ?? (() => {});

  const yahooUrl = (symbol: string, interval: string, period1: number, period2: number) =>
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&period1=${period1}&period2=${period2}&includePrePost=false`;

  /** Build the cached unit: closed candles + the forming one, judged at fetch time. */
  function split(
    candles: Candle[],
    intervalSec: number,
    fetchedAtMs: number,
  ): { closed: Candle[]; forming: Candle | null; refreshAtSec: number | null } {
    const nowSec = fetchedAtMs / 1000;
    const closed = closedOnly(candles, intervalSec, nowSec - SETTLE_SEC);
    // candles after `closed` that have already started; anything stamped in the future is bad data and is ignored
    const rest = candles.slice(closed.length).filter((c) => c.time <= nowSec);
    // the newest of them is the forming candle (earlier ones just ended and are still inside the settle window)
    const forming = rest.length > 0 ? rest[rest.length - 1] : null;
    let refreshAtSec: number | null = null;
    for (const c of rest) {
      const settledAt = c.time + intervalSec + SETTLE_SEC;
      if (refreshAtSec === null || settledAt < refreshAtSec) refreshAtSec = settledAt;
    }
    return { closed, forming, refreshAtSec };
  }

  async function load(asset: AssetSymbol, tf: string): Promise<Loaded> {
    const info = SERVER_ASSETS[asset];
    const intervalSec = intervalSeconds(tf) as number;
    const attempts: Attempt[] = [];

    interface Provider {
      source: "twelvedata" | "yahoo";
      symbol: string;
      proxy: boolean;
      run: () => Promise<Candle[]>;
    }
    const providers: Provider[] = [];

    // Twelve Data only for frames it serves itself (4h and Weekly included); the other merged frames come from Yahoo's finer candles
    if (deps.twelveDataKey && TWELVE_INTERVAL[tf]) {
      const key = deps.twelveDataKey;
      providers.push({
        source: "twelvedata",
        symbol: info.twelve,
        proxy: false,
        run: async () => {
          const q = new URLSearchParams({
            symbol: info.twelve,
            interval: TWELVE_INTERVAL[tf],
            outputsize: String(FETCH_BARS + 1),
            timezone: "UTC",
            format: "JSON",
          });
          const json = await deps.fetchJson(`https://api.twelvedata.com/time_series?${q.toString()}`, {
            timeoutMs: 10_000,
            headers: { Authorization: `apikey ${key}` },
          });
          return parseTwelveData(json).candles;
        },
      });
    }

    for (const sym of info.yahoo) {
      providers.push({
        source: "yahoo",
        symbol: sym,
        proxy: info.yahooProxy.includes(sym),
        run: async () => {
          const fine = AGGREGATED[tf] ?? tf;
          const ratio = fine === tf ? 1 : intervalSec / (intervalSeconds(fine) as number);
          const bars = fine === tf ? FETCH_BARS : Math.min(FETCH_BARS * ratio, MAX_FINE_BARS);
          const { period1, period2 } = yahooPeriod(fine, bars, deps.now() / 1000);
          const json = await deps.fetchJson(yahooUrl(sym, YAHOO_INTERVAL[fine], period1, period2), { timeoutMs: 10_000 });
          const fineCandles = parseYahooChart(json).candles;
          if (fine === tf) return fineCandles;
          const out = resample(fineCandles, intervalSec, 0);
          // the first bucket is incomplete when the series starts mid-bucket: drop it
          if (out.length > 0 && fineCandles.length > 0 && fineCandles[0].time !== out[0].time) out.shift();
          return out;
        },
      });
    }

    for (const p of providers) {
      try {
        const candles = await p.run();
        if (candles.length === 0) throw new Error("no candles in response");
        const fetchedAtMs = deps.now();
        const { closed, forming, refreshAtSec } = split(candles, intervalSec, fetchedAtMs);
        if (closed.length === 0) throw new Error("no closed candles in response");
        attempts.push({ source: p.source, symbol: p.symbol, ok: true });
        return { closed: closed.slice(-FETCH_BARS), forming, refreshAtSec, source: p.source, symbol: p.symbol, proxy: p.proxy, fetchedAtMs, attempts };
      } catch (e) {
        const msg = errorMessage(e);
        attempts.push({ source: p.source, symbol: p.symbol, ok: false, error: msg });
        log(`[MARKET] ${asset} ${tf} via ${p.source}:${p.symbol} failed: ${msg}`);
      }
    }
    throw new MarketDataError(`no market-data provider could supply ${asset} ${tf} candles`, attempts);
  }

  async function getOhlc(asset: AssetSymbol, tf: string, limit: number = DEFAULT_LIMIT): Promise<OhlcResponse> {
    const intervalSec = intervalSeconds(tf);
    if (intervalSec === null || !isAssetSymbol(asset)) throw new MarketDataError(`unsupported request ${asset} ${tf}`, []);
    const n = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(limit)));
    const res = await cache.get(`${asset}:${tf}`, {
      ttlMs: TTL_MS[tf] ?? 60_000,
      load: () => load(asset, tf),
      // a candle that was still open when we fetched has since finished: its cached snapshot is incomplete
      isExpired: (v) => v.refreshAtSec !== null && deps.now() / 1000 >= v.refreshAtSec,
      staleOnErrorMs: STALE_ON_ERROR_MS,
    });
    const v = res.value;
    const candles = v.closed.slice(-n);
    const notes: string[] = [];
    if (v.proxy) notes.push("Futures contract used as a proxy for spot: prices differ from spot by the basis.");
    const fineOf = AGGREGATED[tf];
    if (fineOf && v.source === "yahoo") notes.push(`${tf} candles are built from ${fineOf} candles on UTC-aligned boundaries; a broker's ${tf} alignment may differ.`);
    if (res.stale) notes.push("Provider unavailable: serving the last good copy.");
    return {
      asset,
      tf,
      intervalSec,
      candles,
      // a forming candle from a stale copy may have closed since: do not show it
      forming: res.stale ? null : v.forming,
      meta: {
        source: v.source,
        symbol: v.symbol,
        proxy: v.proxy,
        alignment: "UTC",
        fetchedAt: new Date(v.fetchedAtMs).toISOString(),
        serverTime: new Date(deps.now()).toISOString(),
        ageSec: Math.round(res.ageMs / 1000),
        stale: res.stale,
        count: candles.length,
        lastClosedTime: candles.length > 0 ? candles[candles.length - 1].time : null,
        attempts: v.attempts,
        ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
      },
    };
  }

  /** Last traded price from Yahoo (lightweight request; used by the background price sync). */
  async function getQuote(asset: AssetSymbol): Promise<Quote> {
    const info = SERVER_ASSETS[asset];
    const attempts: Attempt[] = [];
    if (deps.primaryQuote) { try { return await deps.primaryQuote(asset); } catch { /* fall back to Yahoo */ } }
    for (const sym of info.yahoo) {
      try {
        const nowSec = deps.now() / 1000;
        const json = await deps.fetchJson(
          yahooUrl(sym, "1d", Math.floor(nowSec - 5 * 86400), Math.floor(nowSec) + 60),
          { timeoutMs: 8_000 },
        );
        const p = parseYahooChart(json);
        if (p.price === null) throw new Error("no price in response");
        if (p.priceTime === null) throw new Error("no market time in response");
        return { asset, price: p.price, asOfMs: p.priceTime, source: "yahoo", symbol: sym, proxy: info.yahooProxy.includes(sym) };
      } catch (e) {
        attempts.push({ source: "yahoo", symbol: sym, ok: false, error: errorMessage(e) });
      }
    }
    throw new MarketDataError(`no price source answered for ${asset}`, attempts);
  }

  return { getOhlc, getQuote };
}

export type MarketData = ReturnType<typeof createMarketData>;
