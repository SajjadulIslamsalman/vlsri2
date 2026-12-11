/**
 * Top-down (multi-timeframe) confirmation. Pure.
 *
 * A setup on a short chart is much more reliable when the longer charts point the same way, and much less reliable when the
 * trend on the longer chart is against it. The scanner used to analyse ONE timeframe whatever was ticked (the "multi
 * timeframe" selection did nothing); this module turns the reports of several timeframes into one verdict for the entry's
 * direction:
 *
 *   ALIGNED   the nearest longer frame (and the majority above) agrees
 *   NEUTRAL   the longer frames are sideways: no trend support, not against it either
 *   MIXED     the longer frames disagree among themselves (the nearest does not oppose)
 *   CONFLICT  the nearest longer frame is against the trade: it is blocked
 *   NO_DATA   the longer frames could not be loaded (never blocks on missing data)
 *   NO_HTF    nothing above this frame (Weekly)
 */
import type { Bias, Direction, TechnicalReport } from "../engine/index.ts";
import { TF_SEC, htfOf, type TimeframeLabel } from "../timeframes.ts";

export interface MtfRow {
  tf: TimeframeLabel;
  state: "OK" | "LOADING" | "ERROR";
  bias: Bias | null;
  /** directional confluence of that frame (positive = bullish) */
  net: number | null;
  trend: "UPTREND" | "DOWNTREND" | "RANGE" | null;
  /** direction of that frame's own trade plan, if it has one */
  plan: Direction | null;
}

export type MtfVerdict = "ALIGNED" | "NEUTRAL" | "MIXED" | "CONFLICT" | "NO_DATA" | "NO_HTF";

export interface MtfSummary {
  verdict: MtfVerdict;
  /** the nearest longer frame that has data */
  htf: { tf: TimeframeLabel; bias: Bias; net: number } | null;
  agree: number;
  oppose: number;
  neutral: number;
  /** a trade in the asked direction should not be taken (the nearest longer frame is against it) */
  blocks: boolean;
  message: string;
}

/** One table row from a frame's report. No report yet = loading (or `loadState` when the request failed). */
export function mtfRow(tf: TimeframeLabel, report: TechnicalReport | null | undefined, loadState: "LOADING" | "ERROR" = "LOADING"): MtfRow {
  const empty = { bias: null, net: null, trend: null, plan: null };
  if (!report) return { tf, state: loadState, ...empty };
  if (report.status !== "OK") return { tf, state: "ERROR", ...empty };
  return { tf, state: "OK", bias: report.bias, net: report.confluence.net, trend: report.structure.trend, plan: report.plan ? report.plan.direction : null };
}

const wantedBias = (d: Direction): Bias => (d === "BULL" ? "BULLISH" : "BEARISH");
const opposite = (b: Bias): Bias => (b === "BULLISH" ? "BEARISH" : b === "BEARISH" ? "BULLISH" : "NEUTRAL");
const word = (d: Direction) => (d === "BULL" ? "BUY" : "SELL");

/**
 * @param entryTf  the frame the entry is planned on
 * @param dir      the direction of the plan (or of the entry frame's bias when there is no plan); null = nothing to confirm
 * @param rows     reports of other frames; only frames LONGER than entryTf count
 */
export function summarizeMtf(entryTf: TimeframeLabel, dir: Direction | null, rows: MtfRow[]): MtfSummary {
  const none = (verdict: MtfVerdict, message: string): MtfSummary => ({ verdict, htf: null, agree: 0, oppose: 0, neutral: 0, blocks: false, message });
  if (htfOf(entryTf) === null) return none("NO_HTF", `No longer timeframe above ${entryTf}.`);
  if (dir === null) return none("NO_DATA", "There is no trade direction to confirm yet.");

  const higher = rows.filter((r) => TF_SEC[r.tf] > TF_SEC[entryTf]).sort((a, b) => TF_SEC[a.tf] - TF_SEC[b.tf]);
  const ready = higher.filter((r) => r.state === "OK" && r.bias !== null && r.net !== null);
  if (ready.length === 0) return none("NO_DATA", "The longer timeframes are not loaded yet, so the trend could not be checked.");

  const want = wantedBias(dir);
  const against = opposite(want);
  const agree = ready.filter((r) => r.bias === want).length;
  const oppose = ready.filter((r) => r.bias === against).length;
  const neutral = ready.length - agree - oppose;
  const nearest = ready[0];
  const htf = { tf: nearest.tf, bias: nearest.bias as Bias, net: nearest.net as number };
  const base = { htf, agree, oppose, neutral };

  if (nearest.bias === against) {
    return { ...base, verdict: "CONFLICT", blocks: true, message: `${nearest.tf} is ${nearest.bias} (net ${nearest.net}): a ${word(dir)} on ${entryTf} is against the higher-timeframe trend.` };
  }
  if (nearest.bias === want) {
    if (oppose > agree) {
      return { ...base, verdict: "MIXED", blocks: false, message: `${nearest.tf} agrees, but ${oppose} longer frame(s) are against the ${word(dir)}.` };
    }
    return { ...base, verdict: "ALIGNED", blocks: false, message: `${nearest.tf} is ${nearest.bias} (net ${nearest.net}): the ${word(dir)} on ${entryTf} is with the higher-timeframe trend.` };
  }
  // the nearest longer frame is sideways
  if (oppose > agree) return { ...base, verdict: "MIXED", blocks: false, message: `${nearest.tf} is sideways and the longer frames lean against the ${word(dir)}.` };
  if (agree > 0) return { ...base, verdict: "ALIGNED", blocks: false, message: `${nearest.tf} is sideways, but the longer frames support the ${word(dir)}.` };
  return { ...base, verdict: "NEUTRAL", blocks: false, message: `${nearest.tf} is sideways: the ${word(dir)} on ${entryTf} has no higher-timeframe trend behind it.` };
}

/** Short tone for the UI. */
export function mtfTone(v: MtfVerdict): "good" | "info" | "warn" | "bad" {
  return v === "ALIGNED" ? "good" : v === "CONFLICT" ? "bad" : v === "MIXED" || v === "NEUTRAL" ? "warn" : "info";
}

/** The frames to load for the confirmation table: what the user picked above the entry frame, plus the one frame a trader checks next. */
export function framesToConfirm(entryTf: TimeframeLabel, picked: readonly TimeframeLabel[]): TimeframeLabel[] {
  const out = new Set<TimeframeLabel>();
  for (const tf of picked) if (TF_SEC[tf] > TF_SEC[entryTf]) out.add(tf);
  const next = htfOf(entryTf);
  if (next) out.add(next);
  return [...out].sort((a, b) => TF_SEC[a] - TF_SEC[b]);
}
