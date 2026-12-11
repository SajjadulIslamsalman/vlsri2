/**
 * PCM helpers for the voice link. Pure: no AudioContext here, so all of it is unit-tested in Node.
 *
 * To the model:   16-bit little-endian mono PCM at 16 000 Hz.
 * From the model: 16-bit little-endian mono PCM at 24 000 Hz.
 * (https://ai.google.dev/api/live, "audio/pcm;rate=16000")
 */
export const IN_RATE = 16_000;
export const OUT_RATE = 24_000;

/** Float samples (-1..1) to 16-bit integers; out-of-range values are clipped, never wrapped. */
export function floatToInt16(f: ArrayLike<number>): Int16Array {
  const o = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const s = Math.max(-1, Math.min(1, Number.isFinite(f[i]) ? f[i] : 0));
    o[i] = Math.round(s < 0 ? s * 0x8000 : s * 0x7fff);
  }
  return o;
}

/** 16-bit little-endian bytes to float samples. A trailing odd byte is ignored. */
export function bytesToFloat(b: Uint8Array): Float32Array {
  const n = Math.floor(b.length / 2);
  const dv = new DataView(b.buffer, b.byteOffset, n * 2);
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = dv.getInt16(i * 2, true) / 0x8000;
  return o;
}

/** 16-bit integers to little-endian bytes (the wire format, whatever the CPU's byte order). */
export function int16ToBytes(s: Int16Array): Uint8Array {
  const o = new Uint8Array(s.length * 2);
  const dv = new DataView(o.buffer);
  for (let i = 0; i < s.length; i++) dv.setInt16(i * 2, s[i], true);
  return o;
}

export function bytesToBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Invalid base64 gives an empty array instead of throwing, so one bad message cannot stop a session. */
export function base64ToBytes(s: string): Uint8Array {
  try {
    const bin = atob(s);
    const o = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i);
    return o;
  } catch {
    return new Uint8Array(0);
  }
}

/** Loudness of a block, 0..1 (root mean square). Used to animate the orb. */
export function rms(f: ArrayLike<number>): number {
  if (f.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
  return Math.min(1, Math.sqrt(sum / f.length));
}

/**
 * Streaming box-filter decimator (e.g. 48 000 -> 16 000 Hz). Output sample k is the mean of the input samples
 * floor(k*ratio) .. floor((k+1)*ratio)-1, so the result does not depend on how the input was split into chunks.
 */
export class Downsampler {
  private ratio: number;
  private buf: Float32Array = new Float32Array(0);
  /** stream index of buf[0] */
  private base = 0;
  /** index of the next output sample */
  private k = 0;

  constructor(inRate: number, outRate: number) {
    this.ratio = inRate > outRate && outRate > 0 ? inRate / outRate : 1;
  }

  push(chunk: Float32Array): Float32Array {
    if (this.ratio === 1) return chunk;
    const x = new Float32Array(this.buf.length + chunk.length);
    x.set(this.buf, 0);
    x.set(chunk, this.buf.length);
    const out: number[] = [];
    for (;;) {
      const s = Math.floor(this.k * this.ratio);
      const e = Math.max(Math.floor((this.k + 1) * this.ratio), s + 1);
      if (e > this.base + x.length) break;
      let sum = 0;
      for (let i = s; i < e; i++) sum += x[i - this.base];
      out.push(sum / (e - s));
      this.k++;
    }
    const keepFrom = Math.floor(this.k * this.ratio);
    this.buf = x.slice(keepFrom - this.base);
    this.base = keepFrom;
    return Float32Array.from(out);
  }
}

/** Collects small blocks into fixed-size chunks (the model likes ~100 ms of audio per message). */
export class Int16Chunker {
  private size: number;
  private buf: Int16Array = new Int16Array(0);

  constructor(size: number) {
    this.size = Math.max(1, Math.floor(size));
  }

  push(block: Int16Array): Int16Array[] {
    const x = new Int16Array(this.buf.length + block.length);
    x.set(this.buf, 0);
    x.set(block, this.buf.length);
    const out: Int16Array[] = [];
    let i = 0;
    for (; i + this.size <= x.length; i += this.size) out.push(x.slice(i, i + this.size));
    this.buf = x.slice(i);
    return out;
  }
}
