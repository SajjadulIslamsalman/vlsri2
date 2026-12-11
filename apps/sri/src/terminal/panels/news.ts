// News & Calendar: the economic calendar (impact, forecast/previous, what usually moves) and the
// headline feed. Same data and rules as the original SRI News Center, rebuilt as a Vela side panel.
import type { SidePanelHandle, SidePanelHeader } from '@luxalgo/vela/plugin';
import type { WidgetContext } from '@luxalgo/vela/widget';
import { dedupeHeadlines } from '../../ai/local/sentiment.ts';
import { ASSET_CURRENCIES, type CalendarEvent, type CalendarImpact, type CalendarResponse } from '../../server/calendar.ts';
import type { NewsItem } from '../../server/news.ts';
import { ApiError, fetchCalendar, fetchNews, fetchOhlc } from '../../services/api.ts';
import { countdown, toRows } from '../../services/calendarLogic.ts';
import { macroRisk, spikeStats, type SpikeStats } from '../../services/macroRisk.ts';
import { buildReportView, formatAge } from '../../services/technicalReport.ts';
import {
    DEFAULT_FILTERS, IMPACT_ORDER, PERIODS, applyFilters, availableCurrencies, groupByDay, impactCounts, nextEvent, relativeTime, type NewsFilters, type PeriodKey,
} from '../../services/newsCenter.ts';
import { classifyHeadline, eventHint, type EventCategory } from '../../services/newsImpact.ts';
import { loadSavedCalendar, loadSavedHeadlines, saveCalendar, saveHeadlines, whyOf } from '../../services/newsSaved.ts';
import type { AssetSymbol } from '../../types.ts';
import { meter, ring } from '../charts.ts';
import { ago, clear, el, fmt } from '../dom.ts';
import { L, lang } from '../lang.ts';
import { ASSETS, asset } from '../state/market.ts';
import { badge, chip, demoNote, empty, hero, panelRoot, seg, skeletons } from '../ui.ts';

const BASKET: AssetSymbol[] = ['XAUUSD', 'EURUSD', 'USDJPY', 'BTCUSD'];
const IMPACT_LABEL: Record<CalendarImpact, [string, string]> = { High: ['High', 'হাই'], Medium: ['Medium', 'মিডিয়াম'], Low: ['Low', 'লো'], Holiday: ['Holiday', 'ছুটি'] };
const IMPACT_LIT: Record<CalendarImpact, number> = { High: 3, Medium: 2, Low: 1, Holiday: 0 };
const PERIOD_LABEL: Record<PeriodKey, [string, string]> = {
    TODAY: ['Today', 'আজ'], TOMORROW: ['Tomorrow', 'আগামীকাল'], WEEK: ['This week', 'এই সপ্তাহ'], NEXT_WEEK: ['Next week', 'পরের সপ্তাহ'], ALL: ['All', 'সব'],
};
const CATEGORY: Record<EventCategory, [string, string]> = {
    RATE: ['Interest rates', 'সুদের হার'], INFLATION: ['Inflation', 'মূল্যস্ফীতি'], JOBS: ['Jobs', 'কর্মসংস্থান'], GROWTH: ['Growth', 'প্রবৃদ্ধি'],
    TRADE: ['Trade', 'বাণিজ্য'], SPEECH: ['Speech', 'বক্তব্য'], HOLIDAY: ['Holiday', 'ছুটি'], OTHER: ['Other', 'অন্যান্য'],
};
const pick = (p: [string, string]) => (lang.get() === 'bn' ? p[1] : p[0]);

function impactBars(i: CalendarImpact): HTMLElement {
    if (i === 'Holiday') return el('span', { class: 'sri-badge', text: pick(IMPACT_LABEL.Holiday) });
    return el('span', { class: `sri-impact ${i}`, title: pick(IMPACT_LABEL[i]) }, [1, 2, 3].map((n) => el('i', { class: n <= IMPACT_LIT[i] ? 'on' : '', style: `height:${4 + n * 3}px` })));
}

function reactions(list: Array<{ asset: AssetSymbol; move: 'UP' | 'DOWN' }>, mine: AssetSymbol): HTMLElement {
    return el('span', { class: 'sri-row sri-wrap' }, list.map((r) => el('span', { class: `sri-badge ${r.move === 'UP' ? 'up' : 'down'}`, style: r.asset === mine ? 'outline:1px solid var(--sri-brand);outline-offset:1px' : '' }, `${r.asset} ${r.move === 'UP' ? '▲' : '▼'}`)));
}

export function mountNews(ctx: WidgetContext, body: HTMLElement, _header: SidePanelHeader): SidePanelHandle {
    const root = panelRoot(body);
    let tab: 'CAL' | 'NEWS' | 'MACRO' = 'CAL';
    let cal: CalendarResponse | null = null; let calErr: string | null = null; let calSavedAt: number | null = null; let calWhy: string | null = null; let calLoading = false;
    let filters: NewsFilters = { ...DEFAULT_FILTERS, impacts: ['High', 'Medium', 'Low'] };
    let openKey: string | null = null;
    let nowMs = Date.now();
    let hAsset: AssetSymbol | 'ALL' = 'ALL';
    let items: NewsItem[] | null = null; let newsErr: string | null = null; let newsSavedAt: number | null = null; let newsWhy: string | null = null; let newsLoading = false; let newsLoaded = false;
    let hImpacts: Array<'High' | 'Medium' | 'Low'> = ['High', 'Medium', 'Low'];
    let ctl = new AbortController();
    // Macro forecaster (per asset): rule-based spike-risk score from the real calendar + real candle volatility
    let mAsset: AssetSymbol = asset.get(), mCal: CalendarResponse | null = null, mErr: string | null = null, mStats: SpikeStats | null = null, mBias: string | null = null;
    let mSavedAt: number | null = null, mLoading = false, mOpen: string | null = null;

    async function loadCal() {
        calLoading = true; render();
        try {
            const r = await fetchCalendar(null, { impact: 'Holiday', weeks: 2, signal: ctl.signal });
            cal = r; calErr = null; calWhy = null; calSavedAt = null; saveCalendar(r);
        } catch (e) {
            if (e instanceof Error && e.name === 'AbortError') return;
            const msg = e instanceof ApiError ? e.message : 'Could not load the calendar.';
            const saved = loadSavedCalendar();
            if (saved) { cal = { ...saved.data, stale: true }; calSavedAt = saved.at; calWhy = whyOf(msg); calErr = null; } else calErr = msg;
        } finally { calLoading = false; render(); }
    }

    async function loadNews() {
        newsLoading = true; newsLoaded = true; render();
        try {
            const assets = hAsset === 'ALL' ? BASKET : [hAsset];
            const results = await Promise.allSettled(assets.map((a) => fetchNews(a, { limit: 25, maxAgeHours: 48, signal: ctl.signal })));
            const ok = results.flatMap((r) => (r.status === 'fulfilled' ? r.value.items : []));
            if (ok.length === 0 && results.every((r) => r.status === 'rejected')) {
                const first = results[0] as PromiseRejectedResult;
                if (first.reason instanceof Error && first.reason.name === 'AbortError') return;
                throw first.reason;
            }
            items = dedupeHeadlines(ok.map((i) => ({ ...i, time: i.publishedAt }))) as unknown as NewsItem[];
            newsErr = null; newsWhy = null; newsSavedAt = null; saveHeadlines(String(hAsset), items);
        } catch (e) {
            const msg = e instanceof ApiError ? e.message : 'Could not load headlines.';
            const saved = loadSavedHeadlines(String(hAsset));
            if (saved) { items = saved.data; newsSavedAt = saved.at; newsWhy = whyOf(msg); newsErr = null; } else newsErr = msg;
        } finally { newsLoading = false; render(); }
    }

    const set = (p: Partial<NewsFilters>) => { filters = { ...filters, ...p }; render(); };
    const toggleIn = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

    function eventRow(e: CalendarEvent): HTMLElement {
        const mine = asset.get();
        const hint = eventHint(e);
        const key = `${e.timeMs}|${e.title}|${e.currency}`;
        const open = openKey === key;
        const past = e.timeMs < nowMs;
        const time = new Date(e.timeMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
        const head = el('button', { type: 'button', 'aria-expanded': String(open), on: { click: () => { openKey = open ? null : key; render(); } } },
            el('div', { class: 't' }, el('b', { text: time }), el('span', { class: 'sri-tiny sri-faint', text: relativeTime(e.timeMs, nowMs) })),
            el('div', { class: 'sri-grow sri-col', style: 'gap:5px' },
                el('div', { class: 'sri-row' }, el('span', { class: 'sri-ccy', text: e.currency }), impactBars(e.impact), el('span', { class: 'sri-bright sri-trunc', style: 'font-weight:600', text: e.title })),
                el('div', { class: 'sri-row sri-wrap sri-tiny sri-muted', style: 'gap:4px 12px' },
                    el('span', { class: 'sri-badge', text: pick(CATEGORY[hint.category]) }),
                    e.impact !== 'Holiday' ? [el('span', {}, `${L('Forecast', 'পূর্বাভাস')}: `, el('b', { class: 'sri-bright', text: e.forecast || '-' })), el('span', {}, `${L('Previous', 'আগের')}: `, el('b', { class: 'sri-bright', text: e.previous || '-' }))] : null)));
        const card = el('div', { class: `sri-ev${past ? ' past' : ''}${hint.assets.includes(mine) ? ' mine' : ''}` }, head);
        if (open) {
            const more = el('div', { class: 'more sri-small' });
            if (hint.kind === 'HOLIDAY') more.append(el('p', { class: 'sri-muted', text: L('A bank holiday: no data is released, but liquidity is thin and spreads can widen in this currency’s markets.', 'ব্যাংক ছুটি: কোনো ডেটা আসে না, তবে এই মুদ্রার বাজারে তারল্য কম থাকে ও স্প্রেড বাড়তে পারে।') }));
            else {
                if (hint.also) more.append(el('p', { class: 'sri-muted' }, `${L('Also moves', 'আরও নাড়ায়')}: `, el('b', { class: 'sri-bright', text: hint.also })));
                if (hint.ifHigher.length) more.append(el('div', { class: 'sri-row sri-wrap' }, el('span', { class: 'sri-muted', text: L('If higher than forecast', 'পূর্বাভাসের চেয়ে বেশি হলে') }), reactions(hint.ifHigher, mine)));
                if (hint.ifLower.length) more.append(el('div', { class: 'sri-row sri-wrap' }, el('span', { class: 'sri-muted', text: L('If lower than forecast', 'পূর্বাভাসের চেয়ে কম হলে') }), reactions(hint.ifLower, mine)));
                more.append(el('p', { class: 'sri-faint sri-tiny', text: L('Rule of thumb from how these markets usually react, not a prediction. The free feed has no actual result: compare the released number with the forecast yourself.', 'এটি সাধারণত বাজার কীভাবে সাড়া দেয় তার নিয়ম, ভবিষ্যদ্বাণী নয়। ফ্রি ফিডে আসল ফলাফল নেই: প্রকাশিত সংখ্যা নিজে পূর্বাভাসের সাথে মেলান।') }));
            }
            card.append(more);
        }
        return card;
    }

    function notice(savedAt: number | null, why: string | null): HTMLElement | null {
        if (savedAt == null) return null;
        return el('div', { class: 'sri-card warn sri-small' }, el('b', { text: L('Offline copy', 'অফলাইন কপি') }), el('span', { text: `${L('The live source did not answer. Showing the last real copy from', 'লাইভ সোর্স সাড়া দেয়নি। শেষ আসল কপি দেখাচ্ছি, পাওয়া গেছে')} ${ago(savedAt)} ${L('ago', 'আগে')}${why ? ` (${why})` : ''}.` }));
    }

    function calendarView(): HTMLElement {
        const wrap = el('div', { class: 'sri-col' });
        if (calLoading && !cal) return skeletons(5);
        if (calErr && !cal) return empty(L('Calendar unavailable', 'ক্যালেন্ডার পাওয়া যাচ্ছে না'), calErr, el('button', { class: 'sri-btn', on: { click: () => loadCal() } }, L('Retry', 'আবার চেষ্টা')));
        const all = cal?.events ?? [];
        const tz = -new Date(nowMs).getTimezoneOffset();
        const myCcy = ASSET_CURRENCIES[asset.get()] ?? [];
        const shown = applyFilters(all, filters, { nowMs, tzOffsetMin: tz, myCurrencies: myCcy });
        const days = groupByDay(shown, tz);
        const counts = impactCounts(all);
        const next = nextEvent(all, nowMs, 'High');
        const nb = notice(calSavedAt, calWhy); if (nb) wrap.append(nb);
        if (next) wrap.append(el('div', { class: 'sri-card' },
            el('div', { class: 'sri-row sri-between' }, el('h3', { text: L('Next high-impact', 'পরবর্তী হাই-ইমপ্যাক্ট') }), badge(relativeTime(next.timeMs, nowMs), 'warn')),
            el('div', { class: 'sri-row' }, el('span', { class: 'sri-ccy', text: next.currency }), el('b', { class: 'sri-bright', text: next.title }))));
        wrap.append(el('div', { class: 'sri-chips' }, PERIODS.map((p) => chip(pick(PERIOD_LABEL[p]), filters.period === p, () => set({ period: p })))));
        wrap.append(el('div', { class: 'sri-chips' },
            IMPACT_ORDER.map((i) => chip(`${pick(IMPACT_LABEL[i])} ${counts[i] ?? 0}`, filters.impacts.includes(i), () => set({ impacts: toggleIn(filters.impacts, i) }))),
            chip(L('Mine', 'আমার'), filters.mine, () => set({ mine: !filters.mine }), `${asset.get()}: ${myCcy.join(', ')}`),
            chip(L('Hide past', 'অতীত লুকান'), filters.hidePast, () => set({ hidePast: !filters.hidePast }))));
        const ccys = availableCurrencies(all);
        if (ccys.length) wrap.append(el('div', { class: 'sri-chips' }, ccys.map((c) => chip(c, filters.currencies.includes(c), () => set({ currencies: toggleIn(filters.currencies, c) })))));
        const q = el('input', { class: 'sri-input', type: 'search', placeholder: L('Search events…', 'ইভেন্ট খুঁজুন…'), value: filters.query, on: { input: (e: Event) => { filters = { ...filters, query: (e.target as HTMLInputElement).value }; renderList(); } } });
        wrap.append(q);
        const list = el('div', { class: 'sri-col', 'data-list': '1' });
        wrap.append(list);
        function renderList() {
            const s2 = applyFilters(all, filters, { nowMs, tzOffsetMin: tz, myCurrencies: myCcy });
            const d2 = groupByDay(s2, tz);
            clear(list);
            if (!d2.length) { list.append(empty(L('No events match', 'কোনো ইভেন্ট মেলেনি'), L('Try another period or impact level.', 'অন্য সময়কাল বা ইমপ্যাক্ট চেষ্টা করুন।'))); return; }
            for (const d of d2) {
                list.append(el('div', { class: 'sri-day', text: new Date(d.dayStartMs).toLocaleDateString(lang.get() === 'bn' ? 'bn-BD' : 'en-US', { weekday: 'long', month: 'short', day: 'numeric' }) }));
                for (const e of d.events) list.append(eventRow(e));
            }
        }
        void days; void shown;
        renderList();
        return wrap;
    }

    function headlinesView(): HTMLElement {
        const wrap = el('div', { class: 'sri-col' });
        wrap.append(el('div', { class: 'sri-chips' },
            chip(L('All', 'সব'), hAsset === 'ALL', () => { hAsset = 'ALL'; items = null; loadNews(); }),
            ASSETS.map((a) => chip(a, hAsset === a, () => { hAsset = a; items = null; loadNews(); }))));
        wrap.append(el('div', { class: 'sri-chips' }, (['High', 'Medium', 'Low'] as const).map((i) => chip(pick(IMPACT_LABEL[i]), hImpacts.includes(i), () => { hImpacts = toggleIn(hImpacts, i); render(); }))));
        if (newsLoading && !items) { wrap.append(skeletons(5)); return wrap; }
        if (newsErr && !items) { wrap.append(empty(L('Headlines unavailable', 'শিরোনাম পাওয়া যাচ্ছে না'), newsErr, el('button', { class: 'sri-btn', on: { click: () => loadNews() } }, L('Retry', 'আবার চেষ্টা')))); return wrap; }
        const nb = notice(newsSavedAt, newsWhy); if (nb) wrap.append(nb);
        const rows = (items ?? []).map((n) => ({ n, tag: classifyHeadline(n.title, n.summary) })).filter((r) => hImpacts.includes(r.tag.impact))
            .sort((a, b) => Date.parse(b.n.publishedAt) - Date.parse(a.n.publishedAt));
        if (!rows.length) { wrap.append(empty(L('No headlines', 'কোনো শিরোনাম নেই'), L('Nothing matches these filters right now.', 'এই ফিল্টারে এখন কিছু মেলেনি।'))); return wrap; }
        for (const { n, tag } of rows) {
            const content = [
                el('b', { text: n.title }),
                el('div', { class: 'sri-row sri-wrap sri-tiny sri-muted', style: 'gap:4px 8px' },
                    el('span', { text: n.source }), el('span', { text: `${ago(Date.parse(n.publishedAt), nowMs)} ${L('ago', 'আগে')}` }),
                    badge(pick(IMPACT_LABEL[tag.impact]), tag.impact === 'High' ? 'down' : tag.impact === 'Medium' ? 'warn' : ''),
                    tag.assets.slice(0, 3).map((a) => badge(a))),
            ];
            wrap.append(n.url ? el('a', { class: 'sri-news', href: n.url, target: '_blank', rel: 'noopener noreferrer' }, ...content) : el('div', { class: 'sri-news' }, ...content));
        }
        return wrap;
    }

    async function loadMacro() {
        const a = mAsset; mLoading = true; render();
        const [calR, ohlcR] = await Promise.allSettled([fetchCalendar(a, { signal: ctl.signal }), fetchOhlc(a, '1h', { limit: 300, signal: ctl.signal })]);
        if (a !== mAsset || ctl.signal.aborted) return;
        if (calR.status === 'fulfilled') { mCal = calR.value; mErr = null; mSavedAt = null; saveCalendar(calR.value, Date.now(), a); }
        else {
            const msg = calR.reason instanceof ApiError ? calR.reason.message : 'Could not load the calendar.';
            const saved = loadSavedCalendar(a);
            if (saved) { mCal = { ...saved.data, stale: true }; mSavedAt = saved.at; mErr = null; } else { mCal = null; mErr = msg; }
        }
        if (ohlcR.status === 'fulfilled') {
            mStats = spikeStats(ohlcR.value.candles);
            try { const v = buildReportView(ohlcR.value, Math.floor(Date.now() / 1000)); mBias = v.report.status === 'OK' ? v.report.bias : null; } catch { mBias = null; }
        } else { mStats = null; mBias = null; }
        mLoading = false; render();
    }

    function macroView(): HTMLElement {
        const wrap = el('div', { class: 'sri-col' });
        wrap.append(el('div', { class: 'sri-chips' }, ASSETS.map((a) => chip(a, a === mAsset, () => { asset.set(a); }))));
        if (mLoading && !mCal) { wrap.append(skeletons(4)); return wrap; }
        if (mErr && !mCal) { wrap.append(empty(L('Macro data unavailable', 'ম্যাক্রো ডেটা পাওয়া যাচ্ছে না'), mErr, el('button', { class: 'sri-btn', on: { click: () => void loadMacro() } }, L('Retry', 'আবার চেষ্টা')))); return wrap; }
        if (!mCal) return wrap;
        const rows = toRows(mCal.events, nowMs), risk = macroRisk(mCal.events, mStats, mBias, nowMs);
        const tone = risk.score >= 70 ? 'down' : risk.score >= 40 ? 'warn' : 'up';
        const color = risk.score >= 70 ? 'var(--vela-down,#f23645)' : risk.score >= 40 ? '#f5a524' : 'var(--vela-up,#089981)';
        const mins = risk.nextEventMin;
        if (mCal.stale) wrap.append(el('div', { class: 'sri-card warn sri-small' }, el('b', { text: L('Offline copy', 'অফলাইন কপি') }), el('span', { text: `${L('The calendar feed did not answer. Showing the last real copy', 'ক্যালেন্ডার ফিড সাড়া দেয়নি। শেষ আসল কপি দেখাচ্ছি')}${mSavedAt != null ? `, ${L('saved', 'সেভ হয়েছে')} ${formatAge(Math.max(0, Math.round((nowMs - mSavedAt) / 1000)))} ${L('ago', 'আগে')}` : ''}.` })));
        wrap.append(
            el('div', { class: `sri-card ${tone === 'down' ? 'bad' : tone === 'warn' ? 'warn' : 'good'}` },
                el('div', { class: 'sri-row sri-between' }, el('h3', { text: L('Spike risk', 'স্পাইক ঝুঁকি') }), mBias ? badge(mBias === 'BULLISH' ? L('BULLISH', 'বুলিশ') : mBias === 'BEARISH' ? L('BEARISH', 'বেয়ারিশ') : L('NEUTRAL', 'নিউট্রাল'), mBias === 'BULLISH' ? 'up' : mBias === 'BEARISH' ? 'down' : '') : null),
                el('div', { class: 'sri-row', style: 'gap:14px' }, ring(risk.score, color, String(risk.score), '/ 100', 104),
                    el('div', { class: 'sri-col sri-grow', style: 'gap:5px' },
                        el('b', { class: 'sri-bright', text: mAsset }),
                        el('span', { class: 'sri-small sri-muted', text: L(`= event proximity ${risk.eventPoints} + volatility ${risk.volPoints} (ATR percentile ÷ 2). A risk score, not a probability.`, `= ইভেন্টের নৈকট্য ${risk.eventPoints} + ভোলাটিলিটি ${risk.volPoints} (ATR পার্সেন্টাইল ÷ ২)। এটা ঝুঁকির স্কোর, সম্ভাবনা নয়।`) }))),
                el('p', { class: 'sri-small' }, el('b', { class: 'sri-warn', text: `${L('OUTLOOK', 'আউটলুক')}: ` }), risk.note)),
            el('div', { class: 'sri-grid2' },
                el('div', { class: 'sri-stat' }, el('small', { text: L('Next high-impact', 'পরবর্তী হাই-ইমপ্যাক্ট') }), el('b', { style: 'font-size:13px', text: risk.nextEvent ? `${risk.nextEvent.currency} ${risk.nextEvent.title}` : L('None this week', 'এই সপ্তাহে নেই') })),
                el('div', { class: 'sri-stat' }, el('small', { text: L('Time to event', 'ইভেন্টের বাকি সময়') }), el('b', { class: 'sri-down', text: mins == null ? '-' : mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m` })),
                el('div', { class: 'sri-stat' }, el('small', { text: L('ATR rank (1H)', 'ATR র‍্যাংক (১ঘ)') }), el('b', { text: mStats ? `${mStats.atrPercentile}${L('th percentile', ' পার্সেন্টাইল')}` : '-' })),
                el('div', { class: 'sri-stat' }, el('small', { text: L('Spike frequency', 'স্পাইক ফ্রিকোয়েন্সি') }), el('b', { class: 'sri-warn', text: mStats ? `${mStats.spikeFrequencyPct}%` : '-' }))),
            el('div', { class: 'sri-card' }, meter(L('Historic spike frequency', 'ঐতিহাসিক স্পাইক ফ্রিকোয়েন্সি'), mStats ? Math.min(100, mStats.spikeFrequencyPct * 2) : 0, 'warn', mStats ? `${fmt(mStats.spikeFrequencyPct, 1)}%` : '-'),
                el('p', { class: 'sri-tiny sri-faint', text: mStats ? L(`Counted over the last ${mStats.sample} real 1h candles (range > 1.5× recent average).`, `শেষ ${mStats.sample}টা আসল ১ঘ ক্যান্ডেলে গোনা (রেঞ্জ > সাম্প্রতিক গড়ের ১.৫×)।`) : L('Not enough candles loaded.', 'যথেষ্ট ক্যান্ডেল লোড হয়নি।') })));
        const list = el('div', { class: 'sri-col' });
        list.append(el('div', { class: 'sri-row sri-between' }, el('h3', { text: L('Upcoming red-folder events', 'আসন্ন রেড-ফোল্ডার ইভেন্ট') }), badge(L('REAL CALENDAR', 'আসল ক্যালেন্ডার'))));
        if (!rows.length) list.append(el('p', { class: 'sri-small sri-muted', text: L(`No high-impact events this week for ${mAsset}.`, `এই সপ্তাহে ${mAsset}-এর কোনো হাই-ইমপ্যাক্ট ইভেন্ট নেই।`) }));
        rows.forEach((r, idx) => {
            const key = `${r.currency}${r.title}${r.timeMs}`, open = mOpen === key;
            const head = el('button', { type: 'button', 'aria-expanded': String(open), on: { click: () => { mOpen = open ? null : key; render(); } } },
                el('div', { class: 'sri-grow sri-col', style: 'gap:6px' },
                    el('div', { class: 'sri-row sri-between' }, el('div', { class: 'sri-row' }, badge(`${L('EVENT', 'ইভেন্ট')} ${idx + 1}`, 'down'), el('b', { class: 'sri-bright', text: `${r.currency} · ${r.title}` })), el('span', { class: 'sri-tiny sri-muted', text: r.impact })),
                    el('div', { class: 'sri-row sri-between sri-small sri-muted' }, el('span', {}, `${L('Forecast', 'পূর্বাভাস')}: `, el('b', { class: 'sri-bright', text: r.forecast || '-' })), el('span', {}, `${L('Prior', 'আগের')}: `, el('b', { class: 'sri-bright', text: r.previous || '-' }))),
                    el('div', { class: 'sri-row sri-between sri-small' }, el('span', { class: 'sri-faint', text: L('LIVE COUNTDOWN', 'লাইভ কাউন্টডাউন') }), el('b', { 'data-cd': String(r.timeMs), class: r.state === 'released' ? 'sri-faint' : 'sri-warn', text: r.state === 'released' ? L('RELEASED', 'প্রকাশিত') : countdown(r.inSec) }))));
            const card = el('div', { class: `sri-ev${r.state === 'soon' || open ? ' mine' : ''}${r.state === 'released' ? ' past' : ''}` }, head);
            if (open) card.append(el('div', { class: 'more sri-small', style: 'padding-left:10px' }, el('p', { class: 'sri-muted', text: `${L('Scheduled', 'নির্ধারিত')} ${r.time.replace('T', ' ').slice(0, 16)} UTC.` }), el('p', { class: 'sri-down', text: `⚠️ ${L('Delay entering fresh positions 15 minutes before the release; use limit orders only.', 'রিলিজের ১৫ মিনিট আগে নতুন পজিশন নেওয়া পিছিয়ে দিন; শুধু লিমিট অর্ডার ব্যবহার করুন।')}` })));
            list.append(card);
        });
        list.append(el('p', { class: 'sri-tiny sri-faint', text: `${L('Source', 'সোর্স')}: ${mCal.source}` }));
        wrap.append(list, el('div', { class: 'sri-card warn' }, el('b', { class: 'sri-warn', text: L('MACRO TRADING RULES', 'ম্যাক্রো ট্রেডিং রুল') }), el('p', { class: 'sri-small', text: L('Trade news spikes with limit pending orders only. Market orders during a rapid news wick increase slippage.', 'নিউজ স্পাইকে শুধু লিমিট পেন্ডিং অর্ডারে ট্রেড করুন। দ্রুত নিউজ-উইকের সময় মার্কেট অর্ডারে স্লিপেজ বাড়ে।') })));
        return wrap;
    }

    function render() {
        const top = root.scrollTop; const bodyTop = body.scrollTop;
        clear(root);
        const next = cal ? nextEvent(cal.events, nowMs, 'High') : null;
        root.append(hero('sri-news', L('What moves the market', 'কী বাজার নাড়ায়'), `${L('Times in your local time', 'সময় আপনার স্থানীয় সময়ে')} (UTC${-new Date(nowMs).getTimezoneOffset() >= 0 ? '+' : '−'}${Math.abs(-new Date(nowMs).getTimezoneOffset() / 60)})`, demoNote(),
            el('button', { class: 'sri-btn sm ghost', title: L('Refresh', 'রিফ্রেশ'), on: { click: () => (tab === 'CAL' ? loadCal() : tab === 'NEWS' ? loadNews() : loadMacro()) } }, '↻')));
        root.append(seg<'CAL' | 'NEWS' | 'MACRO'>([['CAL', L('Calendar', 'ক্যালেন্ডার')], ['NEWS', L('Headlines', 'শিরোনাম')], ['MACRO', L('Macro', 'ম্যাক্রো')]], tab, (v) => { tab = v; if (v === 'NEWS' && !newsLoaded) loadNews(); else if (v === 'MACRO' && !mCal) void loadMacro(); else render(); }));
        root.append(tab === 'CAL' ? calendarView() : tab === 'NEWS' ? headlinesView() : macroView());
        root.scrollTop = top; body.scrollTop = bodyTop;
    }

    const cdTimer = setInterval(() => { if (tab !== 'MACRO') return; nowMs = Date.now(); root.querySelectorAll<HTMLElement>('[data-cd]').forEach((n) => { const inSec = Math.round((Number(n.dataset.cd) - nowMs) / 1000); n.textContent = inSec <= 0 ? L('RELEASED', 'প্রকাশিত') : countdown(inSec); }); }, 1000);
    const timers = [cdTimer, setInterval(() => { if (!ctl.signal.aborted) loadCal(); }, 5 * 60_000), setInterval(() => { nowMs = Date.now(); render(); }, 60_000)];
    const offs = [lang.subscribe(render), asset.subscribe((a) => { if (a !== mAsset) { mAsset = a; mCal = null; mStats = null; mBias = null; if (tab === 'MACRO') void loadMacro(); } render(); })];
    render(); loadCal();
    return {
        onOpen: () => { nowMs = Date.now(); render(); },
        destroy: () => { ctl.abort(); timers.forEach(clearInterval); offs.forEach((f) => f()); root.remove(); },
    };
}
