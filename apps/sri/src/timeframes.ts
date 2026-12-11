/**
 * The one list of chart timeframes the app knows. Pure, no imports.
 *
 *  - MAIN: the frames with their own chip in the scanner.
 *  - EXTRA: the frames offered under "+ TIME" (built by merging finer candles on UTC-aligned boundaries, or fetched natively).
 *
 * The data layer (src/engine/candles.ts TF_SECONDS, src/server/marketData.ts) must support every frame listed here;
 * tests/services/timeframes.test.ts checks that they agree.
 */
export const MAIN_TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "Daily"] as const;
export const EXTRA_TIMEFRAMES = ["10m", "2h", "3h", "6h", "12h", "Weekly"] as const;

export type TimeframeLabel = (typeof MAIN_TIMEFRAMES)[number] | (typeof EXTRA_TIMEFRAMES)[number];

/** seconds per candle */
export const TF_SEC: Record<TimeframeLabel, number> = {
  "1m": 60,
  "5m": 300,
  "10m": 600,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "2h": 7200,
  "3h": 10800,
  "4h": 14400,
  "6h": 21600,
  "12h": 43200,
  Daily: 86400,
  Weekly: 604800,
};

/** every timeframe, shortest first */
export const ALL_TIMEFRAMES: TimeframeLabel[] = (Object.keys(TF_SEC) as TimeframeLabel[]).sort((a, b) => TF_SEC[a] - TF_SEC[b]);

/** the TradingView widget's interval code */
export const TV_INTERVAL: Record<TimeframeLabel, string> = {
  "1m": "1",
  "5m": "5",
  "10m": "10",
  "15m": "15",
  "30m": "30",
  "1h": "60",
  "2h": "120",
  "3h": "180",
  "4h": "240",
  "6h": "360",
  "12h": "720",
  Daily: "D",
  Weekly: "W",
};

export function isTimeframe(x: unknown): x is TimeframeLabel {
  return typeof x === "string" && Object.prototype.hasOwnProperty.call(TF_SEC, x);
}

/** shortest first; unknown labels are dropped, duplicates removed */
export function sortTimeframes(list: readonly string[]): TimeframeLabel[] {
  return [...new Set(list.filter(isTimeframe))].sort((a, b) => TF_SEC[a] - TF_SEC[b]);
}

/**
 * The timeframe a trader checks for the TREND before taking an entry on `tf` (top-down analysis): roughly 4-15x longer.
 * null when there is nothing above (Weekly).
 */
const HIGHER: Record<TimeframeLabel, TimeframeLabel | null> = {
  "1m": "15m",
  "5m": "1h",
  "10m": "1h",
  "15m": "1h",
  "30m": "4h",
  "1h": "4h",
  "2h": "Daily",
  "3h": "Daily",
  "4h": "Daily",
  "6h": "Daily",
  "12h": "Weekly",
  Daily: "Weekly",
  Weekly: null,
};
export function htfOf(tf: TimeframeLabel): TimeframeLabel | null {
  return HIGHER[tf] ?? null;
}
