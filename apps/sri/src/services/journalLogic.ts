/** Journal maths and real-candle resolution (pure). No dollar amounts are invented: results are in R. */
import { resolveTrade, type Candle } from "../engine/index.ts";
import type { JournalRecord } from "../types.ts";

/** R multiple of a resolved record: a WIN is worth (TP - entry) / risk, a LOSS is -1. Unresolved -> 0. */
export function rMultiple(r: Pick<JournalRecord, "entryPrice" | "stopLoss" | "takeProfit" | "outcome">): number {
  const risk = Math.abs(r.entryPrice - r.stopLoss);
  if (r.outcome === "LOSS") return -1;
  if (r.outcome !== "WIN" || !(risk > 0)) return 0;
  return Math.abs(r.takeProfit - r.entryPrice) / risk;
}

export function totalR(rs: JournalRecord[]): number {
  return rs.reduce((a, r) => a + rMultiple(r), 0);
}

export type JournalVerdict =
  | { kind: "WIN" | "LOSS"; ambiguous: boolean; reason: string }
  | { kind: "NOT_FILLED"; reason: string }
  /** the limit entry was touched; stop and target are not reached yet */
  | { kind: "OPEN" }
  | { kind: "WAIT" };

/**
 * Decide a PENDING journal entry from candles that CLOSED after it was written (the candle that was forming at that
 * moment is skipped). The entry is treated as a limit order that must be touched, and the engine's pessimistic rules
 * apply (stop first when one candle touches both levels).
 */
export function resolveJournalRecord(rec: JournalRecord, candles: ReadonlyArray<Candle>, intervalSec: number, nowSec: number): JournalVerdict {
  const t0 = Math.floor(new Date(rec.timestamp).getTime() / 1000);
  const closed = candles.filter((c) => c.time + intervalSec <= nowSec);
  const start = closed.findIndex((c) => c.time >= t0);
  if (start < 0) return { kind: "WAIT" };
  const bull = rec.takeProfit > rec.entryPrice;
  const res = resolveTrade({ direction: bull ? "BULL" : "BEAR", orderType: "LIMIT", entry: rec.entryPrice, stopLoss: rec.stopLoss, takeProfits: [rec.takeProfit] }, closed, { target: 1, start });
  if (res.status === "WIN" || res.status === "LOSS") return { kind: res.status, ambiguous: res.ambiguous, reason: res.reason };
  if (res.status === "NOT_FILLED") return { kind: "NOT_FILLED", reason: res.reason };
  if (res.status === "OPEN") return { kind: "OPEN" };
  return { kind: "WAIT" };
}
