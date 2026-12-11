/**
 * Express 4 ignores the promise an async route handler returns, so a single rejection (for example a request body
 * of an unexpected shape reaching `.map` or `[...x]`) becomes an unhandled rejection and, on current Node versions,
 * terminates the whole server. `guardAsyncRoutes` wraps every handler registered through app.get/post/put/patch/delete
 * so that such errors are passed to `next(err)` and end up in `jsonErrorHandler` instead.
 *
 * Both functions are framework-light on purpose (no Express imports) so they can be unit-tested with fakes.
 */

type Handler = (...args: any[]) => unknown;

function wrapHandler(h: Handler): Handler {
  return function wrapped(this: unknown, req: unknown, res: unknown, next: (e?: unknown) => void) {
    try {
      const r = h.call(this, req, res, next);
      // the returned promise resolves once a rejection has been handed to next(), so it can never reject itself
      if (r && typeof (r as Promise<unknown>).catch === "function") return (r as Promise<unknown>).catch(next);
      return r;
    } catch (e) {
      next(e);
      return undefined;
    }
  };
}

export function guardAsyncRoutes(app: Record<string, any>): void {
  for (const method of ["get", "post", "put", "patch", "delete"]) {
    const original = app[method];
    if (typeof original !== "function") continue;
    app[method] = function (this: unknown, ...args: unknown[]) {
      // app.get("setting") is Express's settings getter, not a route
      if (method === "get" && args.length === 1) return original.apply(this, args);
      // functions with 4 parameters are error handlers: leave them alone
      const wrapped = args.map((a) => (typeof a === "function" && a.length < 4 ? wrapHandler(a as Handler) : a));
      return original.apply(this, wrapped);
    };
  }
}

/** Final Express error middleware: JSON, correct status for body-parser errors, no stack traces or internals. */
export function jsonErrorHandler(
  err: any,
  _req: unknown,
  res: { headersSent?: boolean; status: (n: number) => { json: (b: unknown) => unknown } },
  next: (e?: unknown) => void,
  log: (msg: string) => void = console.error,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }
  const raw = Number.isInteger(err?.status) ? err.status : Number.isInteger(err?.statusCode) ? err.statusCode : 500;
  const status = raw >= 400 && raw < 600 ? raw : 500;
  if (status >= 500) log(`[SERVER ERROR] ${String(err?.message ?? err).slice(0, 300)}`);
  const message =
    status >= 500 ? "Internal server error"
    : status === 413 ? "Request body too large"
    : status === 400 ? "Bad request"
    : "Request error";
  res.status(status).json({ error: message });
}
