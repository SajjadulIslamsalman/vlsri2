/**
 * Small network helpers shared by the server's market-data and news modules.
 *
 *  - fetchJson / fetchText   : fetch with a hard timeout; errors never contain the URL (URLs carry API keys)
 *  - redact / errorMessage   : make any error text safe to log or return to a client
 *  - AsyncCache              : TTL cache with in-flight de-duplication and "serve the last good value on error"
 *
 * No process.env access and no hidden state (the transport is passed in), so everything is deterministic under test.
 */

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

/** Strip anything that looks like a credential out of a string (query parameters in URLs, mostly). */
export function redact(text: string): string {
  return text.replace(/([?&;\s](?:api_?key|apikey|token|access_token|key)=)[^&\s"'<>]*/gi, "$1***");
}

/** A short, credential-free description of any thrown value. */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) {
    if (e.name === "TimeoutError" || e.name === "AbortError") return "timeout";
    return redact(e.message).slice(0, 200);
  }
  return redact(String(e)).slice(0, 200);
}

export interface FetchOptions {
  timeoutMs?: number;
  headers?: Record<string, string>;
}
export type FetchJson = (url: string, opts?: FetchOptions) => Promise<unknown>;
export type FetchText = (url: string, opts?: FetchOptions) => Promise<string>;

/** One outgoing request, independent of how it reaches the network. */
export interface HttpRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  /** JSON body for POST; the transport serialises it */
  json?: unknown;
  timeoutMs: number;
}
export interface HttpResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
}
/**
 * How bytes reach the network: the global fetch on the server, the phone's native HTTP stack inside the installed app
 * (no browser CORS rules there, and real timeouts). Everything below is written against this one small type.
 */
export type Transport = (req: HttpRequest) => Promise<HttpResponse>;

/** global fetch, looked up at call time so tests can stub it */
export const webTransport: Transport = (req) =>
  fetch(req.url, {
    method: req.method ?? "GET",
    headers: req.headers,
    body: req.json === undefined ? undefined : JSON.stringify(req.json),
    signal: AbortSignal.timeout(req.timeoutMs),
  });

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** fetchJson / fetchText on top of any transport. */
export function createHttp(transport: Transport): { fetchJson: FetchJson; fetchText: FetchText } {
  async function request(url: string, opts: FetchOptions | undefined): Promise<HttpResponse> {
    let res: HttpResponse;
    try {
      res = await transport({
        url,
        headers: { "User-Agent": BROWSER_UA, Accept: "*/*", ...(opts?.headers ?? {}) },
        timeoutMs: opts?.timeoutMs ?? 8000,
      });
    } catch (e) {
      // undici error messages can embed the URL; rethrow a clean one
      throw new Error(errorMessage(e));
    }
    if (!res.ok) throw new HttpError(res.status, `HTTP ${res.status}`);
    return res;
  }

  const fetchJson: FetchJson = async (url, opts) => {
    const res = await request(url, opts);
    try {
      return await res.json();
    } catch {
      throw new Error("invalid JSON in response");
    }
  };

  const fetchText: FetchText = async (url, opts) => (await request(url, opts)).text();
  return { fetchJson, fetchText };
}

const web = createHttp(webTransport);
export const fetchJson: FetchJson = web.fetchJson;
export const fetchText: FetchText = web.fetchText;

// ─────────────────────────────────────────────────────────────────────────────

export interface CacheResult<T> {
  value: T;
  /** true when the value was served from the cache without calling `load` for this request */
  fromCache: boolean;
  /** true when `load` failed and an older value was served instead */
  stale: boolean;
  /** how old the served value is, in ms */
  ageMs: number;
}

export interface CacheGetOptions<T> {
  ttlMs: number;
  load: () => Promise<T>;
  /** extra reason to treat a cached value as expired (e.g. "the candle that was forming has since closed") */
  isExpired?: (value: T, ageMs: number) => boolean;
  /** when `load` fails, a cached value up to this old is served (marked stale). Default 0 = never. */
  staleOnErrorMs?: number;
}

interface Entry<T> {
  value: T;
  storedAt: number;
}

export class AsyncCache<T> {
  private store = new Map<string, Entry<T>>();
  private inflight = new Map<string, Promise<Entry<T>>>();
  private now: () => number;
  private maxEntries: number;

  constructor(now: () => number = Date.now, maxEntries = 500) {
    this.now = now;
    this.maxEntries = maxEntries;
  }

  /** Last stored value regardless of age (for read-only "peek" use). */
  peek(key: string): { value: T; ageMs: number } | null {
    const e = this.store.get(key);
    return e ? { value: e.value, ageMs: this.now() - e.storedAt } : null;
  }

  async get(key: string, o: CacheGetOptions<T>): Promise<CacheResult<T>> {
    const entry = this.store.get(key);
    const ageMs = entry ? this.now() - entry.storedAt : Infinity;

    if (entry && ageMs <= o.ttlMs && !(o.isExpired && o.isExpired(entry.value, ageMs))) {
      return { value: entry.value, fromCache: true, stale: false, ageMs };
    }

    let pending = this.inflight.get(key);
    if (!pending) {
      pending = o
        .load()
        .then((value) => {
          const e: Entry<T> = { value, storedAt: this.now() };
          this.store.delete(key); // re-insert so Map order == age order
          this.store.set(key, e);
          while (this.store.size > this.maxEntries) {
            const oldest = this.store.keys().next().value;
            if (oldest === undefined) break;
            this.store.delete(oldest);
          }
          return e;
        })
        .finally(() => {
          this.inflight.delete(key);
        });
      this.inflight.set(key, pending);
    }

    try {
      const e = await pending;
      return { value: e.value, fromCache: false, stale: false, ageMs: this.now() - e.storedAt };
    } catch (err) {
      const staleLimit = o.staleOnErrorMs ?? 0;
      if (entry && ageMs <= staleLimit) {
        return { value: entry.value, fromCache: true, stale: true, ageMs };
      }
      throw err;
    }
  }
}
