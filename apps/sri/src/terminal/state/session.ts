// How the terminal talks to the SRI server (or, in the installed Android app, to the phone's own
// local server: data/runtime.ts decides). One `api()` call adds the signed-in user's token and the
// user's own Gemini key when asked, and turns every failure into a message that is safe to show.
import { getAppFetch } from '../../data/runtime.ts';
import { getUserKey } from '../../services/userKey.ts';
import { createStore } from '../store.ts';

export class ApiError extends Error {
    constructor(message: string, readonly status: number, readonly body?: unknown) {
        super(message);
        this.name = 'ApiError';
    }
}

let tokenProvider: () => Promise<string | null> = async () => null;
export const setTokenProvider = (f: () => Promise<string | null>): void => { tokenProvider = f; };

export interface ApiOptions {
    method?: 'GET' | 'POST';
    body?: unknown;
    signal?: AbortSignal;
    /** attach the signed-in user's token (default true) */
    auth?: boolean;
    /** attach the user's own Gemini key as x-gemini-key */
    ownKey?: boolean;
}

export async function api<T>(url: string, o: ApiOptions = {}): Promise<T> {
    const headers: Record<string, string> = {};
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    if (o.auth !== false) {
        const t = await tokenProvider();
        if (t) headers.Authorization = `Bearer ${t}`;
    }
    if (o.ownKey) {
        const k = getUserKey();
        if (k) headers['x-gemini-key'] = k;
    }
    let res: Awaited<ReturnType<ReturnType<typeof getAppFetch>>>;
    try {
        res = await getAppFetch()(url, { method: o.method ?? (o.body !== undefined ? 'POST' : 'GET'), headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined, signal: o.signal });
    } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') throw e;
        throw new ApiError('Cannot reach the server. Check your internet connection.', 0);
    }
    let json: unknown = null;
    try { json = await res.json(); } catch { /* non-JSON body */ }
    if (!res.ok) {
        const msg = json && typeof json === 'object' && typeof (json as { error?: unknown }).error === 'string' ? (json as { error: string }).error : `Server error (HTTP ${res.status})`;
        throw new ApiError(msg, res.status, json);
    }
    return json as T;
}

export interface AppConfig { cloudAi: boolean; vision?: boolean; push: boolean; demo?: boolean }
export const config = createStore<AppConfig>({ cloudAi: false, push: false, demo: false });

export async function loadConfig(): Promise<AppConfig> {
    try {
        const c = await api<AppConfig>('/api/config', { auth: false });
        config.set({ cloudAi: !!c.cloudAi, push: !!c.push, demo: !!c.demo });
    } catch { /* offline: keep the defaults */ }
    return config.get();
}
