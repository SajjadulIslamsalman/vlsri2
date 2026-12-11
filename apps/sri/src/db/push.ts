import { createPool } from "./index.ts";
import { createPgPushStore } from "./pushStore.ts";
import { ensureTables, PUSH_TABLES, type SqlQuery } from "./schemaSql.ts";
import type { WatchSignal } from "../services/pushWatch.ts";

const query: SqlQuery = (text, params) => createPool().query(text, params as any[]);

/** Device push tokens and the watch list. Created on first use so no manual migration is needed. */
export async function ensurePushTable(): Promise<void> {
  const r = await ensureTables(query, PUSH_TABLES, (m) => console.warn(m));
  if (r.failed.length) throw new Error(`push tables unavailable: ${r.failed.map((f) => `${f.table} (${f.error})`).join("; ")}`);
}

export async function registerPushToken(uid: string, token: string, platform = "android"): Promise<void> {
  await query(
    `INSERT INTO push_tokens (token, user_id, platform) VALUES ($1,$2,$3)
     ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform`,
    [token, uid, platform],
  );
}

export async function unregisterPushToken(uid: string, token: string): Promise<void> {
  await query(`DELETE FROM push_tokens WHERE token = $1 AND user_id = $2`, [token, uid]);
}

/** Store used by the closed-app alert service (src/server/push.ts): it watches the list the phone posted. */
export const pgPushStore = createPgPushStore(query);

/** Replaces the user's watch list (POST /api/push/watch). */
export const replaceWatchList = (uid: string, items: ReadonlyArray<WatchSignal>): Promise<void> => pgPushStore.replaceWatchList(uid, items);
