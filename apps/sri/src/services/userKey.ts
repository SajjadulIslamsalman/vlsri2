/**
 * The user's own Gemini key (GEMINI_API_KEY from Google AI Studio, free). It is kept ONLY in this device's storage and is
 * sent to this app's own server over HTTPS with each screenshot request, so screenshot reading works without any key on the server.
 */
const KEY = "sri_gemini_key";
export const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{27,199}$/;

export const isValidKey = (k: string) => KEY_RE.test(k.trim());
export function getUserKey(): string | null {
  try { const k = localStorage.getItem(KEY); return k && isValidKey(k) ? k : null; } catch { return null; }
}
export function setUserKey(k: string | null) {
  try { if (k && isValidKey(k)) localStorage.setItem(KEY, k.trim()); else localStorage.removeItem(KEY); } catch { /* ignore */ }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("sri:key"));
}
export const maskKey = (k: string) => (k.length > 10 ? `${k.slice(0, 4)}••••••${k.slice(-4)}` : "••••");
