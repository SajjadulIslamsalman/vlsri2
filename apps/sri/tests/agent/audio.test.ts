import { test } from "node:test";
import assert from "node:assert/strict";
import { Downsampler, Int16Chunker, base64ToBytes, bytesToBase64, bytesToFloat, floatToInt16, int16ToBytes, rms } from "../../src/agent/audio.ts";

test("floatToInt16 clips instead of wrapping, maps NaN to silence, and is symmetric at full scale", () => {
  const o = floatToInt16([0, 1, -1, 2, -3, NaN, Infinity, 0.5, -0.5]);
  assert.deepEqual(Array.from(o), [0, 32767, -32768, 32767, -32768, 0, 0, 16384, -16384]);
});

test("16-bit samples are little-endian on the wire whatever the CPU order is", () => {
  const b = int16ToBytes(Int16Array.from([0x1234, -2, 0]));
  assert.deepEqual(Array.from(b), [0x34, 0x12, 0xfe, 0xff, 0x00, 0x00]);
  const f = bytesToFloat(b);
  assert.equal(f.length, 3);
  assert.ok(Math.abs(f[0] - 0x1234 / 0x8000) < 1e-9);
  assert.ok(Math.abs(f[1] - -2 / 0x8000) < 1e-9);
});

test("bytesToFloat ignores a trailing odd byte and respects a byteOffset (a view into a bigger buffer)", () => {
  const buf = new Uint8Array([9, 0x00, 0x40, 0x00, 0xc0, 7]);
  const view = new Uint8Array(buf.buffer, 1, 5);
  const f = bytesToFloat(view);
  assert.equal(f.length, 2);
  assert.equal(f[0], 0.5);
  assert.equal(f[1], -0.5);
});

test("base64 round trip, including data larger than one conversion slice; bad base64 gives nothing, not an exception", () => {
  const big = new Uint8Array(100_000).map((_, i) => (i * 31) % 256);
  assert.deepEqual(base64ToBytes(bytesToBase64(big)), big);
  assert.deepEqual(base64ToBytes(""), new Uint8Array(0));
  assert.deepEqual(base64ToBytes("***not base64***"), new Uint8Array(0));
});

test("rms: silence, a constant, and clamping", () => {
  assert.equal(rms([]), 0);
  assert.equal(rms(new Float32Array(100)), 0);
  assert.ok(Math.abs(rms(new Float32Array(100).fill(0.5)) - 0.5) < 1e-6);
  assert.equal(rms([3, -3, 3]), 1);
});

test("Downsampler 48 kHz -> 16 kHz averages groups of three; a constant stays that constant", () => {
  const d = new Downsampler(48_000, 16_000);
  const out = d.push(Float32Array.from([0, 3, 6, 9, 12, 15]));
  assert.deepEqual(Array.from(out), [3, 12]);
  const c = new Downsampler(48_000, 16_000).push(new Float32Array(4800).fill(0.25));
  assert.equal(c.length, 1600);
  assert.ok(Array.from(c).every((x) => Math.abs(x - 0.25) < 1e-6));
});

test("Downsampler gives the same result however the input is split into chunks (non-integer ratio too)", () => {
  const n = 44_100;
  const x = new Float32Array(n).map((_, i) => Math.sin(i / 17) * 0.8);
  const whole = new Downsampler(44_100, 16_000).push(x);
  assert.ok(Math.abs(whole.length - Math.floor(n / (44_100 / 16_000))) <= 1);
  const d = new Downsampler(44_100, 16_000);
  const parts: number[] = [];
  let i = 0;
  for (const size of [1, 7, 128, 2048, 333, 5000, 1, 4096, 100_000]) {
    parts.push(...d.push(x.slice(i, i + size)));
    i += size;
    if (i >= n) break;
  }
  assert.equal(parts.length, whole.length);
  for (let k = 0; k < whole.length; k++) assert.ok(Math.abs(parts[k] - whole[k]) < 1e-6, `sample ${k}`);
});

test("Downsampler passes audio through when the rates match or the target is higher", () => {
  const x = Float32Array.from([0.1, 0.2, 0.3]);
  assert.deepEqual(Array.from(new Downsampler(16_000, 16_000).push(x)), Array.from(x));
  assert.deepEqual(Array.from(new Downsampler(8_000, 16_000).push(x)), Array.from(x));
});

test("Int16Chunker emits exact-size chunks and keeps the remainder", () => {
  const c = new Int16Chunker(4);
  assert.deepEqual(c.push(Int16Array.from([1, 2, 3])), []);
  const a = c.push(Int16Array.from([4, 5, 6, 7, 8, 9]));
  assert.deepEqual(a.map((x) => Array.from(x)), [[1, 2, 3, 4], [5, 6, 7, 8]]);
  const b = c.push(Int16Array.from([10, 11, 12]));
  assert.deepEqual(b.map((x) => Array.from(x)), [[9, 10, 11, 12]]);
});
