/**
 * Who may call POST /api/analyze-charts.
 *
 * Screenshot analysis is the one cloud-AI route that does not depend on ENABLE_CLOUD_AI: it runs whenever the server has a
 * GEMINI_API_KEY (unless ENABLE_VISION_AI=false). Without a rule here, any anonymous caller could spend that key.
 *   - the caller sends their OWN Gemini key  -> allowed (their key pays); limited per IP to protect bandwidth
 *   - otherwise the SERVER key pays          -> the caller must be signed in; limited per user
 *   - no own key and no server key           -> 503 with the usual explanation
 * Pure functions (no Express), so the rules are unit-tested.
 */

export const VISION_DISABLED_MESSAGE = "Screenshot analysis needs a GEMINI_API_KEY. Save your free key in My Desk → SRI AI.";
export const VISION_LOGIN_MESSAGE =
  "Sign in to analyse screenshots with the server's AI, or save your own free Gemini key in My Desk → SRI AI.";

/** The user's own Gemini key from the x-gemini-key header, or "" when it is missing or has the wrong shape. */
export function parseOwnGeminiKey(raw: unknown): string {
  return typeof raw === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{27,199}$/.test(raw.trim()) ? raw.trim() : "";
}

export type VisionAccess =
  | { ok: true; keySource: "own" | "server" }
  | { ok: false; status: 401 | 503; code: "login-required" | "vision-disabled"; error: string };

export function decideVisionAccess(i: { visionEnabled: boolean; ownKey: string; uid: string | null | undefined }): VisionAccess {
  if (i.ownKey) return { ok: true, keySource: "own" };
  if (!i.visionEnabled) return { ok: false, status: 503, code: "vision-disabled", error: VISION_DISABLED_MESSAGE };
  if (!i.uid) return { ok: false, status: 401, code: "login-required", error: VISION_LOGIN_MESSAGE };
  return { ok: true, keySource: "server" };
}
