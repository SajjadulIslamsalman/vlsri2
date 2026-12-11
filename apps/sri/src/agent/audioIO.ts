/**
 * Microphone and speaker for the voice agent, on the Web Audio API (works in the browser and in the Android app's WebView).
 * This is the one agent file that cannot be unit-tested in Node (no audio hardware there); everything it does with the numbers
 * is in audio.ts, which is tested. It was type-checked but not run on a phone from the build sandbox.
 *
 *  Capture:  getUserMedia (echo cancellation, noise suppression, auto gain) -> AudioWorklet (ScriptProcessor as a fallback)
 *            -> box-filter downsample to 16 kHz -> 16-bit PCM -> blocks of 100 ms
 *  Playback: 24 kHz PCM from the model -> AudioBufferSource queue scheduled back to back -> "robot" bus -> speakers.
 *            An interruption stops every queued source at once.
 *
 * The "robot" texture: the model's voice is mixed with a ring-modulated copy of itself (a low sine, the classic robot-voice
 * trick). It is a texture, not a gender change: the slider goes from the plain voice (0) to strongly synthetic (100).
 */
import { IN_RATE, OUT_RATE, Downsampler, Int16Chunker, bytesToFloat, floatToInt16, rms } from "./audio.ts";
import type { AudioIO } from "./liveSession.ts";

const WORKLET_NAME = "sri-capture";
const WORKLET_SRC = `
class SriCapture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(2048); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
    }
    return true;
  }
}
registerProcessor("${WORKLET_NAME}", SriCapture);
`;

/** ~100 ms at 16 kHz */
const CHUNK_SAMPLES = 1600;
const ROBOT_HZ = 70;

export interface BrowserAudio extends AudioIO {
  /** create and resume the AudioContext inside the tap that starts the conversation (browsers require a gesture) */
  unlock(): void;
  setRobot(percent: number): void;
}

type AC = typeof AudioContext;

export function createBrowserAudio(o: { robot: number }): BrowserAudio {
  let ctx: AudioContext | null = null;
  let stream: MediaStream | null = null;
  let src: MediaStreamAudioSourceNode | null = null;
  let capNode: AudioNode | null = null;
  let sink: GainNode | null = null;
  let inAn: AnalyserNode | null = null;
  let outAn: AnalyserNode | null = null;
  let bus: GainNode | null = null;
  let dry: GainNode | null = null;
  let wet: GainNode | null = null;
  let osc: OscillatorNode | null = null;
  let nextAt = 0;
  let robot = o.robot;
  const live = new Set<AudioBufferSourceNode>();
  let inBuf: Float32Array<ArrayBuffer> | null = null;
  let outBuf: Float32Array<ArrayBuffer> | null = null;

  function applyRobot() {
    const m = Math.min(1, Math.max(0, robot / 100));
    if (dry) dry.gain.value = 1 - 0.55 * m;
    if (wet) wet.gain.value = 1.4 * m;
  }

  function ensureCtx(): AudioContext {
    if (ctx) return ctx;
    const Ctor: AC | undefined = window.AudioContext || (window as unknown as { webkitAudioContext?: AC }).webkitAudioContext;
    if (!Ctor) throw new Error("This browser has no Web Audio.");
    const c = new Ctor();
    ctx = c;
    bus = c.createGain();
    dry = c.createGain();
    wet = c.createGain();
    const ring = c.createGain();
    ring.gain.value = 0; // the oscillator drives this gain: output = input * sine
    osc = c.createOscillator();
    osc.type = "sine";
    osc.frequency.value = ROBOT_HZ;
    osc.connect(ring.gain);
    osc.start();
    outAn = c.createAnalyser();
    outAn.fftSize = 512;
    bus.connect(dry);
    dry.connect(outAn);
    bus.connect(ring);
    ring.connect(wet);
    wet.connect(outAn);
    outAn.connect(c.destination);
    applyRobot();
    return c;
  }

  function levelOf(an: AnalyserNode | null, which: "in" | "out"): number {
    if (!an) return 0;
    const n = an.fftSize;
    let buf = which === "in" ? inBuf : outBuf;
    if (!buf || buf.length !== n) { buf = new Float32Array(n); if (which === "in") inBuf = buf; else outBuf = buf; }
    an.getFloatTimeDomainData(buf);
    return rms(buf);
  }

  const api: BrowserAudio = {
    unlock() {
      try { void ensureCtx().resume(); } catch { /* reported when the microphone starts */ }
    },

    setRobot(percent: number) {
      robot = percent;
      applyRobot();
    },

    async startCapture(onChunk) {
      const c = ensureCtx();
      await c.resume().catch(() => {});
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      src = c.createMediaStreamSource(stream);
      inAn = c.createAnalyser();
      inAn.fftSize = 512;
      src.connect(inAn);

      const down = new Downsampler(c.sampleRate, IN_RATE);
      const chunker = new Int16Chunker(CHUNK_SAMPLES);
      const emit = (f: Float32Array) => {
        const d = down.push(f);
        if (d.length === 0) return;
        for (const block of chunker.push(floatToInt16(d))) onChunk(block);
      };

      try {
        if (!c.audioWorklet) throw new Error("no AudioWorklet");
        const url = URL.createObjectURL(new Blob([WORKLET_SRC], { type: "application/javascript" }));
        try { await c.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
        const w = new AudioWorkletNode(c, WORKLET_NAME, { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
        w.port.onmessage = (e: MessageEvent) => emit(e.data as Float32Array);
        capNode = w;
      } catch {
        // older WebView: the deprecated but universal ScriptProcessor
        const sp = c.createScriptProcessor(4096, 1, 1);
        sp.onaudioprocess = (e) => emit(new Float32Array(e.inputBuffer.getChannelData(0)));
        capNode = sp;
      }
      src.connect(capNode);
      // a node nobody listens to may never be run: route it to a muted gain
      sink = c.createGain();
      sink.gain.value = 0;
      capNode.connect(sink);
      sink.connect(c.destination);
    },

    stopCapture() {
      try { capNode?.disconnect(); } catch { /* already gone */ }
      try { src?.disconnect(); } catch { /* already gone */ }
      try { sink?.disconnect(); } catch { /* already gone */ }
      if (capNode && "port" in capNode) (capNode as AudioWorkletNode).port.onmessage = null;
      if (capNode && "onaudioprocess" in capNode) (capNode as ScriptProcessorNode).onaudioprocess = null;
      stream?.getTracks().forEach((t) => t.stop());
      capNode = null; src = null; sink = null; stream = null; inAn = null;
    },

    play(pcm: Uint8Array) {
      const c = ensureCtx();
      const f = bytesToFloat(pcm);
      if (f.length === 0 || !bus) return;
      const b = c.createBuffer(1, f.length, OUT_RATE);
      b.copyToChannel(new Float32Array(f), 0);
      const s = c.createBufferSource();
      s.buffer = b;
      s.connect(bus);
      const at = Math.max(c.currentTime + 0.02, nextAt);
      s.start(at);
      nextAt = at + b.duration;
      live.add(s);
      s.onended = () => { live.delete(s); };
    },

    flush() {
      for (const s of live) {
        try { s.onended = null; s.stop(); s.disconnect(); } catch { /* already finished */ }
      }
      live.clear();
      nextAt = 0;
    },

    isPlaying() {
      return !!ctx && live.size > 0 && nextAt > ctx.currentTime + 0.01;
    },

    inputLevel: () => levelOf(inAn, "in"),
    outputLevel: () => levelOf(outAn, "out"),

    close() {
      api.flush();
      api.stopCapture();
      try { osc?.stop(); } catch { /* already stopped */ }
      const c = ctx;
      ctx = null; bus = null; dry = null; wet = null; osc = null; outAn = null;
      if (c) void c.close().catch(() => {});
    },
  };
  return api;
}
