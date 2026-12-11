/**
 * The page's side of the two Android extras (android-native/): voice that keeps going outside the app, and screen control.
 * The page reaches the Java side as Capacitor.Plugins.SriNative. On the website, or in an APK built without the extras, there is no
 * such plugin: findNativePlugin() returns null and the app simply does not offer these two features.
 *
 * This file only talks to the plugin and cleans what comes back (the plugin's answers are data, never trusted blindly).
 * WHAT may be done is decided in policy.ts before a call is made, and again in the Java service at the moment of the action.
 * Everything here is injected or passed in, so it is tested in Node with a fake plugin.
 */

export interface RawNativePlugin {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [method: string]: any;
}

export interface NativeStatus {
  /** the accessibility service is switched on in Android's settings */
  control: boolean;
  /** the foreground microphone service is running */
  voiceService: boolean;
  sdk: number;
  /** this Android version can take a screenshot for the AI (Android 11+) */
  screenshot: boolean;
}

export interface LookResult {
  /** TradingView or MetaTrader 5 is in front */
  allowed: boolean;
  app: string | null;
  width: number;
  height: number;
  labels: string[];
  /** base64 JPEG of the screen, when one could be taken */
  image: string | null;
  shotMessage: string | null;
}

export interface ActionResult {
  ok: boolean;
  /** a short code from the Java side, see explainNativeCode */
  message: string;
}

export interface NativeBridge {
  status(): Promise<NativeStatus | null>;
  openAccessibilitySettings(): Promise<boolean>;
  startVoiceService(): Promise<boolean>;
  stopVoiceService(): Promise<void>;
  /** called when the foreground service stops by itself (the Stop button of its notification, or it could not start) */
  onVoiceStopped(cb: () => void): () => void;
  look(o?: { shot?: boolean; maxWidth?: number }): Promise<LookResult>;
  tap(x: number, y: number): Promise<ActionResult>;
  swipe(x1: number, y1: number, x2: number, y2: number, durationMs?: number): Promise<ActionResult>;
  clickText(text: string): Promise<ActionResult>;
  typeText(text: string): Promise<ActionResult>;
  back(): Promise<ActionResult>;
}

/** The plugin, but only inside the installed Android app and only when it really is there. */
export function findNativePlugin(root: unknown = typeof window !== "undefined" ? window : undefined): RawNativePlugin | null {
  try {
    const cap = (root as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: Record<string, unknown> } } | undefined)?.Capacitor;
    if (!cap || typeof cap.isNativePlatform !== "function" || !cap.isNativePlatform()) return null;
    const p = cap.Plugins?.SriNative as RawNativePlugin | undefined;
    return p && typeof p.status === "function" ? p : null;
  } catch {
    return null;
  }
}

const MAX_IMAGE_CHARS = 700_000; // base64 of a ~500 KB picture: a 720 px wide JPEG is far smaller
const MAX_LABELS = 60;

const isRec = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const num = (x: unknown, fallback = 0): number => (typeof x === "number" && Number.isFinite(x) ? x : fallback);
const clamp1000 = (x: number): number => Math.max(0, Math.min(1000, Math.round(Number.isFinite(x) ? x : 0)));
const code = (e: unknown): string => {
  const m = isRec(e) && typeof e.message === "string" ? e.message : typeof e === "string" ? e : "";
  return /^[A-Z][A-Z0-9_]{2,40}$/.test(m.trim()) ? m.trim() : "FAILED";
};

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("TIMEOUT")), ms);
    Promise.resolve(p).then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

export function sanitizeStatus(raw: unknown): NativeStatus | null {
  if (!isRec(raw)) return null;
  return { control: raw.control === true, voiceService: raw.voiceService === true, sdk: Math.round(num(raw.sdk)), screenshot: raw.screenshot === true };
}

export function sanitizeLook(raw: unknown): LookResult {
  const r = isRec(raw) ? raw : {};
  const labels = Array.isArray(r.labels)
    ? r.labels.filter((x): x is string => typeof x === "string").map((s) => s.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 40)).filter(Boolean).slice(0, MAX_LABELS)
    : [];
  const image = typeof r.image === "string" && r.image.length > 0 && r.image.length <= MAX_IMAGE_CHARS && /^[A-Za-z0-9+/=]+$/.test(r.image) ? r.image : null;
  return {
    allowed: r.allowed === true,
    app: typeof r.app === "string" && r.app ? r.app.slice(0, 30) : null,
    width: Math.max(0, Math.round(num(r.width))),
    height: Math.max(0, Math.round(num(r.height))),
    labels,
    image,
    shotMessage: typeof r.shotMessage === "string" ? r.shotMessage.slice(0, 40) : null,
  };
}

/** What the model is told when an action did not happen: plain words, one next step. */
export function explainNativeCode(c: string): string {
  switch (c) {
    case "NOT_ALLOWED_APP": return "TradingView or MetaTrader 5 is not in front of the screen. Open it first (open_external_app), then try again.";
    case "BLOCKED_ORDER_BUTTON": return "That is an order button (Buy, Sell, Place, Confirm, Close, Delete, Modify or Submit). SRI AI never presses it. Tell the user to press it themselves.";
    case "NOT_FOUND": return "No visible button or menu item has that text. Look at the screen again.";
    case "BAD_TEXT": return "That text cannot be used.";
    case "NO_TEXT_FIELD": return "No text field has the focus. Tap the field first, then type.";
    case "GESTURE_CANCELLED":
    case "GESTURE_REJECTED": return "The touch did not go through. Look at the screen and try again.";
    case "CLICK_FAILED":
    case "TYPE_FAILED":
    case "BACK_FAILED": return "The action did not work. Look at the screen again.";
    case "CONTROL_OFF": return "SRI AI screen control is switched off in Android's Accessibility settings. Ask the user to switch it on.";
    case "SCREENSHOT_NEEDS_ANDROID_11": return "This phone is too old to take a screenshot for the AI. Only the labels on the screen can be read.";
    case "TIMEOUT": return "The phone did not answer in time. Look at the screen again.";
    case "SETTINGS_FAILED": return "The Accessibility settings could not be opened.";
    case "VOICE_SERVICE_FAILED": return "The background microphone service could not start.";
    default: return /^SCREENSHOT/.test(c) ? "A screenshot could not be taken." : `The action did not work (${c}).`;
  }
}

/**
 * What one conversation may do outside the app. Both need the Android extras to exist; screen control also needs Android's
 * accessibility service to be ON right now (the person can switch it off in Android's settings at any moment).
 */
export function sessionCapabilities(
  settings: { background: boolean; control: boolean },
  hasNative: boolean,
  status: { control: boolean } | null,
): { background: boolean; control: boolean } {
  return {
    background: hasNative && settings.background === true,
    control: hasNative && settings.control === true && status?.control === true,
  };
}

export function createNativeBridge(plugin: RawNativePlugin | null): NativeBridge | null {
  if (!plugin) return null;
  const act = async (method: string, args: Record<string, unknown>, ms = 7_000): Promise<ActionResult> => {
    try {
      const r = await withTimeout(plugin[method](args) as Promise<unknown>, ms);
      const ok = isRec(r) && r.ok === true;
      const message = isRec(r) && typeof r.message === "string" ? r.message.slice(0, 40) : ok ? "OK" : "FAILED";
      return { ok, message };
    } catch (e) {
      return { ok: false, message: code(e) };
    }
  };
  return {
    async status() {
      try { return sanitizeStatus(await withTimeout(plugin.status() as Promise<unknown>, 4_000)); } catch { return null; }
    },
    async openAccessibilitySettings() {
      try { await withTimeout(plugin.openAccessibilitySettings() as Promise<unknown>, 4_000); return true; } catch { return false; }
    },
    async startVoiceService() {
      try { const r = await withTimeout(plugin.startVoiceService() as Promise<unknown>, 5_000); return isRec(r) && r.ok === true; } catch { return false; }
    },
    async stopVoiceService() {
      try { await withTimeout(plugin.stopVoiceService() as Promise<unknown>, 4_000); } catch { /* already stopped */ }
    },
    onVoiceStopped(cb) {
      let handle: { remove?: () => unknown } | null = null;
      let removed = false;
      try {
        Promise.resolve(plugin.addListener?.("voiceStopped", () => cb())).then((h) => { handle = h ?? null; if (removed) void handle?.remove?.(); }).catch(() => { /* no listener support */ });
      } catch { /* old plugin */ }
      return () => { removed = true; try { void handle?.remove?.(); } catch { /* ignore */ } };
    },
    async look(o = {}) {
      try { return sanitizeLook(await withTimeout(plugin.look({ shot: o.shot !== false, maxWidth: Math.max(240, Math.min(1080, Math.round(o.maxWidth ?? 720))) }) as Promise<unknown>, 9_000)); } catch (e) {
        const c = code(e);
        return { allowed: false, app: null, width: 0, height: 0, labels: [], image: null, shotMessage: c };
      }
    },
    tap: (x, y) => act("tap", { x: clamp1000(x), y: clamp1000(y) }),
    swipe: (x1, y1, x2, y2, durationMs = 600) => act("swipe", { x1: clamp1000(x1), y1: clamp1000(y1), x2: clamp1000(x2), y2: clamp1000(y2), durationMs: Math.max(150, Math.min(3000, Math.round(durationMs))) }),
    clickText: (text) => act("clickText", { text: String(text).slice(0, 60) }),
    typeText: (text) => act("typeText", { text: String(text).slice(0, 100) }),
    back: () => act("back", {}),
  };
}
