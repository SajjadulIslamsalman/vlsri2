/**
 * DEMO transport: answers the server's outgoing market-data requests with synthetic data, so the
 * whole terminal can be run and tested with no internet and no keys. It is OFF unless the server
 * starts with SRI_DEMO_DATA=1; the server then reports `demo: true` in /api/config and the UI shows
 * a permanent DEMO badge. Nothing here is real market data and it must never be used for trading.
 *
 * Covers: Yahoo chart (candles + quotes), the economic calendar JSON and Google/Yahoo news RSS.
 * Every other host answers 503, exactly like an unreachable provider.
 */
import { SERVER_ASSETS } from "./assets.ts";
import type { HttpRequest, HttpResponse, Transport } from "./net.ts";

const STEP = 300; // base grid: 5 minutes
const EPOCH = Date.UTC(2018, 0, 1) / 1000;

interface Spec { base: number; dailyVol: number; decimals: number; volume: boolean; weekend: boolean }
const SPEC: Record<string, Spec> = {
  XAUUSD: { base: 2650, dailyVol: 0.009, decimals: 2, volume: true, weekend: false },
  XAGUSD: { base: 31.2, dailyVol: 0.016, decimals: 3, volume: true, weekend: false },
  BTCUSD: { base: 98000, dailyVol: 0.025, decimals: 2, volume: true, weekend: true },
  ETHUSD: { base: 3600, dailyVol: 0.03, decimals: 2, volume: true, weekend: true },
  SOLUSD: { base: 220, dailyVol: 0.04, decimals: 3, volume: true, weekend: true },
  EURUSD: { base: 1.075, dailyVol: 0.004, decimals: 5, volume: false, weekend: false },
  GBPUSD: { base: 1.285, dailyVol: 0.0045, decimals: 5, volume: false, weekend: false },
  USDJPY: { base: 152.4, dailyVol: 0.005, decimals: 3, volume: false, weekend: false },
  AUDUSD: { base: 0.655, dailyVol: 0.0045, decimals: 5, volume: false, weekend: false },
  USDCAD: { base: 1.395, dailyVol: 0.0038, decimals: 5, volume: false, weekend: false },
  GBPJPY: { base: 195.8, dailyVol: 0.0065, decimals: 3, volume: false, weekend: false },
};

function rng(seed: number) { // mulberry32: deterministic, so a candle never changes between requests
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());

interface Step { t: number; o: number; h: number; l: number; c: number; v: number }
const paths = new Map<string, { upTo: number; steps: Step[] }>();

/** the 5-minute path of one asset from EPOCH up to `nowSec`: mean-reverting around `base`, with slow swings and impulses so structure exists */
function pathFor(asset: string, nowSec: number): Step[] {
  const spec = SPEC[asset];
  const seed = hash(asset);
  const cached = paths.get(asset);
  const first = Math.floor((nowSec - 560 * 86400 * 2 - EPOCH) / STEP); // ≈ 3 years: enough for 600 weekly bars is not needed; weekly shows what exists
  const from = Math.max(0, first);
  const last = Math.floor((nowSec - EPOCH) / STEP);
  let steps: Step[] = [];
  let startI = from;
  let price = Math.log(spec.base);
  if (cached && cached.upTo >= from) { steps = cached.steps; startI = cached.upTo + 1; price = Math.log(steps[steps.length - 1].c); }
  const sigma = spec.dailyVol / Math.sqrt(288);
  for (let i = startI; i <= last; i++) {
    const t = EPOCH + i * STEP;
    const d = new Date(t * 1000), dow = d.getUTCDay(), hr = d.getUTCHours();
    const closed = !spec.weekend && ((dow === 6) || (dow === 5 && hr >= 22) || (dow === 0 && hr < 22));
    if (closed) continue;
    const r = rng(seed ^ Math.imul(i, 2654435761));
    const day = i / 288;
    const drift = (0.35 * Math.sin((2 * Math.PI * day) / 9 + seed % 7) + 0.25 * Math.sin((2 * Math.PI * day) / 2.7 + seed % 5)) * spec.dailyVol / 288;
    const revert = (Math.log(spec.base) - price) * 0.00012;
    const impulse = (hash(`${asset}:${Math.floor(i / 6)}`) % 160 === 0) ? (r() < 0.5 ? -1 : 1) * 1.8 * sigma : 0;
    const o = Math.exp(price);
    price += drift + revert + sigma * gauss(r) + impulse;
    const c = Math.exp(price);
    const wick = Math.abs(gauss(r)) * sigma * 0.7;
    const hi = Math.max(o, c) * (1 + wick), lo = Math.min(o, c) * (1 - Math.abs(gauss(r)) * sigma * 0.7);
    steps.push({ t, o, h: hi, l: lo, c, v: spec.volume ? Math.round(200 + r() * 1800) : 0 });
  }
  paths.set(asset, { upTo: last, steps });
  return steps;
}

const INTERVAL_SEC: Record<string, number> = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "60m": 3600, "1d": 86400, "1wk": 604800 };

function candles(asset: string, interval: string, p1: number, p2: number, nowSec: number): Step[] {
  const sec = INTERVAL_SEC[interval] ?? 3600;
  const base = pathFor(asset, nowSec).filter((s) => s.t >= p1 - sec && s.t <= Math.min(p2, nowSec));
  // 1-minute candles: each 5-minute step is split into five linear sub-steps (the demo has no true tick history)
  const fine: Step[] = sec >= STEP ? base : base.flatMap((s) => {
    const out: Step[] = []; let prev = s.o;
    for (let k = 0; k < 5; k++) {
      const c = k === 4 ? s.c : s.o + ((s.c - s.o) * (k + 1)) / 5 + (k % 2 ? 1 : -1) * (s.h - s.l) * 0.05;
      out.push({ t: s.t + k * 60, o: prev, h: Math.max(prev, c, k === 2 ? s.h : 0), l: Math.min(prev, c, k === 3 ? s.l : Infinity), c, v: Math.round(s.v / 5) });
      prev = c;
    }
    return out;
  });
  if (sec <= (sec < STEP ? 60 : STEP)) return fine;
  const out: Step[] = [];
  for (const s of fine) {
    const b = Math.floor(s.t / sec) * sec;
    const last = out[out.length - 1];
    if (last && last.t === b) { last.h = Math.max(last.h, s.h); last.l = Math.min(last.l, s.l); last.c = s.c; last.v += s.v; }
    else out.push({ t: b, o: s.o, h: s.h, l: s.l, c: s.c, v: s.v });
  }
  return out.filter((s) => s.t >= p1 && s.t <= p2);
}

const YAHOO_TO_ASSET = new Map<string, string>();
for (const [asset, info] of Object.entries(SERVER_ASSETS)) for (const y of info.yahoo) YAHOO_TO_ASSET.set(y, asset);

const json = (body: unknown, status = 200): HttpResponse => ({ ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body });
const text = (body: string, status = 200): HttpResponse => ({ ok: status < 400, status, text: async () => body, json: async () => JSON.parse(body) });

function yahoo(url: URL, nowMs: number): HttpResponse {
  const sym = decodeURIComponent(url.pathname.split("/").pop() || "");
  const asset = YAHOO_TO_ASSET.get(sym);
  if (!asset) return json({ chart: { result: null, error: { code: "Not Found", description: "No data found" } } }, 404);
  const nowSec = Math.floor(nowMs / 1000);
  const interval = url.searchParams.get("interval") || "1h";
  const p1 = Number(url.searchParams.get("period1")) || nowSec - 86400 * 7;
  const p2 = Number(url.searchParams.get("period2")) || nowSec;
  const cs = candles(asset, interval, p1, p2, nowSec);
  if (!cs.length) return json({ chart: { result: null, error: { code: "Not Found", description: "No data found" } } }, 404);
  const d = SPEC[asset].decimals, rd = (x: number) => Number(x.toFixed(d));
  return json({ chart: { error: null, result: [{
    meta: { symbol: sym, regularMarketPrice: rd(cs[cs.length - 1].c), regularMarketTime: Math.min(nowSec, cs[cs.length - 1].t + (INTERVAL_SEC[interval] ?? 3600)), exchangeTimezoneName: "UTC" },
    timestamp: cs.map((c) => c.t),
    indicators: { quote: [{ open: cs.map((c) => rd(c.o)), high: cs.map((c) => rd(c.h)), low: cs.map((c) => rd(c.l)), close: cs.map((c) => rd(c.c)), volume: cs.map((c) => c.v) }] },
  }] } });
}

function calendar(nowMs: number): HttpResponse {
  const day = 86400_000, monday = nowMs - ((new Date(nowMs).getUTCDay() + 6) % 7) * day;
  const at = (dOff: number, h: number, m = 30) => { const d = new Date(Math.floor(monday / day) * day + dOff * day); d.setUTCHours(h, m, 0, 0); return d.toISOString(); };
  const rows: Array<[number, number, string, string, string, string, string]> = [
    [0, 8, "ISM Manufacturing PMI", "USD", "Medium", "48.6", "47.2"], [0, 13, "ECB President Speaks", "EUR", "Medium", "", ""],
    [1, 7, "German Factory Orders m/m", "EUR", "Low", "0.4%", "-1.5%"], [1, 12, "JOLTS Job Openings", "USD", "Medium", "7.45M", "7.37M"],
    [1, 23, "RBA Rate Statement", "AUD", "High", "", ""], [2, 8, "ADP Non-Farm Employment Change", "USD", "High", "112K", "233K"],
    [2, 10, "ISM Services PMI", "USD", "High", "55.5", "56.0"], [2, 14, "Crude Oil Inventories", "USD", "Low", "", "-1.8M"],
    [3, 7, "UK Services PMI", "GBP", "Medium", "50.8", "50.8"], [3, 12, "Unemployment Claims", "USD", "Medium", "224K", "221K"],
    [3, 14, "FOMC Member Speaks", "USD", "Medium", "", ""], [4, 8, "Non-Farm Employment Change", "USD", "High", "148K", "227K"],
    [4, 8, "Unemployment Rate", "USD", "High", "4.2%", "4.2%"], [4, 8, "Canada Employment Change", "CAD", "High", "25.0K", "50.5K"],
    [4, 10, "Prelim UoM Consumer Sentiment", "USD", "Medium", "73.2", "71.8"], [5, 0, "Bank Holiday", "JPY", "Holiday", "", ""],
  ];
  return json(rows.map(([d, h, title, country, impact, forecast, previous]) => ({ title, country, date: at(d, h), impact, forecast, previous })));
}

function rss(nowMs: number, q: string): HttpResponse {
  const items = [
    ["Gold holds steady as traders weigh the next rate signals", "Reuters"], ["Dollar index slips ahead of key US jobs data", "Bloomberg"],
    ["Bitcoin consolidates near highs as ETF flows stay positive", "CoinDesk"], ["Euro firms after ECB commentary on the policy path", "FXStreet"],
    ["Yen volatile as Bank of Japan signals patience", "Reuters"], ["Oil edges higher on supply worries, supporting commodity currencies", "MarketWatch"],
    ["Fed speakers split on the pace of further easing", "CNBC"], ["Silver outperforms as industrial demand outlook improves", "Kitco"],
  ];
  const body = items.map(([title, src], i) => `<item><title>[Demo] ${title} - ${src}</title><link>https://example.com/demo/${i}</link><pubDate>${new Date(nowMs - (i * 37 + 12) * 60_000).toUTCString()}</pubDate><description>Synthetic demo headline for ${q}. Not real news.</description><source url="https://example.com">${src}</source></item>`).join("");
  return text(`<?xml version="1.0"?><rss version="2.0"><channel><title>demo</title>${body}</channel></rss>`);
}

export const demoTransport: Transport = async (req: HttpRequest) => {
  let url: URL;
  try { url = new URL(req.url); } catch { return json({ error: "bad url" }, 400); }
  const now = Date.now();
  if (url.hostname.endsWith("finance.yahoo.com") && url.pathname.includes("/v8/finance/chart/")) return yahoo(url, now);
  if (url.hostname.includes("faireconomy.media")) return calendar(now);
  if (url.hostname === "news.google.com" || url.hostname === "feeds.finance.yahoo.com") return rss(now, url.searchParams.get("q") || url.searchParams.get("s") || "markets");
  return json({ error: "demo mode: host not available" }, 503);
};
