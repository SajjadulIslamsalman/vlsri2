// SRI's own login (Firebase Auth: Google + email/password) as a plain store, so every panel and the
// topbar avatar read one source of truth. Same flows as the original app: native Google picker
// inside the installed Android app, popup in a browser; the Firestore profile document and the
// server's user record are refreshed after each sign-in.
import {
    GoogleAuthProvider, createUserWithEmailAndPassword, onAuthStateChanged, sendPasswordResetEmail, signInWithCredential,
    signInWithEmailAndPassword, signInWithPopup, signOut, updateProfile, type User,
} from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, db, googleAuthProvider } from '../../lib/firebase.ts';
import { authErrorMessage, validateCredentials } from '../../services/authErrors.ts';
import { createStore } from '../store.ts';
import { api, setTokenProvider } from './session.ts';

export interface AuthUser { uid: string; email: string; name: string; photo: string; since: string; provider: 'google' | 'email' }
export interface AuthState { user: AuthUser | null; loading: boolean; busy: boolean; error: string | null; notice: string | null }

export const authState = createStore<AuthState>({ user: null, loading: true, busy: false, error: null, notice: null });

const toUser = (u: User | null): AuthUser | null =>
    u ? { uid: u.uid, email: u.email ?? '', name: u.displayName || u.email?.split('@')[0] || 'Trader', photo: u.photoURL ?? '', since: u.metadata?.creationTime ?? '', provider: u.providerData?.[0]?.providerId === 'google.com' ? 'google' : 'email' } : null;

const patch = (p: Partial<AuthState>) => authState.set((s) => ({ ...s, ...p }));

setTokenProvider(async () => {
    if (!auth.currentUser) return null;
    try { return await auth.currentUser.getIdToken(); } catch { return null; }
});

let started = false;
export function startAuth(): void {
    if (started) return;
    started = true;
    onAuthStateChanged(auth, async (u) => {
        patch({ user: toUser(u), loading: false });
        if (!u) return;
        const now = new Date().toISOString();
        try {
            const ref = doc(db, 'users', u.uid);
            const snap = await getDoc(ref);
            const profile: Record<string, unknown> = {
                uid: u.uid, email: u.email ?? '', displayName: u.displayName || u.email?.split('@')[0] || 'Trader',
                photoURL: u.photoURL ?? '', lastLoginAt: now, updatedAt: now,
            };
            if (!snap.exists() || !snap.data()?.createdAt) profile.createdAt = now;
            await setDoc(ref, profile, { merge: true });
        } catch (e) { console.warn('[auth] profile sync failed', e); }
        api('/api/auth/sync', { method: 'POST', body: {} }).catch(() => { /* the server record is best-effort */ });
    });
}

async function run(f: () => Promise<unknown>): Promise<boolean> {
    patch({ busy: true, error: null, notice: null });
    try { await f(); return true; } catch (e) {
        const code = (e as { code?: string })?.code;
        const msg = authErrorMessage(code);
        patch({ error: msg || null });
        return false;
    } finally { patch({ busy: false }); }
}

export async function googleSignIn(): Promise<boolean> {
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: Record<string, any> } }).Capacitor;
    const native = cap?.isNativePlatform?.() ? cap.Plugins?.FirebaseAuthentication : null;
    if (cap?.isNativePlatform?.() && !native) {
        patch({ error: 'Google sign-in is not part of this build. Use email, or rebuild the app with the Google setup.' });
        return false;
    }
    return run(async () => {
        if (native) {
            const r = await native.signInWithGoogle({ skipNativeAuth: true });
            const idToken = r?.credential?.idToken;
            if (!idToken) throw { code: 'auth/user-cancelled' };
            await signInWithCredential(auth, GoogleAuthProvider.credential(idToken, r?.credential?.accessToken));
        } else await signInWithPopup(auth, googleAuthProvider);
    });
}

export function emailSignIn(email: string, password: string): Promise<boolean> {
    const bad = validateCredentials(email, password, false);
    if (bad) { patch({ error: bad }); return Promise.resolve(false); }
    return run(() => signInWithEmailAndPassword(auth, email.trim(), password));
}

export function emailSignUp(email: string, password: string, name: string): Promise<boolean> {
    const bad = validateCredentials(email, password, true);
    if (bad) { patch({ error: bad }); return Promise.resolve(false); }
    return run(async () => {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        // the account exists now: failing to save the display name must not look like a failed sign-up
        if (name.trim()) { try { await updateProfile(cred.user, { displayName: name.trim() }); patch({ user: toUser(auth.currentUser) }); } catch { /* can be set later */ } }
    });
}

export async function resetPassword(email: string): Promise<boolean> {
    if (!email.trim()) { patch({ error: 'Enter your email first.' }); return false; }
    const ok = await run(() => sendPasswordResetEmail(auth, email.trim()));
    if (ok) patch({ notice: 'Reset link sent. Check your inbox.' });
    return ok;
}

export async function logout(): Promise<void> {
    patch({ error: null, notice: null });
    try { await signOut(auth); } catch (e) { patch({ error: (e as Error)?.message || 'Failed to log out' }); }
}

export async function updateName(name: string): Promise<boolean> {
    const n = name.trim().slice(0, 40);
    if (!auth.currentUser || n.length < 2) return false;
    try { await updateProfile(auth.currentUser, { displayName: n }); patch({ user: toUser(auth.currentUser) }); return true; } catch { return false; }
}

export async function getIdToken(): Promise<string | null> {
    if (!auth.currentUser) return null;
    try { return await auth.currentUser.getIdToken(); } catch { return null; }
}

export const clearAuthMessages = (): void => patch({ error: null, notice: null });
