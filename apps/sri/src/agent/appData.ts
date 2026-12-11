/**
 * Small pure readers for the app's own saved data, so the agent never trusts what is in storage blindly.
 */
import type { AssetSymbol } from "../types.ts";
import { isAssetSymbol } from "../server/assets.ts";
import type { JournalLike } from "./tools.ts";

/** The asset selected in the app (localStorage "ultima_selected_asset"), or XAUUSD when it is missing or damaged. */
export function selectedAssetFrom(raw: string | null | undefined): AssetSymbol {
  return raw && isAssetSymbol(raw) ? raw : "XAUUSD";
}

const MAX_RECORDS = 500;

/** The signal journal (localStorage "ultima_signals_list"): only well-formed, non-archived records are used. */
export function parseJournal(raw: string | null | undefined): JournalLike[] {
  if (!raw) return [];
  let arr: unknown;
  try { arr = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  const pos = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) && x > 0 ? x : NaN);
  const out: JournalLike[] = [];
  for (const r of arr) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    if (o.isArchived === true) continue;
    const entry = pos(o.entryPrice), sl = pos(o.stopLoss), tp = pos(o.takeProfit);
    if (Number.isNaN(entry) || Number.isNaN(sl) || Number.isNaN(tp)) continue;
    if (o.outcome !== "WIN" && o.outcome !== "LOSS" && o.outcome !== "PENDING") continue;
    out.push({ asset: String(o.asset ?? "").slice(0, 12), timeframe: String(o.timeframe ?? "").slice(0, 8), entryPrice: entry, stopLoss: sl, takeProfit: tp, outcome: o.outcome });
    if (out.length >= MAX_RECORDS) break;
  }
  return out;
}
