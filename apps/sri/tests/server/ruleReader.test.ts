import { test } from "node:test";
import assert from "node:assert/strict";
import { isPrivateIp, parsePublicUrl, assertPublicUrl, fetchPage, htmlToText, parseRules, readFundedRules, type PageDeps } from "../../src/server/ruleReader.ts";

test("private, loopback, link-local and odd addresses are refused; public ones are not", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.5", "172.16.0.1", "172.31.255.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "224.0.0.1", "not-an-ip", "999.1.1.1"]) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ["8.8.8.8", "1.1.1.1", "104.16.0.1", "172.32.0.1", "2606:4700::1111"]) assert.equal(isPrivateIp(ip), false, ip);
});

test("address checks: https only, no login in the link, normal port, no local names", () => {
  for (const bad of ["http://example.com", "ftp://example.com", "https://user:pw@example.com", "https://example.com:8443", "https://localhost/x", "https://intranet", "https://x.internal/a", "file:///etc/passwd", "javascript:alert(1)", "", "example.com"]) assert.throws(() => parsePublicUrl(bad), undefined as any, bad);
  assert.equal(parsePublicUrl("https://example.com/rules?a=1").hostname, "example.com");
});

test("a name that resolves to a private address is refused (even if one of several is public)", async () => {
  await assert.rejects(assertPublicUrl("https://evil.example", async () => ["8.8.8.8", "10.0.0.1"]));
  await assert.rejects(assertPublicUrl("https://evil.example", async () => []));
  await assert.rejects(assertPublicUrl("https://127.0.0.1/", async () => ["8.8.8.8"]));
  assert.ok(await assertPublicUrl("https://ok.example/p", async () => ["93.184.216.34"]));
});

const page = (status: number, body: string, headers: Record<string, string> = { "content-type": "text/html" }) => ({ status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => body });

test("redirects are followed but every hop is re-checked", async () => {
  const lookup = async (h: string) => (h === "evil.example" ? ["10.0.0.9"] : ["93.184.216.34"]);
  const deps = (f: PageDeps["fetch"]): PageDeps => ({ lookup, fetch: f });
  assert.equal(await fetchPage("https://a.example/", deps(async (u) => (u.includes("a.example") ? page(302, "", { location: "https://b.example/x" }) : page(200, "hello")))), "hello");
  await assert.rejects(fetchPage("https://a.example/", deps(async () => page(302, "", { location: "https://evil.example/" }))), /not public/);
  await assert.rejects(fetchPage("https://a.example/", deps(async () => page(302, "", { location: "http://169.254.169.254/" }))));
  await assert.rejects(fetchPage("https://a.example/", deps(async () => page(302, "", { location: "https://a.example/" }))), /too many/);
  await assert.rejects(fetchPage("https://a.example/", deps(async () => page(500, "x"))), /error/);
  await assert.rejects(fetchPage("https://a.example/", deps(async () => page(200, "x", { "content-type": "application/pdf" }))), /not a web page/);
});

test("html becomes readable text: scripts and styles dropped, entities decoded", () => {
  const t = htmlToText("<html><style>a{}</style><script>evil()</script><h1>Rules</h1><p>Daily loss &amp; drawdown: 5&nbsp;%</p><li>Max 10%</li><!-- c --></html>");
  assert.match(t, /Rules/); assert.match(t, /Daily loss & drawdown: 5 %/); assert.match(t, /Max 10%/);
  assert.doesNotMatch(t, /evil|a\{\}|<|>/);
});

test("model output is cleaned: bad numbers become null, text is cut, unknown drawdown type is 'unknown'", () => {
  const r = parseRules("```json\n" + JSON.stringify({ firm: "Acme", accountSize: "$100,000", profitTargetPct: "10%", dailyLossPct: 500, maxDrawdownPct: 10, drawdownType: "weird", minTradingDays: -3, profitSplitPct: 80, newsRule: "x".repeat(900), weekendRule: "null", otherRules: ["a", 5, "b", ...Array(20).fill("c")] }) + "\n```");
  assert.equal(r.firm, "Acme"); assert.equal(r.accountSize, 100000); assert.equal(r.profitTargetPct, 10);
  assert.equal(r.dailyLossPct, null); assert.equal(r.minTradingDays, null); assert.equal(r.drawdownType, "unknown");
  assert.equal(r.newsRule!.length, 300); assert.equal(r.weekendRule, null); assert.equal(r.otherRules.length, 10);
  assert.throws(() => parseRules("not json"));
  assert.throws(() => parseRules("[1,2]"));
});

test("end to end with fakes: empty page, no-rules page and a good page", async () => {
  const base = { lookup: async () => ["93.184.216.34"], fetch: async () => page(200, "<p>" + "Trading objectives and rules. ".repeat(30) + "</p>") };
  const good = await readFundedRules("https://firm.example/rules", { ...base, ask: async () => JSON.stringify({ firm: "Firm", accountSize: 50000, profitTargetPct: 8, dailyLossPct: 4, maxDrawdownPct: 8, drawdownType: "trailing", otherRules: [] }) });
  assert.equal(good.rules.drawdownType, "trailing"); assert.equal(good.sourceUrl, "https://firm.example/rules");
  await assert.rejects(readFundedRules("https://firm.example/", { ...base, ask: async () => JSON.stringify({ firm: "Firm", otherRules: [] }) }), /No challenge rules/);
  await assert.rejects(readFundedRules("https://firm.example/", { ...base, fetch: async () => page(200, "<p>short</p>"), ask: async () => "{}" }), /almost no readable text/);
});

import { parsePlans } from "../../src/server/ruleReader.ts";
test("parsePlans: several account types with sizes, junk is dropped", () => {
  const plans = parsePlans(JSON.stringify({ firm: "Acme", plans: [
    { planName: "2-Step", steps: 2, accountSizes: [100000, 5000, 5000, "x", -5], profitTargetPct: 8, phase2TargetPct: 5, dailyLossPct: 5, maxDrawdownPct: 10, drawdownType: "static", otherRules: ["No hedging"] },
    { planName: "Instant", steps: 0, accountSizes: [10000], dailyLossPct: 3, maxDrawdownPct: 6, drawdownType: "trailing" },
    "junk",
  ] }));
  assert.equal(plans.length, 2);
  assert.deepEqual(plans[0].accountSizes, [5000, 100000]);
  assert.equal(plans[0].accountSize, 5000);
  assert.equal(plans[0].firm, "Acme");
  assert.equal(plans[1].steps, 0);
  assert.equal(plans[1].drawdownType, "trailing");
  assert.equal(parsePlans(JSON.stringify({ firm: "X", dailyLossPct: 4 })).length, 1); // old single-object reply still works
  assert.throws(() => parsePlans("not json"), /could not be read/);
});
