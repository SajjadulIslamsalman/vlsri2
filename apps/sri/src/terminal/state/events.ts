// High-impact news watch for the News button badge. Runs for the whole life of the app, not only while the
// News panel is open. (The notifications for these events are sent by state/background.ts.)
import { fetchCalendar } from '../../services/api.ts';
import { eventWarning, type EventWarning } from '../../services/eventRisk.ts';
import type { AssetSymbol } from '../../types.ts';
import { createStore } from '../store.ts';
import { asset } from './market.ts';

const NONE: EventWarning = { level: 'none', title: '', currency: '', minutes: 0 };
export const warning = createStore<EventWarning>(NONE);

let started = false;
export function startEventWatch(): void {
    if (started) return;
    started = true;
    let current: AssetSymbol = asset.get();
    const tick = async () => {
        try {
            const r = await fetchCalendar(current, { impact: 'High' });
            const w = eventWarning(r.events, Date.now());
            warning.set(w);
        } catch { warning.set(NONE); }
    };
    asset.subscribe((a) => { if (a !== current) { current = a; void tick(); } });
    void tick();
    setInterval(() => { if (document.visibilityState !== 'hidden') void tick(); }, 60_000);
}
