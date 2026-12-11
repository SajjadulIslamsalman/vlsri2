/**
 * Real-data comparison of signal geometries: the OLD defaults (half-ATR stop, fixed 1R/2R/3R targets, plans on weak bias)
 * against the CURRENT defaults (stop >= 1 ATR, targets in front of structure from 1.5R, stronger bias, no counter-trend).
 * The same walk-forward backtester as scripts/backtest.ts (the engine sees only the past; trades are resolved pessimistically,
 * stop first when one candle touches both), with each asset's typical spread charged against every trade.
 *
 *   node --experimental-strip-types tools/backtest-compare.ts --assets XAUUSD,BTCUSD --tfs 15m,1h --out report.md
 *
 * Needs the internet (Yahoo candles through the app's own market-data code); the GitHub workflow "Engine backtest" runs it.
 * The history is what the data layer serves (about 600 closed candles per series): a few hundred trades are NOT proof of an
 * edge. Read the expectancy together with its standard error; the table prints both.
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { createLocalApp } from "../src/data/localApp.ts";
import { webTransport } from "../src/server/net.ts";
import { SERVER_ASSETS } from "../src/server/assets.ts";
import { runBacktest, type BacktestStats, type EngineOptions } from "../src/engine/index.ts";
import { TF_SEC, isTimeframe } from "../src/timeframes.ts";
import type { Candle } from "../src/engine/index.ts";
import type { AssetSymbol } from "../src/types.ts";

export interface Config {
  name: string;
  engine: Partial<EngineOptions>;
}

/** The geometry before the realistic-signals change. */
export const OLD: Config = {
  name: "OLD (0.5 ATR stop, 1R/2R/3R)",
  engine: { rr: [1, 2, 3], slBufferAtr: 0.25, minRiskAtr: 0.5, minTp1R: 0, blockedRoomR: 0, minNetScoreForPlan: 3, blockCounterTrend: false, maxEntryDistAtr: 2.5 },
};
export const CURRENT: Config = { name: "CURRENT defaults", engine: {} };
export const WIDER: Config = { name: "CURRENT + 1.5 ATR stop", engine: { minRiskAtr: 1.5 } };

export interface Series {
  asset: AssetSymbol;
  tf: string;
  candles: Candle[];
}

export interface Row {
  config: string;
  signals: number;
  closed: number;
  winRate: number | null;
  expectancyR: number | null;
  stdErr: number | null;
  profitFactor: number | null;
  maxDrawdownR: number;
}

/** Runs every config over every series (one trade at a time per series) and pools the trades per config. */
export function compare(series: Series[], configs: Config[], target: 1 | 2 | 3 = 1): Row[] {
  return configs.map((cfg) => {
    let signals = 0, closed = 0, wins = 0, losses = 0, timeouts = 0, totalR = 0, grossWin = 0, grossLoss = 0, maxDd = 0;
    const rs: number[] = [];
    for (const s of series) {
      const spread = SERVER_ASSETS[s.asset]?.assumedSpread ?? 0;
      const r = runBacktest(s.candles, { target, spread, engine: cfg.engine, intervalSec: TF_SEC[s.tf as keyof typeof TF_SEC] });
      const st: BacktestStats = r.stats;
      signals += st.signals;
      wins += st.wins; losses += st.losses; timeouts += st.timeouts;
      maxDd = Math.max(maxDd, st.maxDrawdownR);
      for (const t of r.trades) {
        if (typeof t.r !== "number") continue;
        rs.push(t.r);
        totalR += t.r;
        if (t.r > 0) grossWin += t.r; else grossLoss += -t.r;
      }
    }
    closed = rs.length;
    const mean = closed ? totalR / closed : null;
    const variance = closed > 1 ? rs.reduce((a, x) => a + (x - (mean as number)) ** 2, 0) / (closed - 1) : null;
    return {
      config: cfg.name,
      signals,
      closed,
      winRate: wins + losses + timeouts > 0 ? wins / (wins + losses + timeouts) : null,
      expectancyR: mean,
      stdErr: variance !== null ? Math.sqrt(variance / closed) : null,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
      maxDrawdownR: maxDd,
    };
  });
}

const f2 = (x: number | null) => (x === null ? "-" : x.toFixed(2));
const pct = (x: number | null) => (x === null ? "-" : `${(100 * x).toFixed(0)}%`);

export function toMarkdown(rows: Row[], meta: { assets: string[]; tfs: string[]; target: number; series: number; candles: number }): string {
  const head = "| Geometry | Signals | Closed | Win rate | Expectancy (R) | ± std err | Profit factor | Max drawdown (R) |\n|---|---:|---:|---:|---:|---:|---:|---:|";
  const body = rows.map((r) => `| ${r.config} | ${r.signals} | ${r.closed} | ${pct(r.winRate)} | ${f2(r.expectancyR)} | ${f2(r.stdErr)} | ${f2(r.profitFactor)} | ${f2(r.maxDrawdownR)} |`).join("\n");
  return [
    `## Engine backtest: old vs current signal geometry`,
    ``,
    `Assets: ${meta.assets.join(", ")} | timeframes: ${meta.tfs.join(", ")} | a win = take-profit ${meta.target} | ${meta.series} series, ${meta.candles} candles in total`,
    `Each asset's typical spread is charged on every trade. One trade at a time, stop first when a candle touches both.`,
    ``,
    head,
    body,
    ``,
    `How to read it: expectancy is the average result per trade in R (1R = the stop distance). It only means something when it is clearly`,
    `larger than its standard error, and a few hundred trades from a few weeks of candles do not prove an edge. Use the table to see`,
    `whether the new geometry survives costs better than the old one (it should show fewer signals, a bigger first target and a smaller`,
    `cost per trade), then keep testing on more history before trusting any setting with money.`,
  ].join("\n");
}

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main(): Promise<number> {
  const assets = arg("assets", "XAUUSD,EURUSD,BTCUSD").split(",").map((x) => x.trim().toUpperCase()).filter((a) => a in SERVER_ASSETS) as AssetSymbol[];
  const tfs = arg("tfs", "15m,1h").split(",").map((x) => x.trim()).filter(isTimeframe);
  const target = ([1, 2, 3].includes(Number(arg("target", "1"))) ? Number(arg("target", "1")) : 1) as 1 | 2 | 3;
  const app = createLocalApp({ transport: webTransport, log: (m) => console.log(m) });
  const series: Series[] = [];
  for (const asset of assets) {
    for (const tf of tfs) {
      const r = await app.handle(`/api/ohlc?asset=${asset}&tf=${tf}&limit=600`);
      const body = r.body as { candles?: Candle[] } | null;
      if (r.status === 200 && Array.isArray(body?.candles) && body!.candles!.length >= 120) {
        series.push({ asset, tf, candles: body!.candles! });
        console.log(`  ${asset} ${tf}: ${body!.candles!.length} candles`);
      } else console.log(`  ${asset} ${tf}: SKIPPED (HTTP ${r.status})`);
    }
  }
  if (series.length === 0) { console.error("no candle data could be loaded"); return 1; }
  const rows = compare(series, [OLD, CURRENT, WIDER], target);
  const md = toMarkdown(rows, { assets, tfs, target, series: series.length, candles: series.reduce((n, s) => n + s.candles.length, 0) });
  console.log(md);
  const out = arg("out", "");
  if (out) fs.writeFileSync(out, md + "\n");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });
}
