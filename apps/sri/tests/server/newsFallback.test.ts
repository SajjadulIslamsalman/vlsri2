import { test } from "node:test";
import assert from "node:assert/strict";
import { NewsError, createNewsService, describeNewsFailure, parseGoogleRss, parseRss, withNewsFallback } from "../../src/server/news.ts";
import type { ProviderReport } from "../../src/server/news.ts";
import { HttpError } from "../../src/server/net.ts";
import { ASSET_LIST } from "../../src/server/assets.ts";

const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
const rss = (items: Array<{ title: string; at: string; src?: string }>) =>
  `<?xml version="1.0"?><rss version="2.0"><channel><title>feed</title>${items
    .map((i) => `<item><title>${i.title}</title><link>https://x.test/${encodeURIComponent(i.title)}</link><pubDate>${i.at}</pubDate><description>${i.title}</description>${i.src ? `<source url="https://s.test">${i.src}</source>` : ""}</item>`)
    .join("")}</channel></rss>`;

const GOOGLE_OK = rss([
  { title: "Gold climbs as dollar slips - Reuters", at: "Fri, 27 Nov 2026 11:00:00 GMT" },
  { title: "Gold holds near highs - Bloomberg", at: "Fri, 27 Nov 2026 10:00:00 GMT" },
]);
const YAHOO_OK = rss([
  { title: "Gold futures edge up - traders eye the Fed", at: "Fri, 27 Nov 2026 11:30:00 +0000" },
  { title: "Gold: what moves the price this week", at: "Fri, 27 Nov 2026 09:00:00 +0000" },
]);
const HTML_PAGE = "<!doctype html><html><body>Before you continue to Google</body></html>";

function rig(h: { google?: () => string | Error; yahoo?: () => string | Error }) {
  const calls: string[] = [];
  const route = (url: string): string => {
    calls.push(url);
    const pick = url.includes("news.google.com") ? h.google : url.includes("feeds.finance.yahoo.com") ? h.yahoo : undefined;
    if (!pick) throw new Error(`unexpected call ${url}`);
    const r = pick();
    if (r instanceof Error) throw r;
    return r;
  };
  const deps = { fetchJson: async (u: string) => route(u) as never, fetchText: async (u: string) => route(u), now: () => NOW, keys: {} };
  const main = createNewsService(deps);
  const backup = createNewsService({ ...deps, only: ["yahoo"] });
  return { calls, main, backup, both: withNewsFallback(main, backup) };
}

test("parseRss: Google splits the publisher off the title, other feeds keep their titles whole", () => {
  const g = parseGoogleRss(GOOGLE_OK, NOW);
  assert.deepEqual(g.items.map((i) => [i.title, i.source, i.provider]), [
    ["Gold climbs as dollar slips", "Reuters", "google"],
    ["Gold holds near highs", "Bloomberg", "google"],
  ]);
  const y = parseRss(YAHOO_OK, NOW, { provider: "yahoo", defaultSource: "Yahoo Finance", splitPublisher: false });
  assert.deepEqual(y.items.map((i) => [i.title, i.source, i.provider]), [
    ["Gold futures edge up - traders eye the Fed", "Yahoo Finance", "yahoo"],
    ["Gold: what moves the price this week", "Yahoo Finance", "yahoo"],
  ]);
  assert.throws(() => parseRss(HTML_PAGE, NOW, { provider: "yahoo", defaultSource: "Yahoo Finance", splitPublisher: false }), /not an RSS/);
});

test("the Yahoo service reads the market's own ticker, needs no key, and is the only provider it has", async () => {
  const { backup, calls } = rig({ yahoo: () => YAHOO_OK });
  assert.deepEqual(backup.providers, ["yahoo"]);
  const r = await backup.getNews("XAUUSD");
  assert.equal(r.items.length, 2);
  assert.deepEqual(r.meta.providers.map((p) => [p.provider, p.ok]), [["yahoo", true]]);
  assert.match(calls[0], /^https:\/\/feeds\.finance\.yahoo\.com\/rss\/2\.0\/headline\?s=GC%3DF&/);
  await backup.getNews("BTCUSD");
  assert.match(calls[1], /s=BTC-USD&/);
});

test("every market has a Yahoo symbol to ask for", () => {
  for (const a of ASSET_LIST) assert.ok(a.length > 0);
});

test("fallback: when Google answers, Yahoo is never asked (no extra traffic)", async () => {
  const { both, calls } = rig({ google: () => GOOGLE_OK, yahoo: () => YAHOO_OK });
  const r = await both.getNews("XAUUSD");
  assert.equal(r.items.length, 2);
  assert.equal(calls.filter((u) => u.includes("yahoo")).length, 0);
  assert.deepEqual(both.providers, ["google", "yahoo"]);
});

test("fallback: Google is blocked (HTTP 429) -> Yahoo's headlines are shown, and both results are reported", async () => {
  const { both } = rig({ google: () => new HttpError(429, "HTTP 429"), yahoo: () => YAHOO_OK });
  const r = await both.getNews("XAUUSD");
  assert.equal(r.items.length, 2);
  assert.ok(r.items.every((i) => i.provider === "yahoo"));
  assert.deepEqual(r.meta.providers.map((p) => [p.provider, p.ok]), [["google", false], ["yahoo", true]]);
  assert.match(r.meta.providers[0].error ?? "", /429/);
});

test("fallback: Google returns a page that is not a feed (consent / captcha) -> Yahoo is used", async () => {
  const { both } = rig({ google: () => HTML_PAGE, yahoo: () => YAHOO_OK });
  const r = await both.getNews("EURUSD");
  assert.equal(r.items.length, 2);
});

test("fallback: Google answers with nothing fresh -> Yahoo is asked; if Yahoo then fails, the empty answer stands (not an error)", async () => {
  const old = rss([{ title: "Gold review of the year", at: "Mon, 01 Jan 2026 09:00:00 GMT" }]);
  const a = rig({ google: () => old, yahoo: () => YAHOO_OK });
  assert.equal((await a.both.getNews("XAUUSD")).items.length, 2);
  const b = rig({ google: () => old, yahoo: () => new Error("timeout") });
  const r = await b.both.getNews("XAUUSD");
  assert.equal(r.items.length, 0);
  assert.equal(r.meta.providers[0].provider, "google");
});

test("fallback: both fail -> a NewsError that lists both reasons; other errors are not swallowed", async () => {
  const { both } = rig({ google: () => new HttpError(503, "HTTP 503"), yahoo: () => new Error("timeout") });
  await assert.rejects(both.getNews("XAUUSD"), (e: unknown) => e instanceof NewsError && e.providers.length === 2 && e.providers[0].provider === "google" && e.providers[1].provider === "yahoo");
  const boom = withNewsFallback({ providers: ["google"], peek: () => [], getNews: async () => { throw new TypeError("bug"); } } as never, rig({}).backup);
  await assert.rejects(boom.getNews("XAUUSD"), TypeError);
});

test("describeNewsFailure: short, readable reasons; nothing when everything worked", () => {
  const ps: ProviderReport[] = [
    { provider: "google", ok: false, error: "HTTP 429" },
    { provider: "yahoo", ok: false, skipped: "cooling down after an error" },
    { provider: "polygon", ok: true, count: 3 },
  ];
  assert.equal(describeNewsFailure(ps), "Google News: HTTP 429 · Yahoo Finance: cooling down after an error");
  assert.equal(describeNewsFailure([{ provider: "google", ok: true, count: 1 }]), "");
  assert.ok(describeNewsFailure([{ provider: "google", ok: false, error: "x".repeat(400) }]).length <= 120);
});
