import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createSafeFetch, pinnedLookup, type Resolve } from "../../src/server/safeFetch.ts";

const resolver = (addrs: string[], err?: Error): Resolve => (_h, _o, cb) => (err ? cb(err as any, []) : cb(null, addrs.map((a) => ({ address: a, family: a.includes(":") ? 6 : 4 }))));
const lookupOnce = (r: Resolve, all: boolean) => new Promise<{ err: any; a: any; f?: any }>((res) => pinnedLookup(r)("example.com", { all }, (err: any, a: any, f: any) => res({ err, a, f })));

test("pinnedLookup passes public addresses and returns what Node asked for (single or all)", async () => {
  const single = await lookupOnce(resolver(["93.184.216.34"]), false);
  assert.equal(single.err, null); assert.equal(single.a, "93.184.216.34"); assert.equal(single.f, 4);
  const all = await lookupOnce(resolver(["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]), true);
  assert.equal(all.err, null); assert.equal(all.a.length, 2);
});

test("pinnedLookup refuses a name with ANY private address (rebinding, round-robin tricks)", async () => {
  for (const bad of [["10.0.0.5"], ["93.184.216.34", "169.254.169.254"], ["127.0.0.1"], ["::1"], ["fd00::1"], ["192.168.1.9"], ["::ffff:10.1.2.3"]]) {
    const r = await lookupOnce(resolver(bad), false);
    assert.equal(r.err?.code, "EPRIVATE", bad.join());
  }
});

test("pinnedLookup reports DNS failures and empty answers", async () => {
  assert.equal((await lookupOnce(resolver([], Object.assign(new Error("x"), { code: "ENOTFOUND" })), false)).err?.code, "ENOTFOUND");
  assert.equal((await lookupOnce(resolver([]), false)).err?.code, "ENOTFOUND");
});

/** A fake https.request: records the options and answers with a scripted response. */
function fakeRequest(script: { status?: number; headers?: Record<string, string>; chunks?: string[]; neverEnds?: boolean; failWith?: any }) {
  const seen: any = {};
  const request: any = (opts: any, cb: (res: any) => void) => {
    seen.opts = opts;
    const req: any = new EventEmitter();
    req.end = () => {
      if (script.failWith) return setImmediate(() => req.emit("error", script.failWith));
      const res: any = new EventEmitter();
      res.statusCode = script.status ?? 200; res.headers = script.headers ?? { "content-type": "text/html" };
      res.resume = () => { seen.resumed = true; }; res.destroy = () => { seen.destroyed = true; setImmediate(() => res.emit("close")); };
      setImmediate(() => { cb(res); for (const c of script.chunks ?? []) res.emit("data", Buffer.from(c)); if (!script.neverEnds) res.emit("end"); });
    };
    return req;
  };
  return { request, seen };
}
const init = () => ({ signal: new AbortController().signal, headers: { accept: "text/html" } });

test("a normal page: right options, uncompressed, body returned", async () => {
  const { request, seen } = fakeRequest({ chunks: ["<p>he", "llo</p>"] });
  const f = createSafeFetch({ request, resolve: resolver(["93.184.216.34"]) });
  const res = await f("https://example.com/rules?a=1", init());
  assert.equal(res.status, 200); assert.equal(res.headers.get("Content-Type"), "text/html");
  assert.equal(await res.text(), "<p>hello</p>");
  assert.equal(seen.opts.hostname, "example.com"); assert.equal(seen.opts.port, 443); assert.equal(seen.opts.path, "/rules?a=1");
  assert.equal(seen.opts.headers["accept-encoding"], "identity"); assert.equal(typeof seen.opts.lookup, "function");
});

test("the body is cut at the cap even when the server never stops", async () => {
  const { request, seen } = fakeRequest({ chunks: ["a".repeat(600), "b".repeat(600), "c".repeat(600)], neverEnds: true });
  const res = await createSafeFetch({ request, maxBytes: 1000 })("https://example.com/", init());
  const text = await res.text();
  assert.equal(text.length, 1000); assert.equal(text.slice(-1), "b");
  assert.equal(seen.destroyed, true);
});

test("redirects and errors are handed back unread (the caller re-checks the target)", async () => {
  const r301 = fakeRequest({ status: 301, headers: { location: "https://other.example/x" } });
  const res = await createSafeFetch({ request: r301.request })("https://example.com/", init());
  assert.equal(res.status, 301); assert.equal(res.headers.get("location"), "https://other.example/x"); assert.equal(await res.text(), ""); assert.equal(r301.seen.resumed, true);
  const r500 = fakeRequest({ status: 503 });
  assert.equal((await createSafeFetch({ request: r500.request })("https://example.com/", init())).status, 503);
});

test("only https, valid URLs; connection errors become plain messages", async () => {
  const f = createSafeFetch({ request: fakeRequest({}).request });
  await assert.rejects(f("http://example.com/", init()), /Only https/);
  await assert.rejects(f("not a url", init()), /not a valid web address/);
  await assert.rejects(createSafeFetch({ request: fakeRequest({ failWith: Object.assign(new Error("That address is not public."), { code: "EPRIVATE" }) }).request })("https://example.com/", init()), /not public/);
  await assert.rejects(createSafeFetch({ request: fakeRequest({ failWith: Object.assign(new Error("boom"), { code: "ECONNRESET" }) }).request })("https://example.com/", init()), /could not be reached/);
  await assert.rejects(createSafeFetch({ request: fakeRequest({ failWith: Object.assign(new Error("aborted"), { name: "AbortError" }) }).request })("https://example.com/", init()), /took too long/);
});

test("IPv6 literals lose their brackets for the socket", async () => {
  const { request, seen } = fakeRequest({ chunks: ["x"] });
  await (await createSafeFetch({ request })("https://[2606:2800:220:1::1]/", init())).text();
  assert.equal(seen.opts.hostname, "2606:2800:220:1::1");
});
