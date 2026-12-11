/**
 * Closed-app alerts for signals.
 *
 * The phone cannot watch candles while the app is closed, so the server does it: every minute it takes the PENDING
 * journal entries of signed-in users, resolves them against real closed candles with the engine's own rules
 * (resolveJournalRecord), saves the result, and sends a push notification (FCM) to that user's devices.
 * Everything external is injected, so this file is pure logic and unit-tested.
 */
import { resolveJournalRecord } from "../services/journalLogic.ts";
import type { Candle } from "../engine/index.ts";
import type { JournalRecord } from "../types.ts";

export interface PendingEntry {
  id: number;
  userId: string;
  asset: string;
  timeframe: string;
  entryPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  createdAt: Date | null;
}
export interface PushStore {
  pendingEntries(): Promise<PendingEntry[]>;
  setOutcome(id: number, outcome: "WIN" | "LOSS"): Promise<void>;
  tokensFor(uid: string): Promise<string[]>;
  removeTokens(tokens: string[]): Promise<void>;
}
export interface PushMessage { title: string; body: string; data?: Record<string, string> }
export interface PushSender { send(tokens: string[], msg: PushMessage): Promise<{ invalidTokens: string[] }> }
export interface OhlcLike { candles: Candle[]; intervalSec: number }

export interface PushDeps {
  store: PushStore;
  sender: PushSender | null;
  getOhlc: (asset: string, timeframe: string) => Promise<OhlcLike>;
  now: () => number;
  log: (m: string) => void;
}

export function entryMessage(e: PendingEntry, kind: "WIN" | "LOSS"): PushMessage {
  return kind === "WIN"
    ? { title: `🎯 Take profit hit: ${e.asset}`, body: `${e.timeframe} signal reached its target (${e.takeProfit}).`, data: { type: "TP", asset: e.asset } }
    : { title: `🛑 Stop loss hit: ${e.asset}`, body: `${e.timeframe} signal hit its stop (${e.stopLoss}).`, data: { type: "SL", asset: e.asset } };
}

export function createPushService(d: PushDeps) {
  let running = false;

  async function pass(): Promise<{ checked: number; resolved: number; pushed: number }> {
    const out = { checked: 0, resolved: 0, pushed: 0 };
    if (running) return out;
    running = true;
    try {
      const pending = await d.store.pendingEntries();
      const cache = new Map<string, Promise<OhlcLike | null>>();
      const candlesFor = (e: PendingEntry) => {
        const k = `${e.asset}|${e.timeframe}`;
        if (!cache.has(k)) cache.set(k, d.getOhlc(e.asset, e.timeframe).catch(() => null));
        return cache.get(k)!;
      };
      for (const e of pending) {
        if (e.entryPrice == null || e.stopLoss == null || e.takeProfit == null || !e.createdAt) continue;
        out.checked++;
        const o = await candlesFor(e);
        if (!o) continue;
        const rec = { entryPrice: e.entryPrice, stopLoss: e.stopLoss, takeProfit: e.takeProfit, timestamp: e.createdAt } as unknown as JournalRecord;
        const v = resolveJournalRecord(rec, o.candles, o.intervalSec, Math.floor(d.now() / 1000));
        if (v.kind !== "WIN" && v.kind !== "LOSS") continue;
        await d.store.setOutcome(e.id, v.kind);
        out.resolved++;
        if (!d.sender) continue;
        const tokens = await d.store.tokensFor(e.userId);
        if (!tokens.length) continue;
        try {
          const r = await d.sender.send(tokens, entryMessage(e, v.kind));
          out.pushed += tokens.length - r.invalidTokens.length;
          if (r.invalidTokens.length) await d.store.removeTokens(r.invalidTokens);
        } catch (err) {
          d.log(`[PUSH] send failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } catch (err) {
      d.log(`[PUSH] pass failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      running = false;
    }
    return out;
  }

  return { pass };
}
export type PushService = ReturnType<typeof createPushService>;
