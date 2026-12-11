/** Friendly text for Firebase email/password errors. Pure. */
export function authErrorMessage(code: string | undefined): string {
  switch (code) {
    case "auth/invalid-email": return "That email address is not valid.";
    case "auth/missing-password": return "Enter your password.";
    case "auth/weak-password": return "Password must be at least 6 characters.";
    case "auth/email-already-in-use": return "This email already has an account. Use Log in instead.";
    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-credential":
    case "auth/invalid-login-credentials": return "Email or password is wrong.";
    case "auth/too-many-requests": return "Too many attempts. Wait a few minutes and try again.";
    case "auth/network-request-failed": return "No internet connection.";
    case "auth/operation-not-allowed": return "This sign-in method is not enabled in Firebase yet (Authentication -> Sign-in method).";
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
    case "auth/user-cancelled": return "";
    case "auth/popup-blocked": return "The sign-in window was blocked. Allow pop-ups and try again.";
    case "auth/unauthorized-domain": return "This website address is not allowed for Google sign-in in Firebase (Authentication -> Settings -> Authorized domains).";
    case "auth/account-exists-with-different-credential": return "This email already has an account with a password. Log in with your email and password instead.";
    case "auth/user-disabled": return "This account has been disabled.";
    case "auth/missing-email": return "Enter your email address.";
    case "auth/invalid-api-key":
    case "auth/api-key-not-valid.-please-pass-a-valid-api-key.": return "The Firebase API key in this app is not valid. The app owner must check the Firebase settings.";
    case "auth/configuration-not-found": return "Firebase sign-in is not set up for this project yet (Firebase console -> Authentication -> Get started).";
    case "auth/app-not-authorized": return "This app is not allowed to use this Firebase project. The app owner must check the API key restrictions.";
    case "auth/expired-action-code": return "This link has expired. Ask for a new password reset email.";
    case "auth/invalid-action-code": return "This link is not valid any more (it can be used only once). Ask for a new password reset email.";
    case "auth/internal-error": return "Firebase had an internal problem. Try again in a minute.";
    default:
      if (code && /referer|blocked|requests-from/i.test(code)) return `Firebase blocked this request (${code}). The app owner must allow this website address in the Firebase API key restrictions.`;
      return code ? `Could not sign in (${code}). Please try again.` : "Could not sign in. Please try again.";
  }
}

export function validateCredentials(email: string, password: string, needStrong: boolean): string | null {
  if (!/^\S+@\S+\.\S+$/.test(email.trim())) return "Enter a valid email address.";
  if (!password) return "Enter your password.";
  if (needStrong && password.length < 6) return "Password must be at least 6 characters.";
  return null;
}

/** Reads a Firebase email action link (?mode=resetPassword&oobCode=...). Returns null when the address is not such a link. */
export function parseActionLink(search: string): { mode: "resetPassword" | "verifyEmail"; code: string } | null {
  try {
    const q = new URLSearchParams(search);
    const mode = q.get("mode");
    const code = q.get("oobCode");
    if (code && (mode === "resetPassword" || mode === "verifyEmail")) return { mode, code };
  } catch { /* not a link */ }
  return null;
}
