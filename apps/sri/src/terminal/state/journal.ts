// The trade journal as a store: saved locally on every change, checked against real candles every
// minute (TP / SL / entry-fill alerts), and — when signed in — backed up to the user's account with the
// same merge rules as the original app (journalSync: newest wins, deletions are remembered).
import { collection, doc, getDocs, writeBatch } from 'firebase/firestore';
import { db } from '../../lib/firebase.ts';
import { resolveJournalRecord, type JournalVerdict } from '../../services/journalLogic.ts';
import { addTombstones, dedupeLegacy, diffForSync, fingerprint, fromCloud, isSyncableId, mergeJournals, toCloud } from '../../services/journalSync.ts';
import { fetchOhlc } from '../../services/api.ts';
import { getPrefs } from '../../services/prefs.ts';
import type { JournalRecord } from '../../types.ts';
import { sendNotification } from '../../utils/notifications.ts';
import { createStore } from '../store.ts';
import { authState } from './auth.ts';

const KEY = 'ultima_signals_list';
const TOMB_KEY = 'ultima_journal_deleted';
const SEEN_KEY = 'sri_entry_notified';

const readJson = <T,>(k: string, d: T): T => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v ?? d; } catch { return d; } };
const writeJson = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or private mode */ } };
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function load(): JournalRecord[] {
    const raw = readJson<unknown>(KEY, []);
    if (!Array.isArray(raw)) return [];
    // one damaged entry (null, a number) must not hide the whole journal: only real objects are kept
    return raw.filter((s) => s && typeof s === 'object').map((s) => ({ ...(s as JournalRecord), timestamp: new Date((s as JournalRecord).timestamp) }));
}

export const journal = createStore<JournalRecord[]>(load());
export const journalNote = createStore<string>(''); // why the last auto-check failed, if it did
export const syncState = createStore<'off' | 'syncing' | 'ok' | 'error'>('off');

export const addRecord = (r: JournalRecord): void => journal.set((p) => [r, ...p]);
export const setOutcome = (id: string, outcome: 'WIN' | 'LOSS'): void => journal.set((p) => p.map((s) => (s.id === id ? { ...s, outcome } : s)));
export const removeRecord = (id: string): void => journal.set((p) => p.filter((s) => s.id !== id));
export const restoreRecord = (id: string): void => journal.set((p) => p.map((s) => (s.id === id ? { ...s, isArchived: false } : s)));
export const newId = (): string => Math.random().toString(36).substring(2, 9).toUpperCase();

// ── persistence, outcome alerts, tombstones, cloud diff ─────────────────────────────────────────
let prev: JournalRecord[] = journal.get();
let prevIds = new Set(prev.map((r) => r.id));
journal.subscribe((list) => {
    writeJson(KEY, list);
    for (const cur of list) {
        const before = prev.find((p) => p.id === cur.id);
        if (before && before.outcome === 'PENDING' && cur.outcome !== 'PENDING') {
            if (cur.outcome === 'WIN' && getPrefs().alerts.tp) void sendNotification(`🎯 TAKE PROFIT HIT: ${cur.asset} ✅`, `Position on ${cur.timeframe} reached its first take-profit level (${cur.takeProfit}).`);
            if (cur.outcome === 'LOSS' && getPrefs().alerts.sl) void sendNotification(`🚨 STOP LOSS BROKEN: ${cur.asset} 🛑`, `Position on ${cur.timeframe} hit Stop Loss protection at ${cur.stopLoss}.`);
        }
    }
    prev = list;
    const now = new Set(list.map((r) => r.id));
    const gone = [...prevIds].filter((id) => !now.has(id));
    if (gone.length) writeJson(TOMB_KEY, addTombstones(strings(readJson(TOMB_KEY, [])), gone));
    prevIds = now;
    scheduleSync();
});

// ── auto-resolve against real candles ───────────────────────────────────────────────────────────
let running = false;
export async function checkPending(): Promise<void> {
    if (running) return;
    const pendings = journal.get().filter((x) => x.outcome === 'PENDING' && !x.isArchived);
    if (!pendings.length) { journalNote.set(''); return; }
    running = true;
    try {
        const verdicts: Record<string, JournalVerdict> = {};
        const cache: Record<string, Awaited<ReturnType<typeof fetchOhlc>>> = {};
        let failure = '';
        for (const sig of pendings) {
            try {
                const key = `${sig.asset}|${sig.timeframe}`;
                cache[key] ??= await fetchOhlc(sig.asset, sig.timeframe, { limit: 300 });
                const d = cache[key];
                verdicts[sig.id] = resolveJournalRecord(sig, d.candles, d.intervalSec, Math.floor(Date.now() / 1000));
            } catch (e) { failure = `Could not check pending trades against market data: ${(e as Error)?.message ?? e}`; }
        }
        if (getPrefs().alerts.entry) {
            const seen = strings(readJson(SEEN_KEY, []));
            for (const sig of pendings) if (verdicts[sig.id]?.kind === 'OPEN' && !seen.includes(sig.id)) {
                seen.push(sig.id);
                void sendNotification(`📍 Entry filled: ${sig.asset}`, `${sig.timeframe} price touched your entry (${sig.entryPrice}). Stop ${sig.stopLoss}, target ${sig.takeProfit}.`, `entry-${sig.id}`);
            }
            writeJson(SEEN_KEY, seen.slice(-200));
        }
        journal.set((list) => list.map((x) => {
            const v = verdicts[x.id];
            if (!v || x.outcome !== 'PENDING') return x;
            if (v.kind === 'WIN' || v.kind === 'LOSS') return { ...x, outcome: v.kind, strategyConfluences: `${x.strategyConfluences} [auto: ${v.reason}]` };
            if (v.kind === 'NOT_FILLED') return { ...x, isArchived: true, strategyConfluences: `${x.strategyConfluences} [auto: ${v.reason}]` };
            return x;
        }));
        journalNote.set(failure);
    } finally { running = false; }
}

let watching = false;
export function startJournalWatch(): void {
    if (watching) return;
    watching = true;
    void checkPending();
    setInterval(() => { if (document.visibilityState !== 'hidden') void checkPending(); }, 60_000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void checkPending(); });
}

// ── account backup (Firestore users/{uid}/journals) ─────────────────────────────────────────────
const col = (uid: string) => collection(db, 'users', uid, 'journals');
async function upsert(uid: string, recs: JournalRecord[]): Promise<void> {
    for (let i = 0; i < recs.length; i += 400) {
        const batch = writeBatch(db); const now = Date.now();
        for (const r of recs.slice(i, i + 400)) batch.set(doc(col(uid), r.id), toCloud(r, uid, now), { merge: true });
        await batch.commit();
    }
}
async function remove(uid: string, ids: string[]): Promise<void> {
    for (let i = 0; i < ids.length; i += 400) {
        const batch = writeBatch(db);
        for (const id of ids.slice(i, i + 400)) batch.delete(doc(col(uid), id));
        await batch.commit();
    }
}

let cloudUid: string | null = null;
let synced = new Map<string, string>();
let ready = false;
let timer: ReturnType<typeof setTimeout> | undefined;

function scheduleSync(): void {
    clearTimeout(timer);
    const uid = cloudUid;
    if (!uid || !ready) return;
    timer = setTimeout(async () => {
        const { upserts, deletes, next } = diffForSync(synced, journal.get());
        if (!upserts.length && !deletes.length) return;
        try {
            if (upserts.length) await upsert(uid, upserts);
            if (deletes.length) await remove(uid, deletes);
            synced = next; syncState.set('ok');
        } catch (e) { console.warn('Journal backup failed; it will retry on the next change.', e); syncState.set('error'); }
    }, 1500);
}

async function initialSync(uid: string): Promise<void> {
    syncState.set('syncing');
    try {
        const snap = await getDocs(col(uid));
        if (cloudUid !== uid) return;
        // offline, Firestore answers from its empty local cache instead of failing: that is not "the cloud has nothing"
        if (snap.metadata.fromCache) throw new Error('the cloud copy could not be reached');
        const cloud = snap.docs.map((d) => fromCloud(d.id, d.data())).filter((r): r is JournalRecord => r != null);
        const tombs = new Set(strings(readJson(TOMB_KEY, [])));
        const { merged, toUpload, toDelete } = mergeJournals(dedupeLegacy(journal.get()), cloud, tombs);
        journal.set(merged);
        for (const c of cloud) if (!tombs.has(c.id)) synced.set(c.id, fingerprint(c));
        if (toUpload.length) { await upsert(uid, toUpload); for (const r of toUpload) synced.set(r.id, fingerprint(r)); }
        if (toDelete.length) await remove(uid, toDelete);
        if (cloudUid !== uid) return;
        for (const r of merged) if (isSyncableId(r.id) && !synced.has(r.id) && !toUpload.includes(r)) synced.set(r.id, fingerprint(r));
        ready = true; syncState.set('ok');
    } catch (e) {
        console.warn('Journal backup could not be reached; the journal stays on this device.', e); syncState.set('error');
        setTimeout(() => { if (cloudUid === uid && !ready) void initialSync(uid); }, 30_000); // try again; nothing is lost meanwhile
    }
}
if (typeof window !== 'undefined') window.addEventListener('online', () => { if (cloudUid && !ready) void initialSync(cloudUid); });

authState.subscribe((s) => {
    const uid = s.user?.uid ?? null;
    if (uid === cloudUid) return;
    cloudUid = uid; ready = false; synced = new Map();
    if (uid) void initialSync(uid); else syncState.set('off');
});
