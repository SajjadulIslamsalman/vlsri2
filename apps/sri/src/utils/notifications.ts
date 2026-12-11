/**
 * SRI AI alert desk. Works in two environments:
 *
 *  - Installed Android/iOS app (Capacitor): the WebView has NO Notification API, so the native LocalNotifications plugin is
 *    used (reached through window.Capacitor.Plugins, no import needed). It can also SCHEDULE alerts ahead of time, which
 *    fire even when the app is closed.
 *  - Browser / PWA: ServiceWorkerRegistration.showNotification() (required on mobile browsers), with the constructor as
 *    a desktop fallback. Permission can only be requested from a tap, so enableNotifications() is wired to a button.
 */

export type NotifState = "unsupported" | "default" | "granted" | "denied";

type NativePlugin = {
  checkPermissions(): Promise<{ display: string }>;
  requestPermissions(): Promise<{ display: string }>;
  schedule(o: { notifications: Array<Record<string, unknown>> }): Promise<unknown>;
  /** Android 12+: whether alerts may be delivered at the exact minute (the "Alarms & reminders" switch) */
  checkExactNotificationSetting?(): Promise<{ exact_alarm: string }>;
  changeExactNotificationSetting?(): Promise<{ exact_alarm: string }>;
};

function nativePlugin(): NativePlugin | null {
  const cap = (typeof window !== "undefined" ? (window as any).Capacitor : null);
  if (!cap || !cap.isNativePlatform?.()) return null;
  return (cap.Plugins?.LocalNotifications as NativePlugin) ?? null;
}
export const isNativeApp = () => typeof window !== "undefined" && !!(window as any).Capacitor?.isNativePlatform?.();

const mapNative = (d: string): NotifState => (d === "granted" ? "granted" : d === "denied" ? "denied" : "default");
let cachedNative: NotifState = "default";

/** Synchronous view of the last known state. Call refreshNotificationState() once on mount for the native app. */
export function notificationState(): NotifState {
  if (isNativeApp()) return nativePlugin() ? cachedNative : "unsupported";
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission as NotifState;
}

export async function refreshNotificationState(): Promise<NotifState> {
  const n = nativePlugin();
  if (n) { try { cachedNative = mapNative((await n.checkPermissions()).display); } catch { cachedNative = "default"; } }
  return notificationState();
}

let seq = 1;
export function idFor(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h) % 2_000_000_000 || seq++;
}

export async function sendNotification(title: string, body: string, tag?: string): Promise<boolean> {
  if (notificationState() !== "granted") return false;
  const n = nativePlugin();
  if (n) {
    try { await n.schedule({ notifications: [{ id: idFor(tag ?? title + Date.now()), title, body }] }); return true; } catch { return false; }
  }
  const opts: NotificationOptions & { vibrate?: number[] } = { body, icon: "/icons/icon-192.png", badge: "/icons/icon-192.png", tag, vibrate: [120, 60, 120] };
  try {
    if ("serviceWorker" in navigator) {
      const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 1500))]);
      if (reg) { await reg.showNotification(title, opts); return true; }
    }
  } catch { /* fall through to the constructor */ }
  try { new Notification(title, opts); return true; } catch { return false; }
}

/** Native app only: queue a notification for a future time; it fires even if the app is closed. Same id replaces the old one. */
export async function scheduleNotification(key: string, atMs: number, title: string, body: string): Promise<boolean> {
  const n = nativePlugin();
  if (!n || notificationState() !== "granted" || atMs <= Date.now()) return false;
  try { await n.schedule({ notifications: [{ id: idFor(key), title, body, schedule: { at: new Date(atMs), allowWhileIdle: true } }] }); return true; } catch { return false; }
}

/**
 * Android 12+ delivers scheduled alerts late unless the user allows "Alarms & reminders". Opens that settings page once.
 * "granted" = nothing to do, "asked" = the page was opened, "unsupported" = older Android or an older plugin.
 */
export async function askExactAlarms(n: Pick<NativePlugin, "checkExactNotificationSetting" | "changeExactNotificationSetting">): Promise<"granted" | "asked" | "unsupported"> {
  try {
    if (!n.checkExactNotificationSetting || !n.changeExactNotificationSetting) return "unsupported";
    if ((await n.checkExactNotificationSetting())?.exact_alarm === "granted") return "granted";
    await n.changeExactNotificationSetting();
    return "asked";
  } catch {
    return "unsupported";
  }
}

/** Must be called from a tap. */
export async function enableNotifications(): Promise<NotifState> {
  const n = nativePlugin();
  if (n) {
    try { cachedNative = mapNative((await n.requestPermissions()).display); } catch { cachedNative = "denied"; }
  } else {
    if (notificationState() === "unsupported") return "unsupported";
    if (Notification.permission === "default") await Notification.requestPermission();
  }
  const s = notificationState();
  // installed app: also sign this phone up for server pushes (signal results while the app is closed)
  if (s === "granted" && isNativeApp()) window.dispatchEvent(new CustomEvent("sri:push-enable"));
  if (s === "granted") await sendNotification("SRI AI alerts are on 🔔", "You will be notified when a signal hits take-profit or stop-loss, and before high-impact news.", "sri-welcome");
  // on-time delivery of the scheduled news alerts needs the exact-alarm switch on Android 12+
  if (s === "granted" && n) await askExactAlarms(n);
  return s;
}

/** Kept for old call sites; it no longer asks for permission on page load. */
export function requestNotificationPermission() { /* intentionally empty */ }
