import test from "node:test";
import assert from "node:assert/strict";
import { fetchWithDeadline, WEB_GET_DEADLINE_MS } from "../../src/data/deadline.ts";

const abortErr = () => Object.assign(new Error("aborted"), { name: "AbortError" });
/** A request that never answers; it only ends when its signal fires (like a real fetch). */
const hang = (_url: string, init?: RequestInit) =>
  new Promise<Response>((_res, rej) => {
    const s = init?.signal;
    if (s?.aborted) return rej(abortErr());
    s?.addEventListener("abort", () => rej(abortErr()));
  });
const ok = { ok: true, status: 200 } as unknown as Response;

test("the default deadline is generous but finite", () => {
  assert.ok(WEB_GET_DEADLINE_MS >= 20_000 && WEB_GET_DEADLINE_MS <= 120_000);
});

test("a GET that never answers ends with a TimeoutError (not an AbortError)", async () => {
  await assert.rejects(fetchWithDeadline(hang, "/api/ohlc", undefined, 20), (e: Error) => e.name === "TimeoutError");
});

test("the caller's own abort stays an AbortError (the screen went away: callers stay silent)", async () => {
  const ctl = new AbortController();
  const p = fetchWithDeadline(hang, "/api/ohlc", { signal: ctl.signal }, 5_000);
  setTimeout(() => ctl.abort(), 10);
  await assert.rejects(p, (e: Error) => e.name === "AbortError");
});

test("an already-aborted signal fails at once as AbortError", async () => {
  const ctl = new AbortController(); ctl.abort();
  await assert.rejects(fetchWithDeadline(hang, "/x", { signal: ctl.signal }, 5_000), (e: Error) => e.name === "AbortError");
});

test("a fast answer passes through, keeps the caller's options and leaves no timer behind", async () => {
  let seen: RequestInit | undefined;
  const f = async (_u: string, init?: RequestInit) => { seen = init; return ok; };
  const r = await fetchWithDeadline(f, "/api/prices", { headers: { a: "b" } }, 5_000);
  assert.equal(r, ok);
  assert.deepEqual((seen?.headers as Record<string, string>), { a: "b" });
  assert.ok(seen?.signal instanceof AbortSignal);
  // if the timer had leaked, node:test would hang here until the 5 s deadline
});

test("POST (the long AI jobs) and ms=0 are passed through untouched", async () => {
  const init: RequestInit = { method: "POST", body: "{}" };
  let got: RequestInit | undefined;
  const f = async (_u: string, i?: RequestInit) => { got = i; return ok; };
  await fetchWithDeadline(f, "/api/analyze-charts", init, 5);
  assert.equal(got, init);
  got = undefined;
  await fetchWithDeadline(f, "/api/prices", undefined, 0);
  assert.equal(got, undefined);
});

test("other errors are not turned into timeouts", async () => {
  const f = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(fetchWithDeadline(f as never, "/x", undefined, 5_000), (e: Error) => e instanceof TypeError);
});
