/**
 * Journal ⇄ account backup (Firestore), as plain functions so the rules can be unit-tested in Node.
 *
 * The device is the source of truth; the account copy is a backup that also restores the journal on a new phone.
 * Every record is stored under the SAME id it has on the device (users/{uid}/journals/{id}), so saving twice
 * overwrites instead of duplicating. (The old server sync created a new row on every save and re-imported it under
 * a different id, which is where double entries and a wrong win-rate came from.)
 */
import type { JournalRecord } from "../types.ts";

/** Firestore document shape. The security rules need userId (== the signed-in user) and asset (a string of at most 32). */
export interface CloudJournal {
  userId: string;
  asset: string;
  timeframe: string;
  strategyConfluences: string;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  probabilityLabel: "HIGH" | "MEDIUM" | "LOW";
  outcome: "WIN" | "LOSS" | "PENDING";
  yieldAm?: number;
  isArchived: boolean;
  timestampMs: number;
  updatedAtMs: number;
}

/** Same rule as the Firestore security rules (isValidId). */
export const isSyncableId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);

export function toCloud(rec: JournalRecord, uid: string, updatedAtMs: number): CloudJournal {
  const out: CloudJournal = {
    userId: uid,
    asset: String(rec.asset).slice(0, 32),
    timeframe: String(rec.timeframe),
    strategyConfluences: String(rec.strategyConfluences ?? "").slice(0, 2000),
    entryPrice: Number(rec.entryPrice) || 0,
    stopLoss: Number(rec.stopLoss) || 0,
    takeProfit: Number(rec.takeProfit) || 0,
    probabilityLabel: rec.probabilityLabel,
    outcome: rec.outcome,
    isArchived: !!rec.isArchived,
    timestampMs: new Date(rec.timestamp).getTime(),
    updatedAtMs,
  };
  if (typeof rec.yieldAm === "number" && Number.isFinite(rec.yieldAm)) out.yieldAm = rec.yieldAm; // Firestore rejects undefined
  return out;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** A stored document back into a record; null when it is not a usable journal entry. */
export function fromCloud(id: string, data: any): JournalRecord | null {
  if (!isSyncableId(id) || !data || typeof data !== "object") return null;
  if (typeof data.asset !== "string" || !data.asset) return null;
  const ts = Number(data.timestampMs);
  const rec: JournalRecord = {
    id,
    asset: data.asset as JournalRecord["asset"],
    timestamp: new Date(Number.isFinite(ts) && ts > 0 ? ts : Date.now()),
    timeframe: (typeof data.timeframe === "string" ? data.timeframe : "15m") as JournalRecord["timeframe"],
    strategyConfluences: typeof data.strategyConfluences === "string" ? data.strategyConfluences : "",
    entryPrice: num(data.entryPrice),
    stopLoss: num(data.stopLoss),
    takeProfit: num(data.takeProfit),
    probabilityLabel: data.probabilityLabel === "HIGH" || data.probabilityLabel === "MEDIUM" ? data.probabilityLabel : "LOW",
    outcome: data.outcome === "WIN" || data.outcome === "LOSS" ? data.outcome : "PENDING",
  };
  if (typeof data.yieldAm === "number" && Number.isFinite(data.yieldAm)) rec.yieldAm = data.yieldAm;
  if (data.isArchived === true) rec.isArchived = true;
  return rec;
}

/** Everything that is stored, as one string: two records with the same fingerprint need no upload. */
export function fingerprint(r: JournalRecord): string {
  return JSON.stringify([
    r.asset, r.timeframe, r.strategyConfluences, r.entryPrice, r.stopLoss, r.takeProfit, r.probabilityLabel,
    r.outcome, typeof r.yieldAm === "number" ? r.yieldAm : null, !!r.isArchived, new Date(r.timestamp).getTime(),
  ]);
}

const SAME_TRADE_WINDOW_MS = 15 * 60_000;

/**
 * Repairs journals made by the old server sync: a trade logged on this phone and its server copy (id "SQL-n") are the
 * same trade. The server copy is dropped; if only the server copy knew the result, the result moves to the phone's entry.
 */
export function dedupeLegacy(list: JournalRecord[]): JournalRecord[] {
  const isLegacy = (r: JournalRecord) => String(r.id).startsWith("SQL-");
  const locals = list.filter((r) => !isLegacy(r)).map((r) => ({ ...r }));
  const byId = new Map(locals.map((r) => [r.id, r]));
  const drop = new Set<string>();
  for (const s of list.filter(isLegacy)) {
    const twin = locals.find(
      (l) =>
        l.asset === s.asset && l.timeframe === s.timeframe && l.entryPrice === s.entryPrice && l.stopLoss === s.stopLoss &&
        l.takeProfit === s.takeProfit && Math.abs(new Date(l.timestamp).getTime() - new Date(s.timestamp).getTime()) <= SAME_TRADE_WINDOW_MS,
    );
    if (!twin) continue;
    drop.add(s.id);
    if (twin.outcome === "PENDING" && s.outcome !== "PENDING") {
      const t = byId.get(twin.id)!;
      t.outcome = s.outcome;
    }
  }
  return list.filter((r) => !drop.has(r.id)).map((r) => (byId.get(r.id) ?? r));
}

export interface MergeResult {
  merged: JournalRecord[];
  /** device entries the account does not have yet (or has in an older state) */
  toUpload: JournalRecord[];
  /** ids the user deleted on this phone that still exist in the account */
  toDelete: string[];
}

/**
 * Login-time merge. Union by id, newest first. Entries only in the account are restored (unless deleted here);
 * entries only on the phone are uploaded; when both exist the phone wins, except that a result found elsewhere
 * (the account says WIN/LOSS while the phone still says PENDING) is adopted.
 */
export function mergeJournals(local: JournalRecord[], cloud: JournalRecord[], tombstones: ReadonlySet<string>): MergeResult {
  const cloudById = new Map(cloud.map((c) => [c.id, c]));
  const merged: JournalRecord[] = [];
  const toUpload: JournalRecord[] = [];
  const toDelete: string[] = [];

  for (const l of local) {
    const c = cloudById.get(l.id);
    if (!c) {
      merged.push(l);
      if (isSyncableId(l.id) && !tombstones.has(l.id)) toUpload.push(l);
      continue;
    }
    if (l.outcome === "PENDING" && c.outcome !== "PENDING") {
      merged.push(c); // resolved on another device: take the result
    } else {
      merged.push(l);
      if (fingerprint(l) !== fingerprint(c)) toUpload.push(l);
    }
  }
  const localIds = new Set(local.map((l) => l.id));
  for (const c of cloud) {
    if (tombstones.has(c.id)) { toDelete.push(c.id); continue; }
    if (!localIds.has(c.id)) merged.push(c);
  }
  merged.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  return { merged, toUpload, toDelete };
}

/** What changed since the account was last known to match: used for the live, debounced sync. */
export function diffForSync(prev: ReadonlyMap<string, string>, list: JournalRecord[]): {
  upserts: JournalRecord[];
  deletes: string[];
  next: Map<string, string>;
} {
  const next = new Map<string, string>();
  const upserts: JournalRecord[] = [];
  for (const r of list) {
    if (!isSyncableId(r.id)) continue;
    const fp = fingerprint(r);
    next.set(r.id, fp);
    if (prev.get(r.id) !== fp) upserts.push(r);
  }
  const deletes = [...prev.keys()].filter((id) => !next.has(id));
  return { upserts, deletes, next };
}

/** Remember deleted ids (newest kept) so a deleted entry is never restored from the account by mistake. */
export function addTombstones(existing: string[], ids: string[], cap = 500): string[] {
  const out = existing.filter((x) => !ids.includes(x));
  out.push(...ids);
  return out.slice(-cap);
}
