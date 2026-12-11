// SRI AI: an assistant that is grounded in the chart you are looking at. The server builds its answer
// from live candles, the calendar and the news for the active asset (TRADING mode), or answers freely
// (GENERAL mode). It can also look at your own discipline and journal when you ask it to.
import type { SidePanelHandle, SidePanelHeader } from '@luxalgo/vela/plugin';
import type { WidgetContext } from '@luxalgo/vela/widget';
import { brandName, buildChatMessages, stripThink, summarizeReport, unsupportedNumbers } from '../../ai/local/prompt.ts';
import { fetchOhlc, fetchWebSearch } from '../../services/api.ts';
import { buildReportView } from '../../services/technicalReport.ts';
import { formatSources, needsSearch, searchQueryFor } from '../../services/searchIntent.ts';
import { parseBlocks } from '../../services/richText.ts';
import { rMultiple, totalR } from '../../services/journalLogic.ts';
import { getPrefs } from '../../services/prefs.ts';
import { dayStatus, round } from '../../services/riskCalc.ts';
import { dayKey, n } from '../../services/rulesStore.ts';
import type { AssetSymbol, TimeframeLabel } from '../../types.ts';
import { ago, clear, el } from '../dom.ts';
import { L, lang } from '../lang.ts';
import { journal } from '../state/journal.ts';
import { asset } from '../state/market.ts';
import { risk } from '../state/risk.ts';
import { llm, llmStatus } from '../state/localAi.ts';
import { ApiError, api, config } from '../state/session.ts';
import { badge, chip, hero, panelRoot, seg } from '../ui.ts';
import { buildVoiceView } from './voiceView.ts';

/** which tab the AI panel shows; the live pill and the voice agent's "show me the voice screen" set it before opening the panel */
export const AI_VIEW = { current: 'CHAT' as 'CHAT' | 'VOICE' };

interface Msg { id: string; role: 'user' | 'assistant'; text: string; at: number; note?: string }
const KEY = 'sri_ai_chat_v2';
const TF_LABEL: Record<string, TimeframeLabel> = { '1': '1m', '5': '5m', '15': '15m', '30': '30m', '60': '1h', '120': '2h', '240': '4h', D: 'Daily', '1D': 'Daily', W: 'Weekly' };

const load = (): Msg[] => { try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v.filter((m) => m && typeof m.text === 'string').slice(-40) : []; } catch { return []; } };
const save = (m: Msg[]) => { try { localStorage.setItem(KEY, JSON.stringify(m.slice(-40))); } catch { /* storage full */ } };
const uid = () => Math.random().toString(36).slice(2, 10);

/** a plain-text snapshot of the trader's own numbers, so "check my discipline" is answered from real data */
function disciplineSummary(): string {
    const st = risk.get(), I = st.inputs, today = dayKey();
    const trades = st.log.day === today ? st.log.usd : [];
    const s = dayStatus({ balance: n(I.balance), dailyLossPct: n(I.dailyLossPct), dailyTargetPct: n(I.dailyTargetPct), maxLossStreak: n(I.maxLossStreak) || 0, maxTrades: n(I.maxTrades) || 0, trades });
    const ticked = st.checks.day === today ? st.checks.ids.length : 0;
    return `My trading discipline today: balance $${I.balance}, risk per trade ${I.riskPct}%, daily loss limit ${I.dailyLossPct}%. Trades today: ${s.count} (${s.wins}W/${s.losses}L), P/L $${round(s.pnl)}, loss streak ${s.streak}, state ${s.state}${s.reasons.length ? ` (${s.reasons.join('; ')})` : ''}. Rules ticked ${ticked}/${st.rules.length}. Mood: ${st.mood.day === today && st.mood.v ? st.mood.v : 'not set'}. Please review this honestly and tell me what to do next. Do not give financial advice.`;
}
function journalSummary(): string {
    const live = journal.get().filter((s) => !s.isArchived), res = live.filter((s) => s.outcome !== 'PENDING'), wins = res.filter((s) => s.outcome === 'WIN');
    const last = live.slice(0, 5).map((s) => `${s.asset} ${s.timeframe} ${s.outcome}${s.outcome !== 'PENDING' ? ` ${round(rMultiple(s), 2)}R` : ''}`).join(', ');
    return `My trade journal: ${live.length} trades, ${res.length} resolved, win rate ${res.length ? Math.round((wins.length / res.length) * 100) : 'n/a'}%, total ${round(totalR(res), 2)}R, ${live.length - res.length} open. Last trades: ${last || 'none'}. What patterns do you see and what should I work on?`;
}

export function mountAi(ctx: WidgetContext, body: HTMLElement, _header: SidePanelHeader): SidePanelHandle {
    const root = panelRoot(body, 'sri-ai');
    let messages = load(), busy = false, mode: 'TRADING' | 'GENERAL' = 'TRADING', thinking: 'DEEP' | 'FAST' = 'FAST';
    let engine: 'CLOUD' | 'LOCAL' = llm.supported() && !config.get().cloudAi ? 'LOCAL' : 'CLOUD';
    let voiceView: { el: HTMLElement; dispose(): void } | null = null;
    let ctl: AbortController | null = null;
    const ta = el('textarea', { class: 'sri-input', rows: 1, placeholder: L('Ask about the market, news, your risk…', 'বাজার, নিউজ, রিস্ক নিয়ে জিজ্ঞেস করুন…'), 'aria-label': 'message' }) as HTMLTextAreaElement;
    const scroll = el('div', { class: 'sri-ai-scroll' });
    const sendBtn = el('button', { class: 'sri-btn primary sri-send', title: L('Send', 'পাঠান'), 'aria-label': 'send' }, '➤');
    const grow = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(120, ta.scrollHeight)}px`; };
    ta.addEventListener('input', grow);
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(ta.value); } });
    sendBtn.addEventListener('click', () => (busy ? stop() : void send(ta.value)));

    const tfLabel = (): TimeframeLabel => TF_LABEL[ctx.timeframe] ?? '1h';
    function bubble(m: Msg): HTMLElement {
        if (m.role === 'user') return el('div', { class: 'sri-msg user', text: m.text });
        const box = el('div', { class: 'sri-msg bot' });
        for (const b of parseBlocks(m.text)) {
            const kids = b.segs.map((s) => (s.c ? el('code', { text: s.t }) : s.b ? el('b', { class: 'sri-bright', text: s.t }) : document.createTextNode(s.t)));
            box.append(b.kind === 'h' ? el('b', { class: 'h' }, ...kids) : b.kind === 'li' ? el('div', { class: 'li' }, el('span', {}, ...kids)) : el('p', {}, ...kids));
        }
        if (m.note) box.append(el('span', { class: 'meta', text: m.note }));
        box.append(el('span', { class: 'meta', text: `SRI AI · ${ago(m.at)} ${L('ago', 'আগে')}` }));
        return box;
    }
    function renderChat() {
        clear(scroll);
        const a = asset.get();
        if (!messages.length) {
            const ask = (t: string) => void send(t);
            scroll.append(el('div', { class: 'sri-empty' }, el('b', { text: L('Ask SRI AI', 'SRI AI-কে জিজ্ঞেস করুন') }), el('span', { text: L(`It reads live candles, the calendar and news for ${a}.`, `এটা ${a}-এর লাইভ ক্যান্ডেল, ক্যালেন্ডার ও নিউজ পড়ে উত্তর দেয়।`) })),
                el('div', { class: 'sri-col' }, ...[
                    [L(`What is ${a} doing right now?`, `${a} এখন কী করছে?`), L(`What is ${a} doing right now on the ${tfLabel()} timeframe? Keep it short.`, `${tfLabel()} টাইমফ্রেমে ${a} এখন কী করছে? সংক্ষেপে বলুন।`)],
                    [L(`What news could move ${a} today?`, `আজ ${a}-কে কোন নিউজ নাড়াতে পারে?`), L(`What scheduled events and headlines could move ${a} today?`, `আজ কোন নির্ধারিত ইভেন্ট ও হেডলাইন ${a}-কে নাড়াতে পারে?`)],
                    [L('Check my discipline today', 'আজকের আমার ডিসিপ্লিন দেখুন'), disciplineSummary()],
                    [L('Review my journal', 'আমার জার্নাল রিভিউ করুন'), journalSummary()],
                ].map(([label, prompt]) => el('button', { class: 'sri-card', style: 'text-align:left;cursor:pointer;color:var(--vela-fg-bright,#f0f3fa);font-weight:600', on: { click: () => ask(prompt) } }, label))));
        }
        for (const m of messages) scroll.append(bubble(m));
        if (busy) scroll.append(el('div', { class: 'sri-msg bot' }, el('span', { class: 'sri-dots' }, el('i'), el('i'), el('i'))));
        scroll.scrollTop = scroll.scrollHeight;
        sendBtn.textContent = busy ? '■' : '➤';
        sendBtn.title = busy ? L('Stop', 'থামান') : L('Send', 'পাঠান');
    }
    function stop() { ctl?.abort(); if (engine === 'LOCAL') llm.interrupt(); }

    async function send(raw: string) {
        const text = raw.trim();
        if (!text || busy) return;
        if (!getPrefs().aiOn) { push({ id: uid(), role: 'assistant', text: L('SRI AI is switched off. Turn it on in My Desk → AI.', 'SRI AI বন্ধ আছে। My Desk → AI থেকে চালু করুন।'), at: Date.now() }); return; }
        ta.value = ''; grow();
        messages = [...messages, { id: uid(), role: 'user', text, at: Date.now() }]; save(messages);
        busy = true; renderChat();
        ctl = new AbortController();
        if (engine === 'LOCAL') { await sendLocal(text); return; }
        try {
            const r = await api<{ success: boolean; reply?: string; isSimulated?: boolean; error?: string }>('/api/chat', {
                body: { messages: messages.slice(-12).map((m) => ({ role: m.role, content: m.text })), chatMode: mode, thinkingMode: thinking, lang: lang.get(), activeContext: { asset: asset.get(), timeframe: tfLabel() } },
                signal: ctl.signal,
            });
            push({ id: uid(), role: 'assistant', text: String(r.reply ?? ''), at: Date.now(), note: r.isSimulated ? L('Not a live answer', 'লাইভ উত্তর নয়') : undefined });
        } catch (e) {
            if (e instanceof Error && e.name === 'AbortError') push({ id: uid(), role: 'assistant', text: L('Stopped.', 'থামানো হয়েছে।'), at: Date.now() });
            else {
                const off = e instanceof ApiError && (e.body as { cloudAiDisabled?: boolean } | undefined)?.cloudAiDisabled;
                push({ id: uid(), role: 'assistant', at: Date.now(), text: off
                    ? L('Cloud AI is turned off on this server. Set `ENABLE_CLOUD_AI=true` and a `GEMINI_API_KEY` on the server to enable SRI AI chat.', 'এই সার্ভারে ক্লাউড AI বন্ধ। SRI AI চ্যাট চালু করতে সার্ভারে `ENABLE_CLOUD_AI=true` ও `GEMINI_API_KEY` দিন।')
                    : e instanceof ApiError ? e.message : L('The AI could not be reached. Check your connection.', 'AI-র কাছে পৌঁছানো যায়নি। ইন্টারনেট দেখুন।') });
            }
        } finally { busy = false; ctl = null; renderChat(); }
    }
    /** on-device answer (installed Android app): the model only sees the numbers SRI's rules engine read from real candles */
    async function sendLocal(text: string) {
        try {
            const st = llmStatus.get();
            if (st.phase !== 'ready') {
                if (st.phase === 'idle' || st.phase === 'error') void llm.load().catch(() => { /* status says why */ });
                push({ id: uid(), role: 'assistant', at: Date.now(), text: st.phase === 'error' ? `${L('The on-device model failed to load', 'ডিভাইসের মডেল চালু হয়নি')}: ${st.error}` : L('The on-device model is getting ready. Ask again in a moment.', 'ডিভাইসের মডেল তৈরি হচ্ছে। একটু পরে আবার জিজ্ঞেস করুন।') });
                return;
            }
            const a = asset.get(), tf = tfLabel();
            let summary: ReturnType<typeof summarizeReport> | undefined;
            try { summary = summarizeReport(a, tf, buildReportView(await fetchOhlc(a, tf, { limit: 300 }), Math.floor(Date.now() / 1000)).report); } catch { /* answer without market numbers */ }
            let sources = '', note = '';
            if (needsSearch(text, mode)) {
                try { const sr = await fetchWebSearch(searchQueryFor(text, mode, a)); sources = formatSources(sr.hits); if (!sources) note = L('Web search returned nothing useful.', 'ওয়েব সার্চে কাজের কিছু পাওয়া যায়নি।'); } catch { note = L('Web search was not reachable.', 'ওয়েব সার্চ পাওয়া যায়নি।'); }
            }
            const id = uid(); messages = [...messages, { id, role: 'assistant', text: '…', at: Date.now() }];
            let raf = 0;
            const out = await llm.ask(buildChatMessages(mode, messages.slice(0, -1).slice(-12).map((m) => ({ role: m.role, content: m.text })), text, { summary, sources, lang: lang.get() }), (t) => {
                messages = messages.map((m) => (m.id === id ? { ...m, text: brandName(stripThink(t)) || '…' } : m));
                if (!raf) raf = requestAnimationFrame(() => { raf = 0; renderChat(); });
            });
            const answer = brandName(stripThink(out.text)).trim() || '(no answer)';
            const bad = summary && !sources ? unsupportedNumbers(answer, summary) : [];
            messages = messages.map((m) => (m.id === id ? { ...m, text: bad.length ? `${answer}\n\n⚠️ ${L('These numbers are not in the engine report, do not trade on them', 'এই সংখ্যাগুলো ইঞ্জিন রিপোর্টে নেই, এগুলোর ওপর ট্রেড করবেন না')}: ${bad.join(', ')}` : answer, note: [note, out.interrupted ? L('Stopped early', 'আগেই থামানো') : ''].filter(Boolean).join(' · ') || undefined } : m));
            save(messages);
        } catch (e) { push({ id: uid(), role: 'assistant', at: Date.now(), text: `${L('On-device AI error', 'ডিভাইস AI ত্রুটি')}: ${(e as Error)?.message ?? e}` }); }
        finally { busy = false; ctl = null; renderChat(); }
    }
    function push(m: Msg) { messages = [...messages, m]; save(messages); busy = false; renderChat(); }

    function render() {
        const a = asset.get();
        voiceView?.dispose(); voiceView = null;
        const tabs = seg<'CHAT' | 'VOICE'>([['CHAT', L('Chat', 'চ্যাট')], ['VOICE', `🎙 ${L('Voice', 'ভয়েস')}`]], AI_VIEW.current, (v) => { AI_VIEW.current = v; render(); });
        const top = el('div', { class: 'sri-ai-top' },
            hero('sri-ai', `${a} · ${tfLabel()}`, `${L('Live candles · calendar · news', 'লাইভ ক্যান্ডেল · ক্যালেন্ডার · নিউজ')}${config.get().cloudAi ? '' : ` · ${L('server AI off', 'সার্ভার AI বন্ধ')}`}`,
                AI_VIEW.current === 'CHAT' ? el('button', { class: 'sri-btn sm ghost', title: L('Clear chat', 'চ্যাট মুছুন'), on: { click: () => { messages = []; save(messages); renderChat(); } } }, '🗑') : null),
            tabs,
            AI_VIEW.current === 'CHAT' && llm.supported() ? seg<'CLOUD' | 'LOCAL'>([['CLOUD', L('Cloud AI', 'ক্লাউড AI')], ['LOCAL', L('On this phone', 'এই ফোনে')]], engine, (v) => { engine = v; render(); }) : null,
            AI_VIEW.current === 'CHAT' ? el('div', { class: 'sri-row' }, el('div', { class: 'sri-grow' }, seg<'TRADING' | 'GENERAL'>([['TRADING', L('Market', 'মার্কেট')], ['GENERAL', L('General', 'সাধারণ')]], mode, (v) => { mode = v; render(); })),
                el('div', { class: 'sri-grow' }, seg<'FAST' | 'DEEP'>([['FAST', L('Fast', 'দ্রুত')], ['DEEP', L('Deep', 'গভীর')]], thinking, (v) => { thinking = v; render(); }))) : null);
        clear(root);
        if (AI_VIEW.current === 'VOICE') {
            voiceView = buildVoiceView();
            root.append(top, el('div', { class: 'sri-ai-scroll' }, voiceView.el));
            return;
        }
        root.append(top, scroll, el('div', { class: 'sri-ai-bottom' }, el('div', { class: 'sri-composer' }, ta, sendBtn),
            el('span', { class: 'sri-tiny sri-faint', text: L('AI can be wrong. Check the chart and the numbers yourself. Not financial advice.', 'AI ভুল করতে পারে। চার্ট ও সংখ্যা নিজে মিলিয়ে নিন। আর্থিক পরামর্শ নয়।') })));
        renderChat();
    }
    const offs = [lang.subscribe(render), asset.subscribe(() => { if (!busy && AI_VIEW.current === 'CHAT') render(); }), config.subscribe(() => { if (AI_VIEW.current === 'CHAT') render(); })];
    render();
    return { onOpen: () => { renderChat(); queueMicrotask(() => ta.focus()); }, destroy: () => { stop(); voiceView?.dispose(); offs.forEach((f) => f()); root.remove(); } };
}
