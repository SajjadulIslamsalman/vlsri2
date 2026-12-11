/**
 * When does the welcome screen (the first thing a new person sees, before signing in) appear?
 *
 *  - only to someone who has not seen it, is not signed in, and is not opening a password-reset / verify-email link;
 *  - never to a returning, signed-in user (no flash of it while Firebase is still deciding who is signed in: "wait");
 *  - once more after an explicit sign-out, so switching account starts from the same front door.
 * Pure functions + a tiny storage wrapper, so the rule is tested in Node.
 */
export const WELCOME_KEY = "sri_welcome_seen_v1";

export type WelcomeDecision = "show" | "wait" | "hide";

export interface WelcomeInput {
  seen: boolean;
  signedIn: boolean;
  authLoading: boolean;
  /** the address is a Firebase action link (?mode=resetPassword&oobCode=...): that flow must stay on top */
  actionLink: boolean;
}

export function welcomeDecision(i: WelcomeInput): WelcomeDecision {
  if (i.actionLink) return "hide";
  if (i.signedIn) return "hide";
  if (i.seen) return "hide";
  if (i.authLoading) return "wait";
  return "show";
}

export interface KV {
  get(k: string): string | null;
  set(k: string, v: string): void;
  remove?(k: string): void;
}

export function readSeen(s: KV): boolean {
  try { return s.get(WELCOME_KEY) === "1"; } catch { return false; }
}
export function markSeen(s: KV): void {
  try { s.set(WELCOME_KEY, "1"); } catch { /* private mode: it will show again next launch, which is harmless */ }
}
export function clearSeen(s: KV): void {
  try { if (s.remove) s.remove(WELCOME_KEY); else s.set(WELCOME_KEY, "0"); } catch { /* ignore */ }
}

/** The email step: a lenient shape check (the server is the real judge), so a typo is caught before a round trip. */
export function looksLikeEmail(v: string): boolean {
  return /^\S+@\S+\.\S+$/.test(v.trim());
}

/** Everything the gate needs to decide, in one call, for components and tests. */
export function nextAfterAuth(prevSignedIn: boolean, signedIn: boolean, authLoading: boolean): "mark-seen" | "clear-seen" | "none" {
  if (authLoading) return "none";
  if (signedIn) return "mark-seen";
  if (prevSignedIn && !signedIn) return "clear-seen";
  return "none";
}
