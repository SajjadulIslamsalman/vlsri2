// The on-device model (installed Android app only: a native LiteRT-LM plugin runs it on the phone).
// In a browser `llm.supported()` is false and every part of the UI says so; nothing here downloads
// anything by itself, the user starts it (consent first, then the model file).
import { createNativeTransport, nativeHttpPlugin } from '../../data/nativeHttp.ts';
import { findLlmPlugin } from '../../ai/local/llmPlugin.ts';
import { createNativeLlm, type LlmStatus, type NativeLlm } from '../../ai/local/nativeLlm.ts';
import { createHttp, webTransport } from '../../server/net.ts';
import { getPrefs } from '../../services/prefs.ts';
import { createStore } from '../store.ts';

const LOADED_KEY = 'sri_local_ai_loaded';
const CONSENT_KEY = 'sri_local_ai_consent';
const ls = {
    get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

let sharedFetch: ReturnType<typeof createHttp>['fetchJson'] | null = null;
export function sharedFetchJson(): ReturnType<typeof createHttp>['fetchJson'] {
    if (!sharedFetch) { const plugin = nativeHttpPlugin(); sharedFetch = createHttp(plugin ? createNativeTransport(plugin) : webTransport).fetchJson; }
    return sharedFetch;
}

export const llm: NativeLlm = createNativeLlm({
    plugin: () => findLlmPlugin(),
    storage: ls,
    fetchJson: sharedFetchJson(),
    ramGb: () => { const m = (navigator as unknown as { deviceMemory?: number })?.deviceMemory; return typeof m === 'number' ? m : null; },
});
export const llmStatus = createStore<LlmStatus>(llm.status());
llm.subscribe((s) => { llmStatus.set(s); if (s.phase === 'ready') ls.set(LOADED_KEY, 'yes'); });

export const hasConsent = (): boolean => ls.get(CONSENT_KEY) === 'yes';
export const giveConsent = (): void => ls.set(CONSENT_KEY, 'yes');
export const hasLoadedBefore = (): boolean => ls.get(LOADED_KEY) === 'yes';

/** a model the user already downloaded warms up quietly at launch (only when SRI AI is on) */
export function startLocalAi(): void {
    if (llm.supported() && llmStatus.get().phase === 'idle' && hasLoadedBefore() && getPrefs().aiOn) llm.load().catch(() => { /* the status says why */ });
}
