/**
 * GET for web pages that the SERVER fetches on a user's behalf (the funded-website reader).
 * It closes two holes a plain fetch() leaves open:
 *   1. DNS rebinding: the address is checked at CONNECT time, inside the socket's own lookup, so the connection goes to
 *      the very address that was checked (a name that answers "public" first and "private" a moment later gets nothing).
 *   2. Memory: the body is read in a stream and cut at a byte cap, whatever the headers claim.
 * It never follows redirects (the caller re-checks every target) and asks for an uncompressed body.
 * `request` and `resolve` are injectable, so this is unit-tested without a network.
 */
import https from "node:https";
import dns from "node:dns";
import { isPrivateIp } from "./ruleReader.ts";

export type Resolve = (hostname: string, options: { all: true }, cb: (err: NodeJS.ErrnoException | null, addresses: Array<{ address: string; family: number }>) => void) => void;

/** socket `lookup` that refuses any name that resolves to a non-public address (even one of several). */
export function pinnedLookup(resolve: Resolve = dns.lookup as unknown as Resolve) {
  return (hostname: string, options: { all?: boolean; family?: number }, callback: (...a: any[]) => void): void => {
    resolve(hostname, { all: true }, (err, list) => {
      if (err) return callback(err, "", 0);
      if (!list?.length) return callback(Object.assign(new Error("The website name could not be found."), { code: "ENOTFOUND" }), "", 0);
      if (list.some((a) => isPrivateIp(a.address))) return callback(Object.assign(new Error("That address is not public."), { code: "EPRIVATE" }), "", 0);
      if (options?.all) return callback(null, list);
      callback(null, list[0].address, list[0].family);
    });
  };
}

export interface FetchedPage {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export interface SafeFetchDeps {
  request?: typeof https.request;
  resolve?: Resolve;
  /** the body is cut after this many bytes */
  maxBytes?: number;
}

export function createSafeFetch(deps: SafeFetchDeps = {}) {
  const request = deps.request ?? https.request;
  const lookup = pinnedLookup(deps.resolve);
  const cap = deps.maxBytes ?? 3_000_000;
  return (url: string, init: { signal: AbortSignal; headers: Record<string, string> }): Promise<FetchedPage> =>
    new Promise<FetchedPage>((resolve, reject) => {
      let u: URL;
      try { u = new URL(url); } catch { return reject(new Error("That is not a valid web address.")); }
      if (u.protocol !== "https:") return reject(new Error("Only https:// addresses are allowed."));
      const req = request(
        { protocol: "https:", hostname: u.hostname.replace(/^\[|\]$/g, ""), port: 443, path: u.pathname + u.search, method: "GET", lookup: lookup as any, signal: init.signal, headers: { ...init.headers, "accept-encoding": "identity" } },
        (res) => {
          const status = res.statusCode ?? 0;
          const headers = { get: (n: string) => { const v = res.headers[n.toLowerCase()]; return Array.isArray(v) ? (v[0] ?? null) : (v ?? null); } };
          if (status < 200 || status >= 300) { res.resume(); return resolve({ status, headers, text: async () => "" }); } // redirects and errors: nothing to read
          // read at once (so the connection never hangs half-open), but never more than `cap` bytes
          const body = new Promise<string>((done, fail) => {
            const chunks: Buffer[] = []; let size = 0; let finished = false;
            const end = () => { if (!finished) { finished = true; done(Buffer.concat(chunks).toString("utf8")); } };
            res.on("data", (c: Buffer) => {
              if (finished) return;
              size += c.length;
              chunks.push(size > cap ? c.subarray(0, c.length - (size - cap)) : c);
              if (size >= cap) { end(); res.destroy(); }
            });
            res.on("end", end);
            res.on("error", (e) => { if (!finished) { finished = true; fail(e); } });
            res.on("close", end);
          });
          body.catch(() => {}); // an unread body must not become an unhandled rejection
          resolve({ status, headers, text: () => body });
        },
      );
      req.on("error", (e: any) => reject(e?.code === "EPRIVATE" || e?.code === "ENOTFOUND" ? new Error(e.message) : e?.name === "AbortError" ? new Error("The website took too long to answer.") : new Error("The website could not be reached.")));
      req.end();
    });
}
