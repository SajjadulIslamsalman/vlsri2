import { createPool } from "./index.ts";
import { ALL_TABLES, ensureTables, type EnsureResult, type SqlQuery } from "./schemaSql.ts";

const query: SqlQuery = (text, params) => createPool().query(text, params as any[]);

/** Creates every table the server needs that is still missing (a fresh database works without `db:push`). Never throws. */
export async function ensureSchema(log: (m: string) => void = (m) => console.warn(m)): Promise<EnsureResult> {
  const r = await ensureTables(query, ALL_TABLES, log);
  if (r.created.length) console.log(`[DB] created missing tables: ${r.created.join(", ")}`);
  return r;
}
