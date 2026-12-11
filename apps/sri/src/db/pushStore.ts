/**
 * Postgres store behind the closed-app alerts. The query function is injected, so this file has no dependencies and is
 * unit-tested with a fake (src/db/push.ts binds it to the real pool).
 *
 * It reads the WATCH LIST the phone posted (push_watch), not the legacy journal_entries table: the journal now lives on the
 * phone and in the user's Firebase account, so the server never had pending signals of its own.
 */
import type { PushStore, PendingEntry } from "../server/push.ts";
import type { WatchSignal } from "../services/pushWatch.ts";
import type { SqlQuery } from "./schemaSql.ts";

export interface PgPushStore extends PushStore {
  /** Makes the user's watch list exactly `items`: new ones are added, ones the phone no longer lists are removed. */
  replaceWatchList(uid: string, items: ReadonlyArray<WatchSignal>): Promise<void>;
}

const PRUNE_EVERY_MS = 3_600_000;

export function createPgPushStore(q: SqlQuery, now: () => number = Date.now): PgPushStore {
  let lastPrune = 0;
  return {
    /** Only entries of users who actually have a registered device are watched. */
    async pendingEntries(): Promise<PendingEntry[]> {
      const t = now();
      if (t - lastPrune > PRUNE_EVERY_MS) {
        lastPrune = t;
        // backstop for phones that never come back: nothing is watched (or remembered) for more than 30 days
        try { await q(`DELETE FROM push_watch WHERE created_at < now() - interval '30 days'`); } catch { /* tried again in an hour */ }
      }
      const r = await q(
        `SELECT w.id, w.user_id, w.asset, w.timeframe, w.entry_price, w.stop_loss, w.take_profit, w.signal_at
           FROM push_watch w
          WHERE w.outcome IS NULL AND EXISTS (SELECT 1 FROM push_tokens p WHERE p.user_id = w.user_id)
          ORDER BY w.signal_at ASC LIMIT 2000`,
      );
      return r.rows.map((x: any) => ({
        id: Number(x.id), userId: String(x.user_id), asset: String(x.asset), timeframe: String(x.timeframe),
        entryPrice: x.entry_price == null ? null : Number(x.entry_price),
        stopLoss: x.stop_loss == null ? null : Number(x.stop_loss),
        takeProfit: x.take_profit == null ? null : Number(x.take_profit),
        createdAt: x.signal_at ? new Date(x.signal_at) : null,
      }));
    },
    async setOutcome(id, outcome) {
      await q(`UPDATE push_watch SET outcome = $1, resolved_at = now() WHERE id = $2 AND outcome IS NULL`, [outcome, id]);
    },
    async tokensFor(uid) {
      const r = await q(`SELECT token FROM push_tokens WHERE user_id = $1`, [uid]);
      return r.rows.map((x: any) => String(x.token));
    },
    async removeTokens(tokens) {
      if (tokens.length) await q(`DELETE FROM push_tokens WHERE token = ANY($1::text[])`, [tokens]);
    },
    async replaceWatchList(uid, items) {
      // 1) forget what the phone no longer lists (resolved or deleted there); an empty list clears everything
      await q(`DELETE FROM push_watch WHERE user_id = $1 AND NOT (signal_id = ANY($2::text[]))`, [uid, items.map((s) => s.id)]);
      // 2) add the new ones; a row that already exists (even a resolved one) is left alone, so a result is never pushed twice
      for (const s of items) {
        await q(
          `INSERT INTO push_watch (user_id, signal_id, asset, timeframe, entry_price, stop_loss, take_profit, signal_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7, to_timestamp($8::double precision / 1000.0))
           ON CONFLICT (user_id, signal_id) DO NOTHING`,
          [uid, s.id, s.asset, s.timeframe, s.entryPrice, s.stopLoss, s.takeProfit, s.signalAtMs],
        );
      }
    },
  };
}
