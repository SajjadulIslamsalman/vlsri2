import { test } from "node:test";
import assert from "node:assert/strict";
import { guardAsyncRoutes, jsonErrorHandler } from "../../src/server/asyncSafe.ts";
import { tick } from "./helpers.ts";

type Registered = { method: string; args: unknown[] };

function fakeApp() {
  const registered: Registered[] = [];
  const app: Record<string, any> = { use: (...args: unknown[]) => registered.push({ method: "use", args }) };
  for (const m of ["get", "post", "put", "patch", "delete"]) {
    app[m] = function (this: unknown, ...args: unknown[]) {
      registered.push({ method: m, args });
      return this;
    };
  }
  return { app, registered };
}

test("a rejected async handler is passed to next(err) instead of becoming an unhandled rejection", async () => {
  const { app, registered } = fakeApp();
  guardAsyncRoutes(app);
  app.post("/api/chat", async () => {
    throw new TypeError("messages.map is not a function");
  });
  const handler = registered[0].args[1] as (...a: unknown[]) => unknown;
  const seen: unknown[] = [];
  await handler({}, {}, (e: unknown) => seen.push(e));
  await tick();
  assert.equal(seen.length, 1);
  assert.match((seen[0] as Error).message, /messages\.map/);
});

test("a synchronous throw is caught too, and a healthy handler runs untouched", async () => {
  const { app, registered } = fakeApp();
  guardAsyncRoutes(app);
  let ran = 0;
  app.get("/a", () => { throw new Error("sync boom"); });
  app.get("/b", async (_req: unknown, res: { sent: boolean }) => { ran++; res.sent = true; });
  const seen: unknown[] = [];
  (registered[0].args[1] as any)({}, {}, (e: unknown) => seen.push(e));
  assert.equal((seen[0] as Error).message, "sync boom");
  const res = { sent: false };
  await (registered[1].args[1] as any)({}, res, () => seen.push("next called"));
  await tick();
  assert.deepEqual([ran, res.sent, seen.length], [1, true, 1]);
});

test("route middleware chains keep their order; paths, regexes and error handlers are not wrapped", async () => {
  const { app, registered } = fakeApp();
  guardAsyncRoutes(app);
  const mw = async (_req: unknown, _res: unknown, next: () => void) => next();
  const h = async () => {};
  const errH = (_e: unknown, _req: unknown, _res: unknown, _next: unknown) => {};
  app.post("/x", mw, h);
  app.get(/^\/re/, h);
  app.put(["/a", "/b"], h, errH);
  const [r0, r1, r2] = registered;
  assert.equal(r0.args[0], "/x");
  assert.equal(r0.args.length, 3);
  assert.notEqual(r0.args[1], mw, "middleware is wrapped");
  assert.ok(r1.args[0] instanceof RegExp);
  assert.deepEqual(r2.args[0], ["/a", "/b"]);
  assert.equal(r2.args[2], errH, "4-argument error handlers are left alone");
  // the wrapped middleware still calls next
  let nexted = 0;
  await (r0.args[1] as any)({}, {}, () => nexted++);
  assert.equal(nexted, 1);
});

test("app.get('setting') (Express's settings getter) is not treated as a route", () => {
  const calls: unknown[][] = [];
  const app: Record<string, any> = { get: (...a: unknown[]) => (calls.push(a), "development") };
  guardAsyncRoutes(app);
  assert.equal(app.get("env"), "development");
  assert.deepEqual(calls, [["env"]]);
});

test("app.use is not touched, and apps lacking a method are tolerated", () => {
  const { app } = fakeApp();
  const use = app.use;
  guardAsyncRoutes(app);
  assert.equal(app.use, use);
  guardAsyncRoutes({ get: () => 1 }); // no post/put/...: no crash
});

test("`this` is preserved so Express can chain app.post(...).get(...)", () => {
  const { app } = fakeApp();
  guardAsyncRoutes(app);
  assert.equal(app.post("/x", async () => {}), app);
});

// ── jsonErrorHandler ─────────────────────────────────────────────────────────

function fakeRes(headersSent = false) {
  const out: { status?: number; body?: unknown } = {};
  const res = {
    headersSent,
    status(n: number) { out.status = n; return { json: (b: unknown) => { out.body = b; } }; },
  };
  return { res, out };
}

test("jsonErrorHandler: body-parser errors keep their 4xx status, everything else is a generic 500 with no internals", () => {
  const logs: string[] = [];
  const run = (err: unknown) => {
    const { res, out } = fakeRes();
    jsonErrorHandler(err, {}, res, () => assert.fail("next must not be called"), (m) => logs.push(m));
    return out;
  };
  assert.deepEqual(run(Object.assign(new SyntaxError("Unexpected token"), { status: 400, type: "entity.parse.failed" })), { status: 400, body: { error: "Bad request" } });
  assert.deepEqual(run(Object.assign(new Error("too big"), { status: 413 })), { status: 413, body: { error: "Request body too large" } });
  assert.deepEqual(run(Object.assign(new Error("x"), { statusCode: 404 })), { status: 404, body: { error: "Request error" } });
  assert.equal(logs.length, 0, "client errors are not logged as server errors");

  const boom = run(new Error("connect ECONNREFUSED 10.0.0.5:5432 password=hunter2"));
  assert.deepEqual(boom, { status: 500, body: { error: "Internal server error" } });
  assert.equal(logs.length, 1);
  assert.deepEqual(run("a string"), { status: 500, body: { error: "Internal server error" } });
  assert.deepEqual(run(Object.assign(new Error("x"), { status: 200 })), { status: 500, body: { error: "Internal server error" } }, "a nonsensical status is not trusted");
  assert.deepEqual(run(null), { status: 500, body: { error: "Internal server error" } });
});

test("jsonErrorHandler: if the response has already started, defer to Express", () => {
  const { res, out } = fakeRes(true);
  const seen: unknown[] = [];
  const err = new Error("late");
  jsonErrorHandler(err, {}, res, (e) => seen.push(e), () => {});
  assert.deepEqual(seen, [err]);
  assert.equal(out.status, undefined);
});

test("jsonErrorHandler has 4 declared parameters, as Express requires for error middleware", () => {
  assert.equal(jsonErrorHandler.length, 4);
});

test("every route method is guarded: get, post, put, patch and delete", async () => {
  const { app, registered } = fakeApp();
  guardAsyncRoutes(app);
  for (const m of ["get", "post", "put", "patch", "delete"]) app[m](`/${m}`, async () => { throw new Error(`${m} boom`); });
  assert.equal(registered.length, 5);
  for (const r of registered) {
    const seen: unknown[] = [];
    await (r.args[1] as any)({}, {}, (e: unknown) => seen.push(e));
    assert.equal((seen[0] as Error | undefined)?.message, `${r.method} boom`, r.method);
  }
});
