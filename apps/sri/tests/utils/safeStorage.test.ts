import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readStore, writeStore, removeStore, readNumber, _resetMemoryStore } from "../../src/utils/safeStorage.ts";

type Fake = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void; map: Map<string, string> };
function fake(o: { throwGet?: boolean; throwSet?: boolean } = {}): Fake {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => { if (o.throwGet) throw new Error("denied"); return map.has(k) ? (map.get(k) as string) : null; },
    setItem: (k, v) => { if (o.throwSet) throw new Error("QuotaExceededError"); map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}
const install = (v: unknown) => Object.defineProperty(globalThis, "localStorage", { value: v, configurable: true, writable: true });
const installSandboxed = () => Object.defineProperty(globalThis, "localStorage", { get() { throw new Error("SecurityError: storage is not allowed"); }, configurable: true });
const uninstall = () => { delete (globalThis as Record<string, unknown>).localStorage; };

afterEach(() => { uninstall(); _resetMemoryStore(); });

test("normal storage: write, read, remove", () => {
  const s = fake(); install(s);
  assert.equal(readStore("a"), null);
  assert.equal(writeStore("a", "1"), true);
  assert.equal(s.map.get("a"), "1");
  assert.equal(readStore("a"), "1");
  removeStore("a");
  assert.equal(readStore("a"), null);
});

test("no storage at all: nothing throws, the value lives for the session", () => {
  uninstall();
  assert.equal(readStore("a"), null);
  assert.equal(writeStore("a", "x"), false);
  assert.equal(readStore("a"), "x");
  removeStore("a");
  assert.equal(readStore("a"), null);
});

test("sandboxed iframe: even touching localStorage throws, and the app must still start", () => {
  installSandboxed();
  assert.doesNotThrow(() => readStore("ultima_active_tab"));
  assert.equal(readStore("ultima_active_tab"), null);
  assert.equal(writeStore("ultima_active_tab", "SCANNER"), false);
  assert.equal(readStore("ultima_active_tab"), "SCANNER");
  assert.doesNotThrow(() => removeStore("ultima_active_tab"));
});

test("reads that throw give null", () => {
  install(fake({ throwGet: true }));
  assert.equal(readStore("a"), null);
});

test("a full storage: the new value wins over the old stored one, until a write succeeds again", () => {
  const s = fake(); install(s);
  writeStore("k", "old");
  const full = fake({ throwSet: true }); full.map.set("k", "old"); install(full);
  assert.equal(writeStore("k", "new"), false);
  assert.equal(readStore("k"), "new");       // not the stale "old"
  install(s);                                 // space is back
  assert.equal(writeStore("k", "newer"), true);
  assert.equal(readStore("k"), "newer");
  assert.equal(s.map.get("k"), "newer");
});

test("readNumber: damaged values never become NaN", () => {
  const s = fake(); install(s);
  assert.equal(readNumber("n", 10000), 10000);                 // nothing saved
  for (const [raw, want] of [["2500", 2500], ["0", 0], ["1e3", 1000], ["12abc", 12], ["", 10000], ["  ", 10000], ["abc", 10000], ["Infinity", 10000], ["NaN", 10000]] as const) {
    s.map.set("n", raw);
    assert.equal(readNumber("n", 10000), want, `raw=${JSON.stringify(raw)}`);
  }
});
