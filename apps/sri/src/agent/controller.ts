/**
 * The voice agent as the rest of the app sees it: ONE object that lives above every screen, so the conversation keeps going when
 * the person asks SRI AI to "show the news". The terminal reads it through a store bridge (state/voice.ts); the orb reads
 * loudness through levels(), which is not reactive on purpose (it is sampled every animation frame).
 *
 * What it adds on top of LiveSession:
 *   - the real data behind the tools (the same fetchers the screens use), the saved journal and the selected asset;
 *   - the on-screen "Allow?" for opening another app. ONLY a trusted tap on the button approves it;
 *   - the number check: numbers the model speaks after a market snapshot must be in a tool result, else the caption is flagged;
 *   - the microphone stops when the app goes to the background (Android does not allow background listening anyway, and a mic
 *     that keeps listening when you cannot see it is not acceptable);
 *   - settings, the audit log, and the plain-language notices when a conversation ends.
 */
import { fetchCalendar, fetchForecast, fetchNews, fetchOhlc, fetchPrices, fetchSentimentFeeds, fetchWebSearch } from "../services/api.ts";
import { getUserKey } from "../services/userKey.ts";
import { readStore } from "../utils/safeStorage.ts";
import { unsupportedNumbers } from "../ai/local/prompt.ts";
import { createBrowserAudio, type BrowserAudio } from "./audioIO.ts";
import { parseJournal, selectedAssetFrom } from "./appData.ts";
import { createLauncher } from "./launcher.ts";
import { LiveSession, type AgentState, type EndReason, type SocketLike, type Turn } from "./liveSession.ts";
import { createNativeBridge, findNativePlugin, sessionCapabilities, type NativeBridge } from "./native.ts";
import { buildInstruction } from "./prompt.ts";
import { POLICY, PolicyGate, type AuditEntry } from "./policy.ts";
import { loadSettings, sanitizeSettings, saveSettings, type AgentSettings } from "./settings.ts";
import { createToolRunner, toolDeclarations, type ToolDeps } from "./tools.ts";

/**
 * Numbers that belong to trading knowledge, not to the market: Fibonacci levels, the usual moving-average lengths, round
 * percentages. The agent teaches strategies, so these are said without a tool result and must not be flagged.
 */
const CONCEPT_NUMBERS = [23.6, 38.2, 50, 61.8, 78.6, 88.6, 100, 127.2, 161.8, 200, 261.8, 21, 26, 30, 55, 70, 80];

export interface ConfirmView {
  id: number;
  /** "TradingView" or "MetaTrader 5" */
  label: string;
  /** ms since epoch when it counts as refused */
  until: number;
}

/** What the Android extras (android-native/) can do on this phone. null on the website and in an APK built without them. */
export interface NativeInfo {
  /** the accessibility service is switched on in Android's settings */
  control: boolean;
  /** this Android version can take a screenshot for the AI */
  screenshot: boolean;
}

export interface AgentView {
  native: NativeInfo | null;
  state: AgentState;
  /** a problem to show; "NO_KEY" means the Gemini key is missing */
  error: string | null;
  /** a calm explanation of why the conversation ended */
  notice: string | null;
  turns: Turn[];
  settings: AgentSettings;
  audit: AuditEntry[];
  confirm: ConfirmView | null;
  muted: boolean;
  hasKey: boolean;
  startedAt: number | null;
}

export const NO_KEY = "NO_KEY";

function unsupportedReason(): string | null {
  if (typeof window === "undefined") return "Voice needs a browser or the app.";
  if (!window.isSecureContext) return "Voice needs a secure (https) page.";
  if (typeof WebSocket === "undefined") return "This browser cannot open the voice connection.";
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") return "This browser cannot use the microphone.";
  return null;
}

const NOTICES: Record<EndReason, (min: number) => string | null> = {
  user: () => null,
  error: () => null,
  idle: (min) => `Stopped after ${min} minute${min === 1 ? "" : "s"} of silence, so the microphone is off.`,
  background: () => "Stopped because the app went to the background. The microphone is off.",
};

class AgentController {
  private view: AgentView;
  private listeners = new Set<() => void>();
  /** screen control counts only while this conversation really has it: the setting is on AND Android's service is on */
  private ctrl = false;
  /** the voice keeps going while TradingView / MetaTrader 5 is in front (the foreground service was asked for) */
  private bg = false;
  private unsubVoiceStopped: (() => void) | null = null;
  private gate = new PolicyGate(() => Date.now(), { screen: () => this.ctrl });
  private session: LiveSession | null = null;
  private audio: BrowserAudio | null = null;
  private facts: unknown[] = [];
  private pending: { id: number; resolve: (ok: boolean) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private nextConfirmId = 1;
  private bound = false;
  private launch = createLauncher();
  private native: NativeBridge | null;

  constructor(native: NativeBridge | null = createNativeBridge(findNativePlugin())) {
    this.native = native;
    this.view = {
      native: native ? { control: false, screenshot: false } : null,
      state: "off", error: null, notice: null, turns: [], settings: loadSettings(), audit: [],
      confirm: null, muted: false, hasKey: getUserKey() !== null, startedAt: null,
    };
  }

  /** Asks the Android side what is switched on (the person may have just come back from Android's settings). */
  async refreshNative(): Promise<void> {
    if (!this.native) return;
    const st = await this.native.status();
    this.set({ native: { control: st?.control === true, screenshot: st?.screenshot === true } });
  }

  /** Opens Android's Accessibility settings, where SRI AI screen control is switched on. */
  openAccessibilitySettings(): void {
    void this.native?.openAccessibilitySettings();
  }

  // ── React binding ─────────────────────────────────────────────────────────
  subscribe = (cb: () => void): (() => void) => {
    this.bind();
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  };
  getSnapshot = (): AgentView => this.view;

  /** loudness of what the microphone hears and of what SRI AI says, 0..1 (sampled by the orb every frame) */
  levels = (): { input: number; output: number } => ({ input: this.audio?.inputLevel() ?? 0, output: this.audio?.outputLevel() ?? 0 });

  private set(patch: Partial<AgentView>) {
    this.view = { ...this.view, ...patch };
    for (const l of this.listeners) l();
  }

  private bind() {
    if (this.bound || typeof window === "undefined") return;
    this.bound = true;
    window.addEventListener("sri:key", () => this.set({ hasKey: getUserKey() !== null, error: this.view.error === NO_KEY ? null : this.view.error }));
    // The microphone never stays on out of sight, EXCEPT when the person switched on "voice outside the app": then Android shows a
    // notification with a Stop button for as long as the microphone is on, and the quiet-time limit still ends it.
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && !this.bg) this.session?.stop("background");
      if (!document.hidden) void this.refreshNative();
    });
    window.addEventListener("pagehide", () => { if (!this.bg) this.session?.stop("background"); });
    void this.refreshNative();
  }

  // ── conversation ──────────────────────────────────────────────────────────
  /** Starts a conversation (from a tap). `text` is sent as the first message, e.g. from a quick-prompt chip. */
  start(text?: string): void {
    this.bind();
    if (this.session) { if (text) this.session.sendText(text); return; }
    const key = getUserKey();
    if (!key) { this.set({ error: NO_KEY, notice: null, hasKey: false }); return; }
    const bad = unsupportedReason();
    if (bad) { this.set({ error: bad, notice: null }); return; }

    const s = this.view.settings;
    // what this conversation may do outside the app. Both need the Android extras; screen control also needs Android's service on.
    const cap = sessionCapabilities(s, !!this.native, this.view.native);
    this.bg = cap.background;
    this.ctrl = cap.control;
    if (this.bg && this.native) {
      this.unsubVoiceStopped?.();
      this.unsubVoiceStopped = this.native.onVoiceStopped(() => this.session?.stop("user")); // the Stop button of the notification
      void this.native.startVoiceService().then((ok) => {
        if (ok) return;
        // it could not start: the conversation goes on, but it behaves as before (it stops when the app is left)
        this.bg = false;
        this.set({ notice: "Voice outside the app could not start. SRI AI stops when you leave the app." });
        if (typeof document !== "undefined" && document.hidden) this.session?.stop("background");
      });
    }
    this.facts = [{ nowUtc: new Date().toISOString() }];
    const audio = createBrowserAudio({ robot: s.robot });
    audio.unlock(); // inside the tap, so the browser allows sound
    this.audio = audio;
    const runner = createToolRunner(this.toolDeps(), this.gate);

    const session = new LiveSession({
      openSocket: (url) => { const ws = new WebSocket(url); ws.binaryType = "arraybuffer"; return ws as unknown as SocketLike; },
      audio,
      runTool: async (call) => {
        const out = await runner.run(call);
        if (out.facts !== undefined) { this.facts.push(out.facts); if (this.facts.length > 14) this.facts.splice(1, this.facts.length - 14); }
        this.set({ audit: this.gate.entries() });
        return out;
      },
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      instruction: () => buildInstruction({ nowIso: new Date().toISOString(), asset: selectedAssetFrom(readStore("ultima_selected_asset")), lang: this.view.settings.lang, background: this.bg, control: this.ctrl }),
      tools: toolDeclarations({ screen: this.ctrl }),
      check: (t) => this.checkNumbers(t),
    }, {
      onState: (st) => this.set({ state: st }),
      onTurns: (turns) => this.set({ turns }),
      onError: (error) => this.set({ error }),
      onEnded: (reason) => this.ended(reason),
    });
    this.session = session;
    this.set({ state: "connecting", error: null, notice: null, turns: [], muted: false, startedAt: Date.now(), hasKey: true });
    session.start({ apiKey: key, voice: s.voice, autoStopMs: s.autoStopMin * 60_000 });
    if (text) session.sendText(text);
  }

  stop(): void {
    this.session?.stop("user");
  }

  sendText(text: string): void {
    if (this.session) this.session.sendText(text);
    else this.start(text);
  }

  setMuted(m: boolean): void {
    this.session?.setMuted(m);
    this.set({ muted: m });
  }

  dismissMessage(): void {
    this.set({ error: null, notice: null });
  }

  setSettings(patch: Partial<AgentSettings>): void {
    const s = sanitizeSettings({ ...this.view.settings, ...patch });
    saveSettings(s);
    this.audio?.setRobot(s.robot); // the texture changes live; voice, language and quiet time apply to the next conversation
    this.set({ settings: s });
  }

  private ended(reason: EndReason) {
    this.session = null;
    this.audio = null;
    // the microphone service and the screen control end with the conversation
    if (this.bg) void this.native?.stopVoiceService();
    this.unsubVoiceStopped?.();
    this.unsubVoiceStopped = null;
    this.bg = false;
    this.ctrl = false;
    this.answer(false);
    this.set({ notice: NOTICES[reason](this.view.settings.autoStopMin), muted: false, audit: this.gate.entries() });
  }

  /** Spoken numbers must come from a tool result. Only checked once a market snapshot is in the conversation. */
  private checkNumbers(text: string): string[] {
    const hasSnapshot = this.facts.some((f) => !!f && typeof f === "object" && "engine" in (f as Record<string, unknown>));
    return hasSnapshot ? unsupportedNumbers(text, this.facts, CONCEPT_NUMBERS) : [];
  }

  // ── "Allow?" for opening another app ─────────────────────────────────────
  private requestConfirm(req: { tool: string; label: string }): Promise<boolean> {
    if (this.pending) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const id = this.nextConfirmId++;
      const timer = setTimeout(() => this.answer(false, id), POLICY.confirmTimeoutMs);
      this.pending = { id, resolve, timer };
      this.set({ confirm: { id, label: req.label, until: Date.now() + POLICY.confirmTimeoutMs } });
    });
  }

  /**
   * Called by the Allow / Deny buttons. `trusted` is the click event's isTrusted flag: a script-made click can never approve.
   * Called with no id it refuses whatever is pending (used when the conversation ends).
   */
  answer(ok: boolean, id?: number, trusted: boolean = false): void {
    const p = this.pending;
    if (!p || (id !== undefined && p.id !== id)) return;
    if (ok && trusted !== true) return;
    clearTimeout(p.timer);
    this.pending = null;
    this.set({ confirm: null });
    p.resolve(ok);
  }

  // ── what the tools can reach ──────────────────────────────────────────────
  private toolDeps(): ToolDeps {
    return {
      nowMs: () => Date.now(),
      asset: () => selectedAssetFrom(readStore("ultima_selected_asset")),
      fetchOhlc: (a, tf, o) => fetchOhlc(a, tf, o),
      fetchPrices: () => fetchPrices(),
      fetchCalendar: (a, o) => fetchCalendar(a, o),
      fetchNews: (a, o) => fetchNews(a, o),
      fetchSentimentFeeds: (a, tf) => fetchSentimentFeeds(a, tf),
      fetchForecast: (a, tf) => fetchForecast(a, tf),
      fetchWebSearch: (q) => fetchWebSearch(q),
      journal: () => parseJournal(readStore("ultima_signals_list")),
      navigate: (screen, asset) => { window.dispatchEvent(new CustomEvent("sri:goto", { detail: { tab: screen, asset } })); },
      launchApp: (pkg) => this.launch(pkg).then((r) => (r.ok ? { ok: true } : { ok: false, reason: r.reason })),
      confirm: (req) => this.requestConfirm(req),
      screen: this.ctrl && this.native ? this.native : undefined,
      sendFrame: (b64) => this.session?.sendFrame(b64),
      background: () => this.bg,
    };
  }
}

let instance: AgentController | null = null;
export function getAgent(): AgentController {
  if (!instance) instance = new AgentController();
  return instance;
}
/** For tests: a controller with a fake Android side. */
export function createAgentControllerForTest(native: NativeBridge | null): AgentController {
  return new AgentController(native);
}
export type { AgentController };
