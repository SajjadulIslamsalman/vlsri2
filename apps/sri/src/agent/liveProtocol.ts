/**
 * Gemini Live API over a raw WebSocket (BidiGenerateContent). Pure: builds the JSON the server expects and turns what it
 * sends back into small events. No socket, no audio, no UI here, so it is unit-tested in Node.
 *
 * Source: https://ai.google.dev/api/live and the Live API "get started with WebSockets" guide (model gemini-3.8-live).
 * Nothing here could be run against the real server from the build sandbox (no network, no key), so the parser accepts
 * both camelCase and snake_case field names and ignores what it does not know, and the session retries once with the
 * other setup layout if the server rejects the first (see describeClose).
 */
import { IN_RATE, base64ToBytes, bytesToBase64 } from "./audio.ts";

export const LIVE_MODEL = "gemini-3.8-live";
const LIVE_BASE = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
export const liveUrl = (apiKey: string): string => `${LIVE_BASE}?key=${encodeURIComponent(apiKey)}`;

/** Voices offered in the app (Gemini prebuilt voices). The first one is the default. */
export const VOICES: ReadonlyArray<{ id: string; tone: string }> = [
  { id: "Schedar", tone: "Even" },
  { id: "Umbriel", tone: "Easy-going" },
  { id: "Erinome", tone: "Clear" },
  { id: "Zephyr", tone: "Bright" },
  { id: "Kore", tone: "Firm" },
  { id: "Orus", tone: "Firm" },
  { id: "Puck", tone: "Upbeat" },
  { id: "Charon", tone: "Informative" },
];

export interface ToolDecl {
  name: string;
  description: string;
  parameters?: { type: "OBJECT"; properties: Record<string, Record<string, unknown>>; required?: string[] };
  /** BLOCKING: the model waits for the answer before it speaks (simple and predictable). */
  behavior?: "BLOCKING" | "NON_BLOCKING";
}

export interface SetupInput {
  model?: string;
  voice: string;
  instruction: string;
  tools: ToolDecl[];
  /** from a previous session of the same conversation, so a reconnect continues it */
  resumeHandle?: string | null;
  /** "nested": responseModalities inside generationConfig (the API reference). "flat": next to model (fallback). */
  layout?: "nested" | "flat";
}

export function buildSetup(i: SetupInput): { setup: Record<string, unknown> } {
  const speechConfig = { voiceConfig: { prebuiltVoiceConfig: { voiceName: i.voice } } };
  const setup: Record<string, unknown> = {
    model: `models/${i.model ?? LIVE_MODEL}`,
    systemInstruction: { parts: [{ text: i.instruction }] },
    // text of what was said, both ways: for the captions and for the number check
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    // keeps a long conversation inside the context window instead of ending it
    contextWindowCompression: { slidingWindow: {} },
    sessionResumption: i.resumeHandle ? { handle: i.resumeHandle } : {},
  };
  if (i.tools.length > 0) setup.tools = [{ functionDeclarations: i.tools }];
  if ((i.layout ?? "nested") === "nested") setup.generationConfig = { responseModalities: ["AUDIO"], speechConfig };
  else { setup.responseModalities = ["AUDIO"]; setup.speechConfig = speechConfig; }
  return { setup };
}

/** ~100 ms of microphone audio (16-bit little-endian PCM, 16 kHz, mono). */
export const audioInputMessage = (pcm16le: Uint8Array) => ({
  realtimeInput: { audio: { data: bytesToBase64(pcm16le), mimeType: `audio/pcm;rate=${IN_RATE}` } },
});

/** Typed text goes into the same live conversation as the voice. */
export const textInputMessage = (text: string) => ({ realtimeInput: { text } });

/** One picture of the screen (JPEG, base64) as live video input: the model sees it with the next thing it says. */
export const videoFrameMessage = (base64Jpeg: string) => ({ realtimeInput: { video: { data: base64Jpeg, mimeType: "image/jpeg" } } });

export const toolResponseMessage = (rs: Array<{ id: string; name: string; response: Record<string, unknown> }>) => ({
  toolResponse: { functionResponses: rs },
});

export type LiveEvent =
  | { kind: "setupComplete" }
  | { kind: "audio"; bytes: Uint8Array }
  | { kind: "inputText"; text: string }
  | { kind: "outputText"; text: string }
  | { kind: "interrupted" }
  | { kind: "generationComplete" }
  | { kind: "turnComplete" }
  | { kind: "toolCall"; calls: Array<{ id: string; name: string; args: unknown }> }
  | { kind: "toolCancel"; ids: string[] }
  | { kind: "goAway"; timeLeftMs: number | null }
  | { kind: "resumption"; handle: string | null; resumable: boolean }
  | { kind: "error"; message: string };

type Rec = Record<string, unknown>;
const isRec = (x: unknown): x is Rec => typeof x === "object" && x !== null && !Array.isArray(x);
/** camelCase first, snake_case second: the server sends camelCase, the docs' Python examples show snake_case */
const pick = (o: Rec, camel: string, snake: string): unknown => (o[camel] !== undefined ? o[camel] : o[snake]);

/** "30s", "0.5s", "1.5" or {seconds, nanos} to milliseconds. null when it cannot be read. */
export function durationMs(d: unknown): number | null {
  if (typeof d === "string") {
    const m = /^\s*(\d+(?:\.\d+)?)\s*s?\s*$/.exec(d);
    return m ? Math.round(Number(m[1]) * 1000) : null;
  }
  if (typeof d === "number" && Number.isFinite(d) && d >= 0) return Math.round(d * 1000);
  if (isRec(d)) {
    const sec = Number(d.seconds ?? 0);
    const nan = Number(d.nanos ?? 0);
    if (Number.isFinite(sec) && Number.isFinite(nan)) return Math.round(sec * 1000 + nan / 1e6);
  }
  return null;
}

/** One server message can carry several things; they come out in the order they must be handled. */
export function parseLive(raw: string): LiveEvent[] {
  let msg: unknown;
  try { msg = JSON.parse(raw); } catch { return []; }
  if (!isRec(msg)) return [];
  const out: LiveEvent[] = [];

  if (isRec(msg.error)) {
    const m = msg.error.message;
    out.push({ kind: "error", message: typeof m === "string" && m ? m.slice(0, 300) : "The voice server reported an error." });
    return out;
  }
  if (pick(msg, "setupComplete", "setup_complete") !== undefined) out.push({ kind: "setupComplete" });

  const sc = pick(msg, "serverContent", "server_content");
  if (isRec(sc)) {
    // an interruption must be handled BEFORE any audio that arrives with it
    if (sc.interrupted === true) out.push({ kind: "interrupted" });
    const turn = pick(sc, "modelTurn", "model_turn");
    const parts = isRec(turn) && Array.isArray(turn.parts) ? turn.parts : [];
    for (const p of parts) {
      if (!isRec(p)) continue;
      const inl = pick(p, "inlineData", "inline_data");
      if (!isRec(inl) || typeof inl.data !== "string") continue;
      const mime = pick(inl, "mimeType", "mime_type");
      if (typeof mime === "string" && !mime.startsWith("audio/")) continue;
      const bytes = base64ToBytes(inl.data);
      if (bytes.length > 0) out.push({ kind: "audio", bytes });
    }
    const it = pick(sc, "inputTranscription", "input_transcription");
    if (isRec(it) && typeof it.text === "string" && it.text) out.push({ kind: "inputText", text: it.text });
    const ot = pick(sc, "outputTranscription", "output_transcription");
    if (isRec(ot) && typeof ot.text === "string" && ot.text) out.push({ kind: "outputText", text: ot.text });
    if (pick(sc, "generationComplete", "generation_complete") === true) out.push({ kind: "generationComplete" });
    if (pick(sc, "turnComplete", "turn_complete") === true) out.push({ kind: "turnComplete" });
  }

  const tc = pick(msg, "toolCall", "tool_call");
  if (isRec(tc)) {
    const fcs = pick(tc, "functionCalls", "function_calls");
    const calls: Array<{ id: string; name: string; args: unknown }> = [];
    if (Array.isArray(fcs)) for (const f of fcs) {
      if (isRec(f) && typeof f.name === "string") calls.push({ id: typeof f.id === "string" ? f.id : "", name: f.name, args: f.args });
    }
    if (calls.length > 0) out.push({ kind: "toolCall", calls });
  }
  const cancel = pick(msg, "toolCallCancellation", "tool_call_cancellation");
  if (isRec(cancel) && Array.isArray(cancel.ids)) out.push({ kind: "toolCancel", ids: cancel.ids.filter((x): x is string => typeof x === "string") });

  const ga = pick(msg, "goAway", "go_away");
  if (isRec(ga)) out.push({ kind: "goAway", timeLeftMs: durationMs(pick(ga, "timeLeft", "time_left")) });

  const sr = pick(msg, "sessionResumptionUpdate", "session_resumption_update");
  if (isRec(sr)) {
    const h = pick(sr, "newHandle", "new_handle");
    out.push({ kind: "resumption", handle: typeof h === "string" && h ? h : null, resumable: sr.resumable === true });
  }
  return out;
}

export interface CloseInfo {
  /** shown to the person, plain language */
  message: string;
  /** reconnecting cannot help (bad key, no quota, ...) */
  fatal: boolean;
  /** the server did not like the setup layout: try the other one once */
  retryLayout: boolean;
}

/** WebSocket close code + reason to something a person can act on. */
export function describeClose(code: number, reason: string): CloseInfo {
  const r = reason || "";
  if (/api[ _-]?key|API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED|not valid/i.test(r)) {
    return { message: "Google rejected the Gemini key. Check it in My Desk → SRI AI.", fatal: true, retryLayout: false };
  }
  if (/quota|RESOURCE_EXHAUSTED|rate.?limit|exceeded|429/i.test(r)) {
    return { message: "The Gemini limit for this key is used up for now. Try again later.", fatal: true, retryLayout: false };
  }
  if (/Unknown name|Invalid JSON|Invalid value|Cannot find field|responseModalities|speechConfig|generationConfig/i.test(r)) {
    return { message: "The voice server did not accept the setup.", fatal: false, retryLayout: true };
  }
  if (/model.*(not found|not supported|unavailable)|not found/i.test(r)) {
    return { message: "The voice model is not available for this key.", fatal: true, retryLayout: false };
  }
  if (code === 1000) return { message: "The voice session ended.", fatal: false, retryLayout: false };
  if (code === 1006) return { message: "The connection was lost. Check your internet.", fatal: false, retryLayout: false };
  return { message: `The voice link closed${r ? `: ${r.slice(0, 120)}` : ""} (code ${code}).`, fatal: false, retryLayout: false };
}
