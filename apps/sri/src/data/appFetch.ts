/**
 * One fetch for the whole UI.
 *
 *  - Browser (the website served by the Express server): a plain same-origin fetch, exactly as before.
 *  - Installed app: the phone answers the request itself (src/data/localApp.ts). If a source is down locally AND a
 *    server address was baked into the build (VITE_FALLBACK_API), that server is asked instead, through the native
 *    HTTP stack (so no CORS). Without a fallback address the honest local error is returned.
 */
export type AppFetchInit = { signal?: AbortSignal; method?: string; headers?: Record<string, string>; body?: string };
export type AppResponse = { ok: boolean; status: number; json: () => Promise<unknown> };
export type AppFetch = (url: string, init?: AppFetchInit) => Promise<AppResponse>;

export interface LocalAnswer {
  /** false when the phone does not serve this path itself */
  handled: boolean;
  status: number;
  body: unknown;
}

export interface AppFetchDeps {
  /** null in the browser. `init` carries the method, headers and body, so POST routes (e.g. the rules reader) work on the phone too. */
  local: { handle(url: string, init?: AppFetchInit): Promise<LocalAnswer> } | null;
  /** sends a request over the network (fetch in the browser, native HTTP in the app) */
  remote: AppFetch;
  /** "" when the build has no fallback server */
  fallbackBase: string;
}

const asResponse = (a: { status: number; body: unknown }): AppResponse => ({
  ok: a.status >= 200 && a.status < 300,
  status: a.status,
  json: async () => a.body,
});

function abortError(): Error {
  const e = new Error("aborted");
  e.name = "AbortError";
  return e;
}

export function createAppFetch(deps: AppFetchDeps): AppFetch {
  return async (url, init) => {
    if (init?.signal?.aborted) throw abortError();
    if (!deps.local) return deps.remote(url, init);

    let answer: LocalAnswer | null = null;
    try {
      answer = await deps.local.handle(url, init);
    } catch {
      answer = null;
    }
    if (init?.signal?.aborted) throw abortError();

    // a real answer (2xx, or a 4xx that explains a bad request) is final
    if (answer && answer.handled && answer.status < 500) return asResponse(answer);

    if (deps.fallbackBase) {
      try {
        const r = await deps.remote(deps.fallbackBase + url, init);
        if (r.ok) return r;
      } catch { /* fall through to the local error */ }
    }
    if (answer) return asResponse(answer);
    return asResponse({ status: 503, body: { error: "Market data is unavailable right now." } });
  };
}
