import { test } from "node:test";
import assert from "node:assert/strict";
import { LiveSession, type AgentState, type AudioIO, type EndReason, type SessionDeps, type SessionOptions, type SocketLike, type Turn } from "../../src/agent/liveSession.ts";
import { bytesToBase64, base64ToBytes } from "../../src/agent/audio.ts";

// ───────────────────────────── fakes ─────────────────────────────

class FakeSocket implements SocketLike {
  readyState = 0;
  url = "";
  sent: any[] = [];
  closed: { code?: number; reason?: string } | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  send(d: string) { this.sent.push(JSON.parse(d)); }
  close(code?: number, reason?: string) { this.closed = { code, reason }; this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  receive(o: unknown) { this.onmessage?.({ data: typeof o === "string" ? o : JSON.stringify(o) }); }
  drop(code: number, reason = "") { this.readyState = 3; this.onclose?.({ code, reason }); }
}

class FakeAudio implements AudioIO {
  order: string[] = [];
  played: Uint8Array[] = [];
  flushed = 0;
  capturing = false;
  onChunk: ((p: Int16Array) => void) | null = null;
  closed = false;
  playing = false;
  inLevel = 0;
  outLevel = 0;
  denyMic: unknown = null;
  async startCapture(cb: (p: Int16Array) => void) { if (this.denyMic) throw this.denyMic; this.capturing = true; this.onChunk = cb; }
  stopCapture() { this.capturing = false; }
  play(b: Uint8Array) { this.order.push("play"); this.played.push(b); this.playing = true; }
  flush() { this.order.push("flush"); this.flushed++; this.playing = false; }
  isPlaying() { return this.playing; }
  inputLevel() { return this.inLevel; }
  outputLevel() { return this.outLevel; }
  close() { this.closed = true; }
}

class FakeTimers {
  now = 0;
  private seq = 1;
  private list: Array<{ id: number; at: number; fn: () => void }> = [];
  set(fn: () => void, ms: number) { const id = this.seq++; this.list.push({ id, at: this.now + ms, fn }); return id; }
  clear(h: unknown) { this.list = this.list.filter((t) => t.id !== h); }
  advance(ms: number) {
    const end = this.now + ms;
    for (;;) {
      const due = this.list.filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.list = this.list.filter((t) => t !== due);
      this.now = Math.max(this.now, due.at);
      due.fn();
    }
    this.now = end;
  }
}

const settle = () => new Promise<void>((r) => setImmediate(r));
const pcm24 = (bytes: number[]) => ({ inlineData: { mimeType: "audio/pcm;rate=24000", data: bytesToBase64(new Uint8Array(bytes)) } });

function harness(over: Partial<SessionDeps> = {}, opts: Partial<SessionOptions> = {}) {
  const timers = new FakeTimers();
  const audio = new FakeAudio();
  const sockets: FakeSocket[] = [];
  const log = { states: [] as AgentState[], turns: [] as Turn[][], errors: [] as Array<string | null>, ended: [] as EndReason[] };
  const toolCalls: Array<{ id: string; name: string; args: unknown }> = [];
  const deps: SessionDeps = {
    openSocket: (url) => { const s = new FakeSocket(); s.url = url; sockets.push(s); return s; },
    audio,
    runTool: async (c) => { toolCalls.push(c); return { response: { ok: true, echoed: c.name }, facts: { n: 1 } }; },
    now: () => timers.now,
    setTimer: (fn, ms) => timers.set(fn, ms),
    clearTimer: (h) => timers.clear(h),
    instruction: () => "INSTRUCTION",
    tools: [{ name: "get_news", description: "d" }],
    check: (text) => (/9999/.test(text) ? ["9999"] : []),
    ...over,
  };
  const session = new LiveSession(deps, {
    onState: (s) => log.states.push(s),
    onTurns: (t) => log.turns.push(t),
    onError: (e) => log.errors.push(e),
    onEnded: (r) => log.ended.push(r),
  });
  const options: SessionOptions = { apiKey: "KEY123", voice: "Schedar", autoStopMs: 180_000, ...opts };
  return { session, timers, audio, sockets, log, toolCalls, options };
}
type H = ReturnType<typeof harness>;
async function connected(h: H): Promise<FakeSocket> {
  h.session.start(h.options);
  const s = h.sockets[0];
  s.open();
  s.receive({ setupComplete: {} });
  await settle();
  return s;
}
const last = <T,>(a: T[]) => a[a.length - 1];

// ───────────────────────────── connecting ─────────────────────────────

test("start opens the socket with the key, sends the setup on open, and only then the microphone starts", async () => {
  const h = harness();
  h.session.start(h.options);
  assert.equal(h.sockets.length, 1);
  assert.match(h.sockets[0].url, /BidiGenerateContent\?key=KEY123$/);
  assert.deepEqual(h.log.states, ["connecting"]);
  assert.equal(h.audio.capturing, false, "no microphone before the server is ready");
  h.sockets[0].open();
  const setup = h.sockets[0].sent[0].setup;
  assert.equal(setup.model, "models/gemini-3.8-live");
  assert.equal(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Schedar");
  assert.equal(setup.systemInstruction.parts[0].text, "INSTRUCTION");
  assert.deepEqual(setup.tools, [{ functionDeclarations: [{ name: "get_news", description: "d" }] }]);
  h.sockets[0].receive({ setupComplete: {} });
  await settle();
  assert.equal(h.audio.capturing, true);
  assert.equal(last(h.log.states), "listening");
});

test("microphone blocks go out as audio messages after setup, never while muted", async () => {
  const h = harness();
  const s = await connected(h);
  h.audio.onChunk!(Int16Array.from([1, 2, 3, 4]));
  const m = last(s.sent);
  assert.equal(m.realtimeInput.audio.mimeType, "audio/pcm;rate=16000");
  assert.deepEqual(Array.from(base64ToBytes(m.realtimeInput.audio.data)), [1, 0, 2, 0, 3, 0, 4, 0]);
  const n = s.sent.length;
  h.session.setMuted(true);
  h.audio.onChunk!(Int16Array.from([9, 9]));
  assert.equal(s.sent.length, n);
  h.session.setMuted(false);
  h.audio.onChunk!(Int16Array.from([9, 9]));
  assert.equal(s.sent.length, n + 1);
});

test("starting twice does not open a second connection", () => {
  const h = harness();
  h.session.start(h.options);
  h.session.start(h.options);
  assert.equal(h.sockets.length, 1);
});

// ───────────────────────────── the model talks ─────────────────────────────

test("model audio is played as it arrives, the caption grows, the finished turn is number-checked, and the state returns to listening when the speaker is empty", async () => {
  const h = harness();
  const s = await connected(h);
  s.receive({ serverContent: { modelTurn: { parts: [pcm24([1, 0, 2, 0])] }, outputTranscription: { text: "Gold is " } } });
  await settle();
  assert.equal(h.audio.played.length, 1);
  assert.equal(last(h.log.states), "speaking");
  assert.equal(last(h.log.turns).at(-1)!.text, "Gold is ");
  s.receive({ serverContent: { outputTranscription: { text: "at 9999" }, turnComplete: true } });
  await settle();
  const t = last(h.log.turns).at(-1)!;
  assert.equal(t.text, "Gold is at 9999");
  assert.equal(t.done, true);
  assert.deepEqual(t.unverified, ["9999"]);
  assert.equal(last(h.log.states), "speaking", "still talking while the speaker has audio queued");
  h.audio.playing = false;
  h.timers.advance(300);
  assert.equal(last(h.log.states), "listening");
});

test("an interruption flushes the speaker BEFORE any audio that arrives with it, and the user can talk at once", async () => {
  const h = harness();
  const s = await connected(h);
  s.receive({ serverContent: { modelTurn: { parts: [pcm24([1, 0])] } } });
  await settle();
  h.audio.order.length = 0;
  s.receive({ serverContent: { interrupted: true, modelTurn: { parts: [pcm24([5, 0])] } } });
  await settle();
  assert.deepEqual(h.audio.order, ["flush", "play"]);
  s.receive({ serverContent: { interrupted: true } });
  await settle();
  assert.equal(last(h.log.states), "listening");
  assert.equal(h.audio.playing, false);
});

test("what the user says becomes a caption; the model's answer closes it and starts its own", async () => {
  const h = harness();
  const s = await connected(h);
  s.receive({ serverContent: { inputTranscription: { text: "gold er " } } });
  s.receive({ serverContent: { inputTranscription: { text: "khobor ki" } } });
  await settle();
  let turns = last(h.log.turns);
  assert.deepEqual(turns.map((t) => [t.role, t.text, t.done]), [["user", "gold er khobor ki", false]]);
  assert.equal(last(h.log.states), "thinking");
  s.receive({ serverContent: { outputTranscription: { text: "Ekta khobor" } } });
  await settle();
  turns = last(h.log.turns);
  assert.deepEqual(turns.map((t) => [t.role, t.done]), [["user", true], ["model", false]]);
});

test("an interrupted model turn is closed but its numbers are not checked (it was cut off)", async () => {
  const h = harness();
  const s = await connected(h);
  s.receive({ serverContent: { outputTranscription: { text: "it is 9999 and" } } });
  s.receive({ serverContent: { interrupted: true } });
  await settle();
  const t = last(h.log.turns).at(-1)!;
  assert.equal(t.done, true);
  assert.deepEqual(t.unverified, []);
});

test("only the last 12 turns are kept", async () => {
  const h = harness();
  const s = await connected(h);
  for (let i = 0; i < 20; i++) {
    s.receive({ serverContent: { inputTranscription: { text: `q${i}` } } });
    s.receive({ serverContent: { outputTranscription: { text: `a${i}` }, turnComplete: true } });
  }
  await settle();
  const turns = last(h.log.turns);
  assert.equal(turns.length, 12);
  assert.equal(turns.at(-1)!.text, "a19");
});

// ───────────────────────────── tools ─────────────────────────────

test("tool calls run, and their answers go back with the same ids", async () => {
  const h = harness();
  const s = await connected(h);
  s.receive({ toolCall: { functionCalls: [{ id: "c1", name: "get_news", args: { asset: "XAUUSD" } }, { id: "c2", name: "get_calendar", args: {} }] } });
  await settle();
  assert.deepEqual(h.toolCalls.map((c) => c.id), ["c1", "c2"]);
  assert.ok(h.log.states.includes("working"));
  const r = last(s.sent).toolResponse.functionResponses;
  assert.deepEqual(r, [{ id: "c1", name: "get_news", response: { ok: true, echoed: "get_news" } }, { id: "c2", name: "get_calendar", response: { ok: true, echoed: "get_calendar" } }]);
  assert.equal(last(h.log.states), "thinking");
});

test("a call the server cancelled is not answered", async () => {
  let release: () => void = () => {};
  const h = harness({ runTool: () => new Promise((res) => { release = () => res({ response: { ok: true } }); }) });
  const s = await connected(h);
  const before = s.sent.length;
  s.receive({ toolCall: { functionCalls: [{ id: "c1", name: "get_news", args: {} }] } });
  s.receive({ toolCallCancellation: { ids: ["c1"] } });
  await settle();
  release();
  await settle();
  assert.equal(s.sent.length, before);
});

test("a slow tool never blocks an interruption", async () => {
  const h = harness({ runTool: () => new Promise(() => {}) });
  const s = await connected(h);
  s.receive({ toolCall: { functionCalls: [{ id: "c1", name: "get_news", args: {} }] } });
  await settle();
  const flushed = h.audio.flushed;
  s.receive({ serverContent: { interrupted: true } });
  await settle();
  assert.equal(h.audio.flushed, flushed + 1);
  assert.equal(last(h.log.states), "listening");
});

test("a tool that throws still gets an answer, so the model never waits forever", async () => {
  const h = harness({ runTool: async () => { throw new Error("boom"); } });
  const s = await connected(h);
  s.receive({ toolCall: { functionCalls: [{ id: "c1", name: "get_news", args: {} }] } });
  await settle();
  assert.deepEqual(last(s.sent).toolResponse.functionResponses[0].response, { ok: false, error: "The action failed." });
});

// ───────────────────────────── typed text ─────────────────────────────

test("typed text before the server is ready waits, then goes into the conversation; it is cleaned and capped", async () => {
  const h = harness();
  h.session.start(h.options);
  const s = h.sockets[0];
  h.session.sendText("  gold\u0000 analysis\n please  ");
  s.open();
  assert.equal(s.sent.some((m) => m.realtimeInput), false);
  s.receive({ setupComplete: {} });
  await settle();
  assert.deepEqual(last(s.sent), { realtimeInput: { text: "gold analysis please" } });
  assert.deepEqual(last(h.log.turns).map((t) => [t.role, t.text]), [["user", "gold analysis please"]]);
  assert.equal(last(h.log.states), "thinking");
  h.session.sendText("x".repeat(900));
  assert.equal(last(s.sent).realtimeInput.text.length, 500);
  const n = s.sent.length;
  h.session.sendText("   ");
  assert.equal(s.sent.length, n);
});

// ───────────────────────────── trouble ─────────────────────────────

test("a lost connection is resumed with the server's handle; a long healthy connection resets the retry budget", async () => {
  const h = harness({}, { autoStopMs: 1e9 });
  let s = await connected(h);
  s.receive({ sessionResumptionUpdate: { newHandle: "H1", resumable: true } });
  await settle();
  s.drop(1006);
  assert.equal(last(h.log.states), "connecting");
  assert.equal(h.sockets.length, 1, "it waits a moment before trying again");
  h.timers.advance(800);
  assert.equal(h.sockets.length, 2);
  s = h.sockets[1];
  s.open();
  assert.deepEqual(s.sent[0].setup.sessionResumption, { handle: "H1" });
  s.receive({ setupComplete: {} });
  await settle();
  assert.equal(last(h.log.states), "listening");
  assert.equal(h.audio.capturing, true, "the microphone stayed on across the reconnect");
  // each connection that lived more than a minute earns the full budget back
  for (let i = 0; i < 6; i++) {
    h.timers.advance(61_000);
    s.drop(1006);
    h.timers.advance(800);
    s = h.sockets[h.sockets.length - 1];
    s.open();
    s.receive({ setupComplete: {} });
    await settle();
  }
  assert.equal(last(h.log.states), "listening");
  assert.deepEqual(h.log.ended, []);
});

test("quick repeated drops give up after 3 tries with a plain message, and release the microphone", async () => {
  const h = harness();
  let s = await connected(h);
  for (let i = 0; i < 3; i++) {
    s.drop(1006);
    h.timers.advance(800);
    s = h.sockets[h.sockets.length - 1];
    s.open();
    s.receive({ setupComplete: {} });
    await settle();
  }
  s.drop(1006);
  assert.equal(last(h.log.states), "error");
  assert.match(String(last(h.log.errors)), /connection was lost/i);
  assert.deepEqual(h.log.ended, ["error"]);
  assert.equal(h.audio.closed, true);
  assert.equal(h.audio.capturing, false);
});

test("a rejected key or a used-up quota is not retried", async () => {
  for (const [reason, text] of [["API key not valid. Please pass a valid API key.", /Gemini key/], ["Resource has been exhausted (e.g. check quota).", /limit/i]] as const) {
    const h = harness();
    const s = await connected(h);
    s.drop(1008, reason);
    assert.equal(h.sockets.length, 1, reason);
    assert.match(String(last(h.log.errors)), text);
    assert.equal(last(h.log.states), "error");
    assert.equal(h.audio.closed, true);
  }
});

test("if the server rejects the setup layout, the other layout is tried once, straight away", async () => {
  const h = harness();
  h.session.start(h.options);
  h.sockets[0].open();
  assert.ok("generationConfig" in h.sockets[0].sent[0].setup);
  h.sockets[0].drop(1007, 'Invalid JSON payload received. Unknown name "responseModalities" at \'setup.generation_config\'');
  assert.equal(h.sockets.length, 2, "no waiting");
  h.sockets[1].open();
  const setup = h.sockets[1].sent[0].setup;
  assert.deepEqual(setup.responseModalities, ["AUDIO"]);
  assert.equal("generationConfig" in setup, false);
  h.sockets[1].receive({ setupComplete: {} });
  await settle();
  assert.equal(last(h.log.states), "listening");
});

test("a server that never says setupComplete ends the attempt with a clear message", () => {
  const h = harness();
  h.session.start(h.options);
  h.sockets[0].open();
  h.timers.advance(12_500);
  assert.match(String(last(h.log.errors)), /did not answer/i);
  assert.equal(last(h.log.states), "error");
  assert.deepEqual(h.sockets[0].closed, { code: 1000, reason: "client stop" });
});

test("goAway followed by a normal close continues the conversation", async () => {
  const h = harness();
  const s = await connected(h);
  s.receive({ goAway: { timeLeft: "30s" } });
  await settle();
  s.drop(1000);
  assert.equal(last(h.log.states), "connecting");
  h.timers.advance(800);
  assert.equal(h.sockets.length, 2);
});

test("an error message from the server ends the session with its text", async () => {
  const h = harness();
  const s = await connected(h);
  s.receive({ error: { message: "boom" } });
  await settle();
  assert.equal(last(h.log.errors), "boom");
  assert.equal(last(h.log.states), "error");
});

test("a denied microphone ends the session with advice and closes the connection", async () => {
  const h = harness();
  h.audio.denyMic = { name: "NotAllowedError" };
  const s = await connected(h);
  await settle();
  assert.match(String(last(h.log.errors)), /microphone is blocked/i);
  assert.equal(last(h.log.states), "error");
  assert.deepEqual(s.closed, { code: 1000, reason: "client stop" });
  const h2 = harness();
  h2.audio.denyMic = { name: "NotFoundError" };
  await connected(h2);
  assert.match(String(last(h2.log.errors)), /No microphone/);
});

// ───────────────────────────── ending ─────────────────────────────

test("quiet for too long: the session ends by itself and the microphone is released", async () => {
  const h = harness({}, { autoStopMs: 10_000 });
  const s = await connected(h);
  h.timers.advance(9_000);
  assert.deepEqual(h.log.ended, []);
  h.timers.advance(2_500);
  assert.deepEqual(h.log.ended, ["idle"]);
  assert.equal(last(h.log.states), "off");
  assert.equal(h.audio.closed, true);
  assert.deepEqual(s.closed, { code: 1000, reason: "client stop" });
});

test("someone speaking, audio playing or a tool running keeps the session alive", async () => {
  const h = harness({}, { autoStopMs: 10_000 });
  await connected(h);
  h.audio.inLevel = 0.2;
  h.timers.advance(60_000);
  assert.deepEqual(h.log.ended, [], "speech");
  h.audio.inLevel = 0;
  h.audio.playing = true;
  h.timers.advance(60_000);
  assert.deepEqual(h.log.ended, [], "playback");
  h.audio.playing = false;
  h.timers.advance(11_500);
  assert.deepEqual(h.log.ended, ["idle"]);
});

test("a muted microphone does not count as someone speaking", async () => {
  const h = harness({}, { autoStopMs: 10_000 });
  await connected(h);
  h.session.setMuted(true);
  h.audio.inLevel = 0.5;
  h.timers.advance(11_500);
  assert.deepEqual(h.log.ended, ["idle"]);
});

test("stop is final and safe to repeat; nothing arriving afterwards is played", async () => {
  const h = harness();
  const s = await connected(h);
  h.session.stop("user");
  h.session.stop("user");
  assert.deepEqual(h.log.ended, ["user"]);
  assert.equal(last(h.log.states), "off");
  assert.equal(h.audio.closed, true);
  s.receive({ serverContent: { modelTurn: { parts: [pcm24([1, 0])] } } });
  s.drop(1006);
  await settle();
  assert.equal(h.audio.played.length, 0);
  assert.equal(h.sockets.length, 1, "no reconnect after the user stopped it");
  assert.equal(last(h.log.states), "off");
});

test("stopping while a reconnect is pending cancels it", async () => {
  const h = harness();
  const s = await connected(h);
  s.drop(1006);
  h.session.stop("user");
  h.timers.advance(5_000);
  assert.equal(h.sockets.length, 1);
});

// ───────────────────────────── messages ─────────────────────────────

test("Blob-like, ArrayBuffer and text messages are handled in the order they arrived", async () => {
  const h = harness();
  const s = await connected(h);
  s.onmessage!({ data: { text: () => new Promise<string>((r) => setTimeout(() => r(JSON.stringify({ serverContent: { outputTranscription: { text: "A" } } })), 10)) } });
  s.onmessage!({ data: new TextEncoder().encode(JSON.stringify({ serverContent: { outputTranscription: { text: "B" } } })).buffer });
  s.receive({ serverContent: { outputTranscription: { text: "C" } } });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(last(h.log.turns).at(-1)!.text, "ABC");
});

test("garbage from the server is ignored and the conversation carries on", async () => {
  const h = harness();
  const s = await connected(h);
  for (const g of ["not json", "{}", '{"serverContent":5}', "null", "[]", '{"toolCall":{"functionCalls":"x"}}']) s.receive(g);
  s.onmessage!({ data: 12345 });
  await settle();
  assert.equal(last(h.log.states), "listening");
  s.receive({ serverContent: { modelTurn: { parts: [pcm24([1, 0])] } } });
  await settle();
  assert.equal(h.audio.played.length, 1);
});
