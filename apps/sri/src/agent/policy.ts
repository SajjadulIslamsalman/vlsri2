/**
 * SRI AI voice agent: the SECURITY LAYER. Pure: no network, no storage, no UI, so every rule here is unit-tested.
 *
 * The rules are enforced in code, not in a prompt. A prompt can be talked around; this cannot:
 *   1. Allowlist of TOOLS. A call whose name is not in TOOL_EFFECTS is refused, whatever the model says.
 *   2. Allowlist of EFFECTS per phase. Phase 1 (this build) can read the app's own data, move around the app, and open
 *      TradingView / MetaTrader 5. Controlling other apps ("device") and trading ("trade") are OFF.
 *   3. Allowlist of APPS. The model never supplies a package name. It picks a KEY (TRADINGVIEW | MT5) and this file maps
 *      the key to a fixed package; isAllowedPackage() is checked once more right before launching.
 *   4. A physical tap is required before any other app is opened. A spoken "yes" is not accepted (a TV, another person
 *      or a prompt-injection can speak too).
 *   5. Rate limits, so a looping model cannot hammer the data providers or fire app launches.
 *   6. An audit log of every decision, shown to the user.
 *
 * Layers outside this file (see docs/AGENT.md): the Android manifest <queries> lists only the two packages, so on
 * Android 11+ the OS itself hides every other app from this app.
 */

export type Effect = "read" | "navigate" | "open_app" | "screen" | "device" | "trade";

/**
 * What this build is allowed to do. Frozen on purpose; tests pin screen, device and trade to false.
 *
 * "screen" (operating TradingView / MetaTrader 5 on the screen) is OFF here and is switched on only at run time, by a PolicyGate
 * that was given a `screen()` switch: the person's own setting AND Android's accessibility service really being on. Even then the
 * order buttons stay out of reach (ORDER_WORDS below, and again inside the Android service), and "trade" never turns on.
 * "device" is the old, broader idea (control anything on the phone); it stays off for good.
 */
export const POLICY = Object.freeze({
  /** 1 = observe, analyse, talk. No trade execution. No control of other apps. */
  phase: 1,
  effects: Object.freeze({ read: true, navigate: true, open_app: true, screen: false, device: false, trade: false }) as Readonly<Record<Effect, boolean>>,
  maxCallsPerMinute: 12,
  /** steps on the screen come one after another (look, tap, look...), so they have their own, higher limit */
  maxScreenActionsPerMinute: 40,
  maxAppOpensPer5Min: 3,
  /** how long the on-screen "Allow?" stays before it counts as a refusal */
  confirmTimeoutMs: 20_000,
  /** serialized size limit for the arguments of one call */
  maxArgChars: 600,
});

/**
 * Every tool the agent may call, and what it does to the world. The registry in tools.ts must be a subset of this list
 * (a test checks it); a tool missing here cannot run even if it is declared there.
 */
export const TOOL_EFFECTS: Readonly<Record<string, Effect>> = Object.freeze({
  get_market_snapshot: "read",
  get_news: "read",
  get_calendar: "read",
  get_sentiment: "read",
  get_forecast: "read",
  get_journal_summary: "read",
  search_web: "read",
  navigate_app: "navigate",
  open_external_app: "open_app",
});

/** Operating the screen of the two allowed apps. Not part of TOOL_EFFECTS: these tools exist only while screen control is on. */
export const SCREEN_TOOL_EFFECTS: Readonly<Record<string, Effect>> = Object.freeze({
  screen_look: "screen",
  screen_tap: "screen",
  screen_swipe: "screen",
  screen_click_text: "screen",
  screen_type: "screen",
  screen_back: "screen",
});

/**
 * Buttons that move money or change an order. The agent never presses them and never types into them: the person does.
 * The same words are checked again inside the Android service (SriControlService.java); a test compares the two lists.
 */
export const ORDER_WORDS_SOURCE = "\\b(buy|sell|place|confirm|close|delete|modify|submit)\\b";
const ORDER_WORDS = new RegExp(ORDER_WORDS_SOURCE, "i");
export function isOrderLabel(label: unknown): boolean {
  if (typeof label !== "string") return false;
  // words of the label: camelCase and punctuation (view ids such as "btn_buy") become spaces
  return ORDER_WORDS.test(label.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[^A-Za-z]+/g, " "));
}

/** The only two apps the agent may ever open. */
export const ALLOWED_APPS = Object.freeze({
  TRADINGVIEW: Object.freeze({ pkg: "com.tradingview.tradingviewapp", label: "TradingView" }),
  MT5: Object.freeze({ pkg: "net.metaquotes.metatrader5", label: "MetaTrader 5" }),
});
export type AppKey = keyof typeof ALLOWED_APPS;

export function isAppKey(x: unknown): x is AppKey {
  return typeof x === "string" && Object.prototype.hasOwnProperty.call(ALLOWED_APPS, x);
}

/** The only way a request becomes a package name. Unknown key -> null. */
export function packageFor(app: unknown): string | null {
  return isAppKey(app) ? ALLOWED_APPS[app].pkg : null;
}

/** Exact match against the two allowlisted packages. Last check before a launch. */
export function isAllowedPackage(pkg: unknown): boolean {
  return typeof pkg === "string" && Object.values(ALLOWED_APPS).some((a) => a.pkg === pkg);
}

export type DenyCode = "UNKNOWN_TOOL" | "EFFECT_BLOCKED" | "RATE_LIMITED" | "BAD_ARGS";

export type Decision =
  | { ok: true; effect: Effect; needsConfirm: boolean; args: Record<string, unknown> }
  | { ok: false; code: DenyCode; message: string };

export interface AuditEntry {
  /** ms since epoch */
  at: number;
  tool: string;
  effect: Effect | null;
  verdict: "allowed" | "denied" | "confirmed" | "declined" | "failed";
  /** short, fixed-vocabulary text: never user speech, never a key */
  note: string;
}

const LOG_MAX = 50;
const clean = (s: string, max = 90) => s.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max);

/** Arguments must be a small plain object. Prototype-poisoning keys are refused. */
function plainArgs(args: unknown): Record<string, unknown> | null {
  if (args === undefined || args === null) return {};
  if (typeof args !== "object" || Array.isArray(args)) return null;
  const o = args as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k === "__proto__" || k === "constructor" || k === "prototype") return null;
  let s: string;
  try { s = JSON.stringify(o); } catch { return null; }
  if (s.length > POLICY.maxArgChars) return null;
  return o;
}

export interface GateOptions {
  /** true only while the person has switched screen control on AND Android's accessibility service is running */
  screen?: () => boolean;
}

export class PolicyGate {
  private now: () => number;
  private screenOn: () => boolean;
  private calls: number[] = [];
  private screenCalls: number[] = [];
  private opens: number[] = [];
  private log: AuditEntry[] = [];

  constructor(now: () => number = () => Date.now(), opts: GateOptions = {}) {
    this.now = now;
    this.screenOn = opts.screen ?? (() => false);
  }

  /** Decide whether a call may run. Never throws. */
  decide(name: unknown, args: unknown): Decision {
    const nm = typeof name === "string" ? name : "";
    const effect: Effect | null = Object.prototype.hasOwnProperty.call(TOOL_EFFECTS, nm)
      ? TOOL_EFFECTS[nm]
      : Object.prototype.hasOwnProperty.call(SCREEN_TOOL_EFFECTS, nm) ? SCREEN_TOOL_EFFECTS[nm] : null;
    if (!effect) {
      return this.deny(nm || "?", null, "UNKNOWN_TOOL", "That action does not exist in SRI AI. It can only read the app's own data, move around the app, and open TradingView or MetaTrader 5.");
    }
    const allowed = effect === "screen" ? POLICY.effects.screen || this.screenOn() : POLICY.effects[effect];
    if (!allowed) {
      const msg = effect === "trade"
        ? "Placing, changing or closing trades is switched off in this version. The user has to place any order themselves in their broker app."
        : effect === "screen"
          ? "Screen control is switched off. The user can switch it on in My Desk > SRI AI, and has to switch on SRI AI screen control in Android's Accessibility settings too."
          : "Controlling other apps is switched off in this version.";
      return this.deny(nm, effect, "EFFECT_BLOCKED", msg);
    }
    const a = plainArgs(args);
    if (!a) return this.deny(nm, effect, "BAD_ARGS", "The request was malformed.");

    const t = this.now();
    if (effect === "screen") {
      // the steps of one screen task (look, tap, look...) have their own limit and do not eat the limit of the other tools
      this.screenCalls = this.screenCalls.filter((x) => t - x < 60_000);
      if (this.screenCalls.length >= POLICY.maxScreenActionsPerMinute) return this.deny(nm, effect, "RATE_LIMITED", "Too many steps on the screen in one minute. Slow down and tell the user what you are doing.");
      this.screenCalls.push(t);
      return { ok: true, effect, needsConfirm: false, args: a };
    }
    this.calls = this.calls.filter((x) => t - x < 60_000);
    if (this.calls.length >= POLICY.maxCallsPerMinute) return this.deny(nm, effect, "RATE_LIMITED", "Too many actions in one minute. Wait a moment and try again.");
    if (effect === "open_app") {
      this.opens = this.opens.filter((x) => t - x < 300_000);
      if (this.opens.length >= POLICY.maxAppOpensPer5Min) return this.deny(nm, effect, "RATE_LIMITED", "Other apps were opened too often. Wait a few minutes.");
    }
    this.calls.push(t);
    return { ok: true, effect, needsConfirm: effect === "open_app", args: a };
  }

  /** Count a real launch (after the tap and the platform call). */
  noteOpened() {
    this.opens.push(this.now());
  }

  /** Add an entry to the audit log (newest kept, oldest dropped). */
  record(e: Omit<AuditEntry, "at"> & { at?: number }) {
    this.log.push({ at: e.at ?? this.now(), tool: clean(e.tool, 40), effect: e.effect, verdict: e.verdict, note: clean(e.note) });
    if (this.log.length > LOG_MAX) this.log.splice(0, this.log.length - LOG_MAX);
  }

  /** Newest first. */
  entries(): AuditEntry[] {
    return [...this.log].reverse();
  }

  private deny(tool: string, effect: Effect | null, code: DenyCode, message: string): Decision {
    this.record({ tool, effect, verdict: "denied", note: code });
    return { ok: false, code, message };
  }
}
