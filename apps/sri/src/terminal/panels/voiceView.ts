// SRI AI voice: the orb, what was said, quick prompts, and the voice settings. Plus two parts that must
// outlive the panel (the conversation does): the "Allow?" bar for opening another app (only a real tap
// counts, never a spoken yes) and a live pill so the microphone is never on out of sight.
import type { WidgetContext } from '@luxalgo/vela/widget';
import type { AgentView } from '../../agent/controller.ts';
import { VOICES } from '../../agent/liveProtocol.ts';
import { AUTO_STOP_CHOICES } from '../../agent/settings.ts';
import { isValidKey, maskKey, setUserKey } from '../../services/userKey.ts';
import { append, clear, el } from '../dom.ts';
import { L, lang } from '../lang.ts';
import { asset, tickerForAsset } from '../state/market.ts';
import { NO_KEY, agent, isLive, voice } from '../state/voice.ts';
import { badge, chip, toggle } from '../ui.ts';

const STATE_TEXT: Record<string, [string, string]> = {
    connecting: ['Connecting…', 'সংযোগ হচ্ছে…'], listening: ['Listening…', 'শুনছি…'], thinking: ['Thinking…', 'ভাবছি…'],
    working: ['Checking the app…', 'অ্যাপে দেখছি…'], speaking: ['Speaking…', 'বলছি…'],
};
const VERDICT: Record<string, [string, string, string]> = {
    allowed: ['done', 'হয়েছে', 'up'], confirmed: ['you tapped Allow', 'আপনি অনুমতি দিয়েছেন', 'warn'], declined: ['you did not allow', 'আপনি অনুমতি দেননি', ''],
    denied: ['blocked', 'আটকানো হয়েছে', 'down'], failed: ['failed', 'হয়নি', 'down'],
};
const prompts = (a: string): Array<[string, string, string, string]> => [
    ['Market analysis', 'মার্কেট বিশ্লেষণ', `Give me a full ${a} analysis: trend, structure, key levels and what to watch.`, `${a}-এর পুরো বিশ্লেষণ দাও: ট্রেন্ড, স্ট্রাকচার, গুরুত্বপূর্ণ লেভেল আর কী লক্ষ্য রাখব।`],
    ['News today', 'আজকের নিউজ', 'What is moving the market today? Check the news and the economic calendar.', 'আজ মার্কেটে কী চলছে? নিউজ আর ইকোনমিক ক্যালেন্ডার দেখে বলো।'],
    ['Market mood', 'মার্কেট মুড', 'How is market sentiment right now?', 'এখন মার্কেটের সেন্টিমেন্ট কেমন?'],
    ['My journal', 'আমার জার্নাল', 'Summarise my trade journal.', 'আমার ট্রেড জার্নালের সারাংশ দাও।'],
];
const pick = (p: [string, string] | string[], i = 0) => (lang.get() === 'bn' ? p[i + 1] : p[i]);

function buildOrb(): HTMLButtonElement {
    const b = el('button', { type: 'button', class: 'sri-orb' }) as HTMLButtonElement;
    b.innerHTML = '<span class="sri-orb__glow"></span><span class="sri-orb__ring r1"></span><span class="sri-orb__ring r2"></span><span class="sri-orb__ring r3"></span><span class="sri-orb__body"><span class="sri-orb__core"><span class="sri-orb__swirl"></span><span class="sri-orb__shine"></span></span></span>';
    return b;
}

export function buildVoiceView(): { el: HTMLElement; dispose(): void } {
    const root = el('div', { class: 'sri-col' });
    const orb = buildOrb();
    const input = el('input', { class: 'sri-input', placeholder: L('Or type to SRI AI…', 'অথবা SRI AI-কে লিখুন…'), maxLength: 500 }) as HTMLInputElement;
    const iKey = el('input', { class: 'sri-input', type: 'password', autocomplete: 'off', spellcheck: false, placeholder: L('Paste your Gemini key', 'আপনার Gemini কী পেস্ট করুন'), 'aria-label': 'GEMINI_API_KEY' }) as HTMLInputElement;
    let keyErr: string | null = null;

    const sendText = () => { const t = input.value.trim(); if (t) { agent.sendText(t); input.value = ''; } };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendText(); });
    orb.addEventListener('click', () => { const s = voice.get().state; (s !== 'off' && s !== 'error') ? agent.stop() : agent.start(); });
    iKey.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveKey(); });
    function saveKey() { const k = iKey.value.trim(); if (!isValidKey(k)) { keyErr = L('That does not look like a Gemini key.', 'এটা Gemini কী-এর মতো লাগছে না।'); return render(); } setUserKey(k); iKey.value = ''; keyErr = null; render(); }

    // the orb swells with the loudness of the microphone / of SRI AI's voice (sampled every frame, not reactive on purpose)
    let raf = 0, cur = 0;
    const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const tick = () => {
        const st = voice.get().state, lv = agent.levels();
        const target = st === 'speaking' ? Math.min(1, lv.output * 4.5) : st === 'listening' ? Math.min(1, lv.input * 6) : 0;
        cur += (target - cur) * 0.28; if (cur < 0.003) cur = 0;
        orb.style.setProperty('--lvl', reduce ? '0' : cur.toFixed(3));
        raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    function settings(v: AgentView): HTMLElement {
        const s = v.settings;
        const sel = (value: string, opts: Array<[string, string]>, on: (x: string) => void) => { const e = el('select', { class: 'sri-input' }, opts.map(([id, label]) => el('option', { value: id, selected: id === value }, label))) as HTMLSelectElement; e.addEventListener('change', () => on(e.value)); return e; };
        const slider = el('input', { type: 'range', min: '0', max: '100', step: '5', class: 'sri-grow' }) as HTMLInputElement; slider.value = String(s.robot);
        slider.addEventListener('input', () => agent.setSettings({ robot: Number(slider.value) }));
        const row = (label: string, hint: string, on: boolean, set: (b: boolean) => void) => el('div', { class: 'sri-row sri-between' }, el('div', { class: 'sri-col sri-grow', style: 'gap:1px' }, el('b', { class: 'sri-bright', text: label }), el('span', { class: 'sri-tiny sri-muted', text: hint })), toggle(on, set, label));
        return el('details', { class: 'sri-card' }, el('summary', { style: 'cursor:pointer;font-weight:700;color:var(--vela-fg-bright,#f0f3fa)' }, L('Voice settings', 'ভয়েস সেটিংস')),
            el('div', { class: 'sri-col', style: 'margin-top:10px' },
                el('label', { class: 'sri-field' }, el('span', { text: L('Voice', 'কণ্ঠ') }), sel(s.voice, VOICES.map((x) => [x.id, `${x.id} · ${x.tone}`]), (id) => agent.setSettings({ voice: id }))),
                el('label', { class: 'sri-field' }, el('span', { text: L('Robot texture', 'রোবট টেক্সচার') }), el('div', { class: 'sri-row' }, slider, el('b', { class: 'sri-small', text: String(s.robot) }))),
                el('div', { class: 'sri-field' }, el('span', { text: L('Speaks in', 'ভাষা') }), el('div', { class: 'sri-chips' }, (['auto', 'en', 'bn'] as const).map((id) => chip(id === 'auto' ? L('Auto', 'অটো') : id === 'en' ? 'English' : 'বাংলা', s.lang === id, () => agent.setSettings({ lang: id }))))),
                el('label', { class: 'sri-field' }, el('span', { text: L('Stop after silence', 'চুপ থাকলে বন্ধ') }), sel(String(s.autoStopMin), AUTO_STOP_CHOICES.map((m) => [String(m), `${m} ${L('min', 'মিনিট')}`]), (m) => agent.setSettings({ autoStopMin: Number(m) }))),
                v.native ? [
                    row(L('Voice outside the app', 'অ্যাপের বাইরেও ভয়েস'), L('Keep listening while TradingView or MetaTrader 5 is open (Android)', 'TradingView বা MetaTrader 5 খোলা থাকলেও শুনবে (Android)'), s.background, (b) => agent.setSettings({ background: b })),
                    row(L('Screen control', 'স্ক্রিন কন্ট্রোল'), L('Let SRI AI operate TradingView or MetaTrader 5 on screen. Never orders. Needs Accessibility (Android)', 'SRI AI-কে স্ক্রিনে TradingView বা MetaTrader 5 চালাতে দিন। কখনো অর্ডার নয়। Accessibility লাগে (Android)'), s.control, (b) => agent.setSettings({ control: b })),
                    s.control && !v.native.control ? el('button', { class: 'sri-btn sm', on: { click: () => agent.openAccessibilitySettings() } }, L('Open Accessibility settings', 'Accessibility সেটিংস খুলুন')) : null,
                ] : null));
    }

    function render() {
        const v = voice.get(), on = isLive(v.state), busy = on || v.state === 'connecting';
        const missingKey = !v.hasKey || v.error === NO_KEY, plainError = v.error && v.error !== NO_KEY ? v.error : null;
        const st = STATE_TEXT[v.state];
        orb.dataset.state = v.state; orb.setAttribute('aria-pressed', String(on));
        orb.setAttribute('aria-label', busy ? L('Stop SRI AI voice', 'SRI AI ভয়েস বন্ধ করুন') : L('Start SRI AI voice', 'SRI AI ভয়েস চালু করুন'));
        const a = asset.get();
        clear(root);
        append(root, [
            el('div', { class: 'sri-row sri-between' }, el('span', { class: 'sri-small sri-muted', text: L('Voice agent · Bengali + English', 'ভয়েস এজেন্ট · বাংলা + English') }), badge(L('Observe only', 'শুধু পর্যবেক্ষণ'), 'brand')),
            el('div', { class: 'sri-orbwrap' }, orb),
            el('div', { class: 'sri-live', 'aria-live': 'polite' }, on ? [el('div', { class: 'on' }, el('i'), 'ACTIVE'), el('span', { class: 'sri-small sri-muted', text: st ? pick(st) : '' })]
                : v.state === 'connecting' ? [el('b', { class: 'sri-bright', text: L('CONNECTING', 'সংযোগ হচ্ছে') }), el('span', { class: 'sri-small sri-muted', text: L('Allow the microphone if asked', 'মাইক চাইলে অনুমতি দিন') })]
                : [el('b', { class: 'sri-bright', text: L('TAP TO START', 'চালু করতে ট্যাপ করুন') }), el('span', { class: 'sri-small sri-muted', text: L('Then just talk, like to a person', 'তারপর মানুষের মতো স্বাভাবিকভাবে কথা বলুন') })]),
            on ? el('div', { class: 'sri-grid2' }, el('button', { class: 'sri-btn', 'aria-pressed': String(v.muted), on: { click: () => agent.setMuted(!v.muted) } }, v.muted ? `🔇 ${L('Unmute', 'আনমিউট')}` : `🎙 ${L('Mute', 'মিউট')}`), el('button', { class: 'sri-btn danger', on: { click: () => agent.stop() } }, `■ ${L('End', 'শেষ')}`)) : null,
            plainError ? el('div', { class: 'sri-card bad' }, el('div', { class: 'sri-row sri-between', style: 'align-items:flex-start' }, el('p', { role: 'alert', class: 'sri-small', text: plainError }), el('button', { class: 'sri-btn sm ghost', 'aria-label': L('Dismiss', 'বন্ধ করুন'), on: { click: () => agent.dismissMessage() } }, '✕'))) : null,
            v.notice && !plainError ? el('div', { class: 'sri-card' }, el('div', { class: 'sri-row sri-between', style: 'align-items:flex-start' }, el('p', { class: 'sri-small', text: v.notice }), el('button', { class: 'sri-btn sm ghost', 'aria-label': L('Dismiss', 'বন্ধ করুন'), on: { click: () => agent.dismissMessage() } }, '✕'))) : null,
            missingKey ? el('div', { class: `sri-card ${v.error === NO_KEY ? 'warn' : ''}` }, el('b', { class: 'sri-bright', text: L('Add your free Gemini key to talk', 'কথা বলতে আপনার ফ্রি Gemini কী দিন') }),
                el('p', { class: 'sri-small sri-muted', text: L('Voice runs on Google’s Gemini with your own key. The key stays on this device.', 'ভয়েস চলে Google Gemini-তে, আপনার নিজের কী দিয়ে। কী শুধু এই ডিভাইসে থাকে।') }),
                el('div', { class: 'sri-row' }, el('div', { class: 'sri-grow' }, iKey), el('button', { class: 'sri-btn primary', on: { click: saveKey } }, L('Save', 'সেভ'))),
                keyErr ? el('p', { class: 'sri-small sri-down', role: 'alert', text: keyErr }) : null,
                el('a', { class: 'sri-small', href: 'https://aistudio.google.com/apikey', target: '_blank', rel: 'noopener noreferrer', style: 'color:var(--vela-accent,#2962ff)', text: L('Get a free key at aistudio.google.com/apikey', 'aistudio.google.com/apikey থেকে ফ্রি কী নিন') })) : null,
            v.turns.length ? el('div', { class: 'sri-card' }, ...v.turns.slice(-6).map((t) => el('div', { class: `sri-turn ${t.role}${t.done ? '' : ' pending'}` }, el('small', { text: t.role === 'user' ? L('You', 'আপনি') : 'SRI AI' }), el('p', { text: t.text.trim() }),
                t.unverified.length ? el('span', { class: 'sri-badge warn', text: `${L('Not from the app’s data, check before using', 'অ্যাপের ডেটায় নেই, ব্যবহারের আগে যাচাই করুন')}: ${t.unverified.join(', ')}` }) : null))) : null,
            v.hasKey ? el('div', { class: 'sri-col' }, el('div', { class: 'sri-chips' }, prompts(a).map((p) => chip(pick(p), false, () => agent.sendText(lang.get() === 'bn' ? p[3] : p[2])))),
                el('div', { class: 'sri-row' }, el('div', { class: 'sri-grow' }, input), el('button', { class: 'sri-btn primary', on: { click: sendText } }, '➤')),
                el('span', { class: 'sri-tiny sri-faint', text: `${L('Key saved', 'কী সেভ আছে')}: ${maskKey(localStorage.getItem('sri_gemini_key') ?? '') || '✓'}` })) : null,
            settings(v),
            v.audit.length ? el('details', { class: 'sri-card' }, el('summary', { style: 'cursor:pointer;font-weight:700;color:var(--vela-fg-bright,#f0f3fa)' }, L('What SRI AI did', 'SRI AI কী করেছে')),
                el('div', { class: 'sri-col', style: 'margin-top:8px;gap:6px' }, v.audit.slice(-8).reverse().map((e) => { const d = VERDICT[e.verdict] ?? ['', '', '']; return el('div', { class: 'sri-row sri-between sri-small' }, el('span', { class: 'sri-mono', text: e.tool }), badge(pick(d), d[2] as '' | 'up' | 'down' | 'warn')); }))) : null,
            el('p', { class: 'sri-tiny sri-faint', text: L('SRI AI only observes: it never places, changes or closes a trade.', 'SRI AI শুধু পর্যবেক্ষণ করে: কখনো ট্রেড খোলে, বদলায় বা বন্ধ করে না।') })]);
    }
    const offs = [voice.subscribe(render), lang.subscribe(render), asset.subscribe(() => { if (!isLive(voice.get().state)) render(); })];
    render();
    return { el: root, dispose: () => { cancelAnimationFrame(raf); offs.forEach((f) => f()); } };
}

/** Always mounted (not part of any panel): the Allow bar, the live pill, and the voice agent's "show me X" navigation. */
export function mountVoiceOverlay(ctx: WidgetContext, openVoiceTab: () => void): () => void {
    const bar = el('div', { class: 'sri-confirm', role: 'alertdialog', 'aria-live': 'assertive', hidden: true });
    ctx.host.appendChild(bar);
    const pill = el('div', { class: 'sri-livepill', hidden: true });
    const undock = ctx.dockStrip(pill, { position: 'above-bottombar' });
    let left = 0, timer: ReturnType<typeof setInterval> | undefined;

    const SCREEN_PANEL: Record<string, string> = { HOME: 'sri.ai', SENTIMENT: 'sri.sentiment', NEWS: 'sri.news', RULES: 'sri.risk', JOURNAL: 'sri.journal' };
    const onGoto = (e: Event) => {
        const d = (e as CustomEvent<{ tab?: string; asset?: string }>).detail ?? {};
        if (d.asset) { const a = d.asset as never; asset.set(a); ctx.setSymbol(tickerForAsset(a)); }
        const id = d.tab ? SCREEN_PANEL[d.tab] : undefined;
        if (id) { if (id === 'sri.ai') openVoiceTab(); ctx.togglePanel(id, true); }
        else if (d.tab === 'CHART') { const open = ctx.panels.openId(); if (open) ctx.togglePanel(open, false); }
    };
    window.addEventListener('sri:goto', onGoto);

    function paint() {
        const v = voice.get(), c = v.confirm, live = isLive(v.state), aiOpen = ctx.panels.openId() === 'sri.ai';
        bar.hidden = !c;
        clear(bar);
        if (c) {
            left = Math.max(0, Math.ceil((c.until - Date.now()) / 1000));
            bar.append(
                el('div', { class: 'sri-row sri-between', style: 'align-items:flex-start' }, el('div', { class: 'sri-col', style: 'gap:3px' }, el('b', { class: 'sri-bright', text: L(`SRI AI wants to open ${c.label}`, `SRI AI ${c.label} খুলতে চায়`) }), el('span', { class: 'sri-small sri-muted', text: L('SRI AI pauses while it is open. Come back and tap the orb to continue.', 'খুললে SRI AI থেমে যাবে। ফিরে এসে গোলকে ট্যাপ করলে আবার চলবে।') })), el('b', { class: 'sri-warn', text: `${left}s` })),
                el('div', { class: 'sri-grid2' }, el('button', { class: 'sri-btn', on: { click: () => agent.answer(false, c.id) } }, L('Deny', 'না')), el('button', { class: 'sri-btn primary', on: { click: (e: MouseEvent) => agent.answer(true, c.id, e.isTrusted) } }, L('Allow', 'অনুমতি দিন'))));
        }
        pill.hidden = !(live && !aiOpen);
        clear(pill);
        if (live && !aiOpen) pill.append(el('i'), el('span', { class: 'sri-grow', text: L('SRI AI microphone is on', 'SRI AI মাইক চালু আছে') }), el('button', { class: 'sri-btn sm', on: { click: () => { openVoiceTab(); ctx.togglePanel('sri.ai', true); } } }, L('Open', 'খুলুন')), el('button', { class: 'sri-btn sm danger', on: { click: () => agent.stop() } }, L('Stop', 'বন্ধ')));
    }
    const offs = [voice.subscribe(paint), lang.subscribe(paint), ctx.panels.onDidChange(paint)];
    timer = setInterval(() => { if (voice.get().confirm) paint(); }, 500);
    paint();
    return () => { offs.forEach((f) => f()); clearInterval(timer); window.removeEventListener('sri:goto', onGoto); undock(); bar.remove(); };
}
