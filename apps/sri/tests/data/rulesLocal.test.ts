import { test } from "node:test";
import assert from "node:assert/strict";
import { readRulesLocal, GEMINI_RULES_URL } from "../../src/data/rulesLocal.ts";
import { createLocalApp } from "../../src/data/localApp.ts";
import type { HttpRequest, HttpResponse, Transport } from "../../src/server/net.ts";

const KEY = "AIzaSyA-test_key_0123456789abcdefghijk"; // shape only: 39 characters, nothing real
const NOW = Date.UTC(2026, 9, 19, 12, 30, 0);
const res = (body: unknown, status = 200): HttpResponse => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  json: async () => (typeof body === "string" ? JSON.parse(body) : body),
});
const PAGE = "<html><body><h1>Trading objectives</h1><p>" + "Profit target 8 percent. Daily loss limit 4 percent. Max drawdown 8 percent trailing. ".repeat(12) + "</p></body></html>";
const MODEL_REPLY = {
  candidates: [{ content: { parts: [{ text: JSON.stringify({ firm: "Acme Funding", plans: [{ planName: "2-Step", steps: 2, accountSize: 50000, profitTargetPct: 8, dailyLossPct: 4, maxDrawdownPct: 8, drawdownType: "trailing", profitSplitPct: 80, otherRules: ["No trading during red-folder news"] }] }) }] } }],
};

/** A transport that serves one web page and the Gemini endpoint, and records every request. */
function fakeNet(opts: { page?: () => HttpResponse; gemini?: (req: HttpRequest) => HttpResponse } = {}) {
  const seen: HttpRequest[] = [];
  const transport: Transport = async (req) => {
    seen.push(req);
    if (req.url.startsWith("https://generativelanguage.googleapis.com/")) return (opts.gemini ?? (() => res(MODEL_REPLY)))(req);
    return (opts.page ?? (() => res(PAGE)))();
  };
  return { transport, seen };
}

test("without a valid Gemini key nothing is fetched and the answer says so", async () => {
  const net = fakeNet();
  for (const key of [undefined, "", "short", "has spaces in it which is not a key at all 12345"]) {
    const r: any = await readRulesLocal({ transport: net.transport }, { url: "https://firm.example/rules" }, key);
    assert.equal(r.status, 400);
    assert.equal(r.body.needKey, true);
  }
  assert.equal(net.seen.length, 0);
});

test("a rules page is read on the phone: page fetched natively, text sent to Gemini with the user's key in a header", async () => {
  const net = fakeNet();
  const r: any = await readRulesLocal({ transport: net.transport }, { url: "https://firm.example/rules" }, KEY);
  assert.equal(r.status, 200);
  assert.equal(r.body.success, true);
  assert.equal(r.body.firm, "Acme Funding");
  assert.equal(r.body.plans.length, 1);
  assert.equal(r.body.plans[0].dailyLossPct, 4);
  assert.equal(r.body.plans[0].drawdownType, "trailing");
  assert.equal(r.body.sourceUrl, "https://firm.example/rules");

  const pageReq = net.seen[0];
  assert.equal(pageReq.url, "https://firm.example/rules");
  const gem = net.seen.find((q) => q.url.startsWith(GEMINI_RULES_URL))!;
  assert.equal(gem.method, "POST");
  assert.equal(gem.headers!["x-goog-api-key"], KEY);
  assert.ok(!gem.url.includes(KEY), "the key never goes into the URL");
  const sent = JSON.stringify(gem.json);
  assert.match(sent, /Daily loss limit 4 percent/, "the page text is what the model reads");
  assert.match(sent, /DATA/, "the instructions tell the model the page is data");
});

test("addresses that are not public https pages are refused before any request", async () => {
  const net = fakeNet();
  for (const bad of ["http://firm.example/rules", "https://localhost/x", "https://192.168.1.10/admin", "https://127.0.0.1/", "https://user:pw@firm.example/", "ftp://firm.example", "not a url", ""]) {
    const r: any = await readRulesLocal({ transport: net.transport }, { url: bad }, KEY);
    assert.equal(r.body.success, false, bad);
    assert.ok(typeof r.body.error === "string" && r.body.error.length > 5, bad);
  }
  assert.equal(net.seen.length, 0, "no request left the phone for any of them");
});

test("an almost empty page and a failing website give a clear reason, and Gemini is not asked", async () => {
  const empty = fakeNet({ page: () => res("<html><body><p>Loading...</p></body></html>") });
  const a: any = await readRulesLocal({ transport: empty.transport }, { url: "https://firm.example/" }, KEY);
  assert.equal(a.body.success, false);
  assert.match(a.body.error, /almost no readable text/);
  assert.ok(!empty.seen.some((q) => q.url.startsWith(GEMINI_RULES_URL)));

  const down = fakeNet({ page: () => res("nope", 404) });
  const b: any = await readRulesLocal({ transport: down.transport }, { url: "https://firm.example/" }, KEY);
  assert.equal(b.body.success, false);
  assert.match(b.body.error, /answered with an error \(404\)/);
});

test("Gemini problems are explained in plain words (bad key, quota, outage)", async () => {
  const run = async (status: number, msg = "x") => {
    const net = fakeNet({ gemini: () => res({ error: { message: msg } }, status) });
    return (await readRulesLocal({ transport: net.transport }, { url: "https://firm.example/rules" }, KEY)) as any;
  };
  assert.match((await run(403, "API key not valid")).body.error, /Google did not accept this GEMINI_API_KEY/);
  assert.match((await run(400, "API key not valid. Please pass a valid API key.")).body.error, /Google did not accept/);
  assert.match((await run(429, "quota")).body.error, /free limit is used up/);
  assert.match((await run(503, "overloaded")).body.error, /did not answer/);
});

test("the fast call is tried first and a plain call is the fallback", async () => {
  let n = 0;
  const net = fakeNet({
    gemini: (req) => {
      n++;
      const cfg = (req.json as any).generationConfig;
      return cfg.thinkingConfig ? res({ error: { message: "thinkingConfig not supported" } }, 400) : res(MODEL_REPLY);
    },
  });
  const r: any = await readRulesLocal({ transport: net.transport }, { url: "https://firm.example/rules" }, KEY);
  assert.equal(r.body.success, true);
  assert.equal(n, 2);
});

test("a model that answers with nothing useful never produces invented rules", async () => {
  const net = fakeNet({ gemini: () => res({ candidates: [{ content: { parts: [{ text: JSON.stringify({ firm: "X", plans: [{ planName: "Nothing", otherRules: [] }] }) }] } }] }) });
  const r: any = await readRulesLocal({ transport: net.transport }, { url: "https://firm.example/rules" }, KEY);
  assert.equal(r.body.success, false);
  assert.match(r.body.error, /No challenge rules were found/);
});

test("the on-phone app answers POST /api/rules/read with the user's key from the header", async () => {
  const net = fakeNet();
  const app = createLocalApp({ transport: net.transport, now: () => NOW });
  const ok: any = await app.handle("/api/rules/read", { method: "POST", headers: { "Content-Type": "application/json", "X-Gemini-Key": KEY }, body: JSON.stringify({ url: "https://firm.example/rules" }) });
  assert.equal(ok.handled, true);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.success, true);

  const noKey: any = await app.handle("/api/rules/read", { method: "POST", headers: {}, body: JSON.stringify({ url: "https://firm.example/rules" }) });
  assert.equal(noKey.status, 400);
  assert.equal(noKey.body.needKey, true);

  const badBody: any = await app.handle("/api/rules/read", { method: "POST", headers: { "x-gemini-key": KEY }, body: "{not json" });
  assert.equal(badBody.status, 400);
});

test("GET on a POST-only path, and POST on an unknown path, are 'not served on this device'", async () => {
  const app = createLocalApp({ transport: async () => res({}, 503), now: () => NOW });
  assert.equal((await app.handle("/api/rules/read")).handled, false);
  assert.equal((await app.handle("/api/chat", { method: "POST", body: "{}" })).handled, false);
});
