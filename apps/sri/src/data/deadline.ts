/**
 * A browser fetch with a deadline. Without one, a request on a stalled mobile connection can hang for minutes and the
 * screen shows a spinner forever. The installed app already has deadlines (data/nativeHttp.ts); this covers the website.
 *
 * Only GET requests get a deadline: POST calls are the long AI / screenshot jobs and the server owns their time limits.
 * A deadline hit is reported as a "TimeoutError" and NOT as an "AbortError": callers treat AbortError as "the screen that
 * asked has gone away" and stay silent, while a timeout has to show an error the person can retry.
 */
export const WEB_GET_DEADLINE_MS = 45_000;

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export async function fetchWithDeadline(
  fetchFn: FetchFn,
  url: string,
  init: RequestInit | undefined,
  ms: number = WEB_GET_DEADLINE_MS,
): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET" || !(ms > 0)) return fetchFn(url, init);

  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, ms);
  const outer = init?.signal ?? undefined;
  const onOuterAbort = () => ctl.abort();
  if (outer) {
    if (outer.aborted) ctl.abort();
    else outer.addEventListener("abort", onOuterAbort, { once: true });
  }
  try {
    return await fetchFn(url, { ...init, signal: ctl.signal });
  } catch (e) {
    if (timedOut && !(outer && outer.aborted)) {
      const err = new Error("The request took too long.");
      err.name = "TimeoutError";
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
  }
}
