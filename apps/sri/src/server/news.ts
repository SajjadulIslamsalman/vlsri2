/**
 * Real market news for the server.
 *
 * Providers
 *   - Google News RSS   (no key)                  - always on
 *   - Polygon / Massive (POLYGON_API_KEY)         - optional
 *   - NewsAPI           (NEWS_API_KEY)            - optional (free "developer" keys deliver articles with a delay)
 *   - Finnhub           (FINNHUB_API_KEY_1/2)     - optional (general feeds are filtered by asset keywords)
 *
 * Guarantees
 *   - Every item carries a REAL publication time (`publishedAt`, ISO-8601 UTC) taken from the provider.
 *     An item without a parseable timestamp, with a timestamp in the future, or older than the age limit is dropped.
 *     "5 min ago" style text is computed at read time from `publishedAt` (see `relativeTime`), never stored.
 *   - Headlines are de-duplicated (exact match after normalisation: case, punctuation and the ` - Publisher` suffix
 *     are ignored). Near-duplicates are deliberately NOT merged: "Gold rises as dollar falls" and
 *     "Gold falls as dollar rises" contain the same words and mean opposite things.
 *   - Nothing is invented. If every provider fails, `NewsError` is thrown (HTTP 502 upstream). A provider that
 *     fails is skipped for a cool-down period instead of being hammered; its last good copy is served meanwhile.
 *   - API keys never appear in a URL we log or return: `errorMessage` redacts them.
 *
 * No module-level state and no process.env access: keys arrive through `createNewsService(deps)`.
 */
import type { AssetSymbol } from "../types.ts";
import { SERVER_ASSETS, isAssetSymbol } from "./assets.ts";
import { AsyncCache, HttpError, errorMessage } from "./net.ts";
import type { FetchJson, FetchText } from "./net.ts";

export type NewsProvider = "google" | "yahoo" | "polygon" | "newsapi" | "finnhub";

export interface NewsItem {
  id: string;
  title: string;
  source: string;
  url: string | null;
  /** ISO-8601 UTC, validated */
  publishedAt: string;
  summary: string;
  provider: NewsProvider;
}

export interface Normalized {
  items: NewsItem[];
  /** rows the provider sent that were unusable (no title / no valid timestamp / future-dated) */
  rejected: number;
}

type Rec = Record<string, unknown>;
const isRec = (x: unknown): x is Rec => typeof x === "object" && x !== null && !Array.isArray(x);
const str = (x: unknown): string => (typeof x === "string" ? x : "");

// ── text + time helpers (pure) ───────────────────────────────────────────────

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", hellip: "…",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, g: string) => {
    if (g[0] === "#") {
      const code = g[1] === "x" || g[1] === "X" ? Number.parseInt(g.slice(2), 16) : Number.parseInt(g.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[g.toLowerCase()] ?? whole;
  });
}

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

/** Plain text from a feed field: unwrap CDATA, drop tags, decode entities, collapse whitespace. */
export function cleanText(raw: string): string {
  const unwrapped = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  // escaped HTML (&lt;a ...&gt;) is decoded once so its tags can be stripped, then decoded again for the text
  const once = decodeEntities(unwrapped);
  const noTags = once
    // block-level tags separate words; inline tags (<b>, <a>, <font>) must not leave a gap before punctuation
    .replace(/<\/?(?:br|p|div|li|ul|ol|h[1-6]|tr|td)\b[^>]*>/gi, " ")
    // only real tags: "<" must be followed by a letter or "/letter", so "rates < 5% and > 3%" survives
    .replace(/<\/?[a-zA-Z][^>]*>/g, "");
  return collapse(decodeEntities(noTags));
}

const FUTURE_SKEW_MS = 5 * 60_000;
const MIN_PLAUSIBLE_MS = Date.UTC(2000, 0, 1);

/**
 * Provider timestamp -> ISO-8601 UTC, or null when it cannot be trusted.
 * Accepts ISO strings, RFC-822 dates (RSS), unix seconds and unix milliseconds (number or numeric string).
 * A string without a zone designator is read as UTC (never as the server's local time).
 * Rejects NaN, anything before 2000 and anything more than 5 minutes in the future.
 */
export function toIsoTimestamp(value: unknown, nowMs: number): string | null {
  let ms: number;
  if (typeof value === "number") {
    ms = value < 1e11 ? value * 1000 : value;
  } else if (typeof value === "string") {
    const s = value.trim();
    if (s === "") return null;
    if (/^\d{9,13}$/.test(s)) {
      const n = Number(s);
      ms = n < 1e11 ? n * 1000 : n;
    } else {
      const zoned = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? `${s.replace(" ", "T")}Z` : s;
      ms = Date.parse(zoned);
    }
  } else {
    return null;
  }
  if (!Number.isFinite(ms) || ms < MIN_PLAUSIBLE_MS || ms > nowMs + FUTURE_SKEW_MS) return null;
  return new Date(ms).toISOString();
}

/** "just now" / "12 min ago" / "3 h ago" / "2 d ago", always relative to `nowMs`. */
export function relativeTime(iso: string, nowMs: number): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "time unknown";
  const sec = Math.floor((nowMs - t) / 1000);
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}

function hash32(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

const httpUrl = (x: unknown): string | null => (typeof x === "string" && /^https?:\/\//i.test(x.trim()) ? x.trim().slice(0, 600) : null);

/** Build a validated item, or null when it is unusable. */
function makeItem(
  provider: NewsProvider,
  f: { title: unknown; source: unknown; url: unknown; time: unknown; summary: unknown },
  nowMs: number,
  defaultSource: string,
): NewsItem | null {
  const title = cleanText(str(f.title)).slice(0, 300);
  if (title.length < 8 || /^\[removed\]$/i.test(title)) return null;
  const publishedAt = toIsoTimestamp(f.time, nowMs);
  if (publishedAt === null) return null;
  const url = httpUrl(f.url);
  const source = cleanText(str(f.source)).slice(0, 80) || defaultSource;
  let summary = cleanText(str(f.summary)).slice(0, 400);
  // a "summary" that only repeats the headline (+ the publisher name, as Google's does) carries no information
  const tk = titleKey(title);
  const sk = titleKey(summary);
  if (sk !== "" && (sk === tk || (sk.startsWith(tk) && sk.length <= tk.length + titleKey(source).length + 1))) summary = "";
  return { id: `${provider}:${hash32(url ?? `${title}|${publishedAt}`)}`, title, source, url, publishedAt, summary, provider };
}

// ── provider normalisers (pure) ──────────────────────────────────────────────

/** Polygon / Massive `/v2/reference/news` */
export function fromPolygon(json: unknown, nowMs: number): Normalized {
  if (!isRec(json)) throw new Error("unexpected Polygon response");
  const status = str(json.status);
  if (status !== "" && !/^(ok|delayed)$/i.test(status)) {
    throw new Error(`Polygon error: ${status} ${str(json.message) || str(json.error)}`.trim().slice(0, 160));
  }
  const results = Array.isArray(json.results) ? json.results : [];
  const items: NewsItem[] = [];
  let rejected = 0;
  for (const r of results) {
    const publisher = isRec(r) && isRec(r.publisher) ? r.publisher : {};
    const it = isRec(r)
      ? makeItem("polygon", { title: r.title, source: publisher.name, url: r.article_url, time: r.published_utc, summary: r.description }, nowMs, "Polygon")
      : null;
    if (it) items.push(it);
    else rejected++;
  }
  return { items, rejected };
}

/** NewsAPI `/v2/everything` */
export function fromNewsApi(json: unknown, nowMs: number): Normalized {
  if (!isRec(json)) throw new Error("unexpected NewsAPI response");
  if (json.status !== "ok") {
    throw new Error(`NewsAPI error: ${str(json.code)} ${str(json.message)}`.trim().slice(0, 160));
  }
  const arts = Array.isArray(json.articles) ? json.articles : [];
  const items: NewsItem[] = [];
  let rejected = 0;
  for (const a of arts) {
    const src = isRec(a) && isRec(a.source) ? a.source : {};
    const it = isRec(a)
      ? makeItem("newsapi", { title: a.title, source: src.name, url: a.url, time: a.publishedAt, summary: a.description }, nowMs, "NewsAPI")
      : null;
    if (it) items.push(it);
    else rejected++;
  }
  return { items, rejected };
}

/** Finnhub `/news` (array; `datetime` is unix seconds) */
export function fromFinnhub(json: unknown, nowMs: number): Normalized {
  if (isRec(json) && json.error) throw new Error(`Finnhub error: ${str(json.error)}`.slice(0, 160));
  if (!Array.isArray(json)) throw new Error("unexpected Finnhub response");
  const items: NewsItem[] = [];
  let rejected = 0;
  for (const r of json) {
    const it = isRec(r)
      ? makeItem("finnhub", { title: r.headline, source: r.source, url: r.url, time: r.datetime, summary: r.summary }, nowMs, "Finnhub")
      : null;
    if (it) items.push(it);
    else rejected++;
  }
  return { items, rejected };
}

function xmlTag(block: string, name: string): string | null {
  const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(block);
  return m ? m[1] : null;
}

/** Google News RSS search feed */
export function parseGoogleRss(xml: string, nowMs: number): Normalized {
  return parseRss(xml, nowMs, { provider: "google", defaultSource: "Google News", splitPublisher: true });
}

/**
 * Any RSS 2.0 news feed (Google News, Yahoo Finance). Google puts the publisher at the end of the title ("Headline - Publisher");
 * other feeds do not, and cutting their titles at a " - " would damage the headline, so that is only done when asked.
 */
export function parseRss(
  xml: string,
  nowMs: number,
  o: { provider: NewsProvider; defaultSource: string; splitPublisher: boolean },
): Normalized {
  if (!/<rss\b|<feed\b|<channel\b/i.test(xml)) throw new Error("not an RSS document");
  const items: NewsItem[] = [];
  let rejected = 0;
  const rx = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;
  let seen = 0;
  while ((m = rx.exec(xml)) !== null && seen < 100) {
    seen++;
    const block = m[1];
    let title = cleanText(xmlTag(block, "title") ?? "");
    let source = cleanText(xmlTag(block, "source") ?? "");
    if (source !== "" && title.endsWith(` - ${source}`)) {
      title = title.slice(0, -(source.length + 3)).trim();
    } else if (source === "" && o.splitPublisher) {
      // "Headline - Publisher": the publisher is whatever follows the last " - "
      const i = title.lastIndexOf(" - ");
      if (i > 0 && title.length - i - 3 <= 40) {
        source = title.slice(i + 3).trim();
        title = title.slice(0, i).trim();
      }
    }
    const it = makeItem(
      o.provider,
      {
        title,
        source,
        url: cleanText(xmlTag(block, "link") ?? ""),
        time: cleanText(xmlTag(block, "pubDate") ?? ""),
        summary: xmlTag(block, "description") ?? "",
      },
      nowMs,
      o.defaultSource,
    );
    if (it) items.push(it);
    else rejected++;
  }
  return { items, rejected };
}

// ── merge / filter (pure) ────────────────────────────────────────────────────

/** Normalised headline used for exact-duplicate detection. */
export function titleKey(title: string): string {
  return title.toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export interface MergeOptions {
  nowMs: number;
  maxAgeMs: number;
  limit: number;
}

/** De-duplicate (earliest report wins, gaps filled from its twins), drop too-old items, newest first, cap. */
export function mergeNews(items: NewsItem[], o: MergeOptions): NewsItem[] {
  const byKey = new Map<string, NewsItem>();
  for (const it of items) {
    const t = Date.parse(it.publishedAt);
    if (!Number.isFinite(t) || o.nowMs - t > o.maxAgeMs || t > o.nowMs + FUTURE_SKEW_MS) continue;
    const key = titleKey(it.title);
    if (key === "") continue;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, it);
      continue;
    }
    const earlier = t < Date.parse(prev.publishedAt) ? it : prev;
    const other = earlier === it ? prev : it;
    byKey.set(key, {
      ...earlier,
      summary: earlier.summary || other.summary,
      url: earlier.url ?? other.url,
    });
  }
  return [...byKey.values()]
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || a.title.localeCompare(b.title))
    .slice(0, Math.max(0, o.limit));
}

const keywordRegexCache = new Map<string, RegExp>();
function keywordRegex(k: string): RegExp {
  let r = keywordRegexCache.get(k);
  if (!r) {
    const esc = k.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    r = new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, "iu");
    keywordRegexCache.set(k, r);
  }
  return r;
}

/** Does a headline from a GENERAL feed mention the asset (whole-word / whole-phrase match)? */
export function isRelevant(item: Pick<NewsItem, "title" | "summary">, asset: AssetSymbol): boolean {
  const text = `${item.title} ${item.summary}`;
  return SERVER_ASSETS[asset].keywords.some((k) => keywordRegex(k).test(text));
}

/** The shape the older server prompts / offline fallbacks expect, with "time ago" computed NOW. */
export function toLegacy(item: NewsItem, nowMs: number): { title: string; source: string; timeAgo: string; summary: string } {
  return { title: item.title, source: item.source, timeAgo: relativeTime(item.publishedAt, nowMs), summary: item.summary };
}

// ── service ──────────────────────────────────────────────────────────────────

export interface NewsDeps {
  fetchJson: FetchJson;
  fetchText: FetchText;
  now: () => number;
  keys: { polygon?: string; newsapi?: string; finnhub?: string[] };
  log?: (msg: string) => void;
  /** use ONLY these providers (the Yahoo fallback is built this way, see `withNewsFallback`) */
  only?: NewsProvider[];
}

export interface ProviderReport {
  provider: NewsProvider;
  ok: boolean;
  count?: number;
  rejected?: number;
  /** the copy used came from the cache because the live request failed */
  stale?: boolean;
  error?: string;
  skipped?: string;
}

export interface NewsResult {
  asset: AssetSymbol;
  items: NewsItem[];
  meta: { fetchedAt: string; count: number; maxAgeHours: number; providers: ProviderReport[] };
}

export class NewsError extends Error {
  providers: ProviderReport[];
  constructor(message: string, providers: ProviderReport[]) {
    super(message);
    this.name = "NewsError";
    this.providers = providers;
  }
}

const TTL_MS: Record<NewsProvider, number> = {
  google: 10 * 60_000,
  yahoo: 10 * 60_000,
  polygon: 10 * 60_000,
  finnhub: 10 * 60_000,
  newsapi: 60 * 60_000, // free NewsAPI keys allow ~100 requests/day
};
const STALE_ON_ERROR_MS = 6 * 3_600_000;
const SOFT_COOLDOWN_MS = 2 * 60_000;
const HARD_COOLDOWN_MS = 30 * 60_000; // bad key / quota / rate limit

export const DEFAULT_NEWS_LIMIT = 20;
export const MAX_NEWS_LIMIT = 50;
export const DEFAULT_MAX_AGE_HOURS = 72;
export const MAX_MAX_AGE_HOURS = 24 * 14;

export function createNewsService(deps: NewsDeps) {
  const cache = new AsyncCache<Normalized>(deps.now, 300);
  const cooldownUntil = new Map<NewsProvider, number>();
  const log = deps.log ?? (() => {});

  const enabled: NewsProvider[] = deps.only ? [...deps.only] : ["google"];
  if (!deps.only) {
    if (deps.keys.polygon) enabled.push("polygon");
    if (deps.keys.newsapi) enabled.push("newsapi");
    if (deps.keys.finnhub && deps.keys.finnhub.length > 0) enabled.push("finnhub");
  }

  async function fetchFrom(provider: NewsProvider, asset: AssetSymbol): Promise<Normalized> {
    const info = SERVER_ASSETS[asset];
    const nowMs = deps.now();
    switch (provider) {
      case "google": {
        const url = `https://news.google.com/rss/search?q=${encodeURIComponent(info.newsQuery)}&hl=en-US&gl=US&ceid=US:en`;
        return parseGoogleRss(await deps.fetchText(url, { timeoutMs: 8_000 }), nowMs);
      }
      case "yahoo": {
        // Yahoo Finance headlines for the market's own ticker (the futures / spot symbol the candles use): a second host, no key
        const symbol = info.yahoo[info.yahoo.length - 1];
        const url = `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(symbol)}&region=US&lang=en-US`;
        return parseRss(await deps.fetchText(url, { timeoutMs: 8_000 }), nowMs, { provider: "yahoo", defaultSource: "Yahoo Finance", splitPublisher: false });
      }
      case "polygon": {
        const url = `https://api.polygon.io/v2/reference/news?ticker=${encodeURIComponent(info.polygonTicker)}&limit=20&apiKey=${encodeURIComponent(deps.keys.polygon as string)}`;
        return fromPolygon(await deps.fetchJson(url, { timeoutMs: 8_000 }), nowMs);
      }
      case "newsapi": {
        const url = `https://newsapi.org/v2/everything?q=${encodeURIComponent(info.newsQuery)}&language=en&sortBy=publishedAt&pageSize=20`;
        return fromNewsApi(await deps.fetchJson(url, { timeoutMs: 8_000, headers: { "X-Api-Key": deps.keys.newsapi as string } }), nowMs);
      }
      case "finnhub": {
        let lastErr: unknown = new Error("no Finnhub key");
        for (const key of deps.keys.finnhub ?? []) {
          try {
            const url = `https://finnhub.io/api/v1/news?category=${info.finnhubCategory}&token=${encodeURIComponent(key)}`;
            const n = fromFinnhub(await deps.fetchJson(url, { timeoutMs: 8_000 }), nowMs);
            // general / forex / crypto feeds cover every market: keep what mentions this asset
            const items = n.items.filter((x) => isRelevant(x, asset));
            return { items, rejected: n.rejected };
          } catch (e) {
            lastErr = e;
            if (!(e instanceof HttpError) || ![401, 403, 429].includes(e.status)) break; // try the next key only for auth / quota problems
          }
        }
        throw lastErr;
      }
    }
  }

  function noteFailure(provider: NewsProvider, e: unknown): void {
    const hard = e instanceof HttpError && [401, 403, 426, 429].includes(e.status);
    cooldownUntil.set(provider, deps.now() + (hard ? HARD_COOLDOWN_MS : SOFT_COOLDOWN_MS));
  }

  async function getNews(
    asset: AssetSymbol,
    opts: { limit?: number; maxAgeHours?: number } = {},
  ): Promise<NewsResult> {
    if (!isAssetSymbol(asset)) throw new NewsError(`unknown asset`, []);
    const limit = Math.min(MAX_NEWS_LIMIT, Math.max(1, Math.trunc(opts.limit ?? DEFAULT_NEWS_LIMIT)));
    const maxAgeHours = Math.min(MAX_MAX_AGE_HOURS, Math.max(1, opts.maxAgeHours ?? DEFAULT_MAX_AGE_HOURS));
    const nowMs = deps.now();

    const outcomes = await Promise.all(
      enabled.map(async (provider): Promise<{ report: ProviderReport; data: Normalized | null }> => {
        const until = cooldownUntil.get(provider) ?? 0;
        const key = `${provider}:${asset}`;
        if (until > nowMs) {
          // cooling down: use whatever copy we already hold, but do not call the provider
          const held = cache.peek(key);
          if (held && held.ageMs <= STALE_ON_ERROR_MS) {
            return { report: { provider, ok: true, count: held.value.items.length, stale: true, skipped: "cooling down after an error" }, data: held.value };
          }
          return { report: { provider, ok: false, skipped: "cooling down after an error" }, data: null };
        }
        try {
          const r = await cache.get(key, {
            ttlMs: TTL_MS[provider],
            load: async () => {
              try {
                return await fetchFrom(provider, asset);
              } catch (e) {
                noteFailure(provider, e); // once per real request, even when several callers share it
                log(`[NEWS] ${asset} via ${provider} failed: ${errorMessage(e)}`);
                throw e;
              }
            },
            staleOnErrorMs: STALE_ON_ERROR_MS,
          });
          return {
            report: { provider, ok: true, count: r.value.items.length, rejected: r.value.rejected, ...(r.stale ? { stale: true } : {}) },
            data: r.value,
          };
        } catch (e) {
          return { report: { provider, ok: false, error: errorMessage(e) }, data: null };
        }
      }),
    );

    const providers = outcomes.map((o) => o.report);
    if (!outcomes.some((o) => o.data !== null)) {
      throw new NewsError(`no news provider answered for ${asset}`, providers);
    }
    const all = outcomes.flatMap((o) => (o.data ? o.data.items : []));
    const items = mergeNews(all, { nowMs, maxAgeMs: maxAgeHours * 3_600_000, limit });
    return {
      asset,
      items,
      meta: { fetchedAt: new Date(nowMs).toISOString(), count: items.length, maxAgeHours, providers },
    };
  }

  /** Whatever is cached right now (possibly stale), merged - never touches the network. */
  function peek(asset: AssetSymbol, opts: { limit?: number; maxAgeHours?: number } = {}): NewsItem[] {
    const nowMs = deps.now();
    const all: NewsItem[] = [];
    for (const provider of enabled) {
      const held = cache.peek(`${provider}:${asset}`);
      if (held) all.push(...held.value.items);
    }
    return mergeNews(all, {
      nowMs,
      maxAgeMs: Math.min(MAX_MAX_AGE_HOURS, opts.maxAgeHours ?? DEFAULT_MAX_AGE_HOURS) * 3_600_000,
      limit: Math.min(MAX_NEWS_LIMIT, opts.limit ?? DEFAULT_NEWS_LIMIT),
    });
  }

  return { getNews, peek, providers: enabled };
}

export type NewsService = ReturnType<typeof createNewsService>;

/** Query-string validation for GET /api/news. */
export type NewsQuery =
  | { ok: true; asset: AssetSymbol; limit: number; maxAgeHours: number }
  | { ok: false; error: string };

export function parseNewsQuery(q: Record<string, unknown>): NewsQuery {
  const asset = typeof q.asset === "string" ? q.asset.trim().toUpperCase() : "";
  if (!isAssetSymbol(asset)) return { ok: false, error: "unknown asset" };
  const int = (v: unknown): number | null | undefined => {
    if (v === undefined || v === "") return undefined;
    const n = typeof v === "string" ? Number.parseInt(v, 10) : typeof v === "number" ? Math.trunc(v) : NaN;
    return Number.isFinite(n) ? n : null;
  };
  const l = int(q.limit);
  const h = int(q.maxAgeHours);
  if (l === null || h === null) return { ok: false, error: "limit and maxAgeHours must be integers" };
  return {
    ok: true,
    asset,
    limit: Math.min(MAX_NEWS_LIMIT, Math.max(1, l ?? DEFAULT_NEWS_LIMIT)),
    maxAgeHours: Math.min(MAX_MAX_AGE_HOURS, Math.max(1, h ?? DEFAULT_MAX_AGE_HOURS)),
  };
}


/** Short human label of a provider, for messages. */
const PROVIDER_LABEL: Record<NewsProvider, string> = { google: "Google News", yahoo: "Yahoo Finance", polygon: "Polygon", newsapi: "NewsAPI", finnhub: "Finnhub" };

/** "Google News: HTTP 429 · Yahoo Finance: timeout": why no source answered (no keys, no URLs). Empty when there is nothing to say. */
export function describeNewsFailure(providers: ProviderReport[]): string {
  return providers
    .filter((p) => !p.ok)
    .map((p) => `${PROVIDER_LABEL[p.provider] ?? p.provider}: ${p.error ?? p.skipped ?? "no answer"}`.slice(0, 90))
    .slice(0, 3)
    .join(" · ");
}

/**
 * The main service first; the fallback is asked ONLY when the main one failed or came back with nothing. So in normal use there
 * is no extra traffic, and one source being blocked (rate limit, a page that is not a feed) no longer empties the News screen.
 */
export function withNewsFallback(primary: NewsService, fallback: NewsService): NewsService {
  return {
    providers: [...primary.providers, ...fallback.providers],
    peek(asset, opts) {
      const a = primary.peek(asset, opts);
      return a.length > 0 ? a : fallback.peek(asset, opts);
    },
    async getNews(asset, opts) {
      let first: NewsResult | null = null;
      let firstErr: NewsError | null = null;
      try {
        first = await primary.getNews(asset, opts);
      } catch (e) {
        if (!(e instanceof NewsError)) throw e;
        firstErr = e;
      }
      if (first && first.items.length > 0) return first;
      try {
        const second = await fallback.getNews(asset, opts);
        const providers = [...(first ? first.meta.providers : (firstErr as NewsError).providers), ...second.meta.providers];
        return { ...second, meta: { ...second.meta, providers } };
      } catch (e) {
        if (!(e instanceof NewsError)) throw e;
        if (first) return first; // the main source answered (just nothing new) and the fallback did not: that is not an error
        throw new NewsError((firstErr as NewsError).message, [...(firstErr as NewsError).providers, ...e.providers]);
      }
    },
  };
}
