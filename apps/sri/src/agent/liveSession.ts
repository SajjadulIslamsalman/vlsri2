/**
 * One live voice conversation with the model. Everything that touches the world is injected (WebSocket, microphone and
 * speaker, timers, the tool runner), so the whole behaviour is unit-tested in Node with fakes.
 *
 * A LiveSession is used once: start() ... stop(). The app creates a new one for each conversation.
 *
 *   connecting -> (setupComplete) -> listening <-> thinking <-> working <-> speaking
 *
 * What it takes care of:
 *   - the setup message, and one retry with the other setup layout if the server rejects the first;
 *   - microphone chunks go out only after setupComplete, and never while muted;
 *   - model audio is played as it arrives; an interruption flushes it at once (barge-in);
 *   - tool calls run in the background (so an interruption is never stuck behind a slow tool) and the answer goes back;
 *   - captions for both sides, and the spoken-number check on every finished model turn;
 *   - a lost connection is resumed with the server's handle (3 tries), a rejected key or used-up quota is not retried;
 *   - the session ends by itself after a quiet period, and the microphone is released whatever way it ends.
 */
import { int16ToBytes } from "./audio.ts";
import { audioInputMessage, buildSetup, describeClose, liveUrl, parseLive, textInputMessage, toolResponseMessage, videoFrameMessage, type LiveEvent, type ToolDecl } from "./liveProtocol.ts";
import type { ToolOutcome } from "./tools.ts";

export type AgentState = "off" | "connecting" | "listening" | "thinking" | "working" | "speaking" | "error";
export type EndReason = "user" | "idle" | "background" | "error";

export interface SocketLike {
  /** 1 = open (same numbering as WebSocket.readyState) */
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: (() => void) | null;
}

export interface AudioIO {
  /** asks for the microphone and starts delivering 16 kHz mono PCM blocks; rejects when it cannot */
  startCapture(onChunk: (pcm: Int16Array) => void): Promise<void>;
  stopCapture(): void;
  /** queue 24 kHz 16-bit PCM for playback */
  play(pcm: Uint8Array): void;
  /** drop everything that is queued (an interruption) */
  flush(): void;
  isPlaying(): boolean;
  /** 0..1 loudness of the microphone / of what is being played */
  inputLevel(): number;
  outputLevel(): number;
  close(): void;
}

export interface Turn {
  id: number;
  role: "user" | "model";
  text: string;
  done: boolean;
  /** numbers the model said that no tool result contained (only checked after a finished model turn) */
  unverified: string[];
}

export interface SessionEvents {
  onState(s: AgentState): void;
  onTurns(turns: Turn[]): void;
  onError(message: string | null): void;
  onEnded(reason: EndReason): void;
}

export interface SessionDeps {
  openSocket(url: string): SocketLike;
  audio: AudioIO;
  runTool(call: { id: string; name: string; args: unknown }): Promise<ToolOutcome>;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  instruction(): string;
  tools: ToolDecl[];
  /** numbers in a finished model turn that are not backed by a tool result */
  check(text: string): string[];
}

export interface SessionOptions {
  apiKey: string;
  voice: string;
  /** end the session after this long with nobody speaking and nothing playing */
  autoStopMs: number;
  model?: string;
}

const SETUP_TIMEOUT_MS = 12_000;
const TICK_MS = 1_000;
const DRAIN_MS = 120;
const RECONNECT_MS = 700;
const MAX_RECONNECTS = 3;
const MAX_TURNS = 12;
const SPEECH_LEVEL = 0.04;
const MAX_TEXT = 500;

async function toText(data: unknown): Promise<string> {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data as ArrayBufferView);
  const t = (data as { text?: () => Promise<string> } | null)?.text;
  if (typeof t === "function") return await (data as { text: () => Promise<string> }).text();
  return "";
}

function micMessage(e: unknown): string {
  const name = (e as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError") return "The microphone is blocked. Allow it for this app in the phone's settings, then tap again.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found.";
  return "The microphone could not be started.";
}

export class LiveSession {
  private deps: SessionDeps;
  private ev: SessionEvents;
  private opts: SessionOptions | null = null;
  private sock: SocketLike | null = null;
  private state: AgentState = "off";
  private started = false;
  private setupDone = false;
  private closing = false;
  private micOn = false;
  private muted = false;
  private turnDone = true;
  private layout: "nested" | "flat" = "nested";
  private resumeHandle: string | null = null;
  private pendingText: string | null = null;
  private turns: Turn[] = [];
  private nextId = 1;
  private cancelled = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  private setupTimer: unknown = null;
  private tickTimer: unknown = null;
  private drainTimer: unknown = null;
  private reconnectTimer: unknown = null;
  private lastActivity = 0;
  private connectedAt = 0;
  private reconnects = 0;
  private toolsRunning = 0;

  constructor(deps: SessionDeps, events: SessionEvents) {
    this.deps = deps;
    this.ev = events;
  }

  getState(): AgentState {
    return this.state;
  }

  start(opts: SessionOptions): void {
    if (this.started) return;
    this.started = true;
    this.opts = opts;
    this.lastActivity = this.deps.now();
    this.ev.onError(null);
    this.emitTurns();
    this.connect();
    this.scheduleTick();
  }

  /** Ends the conversation and releases the microphone. Safe to call twice. */
  stop(reason: EndReason = "user"): void {
    if (!this.started || this.closing) return;
    this.closing = true;
    for (const t of [this.setupTimer, this.tickTimer, this.drainTimer, this.reconnectTimer]) if (t !== null) this.deps.clearTimer(t);
    this.setupTimer = this.tickTimer = this.drainTimer = this.reconnectTimer = null;
    const s = this.sock;
    this.sock = null;
    this.setupDone = false;
    try { s?.close(1000, "client stop"); } catch { /* already closed */ }
    this.micOn = false;
    try { this.deps.audio.stopCapture(); } catch { /* ignore */ }
    try { this.deps.audio.flush(); } catch { /* ignore */ }
    try { this.deps.audio.close(); } catch { /* ignore */ }
    for (const t of this.turns) t.done = true;
    this.emitTurns();
    this.setState(reason === "error" ? "error" : "off");
    this.ev.onEnded(reason);
  }

  setMuted(m: boolean): void {
    this.muted = m;
  }

  /** Typed text goes into the same live conversation as the voice. */
  sendText(text: string): void {
    const t = text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
    if (!t || !this.started || this.closing) return;
    if (!this.setupDone) { this.pendingText = t; return; }
    this.sendTextNow(t);
  }

  /** A picture of the screen for the model (from screen_look). Counts as activity, so a conversation that is busy operating the screen is not stopped as idle. */
  sendFrame(base64Jpeg: string): void {
    if (!this.started || this.closing || !this.setupDone) return;
    if (typeof base64Jpeg !== "string" || base64Jpeg.length === 0 || base64Jpeg.length > 700_000) return;
    this.lastActivity = this.deps.now();
    this.send(videoFrameMessage(base64Jpeg));
  }

  // ── connection ────────────────────────────────────────────────────────────
  private connect(): void {
    this.setState("connecting");
    this.setupDone = false;
    let sock: SocketLike;
    try {
      sock = this.deps.openSocket(liveUrl(this.opts!.apiKey));
    } catch {
      this.fail("The voice connection could not be opened.");
      return;
    }
    this.sock = sock;
    sock.onopen = () => { if (this.sock === sock) this.sendSetup(); };
    sock.onmessage = (e) => { if (this.sock === sock) this.enqueue(e.data); };
    sock.onerror = () => { /* the close event that follows carries the reason */ };
    sock.onclose = (e) => { if (this.sock === sock) this.onClosed(e.code, e.reason); };
    this.setupTimer = this.deps.setTimer(() => {
      this.setupTimer = null;
      if (this.sock === sock && !this.setupDone) this.fail("The voice server did not answer. Check your internet and your Gemini key.");
    }, SETUP_TIMEOUT_MS);
  }

  private sendSetup(): void {
    const o = this.opts!;
    this.send(buildSetup({ voice: o.voice, instruction: this.deps.instruction(), tools: this.deps.tools, resumeHandle: this.resumeHandle, layout: this.layout, model: o.model }));
  }

  private onClosed(code: number, reason: string): void {
    if (this.setupTimer !== null) { this.deps.clearTimer(this.setupTimer); this.setupTimer = null; }
    const wasSetup = this.setupDone;
    if (wasSetup && this.deps.now() - this.connectedAt > 60_000) this.reconnects = 0;
    this.sock = null;
    this.setupDone = false;
    if (this.closing) return;
    const info = describeClose(code, reason);
    if (!wasSetup && info.retryLayout && this.layout === "nested") {
      this.layout = "flat";
      this.connect();
      return;
    }
    if (info.fatal) { this.fail(info.message); return; }
    if (this.reconnects < MAX_RECONNECTS) {
      this.reconnects++;
      try { this.deps.audio.flush(); } catch { /* ignore */ }
      this.setState("connecting");
      this.reconnectTimer = this.deps.setTimer(() => { this.reconnectTimer = null; if (!this.closing) this.connect(); }, RECONNECT_MS);
      return;
    }
    this.fail(info.message);
  }

  private fail(message: string): void {
    if (this.closing) return;
    this.ev.onError(message);
    this.stop("error");
  }

  private send(obj: unknown): void {
    const s = this.sock;
    if (!s || s.readyState !== 1) return;
    try { s.send(JSON.stringify(obj)); } catch { /* the close event will follow */ }
  }

  // ── incoming ──────────────────────────────────────────────────────────────
  /** Messages are decoded in the order they arrived, even when one needs an async step (a Blob). */
  private enqueue(data: unknown): void {
    this.queue = this.queue
      .then(async () => {
        const raw = await toText(data);
        if (this.closing || !this.sock) return;
        for (const e of parseLive(raw)) this.onEvent(e);
      })
      .catch(() => { /* one bad message must not stop the session */ });
  }

  private onEvent(e: LiveEvent): void {
    switch (e.kind) {
      case "setupComplete": return this.onSetupComplete();
      case "audio":
        this.turnDone = false;
        this.lastActivity = this.deps.now();
        try { this.deps.audio.play(e.bytes); } catch { /* a playback hiccup is not fatal */ }
        if (this.state !== "working") this.setState("speaking");
        return;
      case "interrupted":
        try { this.deps.audio.flush(); } catch { /* ignore */ }
        this.closeOpenTurns(false);
        this.turnDone = true;
        this.setState("listening");
        return;
      case "inputText":
        this.lastActivity = this.deps.now();
        this.pushDelta("user", e.text);
        if (this.state === "listening") this.setState("thinking");
        return;
      case "outputText":
        this.lastActivity = this.deps.now();
        this.pushDelta("model", e.text);
        return;
      case "generationComplete": return;
      case "turnComplete":
        this.closeOpenTurns(true);
        this.turnDone = true;
        if (this.state === "speaking" || this.state === "thinking") {
          if (this.deps.audio.isPlaying()) this.pollDrain();
          else this.setState("listening");
        }
        return;
      case "toolCall": void this.runCalls(e.calls); return;
      case "toolCancel": for (const id of e.ids) this.cancelled.add(id); return;
      case "goAway": return; // the server closes soon; onClosed resumes with the handle
      case "resumption": if (e.resumable && e.handle) this.resumeHandle = e.handle; return;
      case "error": this.fail(e.message); return;
    }
  }

  private onSetupComplete(): void {
    if (this.setupTimer !== null) { this.deps.clearTimer(this.setupTimer); this.setupTimer = null; }
    this.setupDone = true;
    this.connectedAt = this.deps.now();
    this.lastActivity = this.connectedAt;
    if (!this.micOn) {
      this.micOn = true;
      this.deps.audio.startCapture((pcm) => this.onChunk(pcm)).catch((err) => { this.micOn = false; this.fail(micMessage(err)); });
    }
    this.setState("listening");
    if (this.pendingText) { const t = this.pendingText; this.pendingText = null; this.sendTextNow(t); }
  }

  private onChunk(pcm: Int16Array): void {
    if (!this.setupDone || this.muted || this.closing) return;
    this.send(audioInputMessage(int16ToBytes(pcm)));
  }

  private sendTextNow(t: string): void {
    this.lastActivity = this.deps.now();
    this.closeOpenTurns(false);
    this.turns.push({ id: this.nextId++, role: "user", text: t, done: true, unverified: [] });
    this.trimTurns();
    this.emitTurns();
    this.send(textInputMessage(t));
    this.setState("thinking");
  }

  // ── tools ─────────────────────────────────────────────────────────────────
  private async runCalls(calls: Array<{ id: string; name: string; args: unknown }>): Promise<void> {
    this.setState("working");
    this.lastActivity = this.deps.now();
    this.toolsRunning += calls.length;
    const results = await Promise.all(calls.map(async (c) => {
      let out: ToolOutcome;
      try { out = await this.deps.runTool(c); } catch { out = { response: { ok: false, error: "The action failed." } }; }
      return { c, out };
    }));
    this.toolsRunning -= calls.length;
    if (this.closing || !this.sock || !this.setupDone) return;
    const answers = results.filter(({ c }) => !this.cancelled.has(c.id)).map(({ c, out }) => ({ id: c.id, name: c.name, response: out.response }));
    for (const { c } of results) this.cancelled.delete(c.id);
    if (answers.length > 0) this.send(toolResponseMessage(answers));
    this.lastActivity = this.deps.now();
    if (this.toolsRunning === 0) this.setState("thinking");
  }

  // ── captions ──────────────────────────────────────────────────────────────
  private pushDelta(role: "user" | "model", text: string): void {
    const last = this.turns[this.turns.length - 1];
    if (role === "model" && last && last.role === "user" && !last.done) last.done = true;
    if (last && last.role === role && !last.done) last.text += text;
    else { this.turns.push({ id: this.nextId++, role, text, done: false, unverified: [] }); this.trimTurns(); }
    this.emitTurns();
  }

  /** `finish` = the model really finished its turn, so its numbers are checked. */
  private closeOpenTurns(finish: boolean): void {
    let changed = false;
    for (const t of this.turns) {
      if (t.done) continue;
      t.done = true;
      changed = true;
      if (finish && t.role === "model") {
        try { t.unverified = this.deps.check(t.text); } catch { t.unverified = []; }
      }
    }
    if (changed) this.emitTurns();
  }

  private trimTurns(): void {
    if (this.turns.length > MAX_TURNS) this.turns.splice(0, this.turns.length - MAX_TURNS);
  }

  private emitTurns(): void {
    this.ev.onTurns(this.turns.map((t) => ({ ...t, unverified: [...t.unverified] })));
  }

  // ── state and timers ──────────────────────────────────────────────────────
  private setState(s: AgentState): void {
    if (this.state === s) return;
    this.state = s;
    this.ev.onState(s);
  }

  private pollDrain(): void {
    if (this.drainTimer !== null) return;
    this.drainTimer = this.deps.setTimer(() => {
      this.drainTimer = null;
      if (this.closing || this.state !== "speaking") return;
      if (this.turnDone && !this.deps.audio.isPlaying()) this.setState("listening");
      else this.pollDrain();
    }, DRAIN_MS);
  }

  private scheduleTick(): void {
    this.tickTimer = this.deps.setTimer(() => {
      this.tickTimer = null;
      if (this.closing) return;
      const now = this.deps.now();
      if (this.setupDone && !this.muted && this.deps.audio.inputLevel() > SPEECH_LEVEL) this.lastActivity = now;
      if (this.deps.audio.isPlaying() || this.toolsRunning > 0) this.lastActivity = now;
      if (now - this.lastActivity > this.opts!.autoStopMs) { this.stop("idle"); return; }
      this.scheduleTick();
    }, TICK_MS);
  }
}
