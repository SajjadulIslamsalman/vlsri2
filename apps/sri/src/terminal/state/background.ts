// Work that must keep running whether or not any panel is open: push registration and the journal
// watch for the installed Android app, high-impact news alerts and new-headline alerts. Same rules as
// the original app's BackgroundServices.
import { getAppFetch, hasRemoteServer } from '../../data/runtime.ts';
import { fetchCalendar, fetchNews } from '../../services/api.ts';
import { dueEvents } from '../../services/eventRisk.ts';
import { getPrefs } from '../../services/prefs.ts';
import { buildWatchPayload, watchFingerprint } from '../../services/pushWatch.ts';
import { isNativeApp, refreshNotificationState, scheduleNotification, sendNotification } from '../../utils/notifications.ts';
import { pushPlugin, registerForPush } from '../../utils/push.ts';
import { authState, getIdToken } from './auth.ts';
import { journal } from './journal.ts';
import { asset } from './market.ts';

const jsonPost = async (url: string, token: string, body: unknown): Promise<boolean> => {
    try { return (await getAppFetch()(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).ok; } catch { return false; }
};
const readList = (k: string): string[] => { try { const v = JSON.parse(localStorage.getItem(k) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; } };
const writeList = (k: string, v: string[]) => { try { localStorage.setItem(k, JSON.stringify(v.slice(-100))); } catch { /* storage full */ } };

let started = false;
export function startBackground(): void {
    if (started) return;
    started = true;

    // ── push (installed Android app + a real server + a signed-in user) ──
    const runPush = (ask: boolean) => registerForPush({ plugin: pushPlugin(), ask, getIdToken, post: jsonPost, showLocal: (title, body) => { void sendNotification(title, body); } });
    let pushUid: string | null = null;
    authState.subscribe((s) => {
        const uid = s.user?.uid ?? null;
        if (uid === pushUid) return;
        pushUid = uid; sentFp = null;
        if (uid && isNativeApp() && hasRemoteServer()) void runPush(false);
        scheduleWatch();
    });
    window.addEventListener('sri:push-enable', () => { if (authState.get().user && isNativeApp() && hasRemoteServer()) void runPush(true); });

    // ── tell the server which journal trades are open, so it can notify when the app is closed ──
    let sentFp: string | null = null; let watchTimer: ReturnType<typeof setTimeout> | undefined;
    function scheduleWatch() {
        clearTimeout(watchTimer);
        if (!authState.get().user || !isNativeApp() || !hasRemoteServer()) return;
        const payload = buildWatchPayload(journal.get(), Date.now()); const fp = watchFingerprint(payload);
        if (fp === sentFp) return;
        watchTimer = setTimeout(async () => { const token = await getIdToken(); if (token && await jsonPost('/api/push/watch', token, { signals: payload })) sentFp = fp; }, 2500);
    }
    journal.subscribe(scheduleWatch);

    // ── high-impact news alerts ──
    const ANNOUNCED = 'sri_announced_events';
    const checkNews = async () => {
        if ((await refreshNotificationState()) !== 'granted') return;
        const pf = getPrefs(); if (!pf.alerts.news) return;
        try {
            const r = await fetchCalendar(null, { impact: 'High' });
            if (isNativeApp()) { // the phone fires these itself, even with the app closed
                for (const e of r.events) if (e.impact === 'High') await scheduleNotification(`news|${e.timeMs}|${e.currency}|${e.title}`, e.timeMs - pf.newsLead * 60_000, `⚠️ High-impact news in ${pf.newsLead} min`, `${e.currency} · ${e.title}. Spreads widen around releases.`);
                return;
            }
            const seen = new Set(readList(ANNOUNCED));
            const due = dueEvents(r.events, Date.now(), seen, pf.newsLead);
            for (const d of due) { await sendNotification(`⚠️ High-impact news in ${d.minutes} min`, `${d.currency} · ${d.title}. Spreads widen around releases.`, `news-${d.id}`); seen.add(d.id); }
            if (due.length) writeList(ANNOUNCED, [...seen]);
        } catch { /* offline: try again next minute */ }
    };
    void checkNews(); setInterval(checkNews, 60_000);

    // ── a new headline for the asset on the chart ──
    const HEADLINES = 'sri_headline_seen';
    const checkHeadlines = async () => {
        if (!getPrefs().alerts.headline || (await refreshNotificationState()) !== 'granted') return;
        try {
            const a = asset.get();
            const r = await fetchNews(a, { limit: 5, maxAgeHours: 3 });
            const seen = readList(HEADLINES), first = localStorage.getItem(HEADLINES) == null;
            const fresh = r.items.filter((i) => !seen.includes(i.id));
            if (!first && fresh[0]) await sendNotification(`📰 ${a}: new headline`, fresh[0].title.slice(0, 140), `headline-${fresh[0].id}`);
            try { localStorage.setItem(HEADLINES, JSON.stringify([...seen, ...fresh.map((i) => i.id)].slice(-80))); } catch { /* storage full */ }
        } catch { /* offline or no news: try later */ }
    };
    void checkHeadlines(); setInterval(checkHeadlines, 5 * 60_000);
}
