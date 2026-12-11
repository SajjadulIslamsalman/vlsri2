import { test } from "node:test";
import assert from "node:assert/strict";
import { LIVE_MODEL, VOICES, audioInputMessage, buildSetup, describeClose, durationMs, liveUrl, parseLive, textInputMessage, toolResponseMessage, type ToolDecl } from "../../src/agent/liveProtocol.ts";
import { base64ToBytes, bytesToBase64 } from "../../src/agent/audio.ts";

const tool: ToolDecl = { name: "get_news", description: "d", behavior: "BLOCKING", parameters: { type: "OBJECT", properties: { asset: { type: "STRING" } } } };

test("the endpoint carries the key URL-encoded and nothing else secret", () => {
  const u = liveUrl("AIza+/ key");
  assert.match(u, /^wss:\/\/generativelanguage\.googleapis\.com\/ws\/.*BidiGenerateContent\?key=AIza%2B%2F%20key$/);
});

test("setup (nested layout): model, audio output, voice, instruction, tools, captions, compression, resumption", () => {
  const { setup } = buildSetup({ voice: "Schedar", instruction: "Be SRI AI.", tools: [tool] });
  assert.equal(setup.model, `models/${LIVE_MODEL}`);
  assert.deepEqual((setup.generationConfig as any).responseModalities, ["AUDIO"]);
  assert.equal((setup.generationConfig as any).speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Schedar");
  assert.deepEqual(setup.systemInstruction, { parts: [{ text: "Be SRI AI." }] });
  assert.deepEqual(setup.tools, [{ functionDeclarations: [tool] }]);
  assert.deepEqual(setup.inputAudioTranscription, {});
  assert.deepEqual(setup.outputAudioTranscription, {});
  assert.deepEqual(setup.contextWindowCompression, { slidingWindow: {} });
  assert.deepEqual(setup.sessionResumption, {});
  assert.equal("responseModalities" in setup, false);
  assert.doesNotThrow(() => JSON.stringify({ setup }));
});

test("setup (flat layout) moves the audio settings next to the model; a handle resumes; no tools means no tools key", () => {
  const { setup } = buildSetup({ voice: "Kore", instruction: "x", tools: [], resumeHandle: "h-1", layout: "flat" });
  assert.deepEqual(setup.responseModalities, ["AUDIO"]);
  assert.equal((setup.speechConfig as any).voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
  assert.equal("generationConfig" in setup, false);
  assert.equal("tools" in setup, false);
  assert.deepEqual(setup.sessionResumption, { handle: "h-1" });
});

test("microphone audio is sent as base64 16 kHz PCM; typed text and tool answers have the documented shape", () => {
  const pcm = new Uint8Array([1, 2, 3, 4]);
  const m = audioInputMessage(pcm) as any;
  assert.equal(m.realtimeInput.audio.mimeType, "audio/pcm;rate=16000");
  assert.deepEqual(base64ToBytes(m.realtimeInput.audio.data), pcm);
  assert.deepEqual(textInputMessage("hi"), { realtimeInput: { text: "hi" } });
  assert.deepEqual(toolResponseMessage([{ id: "c1", name: "get_news", response: { ok: true } }]), { toolResponse: { functionResponses: [{ id: "c1", name: "get_news", response: { ok: true } }] } });
});

test("parse: setupComplete, in camelCase and snake_case", () => {
  assert.deepEqual(parseLive('{"setupComplete":{}}'), [{ kind: "setupComplete" }]);
  assert.deepEqual(parseLive('{"setup_complete":{}}'), [{ kind: "setupComplete" }]);
});

test("parse: audio parts become bytes; text parts and non-audio data are ignored; bad base64 is skipped", () => {
  const a = bytesToBase64(new Uint8Array([10, 20, 30, 40]));
  const ev = parseLive(JSON.stringify({ serverContent: { modelTurn: { parts: [
    { inlineData: { mimeType: "audio/pcm;rate=24000", data: a } },
    { text: "thinking out loud" },
    { inlineData: { mimeType: "image/png", data: a } },
    { inlineData: { mimeType: "audio/pcm;rate=24000", data: "***" } },
    { inline_data: { mime_type: "audio/pcm;rate=24000", data: a } },
  ] } } }));
  assert.equal(ev.length, 2);
  for (const e of ev) { assert.equal(e.kind, "audio"); if (e.kind === "audio") assert.deepEqual(Array.from(e.bytes), [10, 20, 30, 40]); }
});

test("parse: captions, flags, and the order they must be handled in (an interruption comes first)", () => {
  const a = bytesToBase64(new Uint8Array([1, 0]));
  const ev = parseLive(JSON.stringify({ serverContent: {
    turnComplete: true, generationComplete: true, interrupted: true,
    inputTranscription: { text: "gold ki khobor" }, outputTranscription: { text: "Gold is at" },
    modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: a } }] },
  } }));
  assert.deepEqual(ev.map((e) => e.kind), ["interrupted", "audio", "inputText", "outputText", "generationComplete", "turnComplete"]);
  const it = ev.find((e) => e.kind === "inputText");
  assert.equal(it && it.kind === "inputText" ? it.text : "", "gold ki khobor");
});

test("parse: tool calls and cancellations", () => {
  const ev = parseLive(JSON.stringify({ toolCall: { functionCalls: [{ id: "c1", name: "get_news", args: { asset: "XAUUSD" } }, { name: "navigate_app", args: {} }, { nope: 1 }] }, toolCallCancellation: { ids: ["c0", 5] } }));
  assert.deepEqual(ev[0], { kind: "toolCall", calls: [{ id: "c1", name: "get_news", args: { asset: "XAUUSD" } }, { id: "", name: "navigate_app", args: {} }] });
  assert.deepEqual(ev[1], { kind: "toolCancel", ids: ["c0"] });
});

test("parse: goAway, session resumption handle, error object", () => {
  assert.deepEqual(parseLive('{"goAway":{"timeLeft":"30s"}}'), [{ kind: "goAway", timeLeftMs: 30_000 }]);
  assert.deepEqual(parseLive('{"sessionResumptionUpdate":{"newHandle":"abc","resumable":true}}'), [{ kind: "resumption", handle: "abc", resumable: true }]);
  assert.deepEqual(parseLive('{"sessionResumptionUpdate":{"resumable":false}}'), [{ kind: "resumption", handle: null, resumable: false }]);
  const e = parseLive('{"error":{"code":400,"message":"API key not valid"}}');
  assert.deepEqual(e, [{ kind: "error", message: "API key not valid" }]);
});

test("parse: garbage, non-objects and unknown fields never throw and produce nothing", () => {
  for (const raw of ["", "not json", "null", "5", "[]", '"x"', "{}", '{"usageMetadata":{"totalTokenCount":9}}', '{"serverContent":5}', '{"toolCall":{"functionCalls":"x"}}']) {
    assert.deepEqual(parseLive(raw), [], raw);
  }
});

test("durations: seconds string, number, and {seconds,nanos}; junk is null", () => {
  assert.equal(durationMs("30s"), 30_000);
  assert.equal(durationMs("0.5s"), 500);
  assert.equal(durationMs("12"), 12_000);
  assert.equal(durationMs(2), 2000);
  assert.equal(durationMs({ seconds: "3", nanos: 500_000_000 }), 3500);
  for (const bad of ["soon", "-5s", null, undefined, ({} as any).x, true, -1]) assert.equal(durationMs(bad), null, String(bad));
});

test("close reasons become advice a person can act on", () => {
  assert.deepEqual([describeClose(1008, "API key not valid. Please pass a valid API key.").fatal, describeClose(1008, "API key not valid").message.includes("Gemini key")], [true, true]);
  assert.equal(describeClose(1011, "Resource has been exhausted (e.g. check quota).").fatal, true);
  assert.equal(describeClose(1007, "Invalid JSON payload received. Unknown name \"responseModalities\" at 'setup'").retryLayout, true);
  assert.equal(describeClose(1008, "models/gemini-9 is not found for API version v1beta").fatal, true);
  const lost = describeClose(1006, "");
  assert.equal(lost.fatal, false);
  assert.match(lost.message, /connection was lost/i);
  assert.match(describeClose(4000, "something odd").message, /code 4000/);
  assert.equal(describeClose(1000, "").fatal, false);
});

test("the voice list: unique ids, the first one is the default, all are plain names", () => {
  assert.equal(VOICES[0].id, "Schedar");
  assert.equal(new Set(VOICES.map((v) => v.id)).size, VOICES.length);
  for (const v of VOICES) assert.match(v.id, /^[A-Z][a-z]+$/);
});
