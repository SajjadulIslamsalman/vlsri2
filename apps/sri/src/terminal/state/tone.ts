// Headline tone: a small sentiment model (distilroberta, ~85 MB) that runs in a web worker on THIS
// device. Nothing is sent anywhere; the file is downloaded once, after the user agrees.
import { createSentimentClient, type SentimentClient, type SWorkerLike } from '../../ai/local/sentimentClient.ts';

const CONSENT = 'sri_tone_consent';
let client: SentimentClient | null = null;
export function getToneClient(): SentimentClient {
    if (!client) client = createSentimentClient(() => new Worker(new URL('../../ai/local/sentiment.worker.ts', import.meta.url), { type: 'module' }) as unknown as SWorkerLike);
    return client;
}
export const toneConsent = (): boolean => { try { return localStorage.getItem(CONSENT) === 'yes'; } catch { return false; } };
export const giveToneConsent = (): void => { try { localStorage.setItem(CONSENT, 'yes'); } catch { /* private mode: it asks again next time */ } };
