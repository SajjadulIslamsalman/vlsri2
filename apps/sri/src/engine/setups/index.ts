import type { Candle } from "../types.ts";
import { resolveTrade } from "../resolve.ts";
import { dynamicSignals } from "./dynamicSignals.ts";
import { fxSniper } from "./fxSniper.ts";
import { snrLevels } from "./snrLevels.ts";
import { mxwll } from "./mxwll.ts";
import { whitebox } from "./whitebox.ts";
import { smcIntelligence } from "./smcIntelligence.ts";
import { withSmart, isApproved } from "./smart.ts";
import type { SetupDef, SetupResult, SetupSignal } from "./types.ts";
export { defaultsOf, normalizeParams } from "./common.ts";
export type { SetupDef, SetupResult, SetupSignal, InputDef, Params } from "./types.ts";

export const SETUPS: SetupDef[] = [whitebox, smcIntelligence, dynamicSignals, mxwll, snrLevels, fxSniper].map(withSmart);
export { isApproved };
export const setupById = (id: string): SetupDef | undefined => SETUPS.find((s) => s.id === id);

export type SignalOutcome = "TP1" | "TP2" | "TP3" | "SL" | "OPEN" | "AMBIGUOUS";
export interface SignalHistoryItem { signal: SetupSignal; outcome: SignalOutcome }

/**
 * What happened to each past signal on the candles we have, with the engine's pessimistic rules
 * (a candle touching both the stop and a target counts as the STOP). Honest scoreboard, not a forecast.
 */
export function signalHistory(candles: Candle[], res: SetupResult): SignalHistoryItem[] {
  return res.signals.filter(isApproved).map((s) => {
    const dir = s.side === "BUY" ? "BULL" : "BEAR";
    const plan = { direction: dir as "BULL" | "BEAR", orderType: "MARKET" as const, entry: s.entry, stopLoss: s.sl, takeProfits: [s.tp1, s.tp2, s.tp3] };
    const after = s.index + 1;
    const r3 = resolveTrade(plan, candles, { target: 3, start: after });
    const r2 = resolveTrade(plan, candles, { target: 2, start: after });
    const r1 = resolveTrade(plan, candles, { target: 1, start: after });
    let outcome: SignalOutcome = "OPEN";
    if (r1.status === "LOSS") outcome = "SL";
    else if (r3.status === "WIN") outcome = "TP3";
    else if (r2.status === "WIN") outcome = "TP2";
    else if (r1.status === "WIN") outcome = "TP1";
    return { signal: s, outcome };
  });
}

export function historyStats(h: SignalHistoryItem[]) {
  const done = h.filter((x) => x.outcome !== "OPEN");
  const wins = done.filter((x) => x.outcome !== "SL").length;
  return { total: h.length, open: h.length - done.length, wins, losses: done.length - wins, winRatePct: done.length ? Math.round((wins / done.length) * 100) : null };
}
