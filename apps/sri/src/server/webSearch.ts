/**
 * Keyless web research for the chat bots and the Scanner.
 *
 * Sources (each optional, failures are reported, never hidden):
 *  - Tavily      : only when TAVILY_API_KEY is set (best quality)
 *  - Wikipedia   : definitions, concepts, people, strategies (en, plus bn when the query is Bengali)
 *  - Google News : fresh headlines (RSS)
 *
 * Pure parsers + a small service. Nothing is invented: if every source fails the result says so.
 */
import { AsyncCache, errorMessage } from "./net.ts";
import type { FetchJson, FetchText } from "./net.ts";
import { parseGoogleRss, cleanText } from "./news.ts";

export interface SearchHit {
  title: string;
  snippet: string;
  url: string;
  source: string;
  kind: "web" | "wiki" | "news";
}
export interface SearchResult {
  query: string;
  hits: SearchHit[];
  errors: string[];
  fetchedAt: string;
}

export function sanitizeQuery(raw: unknown): string {
  return String(raw ?? "").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
}
export const hasBengali = (q: string) => /[ঀ-৿]/.test(q);

export function parseWikipedia(json: unknown, lang: string): SearchHit[] {
  const list = (json as any)?.query?.search;
  if (!Array.isArray(list)) throw new Error("unexpected Wikipedia response");
  const out: SearchHit[] = [];
  for (const r of list) {
    const title = typeof r?.title === "string" ? r.title : "";
    if (!title) continue;
    out.push({
      title,
      snippet: cleanText(String(r?.snippet ?? "")).slice(0, 400),
      url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`,
      source: `Wikipedia (${lang})`,
      kind: "wiki",
    });
  }
  return out;
}

export function parseTavily(json: unknown): SearchHit[] {
  const list = (json as any)?.results;
  if (!Array.isArray(list)) throw new Error("unexpected Tavily response");
  const out: SearchHit[] = [];
  for (const r of list) {
    if (typeof r?.url !== "string" || typeof r?.title !== "string") continue;
    let host = "web";
    try { host = new URL(r.url).hostname.replace(/^www\./, ""); } catch { /* keep */ }
    out.push({ title: r.title.slice(0, 200), snippet: cleanText(String(r?.content ?? "")).slice(0, 500), url: r.url, source: host, kind: "web" });
  }
  return out;
}

export interface WebSearchDeps {
  fetchJson: FetchJson;
  fetchText: FetchText;
  now: () => number;
  tavilyKey?: string;
}

export function createWebSearch(deps: WebSearchDeps) {
  const cache = new AsyncCache<SearchResult>(deps.now, 200);

  async function run(query: string): Promise<SearchResult> {
    const errors: string[] = [];
    const hits: SearchHit[] = [];
    const bn = hasBengali(query);
    const enc = encodeURIComponent(query);
    const wiki = (lang: string) =>
      deps.fetchJson(`https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${enc}&format=json&srlimit=3&srprop=snippet&origin=*`, { timeoutMs: 6000 })
        .then((j) => parseWikipedia(j, lang));
    const news = () =>
      deps.fetchText(`https://news.google.com/rss/search?q=${enc}&hl=${bn ? "bn" : "en-US"}&gl=${bn ? "BD" : "US"}&ceid=${bn ? "BD:bn" : "US:en"}`, { timeoutMs: 6000 })
        .then((x) => parseGoogleRss(x, deps.now()).items.filter((i) => !!i.url).slice(0, 5).map((i): SearchHit => ({
          title: i.title, snippet: (i.summary || "").slice(0, 300), url: i.url as string, source: i.source || "Google News", kind: "news",
        })));

    const jobs: Array<[string, Promise<SearchHit[]>]> = [
      ["wikipedia", wiki(bn ? "bn" : "en")],
      ["news", news()],
    ];
    if (bn) jobs.push(["wikipedia-en", wiki("en")]);
    if (deps.tavilyKey) {
      jobs.push(["tavily", tavilyPost(deps.tavilyKey, query)]);
    }
    const settled = await Promise.allSettled(jobs.map((j) => j[1]));
    settled.forEach((s, i) => {
      if (s.status === "fulfilled") hits.push(...s.value);
      else errors.push(`${jobs[i][0]}: ${errorMessage(s.reason)}`);
    });
    if (!hits.length && errors.length === jobs.length) throw new Error(errors.join("; "));
    // web (Tavily) first, then wiki, then news; drop duplicate URLs
    const order = { web: 0, wiki: 1, news: 2 } as const;
    hits.sort((a, b) => order[a.kind] - order[b.kind]);
    const seen = new Set<string>();
    const unique = hits.filter((h) => (seen.has(h.url) ? false : (seen.add(h.url), true)));
    return { query, hits: unique.slice(0, 10), errors, fetchedAt: new Date(deps.now()).toISOString() };
  }

  async function tavilyPost(key: string, query: string): Promise<SearchHit[]> {
    let res: Response;
    try {
      res = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ query, max_results: 5, search_depth: "basic" }),
        signal: AbortSignal.timeout(8000),
      });
    } catch (e) { throw new Error(errorMessage(e)); }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseTavily(await res.json());
  }

  return {
    async search(raw: unknown): Promise<SearchResult> {
      const q = sanitizeQuery(raw);
      if (q.length < 2) return { query: q, hits: [], errors: ["query too short"], fetchedAt: new Date(deps.now()).toISOString() };
      try {
        const r = await cache.get(q.toLowerCase(), { ttlMs: 10 * 60_000, staleOnErrorMs: 60 * 60_000, load: () => run(q) });
        return r.value;
      } catch (e) {
        return { query: q, hits: [], errors: [errorMessage(e)], fetchedAt: new Date(deps.now()).toISOString() };
      }
    },
  };
}
export type WebSearch = ReturnType<typeof createWebSearch>;
