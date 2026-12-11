import type { Candle } from "../types.ts";

/** One user-editable input of a setup (shown in the app, saved per setup). */
export type InputDef =
  | { key: string; label: string; kind: "int" | "float"; def: number; min?: number; max?: number; step?: number; group: string; hint?: string }
  | { key: string; label: string; kind: "bool"; def: boolean; group: string; hint?: string }
  | { key: string; label: string; kind: "select"; def: string; options: string[]; group: string; hint?: string };

export type Params = Record<string, number | boolean | string>;

export interface QualityCheck {
  label: string;
  pass: boolean;
  detail: string;
  weight: number;
  /** a failed HARD check blocks the signal whatever the score is (the toggle says "need", so it means need) */
  hard?: boolean;
}
export interface Quality {
  /** 0..100: share of the enabled checks (weighted) that passed. A checklist grade, not a win probability. */
  score: number;
  checks: QualityCheck[];
  approved: boolean;
  /** labels of the hard checks that failed (empty when none) */
  blockedBy?: string[];
}

export interface SetupSignal {
  side: "BUY" | "SELL";
  /** index (in the candle array) of the CLOSED candle that completed the signal */
  index: number;
  time: number;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  tp3: number;
  /** plain-language reasons, each derived from real candles */
  reasons: string[];
  /** 0..100, only for setups that compute one (otherwise undefined) */
  confidence?: number;
  /** the AI entry check; undefined when it is switched off */
  quality?: Quality;
}

export interface SetupResult {
  /** every signal found in the candles given, oldest first (causal: a later candle never changes an earlier signal) */
  signals: SetupSignal[];
  /** facts about the market right now, from the last closed candle */
  state: { label: string; value: string; tone?: "bull" | "bear" | "neutral" }[];
  /** why nothing was produced (too few candles etc.) */
  note?: string;
}

export interface SetupDef {
  id: string;
  name: string;
  emoji: string;
  /** one line for the card */
  short: string;
  /** what the original script does and what this app does with it, honestly */
  about: string;
  inputs: InputDef[];
  run(candles: Candle[], p: Params): SetupResult;
}
