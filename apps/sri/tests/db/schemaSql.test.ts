import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALL_TABLES, PUSH_TABLES, ensureTables, type SqlQuery } from "../../src/db/schemaSql.ts";
import { sqlSsl } from "../../src/db/sslOption.ts";

/** Fake database: knows which tables exist, records every statement. */
function fakeDb(existing: string[] = [], failOn?: (sql: string) => boolean) {
  const have = new Set(existing);
  const log: string[] = [];
  const q: SqlQuery = async (text, params) => {
    log.push(text.trim().split(/\s+/).slice(0, 6).join(" "));
    if (failOn?.(text)) throw new Error("permission denied for schema public");
    if (/to_regclass/i.test(text)) return { rows: [{ t: have.has(String(params?.[0]).replace("public.", "")) ? params?.[0] : null }] };
    const m = /CREATE TABLE IF NOT EXISTS (\w+)/i.exec(text);
    if (m) have.add(m[1]);
    return { rows: [] };
  };
  return { q, log, have };
}

test("a fresh database gets every table, each with its indexes", async () => {
  const db = fakeDb();
  const r = await ensureTables(db.q, ALL_TABLES);
  assert.deepEqual(r.created, ["users", "journal_entries", "user_queries", "push_tokens", "push_watch"]);
  assert.deepEqual(r.failed, []);
  assert.equal(db.log.filter((l) => l.startsWith("CREATE INDEX")).length, 4);
});

test("tables that already exist are not touched at all (no CREATE rights needed)", async () => {
  const db = fakeDb(["users", "journal_entries", "user_queries", "push_tokens"]);
  const r = await ensureTables(db.q, ALL_TABLES);
  assert.deepEqual(r.created, ["push_watch"]); // the one missing table (an upgrade from an older version)
  assert.equal(db.log.filter((l) => l.startsWith("CREATE")).length, 2); // push_watch + its index
  const again = await ensureTables(db.q, ALL_TABLES);
  assert.deepEqual(again.created, []);
});

test("a failure is reported, logged and does not stop the other tables", async () => {
  const db = fakeDb([], (sql) => /CREATE TABLE IF NOT EXISTS journal_entries/.test(sql));
  const logged: string[] = [];
  const r = await ensureTables(db.q, ALL_TABLES, (m) => logged.push(m));
  assert.deepEqual(r.failed.map((f) => f.table), ["journal_entries"]);
  assert.match(r.failed[0].error, /permission denied/);
  assert.deepEqual(r.created, ["users", "user_queries", "push_tokens", "push_watch"]);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /journal_entries/);
});

test("an unreachable database never throws out of ensureTables", async () => {
  const q: SqlQuery = async () => { throw new Error("connect ECONNREFUSED"); };
  const r = await ensureTables(q, PUSH_TABLES);
  assert.equal(r.created.length, 0);
  assert.equal(r.failed.length, PUSH_TABLES.length);
});

test("the SQL covers every table and column declared in src/db/schema.ts", () => {
  const schema = readFileSync(new URL("../../src/db/schema.ts", import.meta.url), "utf8");
  const sql = Object.fromEntries(ALL_TABLES.map((t) => [t.name, t.statements.join("\n")]));
  const tables = [...schema.matchAll(/pgTable\('(\w+)', \{([\s\S]*?)\n\}\);/g)];
  assert.equal(tables.length, 3, "schema.ts should declare users, journal_entries and user_queries");
  for (const [, name, body] of tables) {
    assert.ok(sql[name], `no bootstrap SQL for table ${name}`);
    const cols = [...body.matchAll(/(?:serial|text|integer|timestamp|doublePrecision)\('(\w+)'\)/g)].map((m) => m[1]);
    assert.ok(cols.length >= 4, `no columns parsed for ${name}`);
    for (const c of cols) assert.match(sql[name], new RegExp(`\\b${c}\\b`), `column ${name}.${c} missing from the bootstrap SQL`);
  }
});

test("push_watch has the columns the store reads and writes", () => {
  const sql = ALL_TABLES.find((t) => t.name === "push_watch")!.statements.join("\n");
  for (const c of ["user_id", "signal_id", "asset", "timeframe", "entry_price", "stop_loss", "take_profit", "signal_at", "outcome", "resolved_at"]) {
    assert.match(sql, new RegExp(`\\b${c}\\b`));
  }
  assert.match(sql, /UNIQUE \(user_id, signal_id\)/);
});

test("SQL_SSL: off by default, verified when asked, unverified only on request", () => {
  assert.equal(sqlSsl(undefined), false);
  assert.equal(sqlSsl(""), false);
  assert.equal(sqlSsl("false"), false);
  assert.equal(sqlSsl("garbage"), false);
  assert.deepEqual(sqlSsl("true"), { rejectUnauthorized: true });
  assert.deepEqual(sqlSsl(" REQUIRE "), { rejectUnauthorized: true });
  assert.deepEqual(sqlSsl("no-verify"), { rejectUnauthorized: false });
});
