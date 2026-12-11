/**
 * Closed-app alerts on the installed Android app. The native PushNotifications plugin (Firebase Cloud Messaging) gives this
 * phone a token; the server stores it and pushes TP / SL results of the user's journal signals even when the app is closed.
 * The plugin is reached through window.Capacitor.Plugins (no import), exactly like LocalNotifications.
 */
export interface PushPlugin {
  requestPermissions(): Promise<{ receive: string }>;
  checkPermissions(): Promise<{ receive: string }>;
  register(): Promise<void>;
  addListener(ev: string, cb: (x: any) => void): Promise<unknown> | unknown;
}

export function pushPlugin(): PushPlugin | null {
  const cap = typeof window !== "undefined" ? (window as any).Capacitor : null;
  if (!cap || !cap.isNativePlatform?.()) return null;
  return (cap.Plugins?.PushNotifications as PushPlugin) ?? null;
}

export interface RegisterDeps {
  plugin: PushPlugin | null;
  getIdToken: () => Promise<string | null>;
  post: (url: string, token: string, body: unknown) => Promise<boolean>;
  showLocal: (title: string, body: string) => void;
  /** ask the system for permission (only from a tap); false = only use it if already granted */
  ask: boolean;
}

let registered = false;
export const __resetPushForTests = () => { registered = false; };

/** Returns "ok" once a token has been sent to the server, otherwise the reason it is not active. */
export async function registerForPush(d: RegisterDeps): Promise<"ok" | "no-plugin" | "denied" | "failed"> {
  const p = d.plugin;
  if (!p) return "no-plugin";
  try {
    let perm = (await p.checkPermissions()).receive;
    if (perm !== "granted" && d.ask) perm = (await p.requestPermissions()).receive;
    if (perm !== "granted") return "denied";
    if (!registered) {
      registered = true;
      await p.addListener("registration", async (t: { value?: string }) => {
        const idToken = await d.getIdToken();
        if (t?.value && idToken) await d.post("/api/push/register", idToken, { token: t.value });
      });
      // app open: Android shows no banner for a push received in the foreground, so show it ourselves
      await p.addListener("pushNotificationReceived", (n: { title?: string; body?: string }) => d.showLocal(n?.title ?? "SRI AI", n?.body ?? ""));
    }
    await p.register();
    return "ok";
  } catch {
    return "failed";
  }
}
