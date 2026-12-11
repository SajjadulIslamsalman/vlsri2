/**
 * Tables the server needs, as plain SQL, created on start-up when they are missing. This replaces the manual
 * `drizzle-kit push` step for a fresh database (that command still works: `npm run db:push`).
 *
 * Only a MISSING table is created (checked with to_regclass), so an existing database is never touched and the database
 * user does not need CREATE rights when everything is already there. The first three tables mirror src/db/schema.ts
 * (a test keeps them in step); the push tables are used by the closed-app alerts (see src/server/push.ts).
 * No dependencies: the query function is injected, so this file is unit-tested with a fake.
 */
export type SqlQuery = (text: string, params?: unknown[]) => Promise<{ rows: any[] }>;

export interface TableDef {
  name: string;
  statements: string[];
}

const USERS: TableDef = {
  name: "users",
  statements: [
    `CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      uid TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL,
      display_name TEXT,
      photo_url TEXT,
      created_at TIMESTAMP DEFAULT now(),
      last_login_at TIMESTAMP DEFAULT now()
    )`,
  ],
};

const JOURNAL_ENTRIES: TableDef = {
  name: "journal_entries",
  statements: [
    `CREATE TABLE IF NOT EXISTS journal_entries (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      asset TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      strategy_confluences TEXT,
      entry_price DOUBLE PRECISION,
      stop_loss DOUBLE PRECISION,
      take_profit DOUBLE PRECISION,
      probability_label TEXT DEFAULT 'HIGH',
      outcome TEXT NOT NULL DEFAULT 'PENDING',
      notes TEXT,
      created_at TIMESTAMP DEFAULT now()
    )`,
    `CREATE INDEX IF NOT EXISTS journal_entries_user_idx ON journal_entries (user_id)`,
  ],
};

const USER_QUERIES: TableDef = {
  name: "user_queries",
  statements: [
    `CREATE TABLE IF NOT EXISTS user_queries (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      query_type TEXT NOT NULL,
      prompt TEXT,
      created_at TIMESTAMP DEFAULT now()
    )`,
    `CREATE INDEX IF NOT EXISTS user_queries_user_idx ON user_queries (user_id, created_at)`,
  ],
};

/** Device push tokens (one user can have several phones). */
const PUSH_TOKENS: TableDef = {
  name: "push_tokens",
  statements: [
    `CREATE TABLE IF NOT EXISTS push_tokens (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT 'android',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`,
    `CREATE INDEX IF NOT EXISTS push_tokens_user_idx ON push_tokens (user_id)`,
  ],
};

/**
 * Signals the server watches for closed-app TP / SL alerts: the phone's PENDING list (see src/services/pushWatch.ts).
 * A resolved row stays (outcome set) until the phone stops listing it, so the same result is never pushed twice.
 */
const PUSH_WATCH: TableDef = {
  name: "push_watch",
  statements: [
    `CREATE TABLE IF NOT EXISTS push_watch (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      signal_id TEXT NOT NULL,
      asset TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      entry_price DOUBLE PRECISION NOT NULL,
      stop_loss DOUBLE PRECISION NOT NULL,
      take_profit DOUBLE PRECISION NOT NULL,
      signal_at TIMESTAMPTZ NOT NULL,
      outcome TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      resolved_at TIMESTAMPTZ,
      UNIQUE (user_id, signal_id)
    )`,
    `CREATE INDEX IF NOT EXISTS push_watch_pending_idx ON push_watch (signal_at) WHERE outcome IS NULL`,
  ],
};

export const PUSH_TABLES: readonly TableDef[] = [PUSH_TOKENS, PUSH_WATCH];
export const ALL_TABLES: readonly TableDef[] = [USERS, JOURNAL_ENTRIES, USER_QUERIES, ...PUSH_TABLES];

export interface EnsureResult {
  created: string[];
  failed: Array<{ table: string; error: string }>;
}

/** Creates the tables that do not exist yet. Never throws: a failure is reported in the result and the next table is tried. */
export async function ensureTables(q: SqlQuery, tables: readonly TableDef[], log: (m: string) => void = () => {}): Promise<EnsureResult> {
  const out: EnsureResult = { created: [], failed: [] };
  for (const t of tables) {
    try {
      const r = await q(`SELECT to_regclass($1) AS t`, [`public.${t.name}`]);
      if (r.rows[0]?.t) continue; // already there
      for (const s of t.statements) await q(s);
      out.created.push(t.name);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      out.failed.push({ table: t.name, error });
      log(`[DB] could not create table ${t.name}: ${error}`);
    }
  }
  return out;
}
