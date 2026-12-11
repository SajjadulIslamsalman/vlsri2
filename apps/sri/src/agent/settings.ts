/**
 * What the person can tune for the voice agent. Stored on this phone only; whatever is read back is cleaned, so a damaged
 * value falls back to the default (same approach as services/prefs.ts). Pure apart from the optional storage argument.
 */
import { VOICES } from "./liveProtocol.ts";
import type { LangPref } from "./prompt.ts";

export interface AgentSettings {
  /** a Gemini prebuilt voice id from VOICES */
  voice: string;
  /** 0..100: how strongly a synthetic "robot" texture is mixed into the voice */
  robot: number;
  lang: LangPref;
  /** the session ends by itself after this many minutes without anyone speaking */
  autoStopMin: number;
  /** keep listening and talking while TradingView / MetaTrader 5 is in front (needs the Android foreground service) */
  background: boolean;
  /** let SRI AI operate TradingView / MetaTrader 5 on the screen (needs Android's accessibility service). Never presses order buttons. */
  control: boolean;
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = { voice: VOICES[0].id, robot: 35, lang: "auto", autoStopMin: 3, background: false, control: false };
export const AUTO_STOP_CHOICES = [1, 3, 5, 10] as const;
const KEY = "sri_agent_v1";

export function sanitizeSettings(raw: unknown): AgentSettings {
  const o: Record<string, unknown> = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_AGENT_SETTINGS;
  const voice = typeof o.voice === "string" && VOICES.some((v) => v.id === o.voice) ? o.voice : d.voice;
  const robotN = typeof o.robot === "number" && Number.isFinite(o.robot) ? Math.round(Math.min(100, Math.max(0, o.robot))) : d.robot;
  const lang: LangPref = o.lang === "bn" || o.lang === "en" || o.lang === "auto" ? o.lang : d.lang;
  const autoStopMin = (AUTO_STOP_CHOICES as readonly number[]).includes(o.autoStopMin as number) ? (o.autoStopMin as number) : d.autoStopMin;
  // both are off unless the person switched them on: only a literal true counts
  return { voice, robot: robotN, lang, autoStopMin, background: o.background === true, control: o.control === true };
}

type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem">;

export function loadSettings(storage?: Reader): AgentSettings {
  try {
    const s = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    return sanitizeSettings(s ? JSON.parse(s.getItem(KEY) || "null") : null);
  } catch {
    return sanitizeSettings(null);
  }
}

export function saveSettings(s: AgentSettings, storage?: Writer): void {
  try {
    const w = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    w?.setItem(KEY, JSON.stringify(sanitizeSettings(s)));
  } catch { /* private mode: applies for this visit */ }
}
