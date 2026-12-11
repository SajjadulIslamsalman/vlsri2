// Market Sentiment: what the market is doing (bias and strength from closed candles) next to the
// measured crowd feeds (fear, retail positioning, smart money, volume) and the high-impact events
// ahead. Real data only: when a feed is unreachable its card says so, nothing is estimated.
import type { SidePanelHandle, SidePanelHeader } from '@luxalgo/vela/plugin';
import type { WidgetContext } from '@luxalgo/vela/widget';
import type { SentimentFeeds } from '../../server/sentimentFeeds.ts';
import { SENTIMENT_APPROX_MB } from '../../ai/local/sentimentClient.ts';
import { aggregate, dedupeHeadlines, toneOf, type Aggregate, type Scored, type Tone } from '../../ai/local/sentiment.ts';
import { ApiError, fetchCalendar, fetchNews, fetchOhlc, fetchSentimentFeeds } from '../../services/api.ts';
import { buildRealSentiment, type RealGauges } from '../../services/sentimentReal.ts';
import type { AssetSymbol, MarketSentimentData, TimeframeLabel } from '../../types.ts';
import { meter } from '../charts.ts';
import { clear, el, fmt } from '../dom.ts';
import { L, lang } from '../lang.ts';
import { asset } from '../state/market.ts';
import { getToneClient, giveToneConsent, toneConsent } from '../state/tone.ts';
import { assetChips, badge, chip, demoNote, empty, hero, panelRoot, skeletons } from '../ui.ts';

const TFS: Array<[TimeframeLabel, string]> = [['15m', '15m'], ['1h', '1H'], ['4h', '4H'], ['Daily', '1D']];
const clock = (s: number) => { const x = Math.max(0, Math.round(s)); const h = Math.floor(x / 3600), m = Math.floor((x % 3600) / 60); return h ? `${h}h ${m}m` : `${m}m ${x % 60}s`; };

export function mountSentiment(_ctx: WidgetContext, body: HTMLElement, _header: SidePanelHeader): SidePanelHandle {
    const root = panelRoot(body);
    let sym: AssetSymbol = asset.get(), tf: TimeframeLabel = '1h';
    let data: MarketSentimentData | null = null, gauges: RealGauges | null = null, feeds: SentimentFeeds | null = null;
    let loading = false, err: string | null = null, loadedAt = 0;
    let ctl = new AbortController();
    let loadedSym: AssetSymbol | null = null;
    // headline tone (on-device model)
    let tone: { phase: 'idle' | 'loading' | 'working' | 'done' | 'error'; pct: number | null; agg: Aggregate | null; rows: Array<{ title: string; source: string; tone: Tone }>; err: string | null; sym: AssetSymbol | null } = { phase: 'idle', pct: null, agg: null, rows: [], err: null, sym: null };
    async function runTone() {
        const c = getToneClient(); const target = sym;
        tone = { phase: 'loading', pct: null, agg: null, rows: [], err: null, sym: target }; render();
        const off = c.subscribe((st) => { if (tone.phase === 'loading') { tone = { ...tone, pct: st.progress != null ? Math.round(st.progress * 100) : null }; render(); } });
        try {
            await c.load();
            tone = { ...tone, phase: 'working' }; render();
            const r = await fetchNews(target, { limit: 25, maxAgeHours: 48 });
            const items = dedupeHeadlines(r.items.map((i) => ({ ...i, title: i.title, publishedAt: i.publishedAt }))).slice(0, 25);
            const probs = await c.classify(items.map((i) => i.title));
            const scored: Scored[] = []; const rows: typeof tone.rows = [];
            items.forEach((it, i) => { const p = probs[i]; if (p) { scored.push({ publishedAt: it.publishedAt, probs: p }); rows.push({ title: it.title, source: it.source, tone: toneOf(p) }); } });
            tone = { phase: 'done', pct: null, agg: aggregate(scored, Date.now()), rows: rows.slice(0, 6), err: null, sym: target };
        } catch (e) { tone = { phase: 'error', pct: null, agg: null, rows: [], err: (e as Error)?.message || L('The on-device model could not run.', 'ডিভাইসের মডেল চালানো যায়নি।'), sym: target }; }
        finally { off(); render(); }
    }
    function toneCard(): HTMLElement {
        const card = el('div', { class: 'sri-card' }, el('div', { class: 'sri-row sri-between' }, el('h3', { text: L('Headline tone (on this device)', 'হেডলাইনের সুর (এই ডিভাইসে)') }), badge(L('private', 'প্রাইভেট'), 'brand')));
        if (tone.phase === 'idle' || tone.sym !== sym) {
            card.append(el('p', { class: 'sri-small sri-muted', text: L(`Reads the latest ${sym} headlines with a small AI model that runs on this device. ${toneConsent() ? '' : `It downloads about ${SENTIMENT_APPROX_MB} MB once. Nothing you read is sent anywhere.`}`, `${sym}-এর সর্বশেষ হেডলাইন একটা ছোট AI মডেল দিয়ে এই ডিভাইসেই পড়ে। ${toneConsent() ? '' : `একবার প্রায় ${SENTIMENT_APPROX_MB} MB নামাবে। আপনার পড়া কিছুই কোথাও যায় না।`}`) }),
                el('button', { class: 'sri-btn', on: { click: () => { giveToneConsent(); void runTone(); } } }, toneConsent() ? L('Analyze headlines', 'হেডলাইন বিশ্লেষণ') : L('Download model and analyze', 'মডেল নামিয়ে বিশ্লেষণ')));
        } else if (tone.phase === 'loading' || tone.phase === 'working') {
            card.append(meter(tone.phase === 'loading' ? L('Preparing the model…', 'মডেল তৈরি হচ্ছে…') : L('Reading headlines…', 'হেডলাইন পড়া হচ্ছে…'), tone.phase === 'loading' ? (tone.pct ?? 8) : 90, '', tone.pct != null && tone.phase === 'loading' ? `${tone.pct}%` : '…'));
        } else if (tone.phase === 'error') {
            card.append(el('p', { class: 'sri-small sri-down', role: 'alert', text: tone.err ?? '' }), el('button', { class: 'sri-btn', on: { click: () => void runTone() } }, L('Try again', 'আবার চেষ্টা')));
        } else if (tone.agg) {
            const g = tone.agg, pos = g.label === 'POSITIVE', neg = g.label === 'NEGATIVE';
            card.append(el('div', { class: 'sri-row sri-between' }, el('b', { class: pos ? 'sri-up' : neg ? 'sri-down' : 'sri-bright', style: 'font-size:18px', text: g.label === 'INSUFFICIENT' ? L('NOT ENOUGH HEADLINES', 'যথেষ্ট হেডলাইন নেই') : g.label === 'MIXED' ? L('MIXED', 'মিশ্র') : pos ? L('POSITIVE', 'ইতিবাচক') : L('NEGATIVE', 'নেতিবাচক') }), g.score != null ? badge(`${g.score > 0 ? '+' : ''}${fmt(g.score, 2)}`, pos ? 'up' : neg ? 'down' : '') : null),
                el('div', { class: 'sri-row sri-wrap' }, badge(`${g.counts.POSITIVE} ${L('positive', 'ইতিবাচক')}`, 'up'), badge(`${g.counts.NEUTRAL} ${L('neutral', 'নিরপেক্ষ')}`), badge(`${g.counts.NEGATIVE} ${L('negative', 'নেতিবাচক')}`, 'down')),
                el('p', { class: 'sri-tiny sri-faint', text: g.note }),
                ...tone.rows.map((r) => el('div', { class: 'sri-row sri-between sri-small' }, el('span', { class: 'sri-trunc sri-bright', text: r.title }), badge(r.tone === 'POSITIVE' ? '▲' : r.tone === 'NEGATIVE' ? '▼' : '•', r.tone === 'POSITIVE' ? 'up' : r.tone === 'NEGATIVE' ? 'down' : ''))),
                el('button', { class: 'sri-btn sm', on: { click: () => void runTone() } }, `↻ ${L('Re-run', 'আবার চালান')}`));
        }
        return card;
    }

    async function load() {
        ctl.abort(); ctl = new AbortController();
        const mine = ctl.signal;
        const first = data == null || loadedSym !== sym;
        if (first) { data = null; gauges = null; feeds = null; loading = true; render(); }
        err = null;
        try {
            fetchSentimentFeeds(sym, tf).then((f) => { if (!mine.aborted && f.asset === sym) { feeds = f; render(); } }).catch(() => { if (!mine.aborted) { feeds = null; render(); } });
            const [ohlc, cal] = await Promise.all([fetchOhlc(sym, tf, { limit: 300, signal: mine }), fetchCalendar(sym, { impact: 'High', signal: mine }).catch(() => ({ events: [] as never[] }))]);
            if (mine.aborted) return;
            const built = buildRealSentiment(ohlc, cal.events, Date.now());
            if (built) { data = built.data; gauges = built.gauges; loadedAt = Date.now(); loadedSym = sym; }
            else { data = null; gauges = null; err = L('Not enough closed candles to read the market yet.', 'বাজার পড়ার মতো যথেষ্ট ক্লোজড ক্যান্ডেল এখনো নেই।'); }
        } catch (e) {
            if (e instanceof Error && e.name === 'AbortError') return;
            data = null; gauges = null; err = e instanceof ApiError ? e.message : L('Could not load market data.', 'মার্কেট ডেটা আনা যায়নি।');
        } finally { if (!mine.aborted) { loading = false; render(); } }
    }

    const feedCard = (title: string, f: { data: unknown; error: string | null } | undefined, show: (d: any) => HTMLElement[]) =>
        el('div', { class: 'sri-card' }, el('h3', { text: title }),
            !f ? el('div', { class: 'sri-skel', style: 'height:34px' }) : f.data ? show(f.data) : el('p', { class: 'sri-small sri-muted', text: `${L('Unavailable', 'পাওয়া যাচ্ছে না')}${f.error ? `: ${f.error}` : ''}` }));
    const src = (s: string, at?: string) => el('span', { class: 'sri-tiny sri-faint', text: `${s}${at ? ` · ${new Date(at).toLocaleDateString()}` : ''}` });

    function render() {
        const top = body.scrollTop;
        clear(root);
        root.append(hero('sri-sentiment', `${sym} · ${tf}`, loadedAt ? `${L('Updated', 'আপডেট')} ${new Date(loadedAt).toLocaleTimeString()}` : L('Reading the market…', 'বাজার পড়া হচ্ছে…'), demoNote(),
            el('button', { class: 'sri-btn sm ghost', title: L('Refresh', 'রিফ্রেশ'), on: { click: () => load() } }, '↻')));
        root.append(assetChips(sym, (a) => { sym = a; load(); }));
        root.append(el('div', { class: 'sri-chips' }, TFS.map(([v, label]) => chip(label, tf === v, () => { tf = v; load(); }))));
        if (loading && !data) { root.append(skeletons(4)); return; }
        if (err && !data) { root.append(empty(L('Sentiment unavailable', 'সেন্টিমেন্ট পাওয়া যাচ্ছে না'), err, el('button', { class: 'sri-btn', on: { click: () => load() } }, L('Retry', 'আবার চেষ্টা')))); return; }
        if (!data || !gauges) return;
        const bull = data.bias === 'BULLISH', bear = data.bias === 'BEARISH';
        const tone = bull ? 'good' : bear ? 'bad' : '';
        root.append(
            el('div', { class: `sri-card ${tone}` },
                el('div', { class: 'sri-row sri-between' }, el('h3', { text: L('Market bias', 'মার্কেট বায়াস') }), badge(`${L('strength', 'শক্তি')} ${fmt(data.biasStrength, 1)}/10`, bull ? 'up' : bear ? 'down' : '')),
                el('div', { class: `${bull ? 'sri-up' : bear ? 'sri-down' : 'sri-muted'}`, style: 'font-size:22px;font-weight:800;letter-spacing:.02em', text: bull ? `▲ ${L('BULLISH', 'বুলিশ')}` : bear ? `▼ ${L('BEARISH', 'বেয়ারিশ')}` : `◆ ${L('NEUTRAL', 'নিউট্রাল')}` }),
                meter('', data.biasStrength * 10, bull ? 'up' : bear ? 'down' : 'warn', ''),
                el('p', { class: 'sri-small sri-muted', text: gauges.structureText }),
                el('p', { class: 'sri-tiny sri-faint', text: L('Read from closed candles by SRI’s rules engine. Not a signal and not advice.', 'ক্লোজড ক্যান্ডেল থেকে SRI-র রুলস ইঞ্জিন পড়েছে। সিগন্যাল বা পরামর্শ নয়।') })),
            el('div', { class: 'sri-card' }, el('h3', { text: L('Pressure gauges', 'চাপের গেজ') }),
                meter(`RSI · ${data.crowdState}`, data.fearAndGreedIndex, data.fearAndGreedIndex >= 70 || data.fearAndGreedIndex <= 30 ? 'warn' : '', String(data.fearAndGreedIndex)),
                meter(L('Panic (distance from RSI 50)', 'প্যানিক (RSI ৫০ থেকে দূরত্ব)'), data.panicRate, data.panicRate > 60 ? 'down' : data.panicRate > 30 ? 'warn' : 'up', `${data.panicRate}%`),
                meter(L('Spike frequency (FOMO)', 'স্পাইক ফ্রিকোয়েন্সি (FOMO)'), data.fomoSpeed, data.fomoSpeed > 25 ? 'warn' : '', `${fmt(data.fomoSpeed, 1)}%`),
                el('div', { class: 'sri-row sri-small' }, el('span', { class: 'sri-muted', text: L('Trend path', 'ট্রেন্ড পথ') }), el('b', { class: gauges.pathAngle > 0 ? 'sri-up' : gauges.pathAngle < 0 ? 'sri-down' : '', text: `${gauges.pathAngle > 0 ? '↗' : gauges.pathAngle < 0 ? '↘' : '→'} ${gauges.pathAngle}°` }),
                    gauges.isAccum ? badge(L('accumulation', 'অ্যাকিউমুলেশন'), 'up') : null, gauges.isDist ? badge(L('distribution', 'ডিস্ট্রিবিউশন'), 'down') : null)));
        root.append(
            feedCard(L('Fear (measured)', 'ভয় (মাপা)'), feeds?.fear, (d) => [meter(`${d.label}`, d.fearPct, d.fearPct > 60 ? 'down' : d.fearPct < 40 ? 'up' : 'warn', `${fmt(d.fearPct, 0)}% ${L('fear', 'ভয়')}`), src(d.source, d.asOf)]),
            feedCard(L('Retail positioning', 'রিটেইল পজিশনিং'), feeds?.retail, (d) => [meter(L('Retail long', 'রিটেইল লং'), d.longPct, d.longPct > 60 ? 'warn' : '', `${fmt(d.longPct, 1)}% ${L('long', 'লং')} / ${fmt(100 - d.longPct, 1)}% ${L('short', 'শর্ট')}`), src(d.source, d.asOf)]),
            feedCard(L('Smart money (COT)', 'স্মার্ট মানি (COT)'), feeds?.smart, (d) => [meter(L('Large traders long', 'বড় ট্রেডার লং'), d.longPct, d.netPct >= 0 ? 'up' : 'down', `${fmt(d.longPct, 1)}% · ${L('net', 'নেট')} ${d.netPct >= 0 ? '+' : ''}${fmt(d.netPct, 1)}%`), d.weekChangePct != null ? el('span', { class: 'sri-small sri-muted', text: `${L('Week change', 'সাপ্তাহিক পরিবর্তন')}: ${d.weekChangePct >= 0 ? '+' : ''}${fmt(d.weekChangePct, 1)}%` }) : null, src(d.source, d.asOf)].filter(Boolean) as HTMLElement[]),
            feedCard(L('Volume', 'ভলিউম'), feeds?.volume, (d) => [meter(L('Last bar volume percentile', 'শেষ বারের ভলিউম পার্সেন্টাইল'), d.percentile, d.percentile > 80 ? 'warn' : '', `P${fmt(d.percentile, 0)} · ${fmt(d.relative, 2)}×`), meter(L('Bought in up-bars', 'আপ-বারে কেনা'), d.buyShare, d.buyShare >= 50 ? 'up' : 'down', `${fmt(d.buyShare, 0)}%`), el('span', { class: 'sri-tiny sri-faint', text: d.note })]));
        root.append(toneCard());
        if (data.redFolderEvents.length) root.append(el('div', { class: 'sri-card' }, el('h3', { text: L('High-impact events ahead', 'সামনের হাই-ইমপ্যাক্ট ইভেন্ট') }),
            ...data.redFolderEvents.map((e) => el('div', { class: 'sri-row sri-between sri-small' }, el('span', { class: 'sri-bright sri-trunc', text: e.title }), badge(clock(e.countdownSeconds - (Date.now() - loadedAt) / 1000), 'warn')))));
        root.scrollTop = 0; body.scrollTop = top;
    }

    const timer = setInterval(() => { if (document.visibilityState !== 'hidden' && Date.now() - loadedAt > 60_000) load(); }, 20_000);
    const offs = [lang.subscribe(render), asset.subscribe((a) => { if (a !== sym) { sym = a; load(); } })];
    render(); load();
    return { onOpen: () => { if (Date.now() - loadedAt > 60_000) load(); }, destroy: () => { ctl.abort(); clearInterval(timer); offs.forEach((f) => f()); root.remove(); } };
}
