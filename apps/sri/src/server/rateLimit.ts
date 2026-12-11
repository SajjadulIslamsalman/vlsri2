/**
 * Small in-memory rate limiter. No dependencies, so it is unit-tested with fake requests.
 *
 * Fixed window per key: at most `max` requests per `windowMs`. The key says WHO is limited: a signed-in user's uid (exact,
 * independent of any proxy set-up) or the caller's IP. IP limits only work when the proxy hop count is right
 * (TRUST_PROXY, see .env.example): if it is wrong every visitor looks like the proxy and they all share one bucket.
 * That is why the IP limits in server.ts are generous and the strict ones are per signed-in user.
 *
 * State lives in this process only (a restart resets it, several instances do not share it). That is enough to stop
 * accidental loops and cheap abuse on a single small server; it is not a replacement for a gateway or WAF.
 */

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
}

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  /** Who is being limited. Return null or "" to let the request through unlimited. */
  key: (req: any) => string | null | undefined;
  /** Sent to the caller together with HTTP 429. */
  message?: string;
  now?: () => number;
  /** Memory bound: above this many tracked keys, expired ones are dropped first, then the oldest. */
  maxKeys?: number;
}

export type RateLimiter = ((req: any, res: any, next: (e?: unknown) => void) => void) & {
  consume(key: string): RateLimitDecision;
  size(): number;
};

export function createRateLimiter(o: RateLimiterOptions): RateLimiter {
  const now = o.now ?? Date.now;
  const maxKeys = o.maxKeys ?? 20_000;
  const hits = new Map<string, { count: number; resetAt: number }>();
  let lastSweep = now();

  function evict(t: number): void {
    for (const [k, v] of hits) if (v.resetAt <= t) hits.delete(k);
    if (hits.size > maxKeys) {
      let drop = hits.size - Math.floor(maxKeys * 0.9);
      for (const k of hits.keys()) {
        if (drop-- <= 0) break;
        hits.delete(k);
      }
    }
  }

  function consume(key: string): RateLimitDecision {
    const t = now();
    if (t - lastSweep >= o.windowMs || hits.size >= maxKeys) {
      evict(t);
      lastSweep = t;
    }
    let e = hits.get(key);
    if (!e || e.resetAt <= t) {
      e = { count: 0, resetAt: t + o.windowMs };
      hits.set(key, e);
    }
    e.count++;
    return {
      allowed: e.count <= o.max,
      limit: o.max,
      remaining: Math.max(0, o.max - e.count),
      retryAfterSec: Math.max(1, Math.ceil((e.resetAt - t) / 1000)),
    };
  }

  const middleware = (req: any, res: any, next: (e?: unknown) => void): void => {
    const k = o.key(req);
    if (!k) return next();
    const d = consume(String(k));
    res.setHeader("RateLimit-Limit", String(d.limit));
    res.setHeader("RateLimit-Remaining", String(d.remaining));
    if (d.allowed) return next();
    res.setHeader("Retry-After", String(d.retryAfterSec));
    res.status(429).json({
      success: false,
      rateLimited: true,
      retryAfterSec: d.retryAfterSec,
      error: o.message ?? "Too many requests. Please wait a little and try again.",
    });
  };

  return Object.assign(middleware, { consume, size: () => hits.size });
}

let ipHeader = "";
/**
 * Optional: take the visitor's address from a header the hosting platform sets (for example "true-client-ip" on Render,
 * "cf-connecting-ip" behind Cloudflare) instead of counting proxy hops. Only safe when the server can be reached ONLY
 * through that platform, otherwise a caller could write the header himself. Empty = off.
 */
export function setClientIpHeader(name: string | undefined): void {
  ipHeader = (name ?? "").trim().toLowerCase();
}

/** The caller's address: the configured header if present and valid, else as Express sees it (needs a right `trust proxy`). */
export const clientIp = (req: any): string => {
  if (ipHeader) {
    const raw = req?.headers?.[ipHeader];
    const first = String(Array.isArray(raw) ? raw[0] : raw ?? "").split(",")[0].trim();
    if (/^[0-9a-fA-F:.]{3,45}$/.test(first)) return first;
  }
  return String(req?.ip || req?.socket?.remoteAddress || "unknown");
};
export const keyByIp = (req: any): string => `ip:${clientIp(req)}`;
/** uid of the signed-in user, or null (= not limited here; use on routes that already require sign-in). */
export const keyByUser = (req: any): string | null => (req?.user?.uid ? `u:${req.user.uid}` : null);
export const keyByUserOrIp = (req: any): string => keyByUser(req) ?? keyByIp(req);

/** Reads a positive integer from an environment value; anything else gives the fallback. */
export function envInt(raw: string | undefined, fallback: number, min = 1): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
}

/**
 * Value for Express's `trust proxy` from the TRUST_PROXY variable.
 * Empty: one hop in production (Render, Railway, Fly and Cloud Run put exactly one proxy in front), none otherwise.
 * A number is the count of proxy hops to trust; "false" turns it off; anything else (for example
 * "loopback, uniquelocal") is passed to Express as an address list.
 */
export function parseTrustProxy(raw: string | undefined, production: boolean): boolean | number | string {
  const v = (raw ?? "").trim();
  if (!v) return production ? 1 : false;
  if (/^(false|off|no|0)$/i.test(v)) return false;
  if (/^\d+$/.test(v)) return Number(v);
  if (/^(true|on|yes)$/i.test(v)) return true;
  return v;
}
