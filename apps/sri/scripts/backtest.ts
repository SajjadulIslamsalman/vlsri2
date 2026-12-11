/**
 * Walk-forward backtest of the deterministic technical-analysis engine on your own candle data.
 *
 *   node scripts/backtest.ts data/XAUUSD_H1.csv --tf 1h
 *   node scripts/backtest.ts data/XAUUSD_H1.csv --tf 1h --target 2 --spread 0.30 --json out.json --trades trades.csv
 *
 * (Node >= 22.18 runs .ts files directly; on older Node use:  npx tsx scripts/backtest.ts ...)
 *
 * Accepted CSV: generic `time,open,high,low,close[,volume]`, Yahoo exports, MetaTrader 5 exports
 * (`<DATE> <TIME> <OPEN> ...`, tab separated), semicolon / decimal-comma files, header-less numeric files.
 *
 * At every candle the engine sees ONLY the past (a rolling window), and every plan it produces is then
 * resolved against the FOLLOWING candles with deliberately pessimistic rules (stop first when a candle
 * touches both stop and target, no credit for gaps, no credit for targets touched on a limit's fill
 * candle). One trade at a time. The numbers describe the rule set only - not an LLM, not slippage/swap
 * (unless --spread is given), and a few hundred trades are not enough to trust an edge: always compare
 * the expectancy with its standard error.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { intervalSeconds, parseCsvCandles, runBacktest } from "../src/engine/index.ts";
import type { BacktestResult, BacktestTrade } from "../src/engine/index.ts";

const HELP = `Usage: node scripts/backtest.ts <candles.csv> [options]

  --tf <1m|5m|15m|30m|1h|4h|Daily>  candle length (default: inferred from the data)
  --target <1|2|3|all>              which take-profit decides a win (default: all)
  --warmup <n>                      candles before the first analysis (default: 80)
  --stride <n>                      analyse every n-th candle while flat (default: 1)
  --wait <n>                        cancel an unfilled limit after n candles (default: 48)
  --hold <n>                        close a trade at market after n candles (default: never)
  --spread <price>                  round-trip cost in PRICE units, charged as spread/risk R (default: 0)
  --decimals <n>                    price decimals for the plan (default: chosen from the price level)
  --rr <a,b,c>                      take-profit R multiples, ascending (default: 1,2,3)
  --json <file>                     write full results (stats + trades) as JSON
  --trades <file>                   write the trades of the (first) selected target as CSV
  -h, --help                        show this help`;

function fail(msg: string): never {
  console.error(`error: ${msg}\n\n${HELP}`);
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
  console.log(HELP);
  process.exit(args.length === 0 ? 1 : 0);
}

let file = "";
const opt: Record<string, string> = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a.startsWith("--")) {
    const v = args[i + 1];
    if (v === undefined || v.startsWith("--")) fail(`option ${a} needs a value`);
    opt[a.slice(2)] = v;
    i++;
  } else if (file === "") {
    file = a;
  } else {
    fail(`unexpected argument "${a}"`);
  }
}
const known = new Set(["tf", "target", "warmup", "stride", "wait", "hold", "spread", "decimals", "rr", "json", "trades"]);
for (const k of Object.keys(opt)) if (!known.has(k)) fail(`unknown option --${k}`);
if (file === "") fail("no CSV file given");

const num = (name: string, def: number | undefined, min: number): number | undefined => {
  if (opt[name] === undefined) return def;
  const v = Number(opt[name]);
  if (!Number.isFinite(v) || v < min) fail(`--${name} must be a number >= ${min}`);
  return v;
};

let text: string;
try {
  text = readFileSync(file, "utf8");
} catch (e) {
  fail(`cannot read ${file}: ${(e as Error).message}`);
}
const parsed = parseCsvCandles(text);
if (parsed.candles.length === 0) fail(`no usable candles in ${file} (${parsed.format})`);

let intervalSec: number | undefined;
if (opt.tf !== undefined) {
  const s = intervalSeconds(opt.tf);
  if (s === null) fail(`--tf must be one of 1m, 5m, 15m, 30m, 1h, 4h, Daily`);
  intervalSec = s;
}
let rr: [number, number, number] | undefined;
if (opt.rr !== undefined) {
  const parts = opt.rr.split(",").map(Number);
  if (parts.length !== 3 || parts.some((x) => !Number.isFinite(x) || x <= 0) || !(parts[0] < parts[1] && parts[1] < parts[2])) {
    fail("--rr needs three ascending positive numbers, e.g. 1,2,3");
  }
  rr = [parts[0], parts[1], parts[2]];
}
const targets: Array<1 | 2 | 3> = opt.target === undefined || opt.target === "all" ? [1, 2, 3] : [Number(opt.target) as 1 | 2 | 3];
if (!targets.every((t) => t === 1 || t === 2 || t === 3)) fail("--target must be 1, 2, 3 or all");

const engine: Record<string, unknown> = {};
const decimals = num("decimals", undefined, 0);
if (decimals !== undefined) engine.decimals = decimals;
if (rr) engine.rr = rr;

const candles = parsed.candles;
const iso = (t: number) => new Date(t * 1000).toISOString().replace(".000Z", "Z");
console.log(`File      ${basename(file)}  (${parsed.format})`);
console.log(`Candles   ${candles.length}  ${iso(candles[0].time)} -> ${iso(candles[candles.length - 1].time)}${parsed.skipped ? `   [${parsed.skipped} unreadable rows skipped]` : ""}`);
console.log(`Engine    swing 3/3, ATR 14, EMA 21/50, RSI 14, R multiples ${(rr ?? [1, 2, 3]).join("/")}, one trade at a time\n`);

const results: BacktestResult[] = [];
for (const target of targets) {
  const t0 = Date.now();
  const res = runBacktest(candles, {
    target,
    warmup: num("warmup", undefined, 1),
    stride: num("stride", undefined, 1),
    maxWaitBars: num("wait", undefined, 0),
    maxHoldBars: num("hold", undefined, 1),
    spread: num("spread", undefined, 0),
    intervalSec,
    engine,
  });
  results.push(res);
  const s = res.stats;
  const f = (x: number | null, d = 2) => (x === null ? "n/a" : x.toFixed(d));
  const pct = (x: number | null) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);
  const closed = s.wins + s.losses + s.timeouts;
  console.log(`── target TP${target} ${"─".repeat(60)}`);
  console.log(`signals ${s.signals} | filled ${s.filled} | cancelled ${s.notFilled} | still open ${s.stillOpen} | closed ${closed} (win ${s.wins} / loss ${s.losses} / timeout ${s.timeouts})`);
  console.log(`win rate ${pct(s.winRate)}   expectancy ${f(s.expectancyR, 3)} R  ± ${f(s.expectancyStdErr, 3)} (1 s.e.)   profit factor ${f(s.profitFactor)}   total ${f(s.totalR)} R   max drawdown ${f(s.maxDrawdownR)} R`);
  console.log(`long  : ${s.byDirection.BULL.closed} trades, win ${pct(s.byDirection.BULL.winRate)}, expectancy ${f(s.byDirection.BULL.expectancyR, 3)} R`);
  console.log(`short : ${s.byDirection.BEAR.closed} trades, win ${pct(s.byDirection.BEAR.winRate)}, expectancy ${f(s.byDirection.BEAR.expectancyR, 3)} R`);
  console.log(`candles where stop and target were both touched (stop assumed first): ${s.ambiguous}   [${Date.now() - t0} ms]`);
  if (s.expectancyR !== null && s.expectancyStdErr !== null) {
    const z = s.expectancyR / s.expectancyStdErr;
    console.log(`expectancy is ${z >= 0 ? "+" : ""}${z.toFixed(1)} standard errors from zero${Math.abs(z) < 2 ? "  -> statistically indistinguishable from no edge" : ""}`);
  }
  console.log("");
}
console.log("Reminder: results describe past data and this rule set only. Costs, slippage, swaps and regime changes are not included unless --spread is used.");

if (opt.json !== undefined) {
  writeFileSync(opt.json, JSON.stringify({ file: basename(file), candles: candles.length, results }, null, 2));
  console.log(`\nwrote ${opt.json}`);
}
if (opt.trades !== undefined) {
  const cols: Array<keyof BacktestTrade> = [
    "signalIndex", "signalTime", "direction", "orderType", "entry", "stopLoss", "confluence", "status",
    "filledIndex", "exitIndex", "rawR", "r", "ambiguous", "mfeR", "maeR", "barsInTrade",
  ];
  const rows = results[0].trades.map((t) => cols.map((c) => (t[c] === null ? "" : String(t[c]))).join(","));
  writeFileSync(opt.trades, [cols.join(","), ...rows].join("\n") + "\n");
  console.log(`wrote ${opt.trades} (TP${targets[0]})`);
}
