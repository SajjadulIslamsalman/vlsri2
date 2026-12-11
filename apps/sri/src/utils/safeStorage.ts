/**
 * localStorage that never throws.
 *
 * The browser's own calls throw in a sandboxed iframe (SecurityError), with storage blocked, in some private modes and
 * when the quota is full. A throw while the first screen is being built leaves a white page, so everything that the
 * app reads at start-up goes through here. When the real storage fails, the value lives in memory for the rest of the
 * session, so the screen still behaves (it is simply not remembered after a restart).
 *
 * Key names are NOT changed by this module: existing installs keep their saved data.
 */
const memory = new Map<string, string>();

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null; // accessing the property itself can throw
  }
}

/** The saved string, or null when nothing is saved (or storage cannot be read). */
export function readStore(key: string): string | null {
  if (memory.has(key)) return memory.get(key) as string; // a value that could not be written is newer than the stored one
  try {
    const s = storage();
    return s ? s.getItem(key) : null;
  } catch {
    return null;
  }
}

/** Saves a string. Returns false when it could only be kept in memory. */
export function writeStore(key: string, value: string): boolean {
  try {
    const s = storage();
    if (!s) throw new Error("storage unavailable");
    s.setItem(key, value);
    memory.delete(key);
    return true;
  } catch {
    memory.set(key, value);
    return false;
  }
}

export function removeStore(key: string): void {
  memory.delete(key);
  try {
    storage()?.removeItem(key);
  } catch {
    /* nothing to remove */
  }
}

/** A saved number; `fallback` when nothing valid is saved (a damaged value must never become NaN on screen). */
export function readNumber(key: string, fallback: number): number {
  const raw = readStore(key);
  if (raw === null || raw.trim() === "") return fallback;
  const n = parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

/** Test helper: forget what was only kept in memory. */
export function _resetMemoryStore(): void {
  memory.clear();
}
