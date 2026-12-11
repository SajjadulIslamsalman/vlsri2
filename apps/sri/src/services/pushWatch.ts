/**
 * Watch list for closed-app TP / SL push alerts (pure, shared by the phone and the server).
 *
 * The journal lives on the phone (backed up to the user's Firebase account), so the server never saw the user's pending
 * signals and could not resolve them while the app was closed. The phone now sends the list of its PENDING signals to
 * POST /api/push/watch (see hooks/usePushWatch.ts). The server keeps exactly that list, resolves each entry against real
 * closed candles every minute with the engine's own rules (server/push.ts) and pushes the result.
 *
 *   - the phone sends only what it needs to resolve a signal: id, asset, timeframe, entry, stop, target, creation time
 *   - the server NEVER trusts the payload: parseWatchList checks every field and drops what does not make sense
 *   - the list REPLACES the previous one, so a signal the phone resolved or deleted stops being watched
 */
import { TF_SECONDS } from "../engine/index.ts";
import { isTimeframe } from "../timeframes.ts";

export interface WatchSignal {
  id: string;
  asset: string;
  timeframe: string;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  /** when the signal was created on the phone (ms since 1970) */
  signalAtMs: number;
}

/** Most signals watched per user. */
export const MAX_WATCH = 50;

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_AGE_MS = 30 * 86_400_000;
/** The server resolves against the latest 500 candles; stay clearly inside that window. */
const CANDLE_WINDOW = 450;
const FUTURE_SKEW_MS = 120_000;

/** How old a signal of this timeframe may be and still be resolvable from the candles the server fetches. */
export function maxWatchAgeMs(timeframe: string): number {
  const sec = Object.prototype.hasOwnProperty.call(TF_SECONDS, timeframe) ? TF_SECONDS[timeframe] : 0;
  return sec > 0 ? Math.min(MAX_AGE_MS, CANDLE_WINDOW * sec * 1000) : 0;
}

const positive = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0;

/** A long trade has stop < entry < target, a short one target < entry < stop. Anything else cannot be resolved. */
function levelsMakeSense(entry: number, stop: number, target: number): boolean {
  return (target > entry && stop < entry) || (target < entry && stop > entry);
}

/** One signal after validation, or null when it must not be watched. */
function checkSignal(raw: unknown, nowMs: number, isAsset: (x: unknown) => boolean): WatchSignal | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !ID_RE.test(r.id)) return null;
  if (typeof r.asset !== "string" || !isAsset(r.asset)) return null;
  if (typeof r.timeframe !== "string" || !isTimeframe(r.timeframe)) return null;
  if (!positive(r.entryPrice) || !positive(r.stopLoss) || !positive(r.takeProfit)) return null;
  if (!levelsMakeSense(r.entryPrice, r.stopLoss, r.takeProfit)) return null;
  if (typeof r.signalAtMs !== "number" || !Number.isFinite(r.signalAtMs)) return null;
  const at = Math.round(r.signalAtMs);
  if (at > nowMs + FUTURE_SKEW_MS) return null; // from the future
  if (at < nowMs - maxWatchAgeMs(r.timeframe)) return null; // too old to resolve from the candles on hand
  return { id: r.id, asset: r.asset, timeframe: r.timeframe, entryPrice: r.entryPrice, stopLoss: r.stopLoss, takeProfit: r.takeProfit, signalAtMs: at };
}

export type ParsedWatchList = { ok: true; items: WatchSignal[]; dropped: number } | { ok: false; error: string };

/** Server side: body of POST /api/push/watch -> clean list. One bad entry is dropped; a malformed body is refused. */
export function parseWatchList(body: unknown, nowMs: number, isAsset: (x: unknown) => boolean): ParsedWatchList {
  const list = body && typeof body === "object" ? (body as { signals?: unknown }).signals : undefined;
  if (!Array.isArray(list)) return { ok: false, error: "signals must be a list" };
  if (list.length > MAX_WATCH) return { ok: false, error: `at most ${MAX_WATCH} signals can be watched` };
  const seen = new Set<string>();
  const items: WatchSignal[] = [];
  for (const raw of list) {
    const s = checkSignal(raw, nowMs, isAsset);
    if (!s || seen.has(s.id)) continue;
    seen.add(s.id);
    items.push(s);
  }
  return { ok: true, items, dropped: list.length - items.length };
}

interface JournalLike {
  id: string;
  asset: string;
  timeframe: string;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  outcome: string;
  isArchived?: boolean;
  timestamp: unknown;
}

/** Phone side: the pending, not-archived signals worth watching (newest first, at most MAX_WATCH). */
export function buildWatchPayload(journal: ReadonlyArray<JournalLike>, nowMs: number): WatchSignal[] {
  const out: WatchSignal[] = [];
  for (const j of journal) {
    if (j.outcome !== "PENDING" || j.isArchived) continue;
    const at = new Date(j.timestamp as string | number | Date).getTime();
    if (!Number.isFinite(at)) continue;
    const s: WatchSignal = {
      id: j.id, asset: j.asset, timeframe: j.timeframe,
      entryPrice: j.entryPrice, stopLoss: j.stopLoss, takeProfit: j.takeProfit, signalAtMs: Math.round(at),
    };
    // same checks as the server (any asset name is fine here, the server knows the real list)
    if (checkSignal(s, nowMs, () => true)) out.push(s);
  }
  out.sort((a, b) => b.signalAtMs - a.signalAtMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out.slice(0, MAX_WATCH);
}

/** Changes whenever the list the server should hold changes, so the phone only posts when it has to. */
export function watchFingerprint(list: ReadonlyArray<WatchSignal>): string {
  return JSON.stringify(list.map((s) => [s.id, s.entryPrice, s.stopLoss, s.takeProfit, s.signalAtMs]));
}
