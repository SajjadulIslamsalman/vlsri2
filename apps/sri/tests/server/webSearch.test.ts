import test from "node:test";
import assert from "node:assert/strict";
import { createWebSearch, parseWikipedia, parseTavily, sanitizeQuery } from "../../src/server/webSearch.ts";

const wikiJson = { query: { search: [{ title: "Order block", snippet: "An <span>order</span> block is" }] } };
const rss = `<rss><channel><item><title>Gold rises - Reuters</title><link>https://x.test/a</link><pubDate>Thu, 22 Oct 2026 08:00:00 GMT</pubDate><description>d</description></item></channel></rss>`;

test("parsers", () => {
  const h = parseWikipedia(wikiJson, "en");
  assert.equal(h[0].url, "https://en.wikipedia.org/wiki/Order_block");
  assert.equal(h[0].snippet, "An order block is");
  assert.throws(() => parseWikipedia({}, "en"));
  assert.equal(parseTavily({ results: [{ url: "https://www.a.com/x", title: "T", content: "c" }] })[0].source, "a.com");
  assert.equal(sanitizeQuery("  a\n\tb  "), "a b");
});
test("search merges wiki and news and caches", async () => {
  let calls = 0;
  const ws = createWebSearch({
    fetchJson: async () => { calls++; return wikiJson; },
    fetchText: async () => rss,
    now: () => Date.parse("2026-10-22T09:00:00Z"),
  });
  const r = await ws.search("order block");
  assert.equal(r.hits.length, 2);
  assert.deepEqual(r.hits.map((h) => h.kind), ["wiki", "news"]);
  await ws.search("order block");
  assert.equal(calls, 1);
});
test("one failing source is reported, all failing gives empty hits", async () => {
  const part = createWebSearch({ fetchJson: async () => { throw new Error("boom"); }, fetchText: async () => rss, now: Date.now });
  const a = await part.search("gold");
  assert.equal(a.hits.length, 1);
  assert.equal(a.errors.length, 1);
  const none = createWebSearch({ fetchJson: async () => { throw new Error("x"); }, fetchText: async () => { throw new Error("y"); }, now: Date.now });
  const b = await none.search("gold");
  assert.equal(b.hits.length, 0);
  assert.ok(b.errors.length > 0);
  assert.equal((await none.search("a")).errors[0], "query too short");
});
