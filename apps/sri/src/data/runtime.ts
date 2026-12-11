/**
 * Decides, once, where the app's data comes from.
 *
 *  - Website served by the Express server (a browser): the old same-origin /api + WebSocket path.
 *  - Installed Android app built WITH a server address (VITE_API_BASE, e.g. the Render address): the app talks to that
 *    same server over the phone's native HTTP (no browser CORS rules) and a WebSocket. This is the normal setup.
 *  - Installed app built WITHOUT a server address: the phone fetches the data itself (data/localApp.ts), no server at all.
 *    This is the default for new builds (see .github/workflows/android-apk.yml): nothing to host, nothing to pay for.
 */
import { createAppFetch, type AppFetch, type AppFetchInit, type AppResponse } from "./appFetch.ts";
import { BrowserSocket } from "./browserSocket.ts";
import { createLocalApp, type LocalApp } from "./localApp.ts";
import { fetchWithDeadline } from "./deadline.ts";
import { createNativeTransport, nativeHttpPlugin } from "./nativeHttp.ts";
import type { Transport } from "../server/net.ts";

/** Server address baked into the build ("" when none). */
export function apiBase(): string {
  const env = (import.meta as any)?.env ?? {};
  const v = env.VITE_API_BASE ?? env.VITE_FALLBACK_API;
  return typeof v === "string" ? v.trim().replace(/\/+$/, "") : "";
}

/** Address of the published Kronos forecasts file baked into the build ("" when none). Used only by the server-free app. */
export function forecastUrl(): string {
  const v = ((import.meta as any)?.env ?? {}).VITE_FORECAST_URL;
  return typeof v === "string" && /^https:\/\//i.test(v.trim()) ? v.trim() : "";
}

let transport: Transport | null | undefined;
function nativeTransport(): Transport | null {
  if (transport === undefined) {
    const plugin = nativeHttpPlugin();
    transport = plugin ? createNativeTransport(plugin) : null;
  }
  return transport;
}

let local: LocalApp | null | undefined;
/** The on-phone data service inside the installed app; null in a browser. */
export function getLocalApp(): LocalApp | null {
  if (local !== undefined) return local;
  const t = nativeTransport();
  // with a server address the server is the data source; the on-phone service is only for the serverless build
  local = t && !apiBase()
    ? createLocalApp({
        transport: t,
        connectSocket: typeof WebSocket === "undefined" ? undefined : (url) => new BrowserSocket(url),
        forecastUrl: forecastUrl() || undefined,
        log: (m) => console.log(m),
      })
    : null;
  return local;
}

/** True when a server is available to talk to (always in a browser; in the app only when a fallback address was set). */
export function hasRemoteServer(): boolean {
  return nativeTransport() ? apiBase() !== "" : true;
}

let appFetch: AppFetch | null = null;
/** The fetch every screen uses for /api/... paths. */
export function getAppFetch(): AppFetch {
  if (appFetch) return appFetch;
  const t = nativeTransport();
  const base = apiBase();
  const remote: AppFetch = t
    ? async (url, init?: AppFetchInit): Promise<AppResponse> => {
        let json: unknown;
        if (typeof init?.body === "string") { try { json = JSON.parse(init.body); } catch { json = undefined; } }
        const full = joinBase(base, url);
        const r = await t({ url: full, method: init?.method === "POST" ? "POST" : "GET", headers: init?.headers, json, timeoutMs: 25_000 });
        return { ok: r.ok, status: r.status, json: () => r.json() };
      }
    : (url, init) => fetchWithDeadline((u, i) => fetch(u, i), url, init as RequestInit) as Promise<AppResponse>;
  appFetch = createAppFetch({ local: getLocalApp(), remote, fallbackBase: "" });
  return appFetch;
}

/** Where the live-price WebSocket lives, or null when there is no server (the phone then polls the sources itself). */
export function socketUrlFor(o: { native: boolean; base: string; location?: { protocol: string; host: string } }): string | null {
  if (o.native) return o.base ? o.base.replace(/^http/i, "ws") : null;
  if (!o.location) return null;
  return `${o.location.protocol === "https:" ? "wss:" : "ws:"}//${o.location.host}`;
}

/** A path on the configured server; an address that is already complete is left alone. */
export function joinBase(base: string, url: string): string {
  return /^https?:\/\//i.test(url) ? url : base + url;
}

export function priceSocketUrl(): string | null {
  return socketUrlFor({ native: nativeTransport() != null, base: apiBase(), location: typeof window !== "undefined" ? window.location : undefined });
}

// ── live-price feed lifetime: runs only while a screen needs prices AND the app is on screen (saves battery and data) ──
let feedUsers = 0;
function applyVisibility(): void {
  const app = getLocalApp();
  if (!app) return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") app.stopFeed();
  else if (feedUsers > 0) app.startFeed();
}

/** Call when a component starts needing live prices; call the returned function when it stops. No-op in a browser. */
export function retainLocalFeed(): () => void {
  const app = getLocalApp();
  if (!app) return () => {};
  feedUsers++;
  if (feedUsers === 1 && typeof document !== "undefined") document.addEventListener("visibilitychange", applyVisibility);
  applyVisibility();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    feedUsers--;
    if (feedUsers === 0) {
      app.stopFeed();
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", applyVisibility);
    }
  };
}
