import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NewsError,
  cleanText,
  createNewsService,
  decodeEntities,
  fromFinnhub,
  fromNewsApi,
  fromPolygon,
  isRelevant,
  mergeNews,
  parseGoogleRss,
  parseNewsQuery,
  relativeTime,
  titleKey,
  toIsoTimestamp,
  toLegacy,
} from "../../src/server/news.ts";
import type { NewsItem } from "../../src/server/news.ts";
import { HttpError } from "../../src/server/net.ts";
import { fakeClock } from "./helpers.ts";

const NOW = Date.UTC(2026, 9, 19, 12, 30, 0);
const iso = (h: number, m = 0) => new Date(Date.UTC(2026, 9, 19, h, m)).toISOString();

// ── time + text helpers ──────────────────────────────────────────────────────

test("toIsoTimestamp: ISO, offsets, RFC-822, unix seconds / milliseconds, numeric strings", () => {
  assert.equal(toIsoTimestamp("2026-10-19T11:45:00Z", NOW), "2026-10-19T11:45:00.000Z");
  assert.equal(toIsoTimestamp("2026-10-19T13:45:00+02:00", NOW), "2026-10-19T11:45:00.000Z");
  assert.equal(toIsoTimestamp("Mon, 19 Oct 2026 11:45:00 GMT", NOW), "2026-10-19T11:45:00.000Z");
  assert.equal(toIsoTimestamp("Mon, 19 Oct 2026 07:45:00 -0400", NOW), "2026-10-19T11:45:00.000Z");
  const sec = Date.UTC(2026, 9, 19, 11, 45) / 1000;
  assert.equal(toIsoTimestamp(sec, NOW), "2026-10-19T11:45:00.000Z");
  assert.equal(toIsoTimestamp(sec * 1000, NOW), "2026-10-19T11:45:00.000Z");
  assert.equal(toIsoTimestamp(String(sec), NOW), "2026-10-19T11:45:00.000Z");
  assert.equal(toIsoTimestamp(String(sec * 1000), NOW), "2026-10-19T11:45:00.000Z");
  assert.equal(toIsoTimestamp("2026-10-19", NOW), "2026-10-19T00:00:00.000Z");
});

test("toIsoTimestamp: a string without a zone is UTC, never the server's local time", () => {
  assert.equal(toIsoTimestamp("2026-10-19T09:15:00", NOW), "2026-10-19T09:15:00.000Z");
  assert.equal(toIsoTimestamp("2026-10-19 09:15:00", NOW), "2026-10-19T09:15:00.000Z");
  assert.equal(toIsoTimestamp("2026-10-19 09:15", NOW), "2026-10-19T09:15:00.000Z");
});

test("toIsoTimestamp: untrustworthy timestamps become null", () => {
  for (const bad of [null, undefined, "", "   ", "soon", "32 Foo 2026", NaN, Infinity, {}, [], true, "2026-13-45T00:00:00Z"]) {
    assert.equal(toIsoTimestamp(bad, NOW), null, String(bad));
  }
  assert.equal(toIsoTimestamp("1999-12-31T23:59:59Z", NOW), null, "before 2000");
  assert.equal(toIsoTimestamp(0, NOW), null);
  assert.equal(toIsoTimestamp("2026-10-20T12:30:00Z", NOW), null, "a day in the future");
  assert.equal(toIsoTimestamp(iso(12, 35), NOW), iso(12, 35), "5 minutes ahead is tolerated clock skew");
  assert.equal(toIsoTimestamp(iso(12, 36), NOW), null, "6 minutes ahead is not");
});

test("relativeTime is computed against the given clock", () => {
  const t = iso(12, 0);
  const at = (min: number) => relativeTime(t, Date.UTC(2026, 9, 19, 12, min));
  assert.equal(at(0), "just now");
  assert.equal(relativeTime(iso(12, 0), Date.UTC(2026, 9, 19, 11, 59)), "just now", "slightly ahead of our clock");
  assert.equal(relativeTime(t, Date.UTC(2026, 9, 19, 12, 0, 59)), "just now");
  assert.equal(at(1), "1 min ago");
  assert.equal(at(59), "59 min ago");
  assert.equal(relativeTime(t, Date.UTC(2026, 9, 19, 13, 0)), "1 h ago");
  assert.equal(relativeTime(t, Date.UTC(2026, 9, 20, 11, 59)), "23 h ago");
  assert.equal(relativeTime(t, Date.UTC(2026, 9, 20, 12, 0)), "1 d ago");
  assert.equal(relativeTime(t, Date.UTC(2026, 9, 21, 13, 0)), "2 d ago");
  assert.equal(relativeTime("garbage", NOW), "time unknown");
});

test("decodeEntities / cleanText", () => {
  assert.equal(decodeEntities("Fed &amp; ECB &lt;talks&gt; &quot;hold&quot; it&#39;s &#x27;ok&#x27; a&nbsp;b"), `Fed & ECB <talks> "hold" it's 'ok' a b`);
  assert.equal(decodeEntities("&foo; &#0; &#1114112; &#xZZ;"), "&foo; &#0; &#1114112; &#xZZ;", "unknown or invalid entities stay as written");
  assert.equal(cleanText("<![CDATA[Gold &amp; <b>silver</b>\n  rally]]>"), "Gold & silver rally");
  assert.equal(cleanText("&lt;a href=&quot;x&quot;&gt;Headline&lt;/a&gt;&nbsp;&nbsp;&lt;font&gt;Reuters&lt;/font&gt;"), "Headline Reuters");
  assert.equal(cleanText("  plain   text \n "), "plain text");
  // inline tags leave no gap before punctuation; block tags separate words
  assert.equal(cleanText("priced in <b>lower rates</b>."), "priced in lower rates.");
  assert.equal(cleanText("Gold<br>Silver<p>Platinum</p>Palladium"), "Gold Silver Platinum Palladium");
  // a bare "<" or ">" in the text is not a tag and must not swallow what lies between
  assert.equal(cleanText("Yields at 4.2% < 5% and > 3% target"), "Yields at 4.2% < 5% and > 3% target");
  assert.equal(cleanText("I <3 gold"), "I <3 gold");
});

test("titleKey ignores case, punctuation and ampersands but keeps word order", () => {
  assert.equal(titleKey("Gold Rises, as Dollar FALLS!"), titleKey("gold rises as dollar falls"));
  assert.equal(titleKey("Fed & ECB"), titleKey("Fed and ECB"));
  assert.notEqual(titleKey("Gold rises as dollar falls"), titleKey("Gold falls as dollar rises"));
  assert.equal(titleKey("  --  "), "");
  assert.notEqual(titleKey("সোনার দাম বাড়ছে"), "");
});

// ── provider normalisers ─────────────────────────────────────────────────────

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>
<generator>NFE/5.0</generator><title>"gold price" OR XAUUSD - Google News</title><language>en-US</language>
<item>
<title>Gold slips as dollar firms ahead of Fed minutes - Reuters</title>
<link>https://news.google.com/rss/articles/CBMiAAA?oc=5</link>
<guid isPermaLink="false">CBMiAAA</guid>
<pubDate>Mon, 19 Oct 2026 11:45:00 GMT</pubDate>
<description>&lt;a href="https://news.google.com/rss/articles/CBMiAAA?oc=5" target="_blank"&gt;Gold slips as dollar firms ahead of Fed minutes&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;Reuters&lt;/font&gt;</description>
<source url="https://www.reuters.com">Reuters</source>
</item>
<item>
<title><![CDATA[Gold &amp; silver rally as Fed&#39;s Powell hints at cuts - Bloomberg]]></title>
<link>https://news.google.com/rss/articles/CBMiBBB?oc=5</link>
<pubDate>Mon, 19 Oct 2026 10:05:00 GMT</pubDate>
<description><![CDATA[Bullion extended gains for a third session as traders priced in <b>lower rates</b>.]]></description>
<source url="https://www.bloomberg.com">Bloomberg</source>
</item>
<item>
<title>Gold - the new safe haven? - FXStreet</title>
<link>https://news.google.com/rss/articles/CBMiCCC?oc=5</link>
<pubDate>Sun, 18 Oct 2026 22:00:00 GMT</pubDate>
<description></description>
</item>
<item>
<title>Headline with an unusable date for gold</title>
<link>https://news.google.com/rss/articles/CBMiDDD?oc=5</link>
<pubDate>sometime last week</pubDate>
</item>
<item>
<title>Headline dated in the future for gold - Somewhere</title>
<link>https://news.google.com/rss/articles/CBMiEEE?oc=5</link>
<pubDate>Tue, 20 Oct 2026 12:30:00 GMT</pubDate>
</item>
<item>
<title></title>
<pubDate>Mon, 19 Oct 2026 11:00:00 GMT</pubDate>
</item>
</channel></rss>`;

test("parseGoogleRss: titles, publishers, links, real timestamps, summaries", () => {
  const { items, rejected } = parseGoogleRss(RSS, NOW);
  assert.equal(items.length, 3);
  assert.equal(rejected, 3, "bad date, future date, empty title");

  const [a, b, c] = items;
  assert.equal(a.title, "Gold slips as dollar firms ahead of Fed minutes");
  assert.equal(a.source, "Reuters");
  assert.equal(a.publishedAt, "2026-10-19T11:45:00.000Z");
  assert.equal(a.url, "https://news.google.com/rss/articles/CBMiAAA?oc=5");
  assert.equal(a.summary, "", "Google's description only repeats headline + publisher");
  assert.equal(a.provider, "google");
  assert.match(a.id, /^google:[0-9a-f]{8}$/);

  assert.equal(b.title, "Gold & silver rally as Fed's Powell hints at cuts");
  assert.equal(b.source, "Bloomberg");
  assert.equal(b.summary, "Bullion extended gains for a third session as traders priced in lower rates.");

  assert.equal(c.title, "Gold - the new safe haven?", "only the LAST ' - ' separates the publisher");
  assert.equal(c.source, "FXStreet");
  assert.equal(c.publishedAt, "2026-10-18T22:00:00.000Z");
});

test("parseGoogleRss: not RSS (e.g. a consent / error page) is an error, not an empty list", () => {
  assert.throws(() => parseGoogleRss("<html><body>Before you continue</body></html>", NOW), /not an RSS/);
  assert.throws(() => parseGoogleRss("", NOW), /not an RSS/);
  assert.deepEqual(parseGoogleRss("<rss><channel></channel></rss>", NOW), { items: [], rejected: 0 });
});

test("parseGoogleRss reads at most 100 items", () => {
  const one = (i: number) => `<item><title>Gold headline number ${i} - Pub</title><pubDate>Mon, 19 Oct 2026 11:00:00 GMT</pubDate></item>`;
  const xml = `<rss><channel>${Array.from({ length: 150 }, (_, i) => one(i)).join("")}</channel></rss>`;
  assert.equal(parseGoogleRss(xml, NOW).items.length, 100);
});

test("fromPolygon", () => {
  const ok = {
    status: "OK", count: 3, request_id: "r",
    results: [
      { id: "1", publisher: { name: "Investing.com" }, title: "Gold climbs on safe-haven demand", author: "A", published_utc: "2026-10-19T10:30:00Z", article_url: "https://x.test/1", tickers: ["C:XAUUSD"], description: "Spot gold rose 0.4%." },
      { id: "2", title: "Dollar index eases from two-month high", published_utc: "2026-10-19T09:00:00Z", article_url: "javascript:alert(1)", description: "" },
      { id: "3", title: "No timestamp on this gold story at all", article_url: "https://x.test/3" },
      { id: "4", title: "Bad timestamp on this gold story", published_utc: "yesterday-ish" },
    ],
  };
  const { items, rejected } = fromPolygon(ok, NOW);
  assert.equal(items.length, 2);
  assert.equal(rejected, 2);
  assert.deepEqual([items[0].source, items[0].url, items[0].publishedAt, items[0].summary], ["Investing.com", "https://x.test/1", "2026-10-19T10:30:00.000Z", "Spot gold rose 0.4%."]);
  assert.deepEqual([items[1].source, items[1].url], ["Polygon", null], "missing publisher gets a default; non-http links are dropped");

  assert.deepEqual(fromPolygon({ status: "OK", count: 0 }, NOW), { items: [], rejected: 0 });
  assert.throws(() => fromPolygon({ status: "ERROR", error: "Unknown API Key" }, NOW), /Polygon error: ERROR Unknown API Key/);
  assert.throws(() => fromPolygon({ status: "NOT_AUTHORIZED", message: "You are not entitled" }, NOW), /NOT_AUTHORIZED You are not entitled/);
  assert.throws(() => fromPolygon("nope", NOW), /unexpected/);
});

test("fromNewsApi", () => {
  const ok = {
    status: "ok", totalResults: 4,
    articles: [
      { source: { id: null, name: "Reuters" }, author: "x", title: "Gold edges up as traders eye Fed", description: "Gold prices edged up.", url: "https://n.test/a", publishedAt: "2026-10-19T08:00:00Z", content: "..." },
      { source: { id: null, name: "[Removed]" }, title: "[Removed]", description: "[Removed]", url: "https://removed.com", publishedAt: "2026-10-19T08:00:00Z" },
      { source: { name: "FXStreet" }, title: "Gold: a technical outlook for the week", publishedAt: "2026-10-12T08:00:00Z", url: "https://n.test/c" },
      { source: { name: "Blog" }, title: "Gold story with a broken timestamp", publishedAt: null },
    ],
  };
  const { items, rejected } = fromNewsApi(ok, NOW);
  assert.deepEqual(items.map((i) => i.source), ["Reuters", "FXStreet"]);
  assert.equal(rejected, 2);
  assert.equal(items[1].publishedAt, "2026-10-12T08:00:00.000Z", "old articles keep their REAL (old) time");
  assert.throws(() => fromNewsApi({ status: "error", code: "apiKeyInvalid", message: "Your API key is invalid or incorrect." }, NOW), /apiKeyInvalid Your API key is invalid/);
  assert.throws(() => fromNewsApi({ status: "error", code: "rateLimited", message: "limit" }, NOW), /rateLimited/);
  assert.throws(() => fromNewsApi(null, NOW), /unexpected/);
});

test("fromFinnhub: datetime is unix seconds", () => {
  const sec = Date.UTC(2026, 9, 19, 11, 0) / 1000;
  const ok = [
    { category: "forex", datetime: sec, headline: "Euro firms as ECB signals patience", id: 1, image: "", related: "", source: "MarketWatch", summary: "The euro rose.", url: "https://f.test/1" },
    { category: "forex", datetime: 0, headline: "Epoch-zero timestamp is junk", source: "X", url: "https://f.test/2" },
    { category: "forex", headline: "No datetime at all in this headline", source: "X" },
    "garbage",
  ];
  const { items, rejected } = fromFinnhub(ok, NOW);
  assert.equal(items.length, 1);
  assert.equal(rejected, 3);
  assert.deepEqual([items[0].title, items[0].source, items[0].publishedAt], ["Euro firms as ECB signals patience", "MarketWatch", "2026-10-19T11:00:00.000Z"]);
  assert.throws(() => fromFinnhub({ error: "API limit reached. Please try again later." }, NOW), /API limit reached/);
  assert.throws(() => fromFinnhub({ foo: 1 }, NOW), /unexpected/);
  assert.deepEqual(fromFinnhub([], NOW), { items: [], rejected: 0 });
});

// ── merge / relevance ────────────────────────────────────────────────────────

function item(over: Partial<NewsItem> & { title: string; publishedAt: string }): NewsItem {
  return { id: `x:${over.title}`, source: "S", url: null, summary: "", provider: "google", ...over };
}

test("mergeNews: exact duplicates collapse to the earliest report, filling its gaps from the twin", () => {
  const out = mergeNews(
    [
      item({ title: "Gold Rises, as Dollar FALLS!", publishedAt: iso(11, 0), source: "B", provider: "newsapi", summary: "details from B", url: "https://b" }),
      item({ title: "gold rises as dollar falls", publishedAt: iso(10, 0), source: "A", provider: "google" }),
    ],
    { nowMs: NOW, maxAgeMs: 86_400_000, limit: 10 },
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].publishedAt, iso(10, 0));
  assert.equal(out[0].source, "A");
  assert.equal(out[0].summary, "details from B");
  assert.equal(out[0].url, "https://b");
});

test("mergeNews never merges headlines that merely share words", () => {
  const out = mergeNews(
    [
      item({ title: "Gold rises as dollar falls", publishedAt: iso(11) }),
      item({ title: "Gold falls as dollar rises", publishedAt: iso(10) }),
    ],
    { nowMs: NOW, maxAgeMs: 86_400_000, limit: 10 },
  );
  assert.equal(out.length, 2);
});

test("mergeNews: age limit, future items, newest first, stable tie order, limit, no mutation", () => {
  const input = [
    item({ title: "B tie headline", publishedAt: iso(9, 0) }),
    item({ title: "A tie headline", publishedAt: iso(9, 0) }),
    item({ title: "Newest headline", publishedAt: iso(12, 0) }),
    item({ title: "Too old headline", publishedAt: "2026-10-15T00:00:00.000Z" }),
    item({ title: "From the future headline", publishedAt: iso(14, 0) }),
    item({ title: "Broken time headline", publishedAt: "not a date" }),
    item({ title: "!!!", publishedAt: iso(8, 0) }),
  ];
  const copy = JSON.parse(JSON.stringify(input));
  const out = mergeNews(input, { nowMs: NOW, maxAgeMs: 24 * 3_600_000, limit: 10 });
  assert.deepEqual(out.map((i) => i.title), ["Newest headline", "A tie headline", "B tie headline"]);
  assert.deepEqual(input, copy);
  assert.equal(mergeNews(input, { nowMs: NOW, maxAgeMs: 24 * 3_600_000, limit: 2 }).length, 2);
  assert.deepEqual(mergeNews(input, { nowMs: NOW, maxAgeMs: 24 * 3_600_000, limit: 0 }), []);
});

test("isRelevant matches whole words and phrases only", () => {
  const t = (title: string, asset: any, summary = "") => isRelevant({ title, summary }, asset);
  assert.equal(t("Gold slips as dollar firms", "XAUUSD"), true);
  assert.equal(t("GOLD slips", "XAUUSD"), true);
  assert.equal(t("Goldman Sachs raises targets", "XAUUSD"), false);
  assert.equal(t("Investors seek a safe haven", "XAUUSD"), true);
  assert.equal(t("Stocks rally on earnings", "XAUUSD", "while bullion lags"), true, "summary counts too");
  assert.equal(t("A new method for hedging", "ETHUSD"), false);
  assert.equal(t("Ethan Hawke stars in new film", "ETHUSD"), false);
  assert.equal(t("ETH rallies 5%", "ETHUSD"), true);
  assert.equal(t("Bitcoin hits a new high", "BTCUSD"), true);
  assert.equal(t("Bitcoin hits a new high", "ETHUSD"), false);
  assert.equal(t("Crypto markets rebound", "SOLUSD"), true);
  assert.equal(t("A solution for traders", "SOLUSD"), false);
  assert.equal(t("EUR/USD slips below 1.08", "EURUSD"), true);
  assert.equal(t("Yen weakens after BOJ meeting", "USDJPY"), true);
  assert.equal(t("Pound and yen move on central banks", "GBPJPY"), true);
  assert.equal(t("Oil prices climb", "EURUSD"), false);
});

test("toLegacy computes the relative time when called", () => {
  const it = item({ title: "Headline for legacy", publishedAt: iso(12, 0), source: "Reuters", summary: "s" });
  assert.deepEqual(toLegacy(it, Date.UTC(2026, 9, 19, 12, 5)), { title: "Headline for legacy", source: "Reuters", timeAgo: "5 min ago", summary: "s" });
  assert.equal(toLegacy(it, Date.UTC(2026, 9, 19, 15, 0)).timeAgo, "3 h ago");
});

test("parseNewsQuery", () => {
  assert.deepEqual(parseNewsQuery({ asset: "xauusd" }), { ok: true, asset: "XAUUSD", limit: 20, maxAgeHours: 72 });
  assert.deepEqual(parseNewsQuery({ asset: "BTCUSD", limit: "5", maxAgeHours: "6" }), { ok: true, asset: "BTCUSD", limit: 5, maxAgeHours: 6 });
  assert.equal((parseNewsQuery({ asset: "BTCUSD", limit: "500" }) as any).limit, 50);
  assert.equal((parseNewsQuery({ asset: "BTCUSD", limit: "0" }) as any).limit, 1);
  assert.equal((parseNewsQuery({ asset: "BTCUSD", maxAgeHours: "99999" }) as any).maxAgeHours, 336);
  for (const q of [{}, { asset: "NOPE" }, { asset: ["XAUUSD"] }, { asset: "XAUUSD", limit: "x" }, { asset: "XAUUSD", maxAgeHours: "x" }]) {
    assert.equal(parseNewsQuery(q).ok, false, JSON.stringify(q));
  }
});

// ── service ──────────────────────────────────────────────────────────────────

interface Rig {
  clock: ReturnType<typeof fakeClock>;
  calls: Array<{ kind: "json" | "text"; url: string; headers?: Record<string, string> }>;
  svc: ReturnType<typeof createNewsService>;
}

function rig(
  keys: { polygon?: string; newsapi?: string; finnhub?: string[] },
  handlers: { google?: () => string | Error; polygon?: () => unknown; newsapi?: () => unknown; finnhub?: (url: string) => unknown },
): Rig {
  const clock = fakeClock(NOW);
  const calls: Rig["calls"] = [];
  const route = (url: string, kind: "json" | "text", headers?: Record<string, string>) => {
    calls.push({ kind, url, headers });
    const pick = url.includes("news.google.com") ? handlers.google
      : url.includes("polygon.io") ? handlers.polygon
      : url.includes("newsapi.org") ? handlers.newsapi
      : url.includes("finnhub.io") ? (handlers.finnhub ? () => handlers.finnhub!(url) : undefined)
      : undefined;
    if (!pick) throw new Error(`unexpected call ${url}`);
    const r = pick();
    if (r instanceof Error) throw r;
    return r;
  };
  const svc = createNewsService({
    fetchJson: async (url, o) => route(url, "json", o?.headers),
    fetchText: async (url, o) => route(url, "text", o?.headers) as string,
    now: clock.now,
    keys,
  });
  return { clock, calls, svc };
}

const polygonOk = () => ({
  status: "OK",
  results: [{ id: "p1", publisher: { name: "Investing.com" }, title: "Gold climbs on safe-haven demand", published_utc: "2026-10-19T10:30:00Z", article_url: "https://p.test/1", description: "Spot gold rose." }],
});
const newsApiOk = () => ({
  status: "ok",
  articles: [
    { source: { name: "Reuters" }, title: "gold slips as dollar firms ahead of Fed minutes", description: "From NewsAPI.", url: "https://n.test/1", publishedAt: "2026-10-19T11:50:00Z" },
    { source: { name: "FXStreet" }, title: "Gold weekly outlook", description: "", url: "https://n.test/2", publishedAt: "2026-10-18T08:00:00Z" },
  ],
});

test("service: Google News alone works without any key and reports per-provider results", async () => {
  const { svc, calls } = rig({}, { google: () => RSS });
  assert.deepEqual(svc.providers, ["google"]);
  const r = await svc.getNews("XAUUSD");
  assert.deepEqual(r.items.map((i) => i.source), ["Reuters", "Bloomberg", "FXStreet"]);
  assert.ok(r.items.every((i, k) => k === 0 || Date.parse(r.items[k - 1].publishedAt) >= Date.parse(i.publishedAt)));
  assert.deepEqual(r.meta.providers, [{ provider: "google", ok: true, count: 3, rejected: 3 }]);
  assert.equal(r.meta.count, 3);
  assert.equal(r.meta.fetchedAt, new Date(NOW).toISOString());
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/news\.google\.com\/rss\/search\?q=gold%20price%20OR%20XAUUSD%20OR%20bullion&hl=en-US/);
});

test("service: providers are merged and de-duplicated; keys stay out of URLs where headers are supported", async () => {
  const { svc, calls } = rig(
    { polygon: "POLY_KEY", newsapi: "NEWS_KEY", finnhub: ["FH_KEY"] },
    {
      google: () => RSS,
      polygon: polygonOk,
      newsapi: newsApiOk,
      finnhub: () => [{ category: "general", datetime: Date.UTC(2026, 9, 19, 9, 0) / 1000, headline: "Gold demand hits a record in Asia", source: "CNBC", summary: "", url: "https://f.test/1" },
                      { category: "general", datetime: Date.UTC(2026, 9, 19, 9, 5) / 1000, headline: "Tech earnings beat estimates", source: "CNBC", summary: "", url: "https://f.test/2" }],
    },
  );
  const r = await svc.getNews("XAUUSD");
  const titles = r.items.map((i) => i.title.toLowerCase());
  assert.equal(titles.filter((t) => t.startsWith("gold slips as dollar firms")).length, 1, "same headline from Google and NewsAPI appears once");
  assert.ok(titles.includes("gold demand hits a record in asia"));
  assert.ok(!titles.includes("tech earnings beat estimates"), "general Finnhub feed is filtered by asset keywords");
  // the Google/NewsAPI duplicate keeps the EARLIER report (Google, 11:45) and NewsAPI's summary
  const dup = r.items.find((i) => i.title.toLowerCase().startsWith("gold slips"))!;
  assert.equal(dup.publishedAt, "2026-10-19T11:45:00.000Z");
  assert.equal(dup.summary, "From NewsAPI.");
  assert.deepEqual(r.meta.providers.map((p) => [p.provider, p.ok]), [["google", true], ["polygon", true], ["newsapi", true], ["finnhub", true]]);

  const newsapi = calls.find((c) => c.url.includes("newsapi.org"))!;
  assert.equal(newsapi.headers?.["X-Api-Key"], "NEWS_KEY");
  assert.ok(!newsapi.url.includes("NEWS_KEY"));
  assert.match(calls.find((c) => c.url.includes("finnhub.io"))!.url, /category=general/);
  assert.match(calls.find((c) => c.url.includes("polygon.io"))!.url, /ticker=C%3AXAUUSD/);
});

test("service: a failing provider does not hide the others; errors carry no key; it is then left alone for a while", async () => {
  let newsApiCalls = 0;
  const { svc, clock, calls } = rig(
    { newsapi: "SECRET_NEWS_KEY" },
    {
      google: () => RSS,
      newsapi: () => {
        newsApiCalls++;
        return new HttpError(429, "HTTP 429");
      },
    },
  );
  const r1 = await svc.getNews("XAUUSD");
  assert.equal(r1.items.length, 3);
  assert.deepEqual(r1.meta.providers.find((p) => p.provider === "newsapi"), { provider: "newsapi", ok: false, error: "HTTP 429" });
  assert.equal(newsApiCalls, 1);

  // rate-limited: no new request for 30 minutes (and the Google copy is cached anyway)
  clock.advance(11 * 60_000);
  const r2 = await svc.getNews("XAUUSD");
  assert.equal(newsApiCalls, 1, "still cooling down");
  assert.equal(r2.meta.providers.find((p) => p.provider === "newsapi")?.skipped, "cooling down after an error");

  clock.advance(20 * 60_000); // 31 min after the failure
  await svc.getNews("XAUUSD");
  assert.equal(newsApiCalls, 2, "tried again after the cool-down");
  assert.ok(calls.every((c) => !c.url.includes("SECRET_NEWS_KEY")));
});

test("service: a soft failure (timeout / 5xx) is retried after 2 minutes", async () => {
  let n = 0;
  const { svc, clock } = rig({ polygon: "K" }, { google: () => RSS, polygon: () => (++n === 1 ? new Error("timeout") : polygonOk()) });
  const r1 = await svc.getNews("XAUUSD");
  assert.equal(r1.meta.providers[1].ok, false);
  clock.advance(60_000);
  assert.equal((await svc.getNews("XAUUSD")).meta.providers[1].skipped, "cooling down after an error");
  assert.equal(n, 1);
  clock.advance(61_000);
  const r3 = await svc.getNews("XAUUSD");
  assert.equal(n, 2);
  assert.equal(r3.meta.providers[1].ok, true);
  assert.ok(r3.items.some((i) => i.provider === "polygon"));
});

test("service: if every provider fails the caller gets NewsError, never an empty success", async () => {
  const { svc } = rig({ polygon: "K" }, { google: () => new Error("HTTP 503"), polygon: () => new Error("The operation was aborted due to timeout") });
  await assert.rejects(svc.getNews("XAUUSD"), (e: unknown) => {
    assert.ok(e instanceof NewsError);
    assert.deepEqual(e.providers.map((p) => [p.provider, p.ok]), [["google", false], ["polygon", false]]);
    return true;
  });
});

test("service: a Google consent/HTML page counts as a failure", async () => {
  const { svc } = rig({}, { google: () => "<html><body>consent</body></html>" });
  await assert.rejects(svc.getNews("XAUUSD"), (e: unknown) => e instanceof NewsError && /not an RSS/.test(e.providers[0].error ?? ""));
});

test("service: results are cached for the TTL and served stale (and flagged) when the provider breaks later", async () => {
  let n = 0;
  let broken = false;
  const { svc, clock } = rig({}, { google: () => (broken ? new Error("HTTP 500") : (n++, RSS)) });
  await svc.getNews("XAUUSD");
  clock.advance(9 * 60_000);
  await svc.getNews("XAUUSD");
  assert.equal(n, 1, "inside the 10 minute TTL");
  clock.advance(2 * 60_000);
  broken = true;
  const r = await svc.getNews("XAUUSD");
  assert.equal(r.items.length, 3, "last good copy");
  assert.deepEqual(r.meta.providers[0], { provider: "google", ok: true, count: 3, rejected: 3, stale: true });
  // ...but not forever
  clock.advance(7 * 3_600_000);
  await assert.rejects(svc.getNews("XAUUSD"), NewsError);
});

test("service: Finnhub moves to the next key only for auth / quota errors", async () => {
  const seenKeys: string[] = [];
  const good = [{ category: "forex", datetime: Date.UTC(2026, 9, 19, 9) / 1000, headline: "Euro firms as ECB signals patience", source: "MW", summary: "", url: "https://f.test/1" }];
  const a = rig({ finnhub: ["K1", "K2"] }, {
    google: () => RSS,
    finnhub: (url) => {
      const k = /token=(K\d)/.exec(url)![1];
      seenKeys.push(k);
      return k === "K1" ? new HttpError(429, "HTTP 429") : good;
    },
  });
  const r = await a.svc.getNews("EURUSD");
  assert.deepEqual(seenKeys, ["K1", "K2"]);
  assert.ok(r.items.some((i) => i.provider === "finnhub"));
  assert.match(a.calls.find((c) => c.url.includes("finnhub"))!.url, /category=forex/);

  const seen2: string[] = [];
  const b = rig({ finnhub: ["K1", "K2"] }, {
    google: () => RSS,
    finnhub: (url) => {
      seen2.push(/token=(K\d)/.exec(url)![1]);
      return new HttpError(500, "HTTP 500");
    },
  });
  const r2 = await b.svc.getNews("EURUSD");
  assert.deepEqual(seen2, ["K1"], "a server error is not a key problem");
  assert.equal(r2.meta.providers.find((p) => p.provider === "finnhub")?.ok, false);
});

test("service: limit and age window are applied, peek never touches the network", async () => {
  const { svc, calls, clock } = rig({}, { google: () => RSS });
  assert.deepEqual(svc.peek("XAUUSD"), [], "nothing cached yet");
  const r = await svc.getNews("XAUUSD", { limit: 2 });
  assert.equal(r.items.length, 2);
  const recent = await svc.getNews("XAUUSD", { maxAgeHours: 3 });
  assert.deepEqual(recent.items.map((i) => i.source), ["Reuters", "Bloomberg"], "the 14 h old item is outside a 3 h window");
  const before = calls.length;
  assert.equal(svc.peek("XAUUSD").length, 3);
  assert.equal(svc.peek("XAUUSD", { limit: 1 }).length, 1);
  clock.advance(5 * 3_600_000);
  assert.equal(svc.peek("XAUUSD", { maxAgeHours: 6 }).length, 1, "age is judged at call time");
  assert.equal(calls.length, before, "peek made no requests");
});

test("service: unknown asset is rejected before any request", async () => {
  const { svc, calls } = rig({}, { google: () => RSS });
  await assert.rejects(svc.getNews("NOPE" as any), NewsError);
  assert.equal(calls.length, 0);
});

// ── boundaries the first version of these tests did not pin down ─────────────────────────────────────────────────

test("headline rules: under 8 characters is rejected; headlines are capped at 300 and summaries at 400 characters", () => {
  const art = (title: string, description = "") => ({ source: { name: "S" }, title, description, url: "https://n.test/x", publishedAt: "2026-10-19T08:00:00Z" });
  const r = fromNewsApi({ status: "ok", articles: [art("Gold up"), art("Gold ups"), art("G".repeat(500), "D".repeat(900))] }, NOW);
  assert.equal(r.rejected, 1, '"Gold up" has 7 characters');
  assert.deepEqual(r.items.map((i) => i.title.length), [8, 300]);
  assert.equal(r.items[1].summary.length, 400);
});

test("a summary that merely starts with the headline but adds real content is kept", () => {
  const json = {
    status: "ok",
    articles: [{ source: { name: "Reuters" }, title: "Gold edges up as traders eye Fed", description: "Gold edges up as traders eye Fed, with spot prices at 4,010 an ounce after a weaker dollar.", url: "https://n.test/a", publishedAt: "2026-10-19T08:00:00Z" }],
  };
  assert.match(fromNewsApi(json, NOW).items[0].summary, /spot prices at 4,010/);
});

test("fromPolygon accepts the DELAYED status that free plans return", () => {
  const delayed = { status: "DELAYED", results: [{ title: "Gold climbs on safe-haven demand", published_utc: "2026-10-19T10:30:00Z", article_url: "https://x.test/1" }] };
  assert.equal(fromPolygon(delayed, NOW).items.length, 1);
});

test("parseGoogleRss: a long text after ' - ' is part of the headline, not a publisher", () => {
  const long = "Gold - what to expect from the Fed's next meeting according to analysts";
  const xml = `<rss><channel><item><title>${long}</title><pubDate>Mon, 19 Oct 2026 11:00:00 GMT</pubDate></item></channel></rss>`;
  const [it] = parseGoogleRss(xml, NOW).items;
  assert.equal(it.title, long);
  assert.equal(it.source, "Google News");
});

test("mergeNews: an item exactly at the age limit is kept, one millisecond older is not", () => {
  const maxAgeMs = 3_600_000;
  const atLimit = item({ title: "Right at the limit headline", publishedAt: new Date(NOW - maxAgeMs).toISOString() });
  const older = item({ title: "A bit too old headline", publishedAt: new Date(NOW - maxAgeMs - 1).toISOString() });
  assert.deepEqual(mergeNews([atLimit, older], { nowMs: NOW, maxAgeMs, limit: 10 }).map((i) => i.title), ["Right at the limit headline"]);
});

test("isRelevant: a keyword at the END of a longer word does not count either", () => {
  assert.equal(isRelevant({ title: "Marigold festival opens this week", summary: "" }, "XAUUSD"), false);
  assert.equal(isRelevant({ title: "Meet Beth from accounting", summary: "" }, "ETHUSD"), false);
  assert.equal(isRelevant({ title: "Gold's rally pauses", summary: "" }, "XAUUSD"), true, "an apostrophe ends the word");
});

test("service: cache lifetimes differ per provider - Google ten minutes, NewsAPI (small free quota) an hour", async () => {
  let g = 0;
  let na = 0;
  const { svc, clock } = rig({ newsapi: "K" }, { google: () => (g++, RSS), newsapi: () => (na++, newsApiOk()) });
  await svc.getNews("XAUUSD");
  clock.advance(10 * 60_000); // exactly the Google TTL
  await svc.getNews("XAUUSD");
  assert.deepEqual([g, na], [1, 1]);
  clock.advance(1_000);
  await svc.getNews("XAUUSD");
  assert.deepEqual([g, na], [2, 1], "Google refreshed, NewsAPI reused");
  clock.advance(48 * 60_000 + 59_000); // 59 min 0 s after the start
  await svc.getNews("XAUUSD");
  assert.equal(na, 1, "NewsAPI is still reused after 59 minutes");
  clock.advance(2 * 60_000);
  await svc.getNews("XAUUSD");
  assert.equal(na, 2, "and refreshed after an hour");
});

test("service: the limit is capped at 50 items and the age window at 14 days, however much the caller asks for", async () => {
  const feed = (rows: string[]) => `<rss><channel>${rows.join("")}</channel></rss>`;
  const row = (i: number, ageMs: number) =>
    `<item><title>Gold headline number ${i} - Pub</title><pubDate>${new Date(NOW - ageMs).toUTCString()}</pubDate></item>`;

  const many = rig({}, { google: () => feed(Array.from({ length: 100 }, (_, i) => row(i, i * 60_000))) });
  const a = await many.svc.getNews("XAUUSD", { limit: 1000 });
  assert.equal(a.items.length, 50);
  assert.equal(many.svc.peek("XAUUSD", { limit: 1000 }).length, 50, "peek is capped the same way");

  const old = rig({}, { google: () => feed(Array.from({ length: 30 }, (_, i) => row(i, i * 24 * 3_600_000))) });
  const b = await old.svc.getNews("XAUUSD", { maxAgeHours: 100_000, limit: 50 });
  assert.equal(b.meta.maxAgeHours, 336);
  assert.equal(b.items.length, 15, "items 0..14 days old; day 15 and older are outside the 14-day cap");
});

test("service: a soft cool-down ends exactly after 2 minutes and a hard one exactly after 30", async () => {
  let n = 0;
  const soft = rig({ polygon: "K" }, { google: () => RSS, polygon: () => (++n === 1 ? new Error("timeout") : polygonOk()) });
  await soft.svc.getNews("XAUUSD");
  soft.clock.advance(119_999);
  assert.equal((await soft.svc.getNews("XAUUSD")).meta.providers[1].skipped, "cooling down after an error");
  soft.clock.advance(1); // exactly 120 s after the failure
  assert.equal((await soft.svc.getNews("XAUUSD")).meta.providers[1].ok, true);
  assert.equal(n, 2);

  let m = 0;
  const hard = rig({ newsapi: "K" }, { google: () => RSS, newsapi: () => (++m === 1 ? new HttpError(401, "HTTP 401") : newsApiOk()) });
  await hard.svc.getNews("XAUUSD");
  hard.clock.advance(30 * 60_000 - 1);
  await hard.svc.getNews("XAUUSD");
  assert.equal(m, 1, "still cooling down 1 ms before 30 minutes");
  hard.clock.advance(1);
  await hard.svc.getNews("XAUUSD");
  assert.equal(m, 2, "tried again at exactly 30 minutes");
});

test("service: while a provider cools down its held copy is served (flagged) only if it is younger than 6 hours", async () => {
  // recent copy: used, and flagged as stale + skipped
  let broken = false;
  const a = rig({}, { google: () => (broken ? new Error("HTTP 500") : RSS) });
  await a.svc.getNews("XAUUSD");
  broken = true;
  a.clock.advance(11 * 60_000); // TTL over, provider now failing: cool-down starts, last copy is served
  await a.svc.getNews("XAUUSD");
  a.clock.advance(30_000);
  const during = await a.svc.getNews("XAUUSD");
  assert.deepEqual(during.meta.providers[0], { provider: "google", ok: true, count: 3, stale: true, skipped: "cooling down after an error" });
  assert.equal(during.items.length, 3);

  // ancient copy: refused, even though the provider is "only" cooling down
  let broken2 = false;
  const b = rig({}, { google: () => (broken2 ? new Error("HTTP 500") : RSS) });
  await b.svc.getNews("XAUUSD");
  broken2 = true;
  b.clock.advance(6 * 3_600_000 + 60_000);
  await assert.rejects(b.svc.getNews("XAUUSD"), NewsError); // the copy is too old: nothing to serve
  b.clock.advance(30_000);
  await assert.rejects(b.svc.getNews("XAUUSD"), (e: unknown) => e instanceof NewsError && e.providers[0].skipped === "cooling down after an error" && e.providers[0].ok === false);
});
