/**
 * The installed app's network path.
 *
 * Inside the Android app the page is served from the phone itself (https://localhost), so a normal fetch() to Yahoo,
 * TradingView or Google News would be blocked by the browser's CORS rules. Capacitor ships a built-in native HTTP
 * plugin (CapacitorHttp) that makes the request from native code instead: no CORS, real timeouts, any header.
 *
 * It is reached through window.Capacitor.Plugins (like the notification plugin), so no @capacitor package is imported
 * and the same code still builds and tests in plain Node.
 */
import type { HttpRequest, HttpResponse, Transport } from "../server/net.ts";

/** The slice of the CapacitorHttp plugin that is used here. */
export interface NativeHttpPlugin {
  request(options: Record<string, unknown>): Promise<{ status: number; data?: unknown; headers?: Record<string, string> }>;
}

/** The plugin when running inside the installed app, otherwise null. */
export function nativeHttpPlugin(g: any = globalThis): NativeHttpPlugin | null {
  const cap = g?.Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  const p = cap.Plugins?.CapacitorHttp;
  return p && typeof p.request === "function" ? (p as NativeHttpPlugin) : null;
}

function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      const e = new Error("timeout");
      e.name = "TimeoutError";
      reject(e);
    }, ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

/** A Transport (see server/net.ts) that sends every request through the native HTTP plugin. */
export function createNativeTransport(plugin: NativeHttpPlugin): Transport {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const headers: Record<string, string> = { ...(req.headers ?? {}) };
    const options: Record<string, unknown> = {
      url: req.url,
      method: req.method ?? "GET",
      headers,
      connectTimeout: req.timeoutMs,
      readTimeout: req.timeoutMs,
      responseType: "text",
    };
    if (req.json !== undefined) {
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) headers["Content-Type"] = "application/json";
      options.data = req.json;
    }
    // the plugin has its own timeouts; this second deadline guarantees the promise settles even if the bridge stalls
    const r = await withDeadline(plugin.request(options), req.timeoutMs + 1500);
    const status = Number(r?.status) || 0;
    const raw = typeof r?.data === "string" ? r.data : r?.data == null ? "" : JSON.stringify(r.data);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => raw,
      json: async () => JSON.parse(raw),
    };
  };
}
