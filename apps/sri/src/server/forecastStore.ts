/**
 * Kronos forecasts, as received from the forecast job (tools/kronos, run on GitHub Actions).
 *
 * The model itself cannot run here (it is a Python/PyTorch model), so a scheduled job computes a handful of sampled
 * future candle paths per (asset, timeframe) from the same closed candles this server serves, and posts them here.
 * This store only validates, keeps and serves them. It never makes anything up: no entry means "no forecast".
 */
import { ASSET_LIST } from "./assets.ts";

export const FORECAST_TFS = ["1m", "5m", "15m", "30m", "1h", "4h", "Daily"] as const;
const MAX_PATHS = 32;
const MAX_STEPS = 96;
const MAX_ENTRIES = ASSET_LIST.length * FORECAST_TFS.length;

/** one forecast candle: [open, high, low, close] */
export type FcCandle = [number, number, number, number];

export interface ForecastEntry {
  asset: string;
  tf: string;
  intervalSec: number;
  /** open time (unix seconds) of the last CLOSED candle the forecast was made from */
  asOfSec: number;
  predLen: number;
  model: string;
  computedAtMs: number;
  paths: FcCandle[][];
}

export interface IngestResult {
  accepted: number;
  rejected: Array<{ key: string; reason: string }>;
}

const finitePos = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

function checkPath(path: unknown, predLen: number): FcCandle[] | string {
  if (!Array.isArray(path) || path.length !== predLen) return `a path must have exactly ${predLen} candles`;
  const out: FcCandle[] = [];
  for (const c of path) {
    if (!Array.isArray(c) || c.length !== 4 || !c.every(finitePos)) return "a forecast candle must be 4 positive numbers [o,h,l,c]";
    const [o, h, l, cl] = c as number[];
    if (h < Math.max(o, cl) * (1 - 1e-9) || l > Math.min(o, cl) * (1 + 1e-9) || h < l) return "a forecast candle is not a valid OHLC";
    out.push([o, h, l, cl]);
  }
  return out;
}

export function createForecastStore(deps: { now: () => number }) {
  const entries = new Map<string, ForecastEntry>();
  const keyOf = (asset: string, tf: string) => `${asset}|${tf}`;

  /**
   * `opts.computedAtMs`: when the whole batch was computed. The server's ingest route leaves it out (the batch is fresh, so
   * "now" is right); the phone passes the time written inside the published forecasts file, so a file that is hours old is
   * shown as old and not as fresh just because it was downloaded a moment ago.
   */
  function ingest(payload: unknown, opts: { computedAtMs?: number } = {}): IngestResult {
    const res: IngestResult = { accepted: 0, rejected: [] };
    const computedAtMs = typeof opts.computedAtMs === "number" && Number.isFinite(opts.computedAtMs) && opts.computedAtMs > 0 && opts.computedAtMs <= deps.now() + 60_000
      ? opts.computedAtMs
      : deps.now();
    const list = (payload as { forecasts?: unknown })?.forecasts;
    if (!Array.isArray(list)) return { accepted: 0, rejected: [{ key: "-", reason: "body must be { forecasts: [...] }" }] };
    for (const f of list.slice(0, MAX_ENTRIES)) {
      const asset = String((f as any)?.asset ?? "");
      const tf = String((f as any)?.tf ?? "");
      const key = keyOf(asset, tf);
      const reject = (reason: string) => res.rejected.push({ key, reason });
      if (!(ASSET_LIST as string[]).includes(asset)) { reject("unknown asset"); continue; }
      if (!(FORECAST_TFS as readonly string[]).includes(tf)) { reject("unknown timeframe"); continue; }
      const intervalSec = Number((f as any).intervalSec);
      const asOfSec = Number((f as any).asOfSec);
      const predLen = Number((f as any).predLen);
      if (!Number.isInteger(intervalSec) || intervalSec < 60 || intervalSec > 7 * 86400) { reject("bad intervalSec"); continue; }
      if (!Number.isFinite(asOfSec) || asOfSec <= 0) { reject("bad asOfSec"); continue; }
      if (!Number.isInteger(predLen) || predLen < 1 || predLen > MAX_STEPS) { reject("bad predLen"); continue; }
      const rawPaths = (f as any).paths;
      if (!Array.isArray(rawPaths) || rawPaths.length < 1 || rawPaths.length > MAX_PATHS) { reject(`paths must be 1..${MAX_PATHS}`); continue; }
      const paths: FcCandle[][] = [];
      let bad = "";
      for (const p of rawPaths) {
        const r = checkPath(p, predLen);
        if (typeof r === "string") { bad = r; break; }
        paths.push(r);
      }
      if (bad) { reject(bad); continue; }
      const prev = entries.get(key);
      if (prev && prev.asOfSec > asOfSec) { reject("older than the forecast already stored"); continue; }
      entries.set(key, { asset, tf, intervalSec, asOfSec, predLen, model: String((f as any).model ?? "Kronos").slice(0, 40), computedAtMs, paths });
      res.accepted++;
    }
    return res;
  }

  /** the stored forecast, with its age; stale = older than three candles of its own timeframe */
  function get(asset: string, tf: string): (ForecastEntry & { ageSec: number; stale: boolean }) | null {
    const e = entries.get(keyOf(asset, tf));
    if (!e) return null;
    const ageSec = Math.max(0, Math.round((deps.now() - e.computedAtMs) / 1000));
    return { ...e, ageSec, stale: ageSec > Math.max(3 * e.intervalSec, 3 * 3600) };
  }

  return { ingest, get, size: () => entries.size };
}
export type ForecastStore = ReturnType<typeof createForecastStore>;
