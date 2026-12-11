// My Desk: the account (SRI sign-in), alerts and language, the user's own AI key, and the app policy.
// Sign-in is SRI's own Firebase login; the language switch drives both these panels and Vela's chrome.
import type { SidePanelHandle, SidePanelHeader } from '@luxalgo/vela/plugin';
import type { WidgetContext } from '@luxalgo/vela/widget';
import { apiBase } from '../../data/runtime.ts';
import { NEWS_LEADS, getPrefs, setPrefs, subscribePrefs } from '../../services/prefs.ts';
import { getUserKey, isValidKey, maskKey, setUserKey } from '../../services/userKey.ts';
import { enableNotifications, notificationState, refreshNotificationState, sendNotification, type NotifState } from '../../utils/notifications.ts';
import { clear, el } from '../dom.ts';
import { L, lang, setLanguage, type Lang } from '../lang.ts';
import { authState, clearAuthMessages, emailSignIn, emailSignUp, googleSignIn, logout, resetPassword, updateName } from '../state/auth.ts';
import { fmtMB } from '../../ai/local/tiers.ts';
import { giveConsent, hasConsent, llm, llmStatus } from '../state/localAi.ts';
import { fileToAvatar, getAvatar, setAvatar } from '../state/avatar.ts';
import { journal, syncState } from '../state/journal.ts';
import { config } from '../state/session.ts';
import { badge, chip, demoNote, field, hero, panelRoot, seg, toggle } from '../ui.ts';

type Tab = 'ACCOUNT' | 'ALERTS' | 'AI' | 'ABOUT';
export const DESK_TAB = { current: 'ACCOUNT' as Tab };

const TG_COMMUNITY = 'https://t.me/+bb9l_vyj3BFhYzQ1';
const TG_CREATOR = 'https://t.me/Sajjadul_Islamn_salman';

const POLICY: Array<[string, [string, string], [string, string]]> = [
    ['⚠️', ['Trading risk', 'ট্রেডিংয়ের ঝুঁকি'], ['Trading is risky and you can lose all of your money. Analyses, scores and AI explanations are for learning and decision support. They are not financial advice and they are not orders to buy or sell.', 'ট্রেডিংয়ে ঝুঁকি আছে, সব টাকা হারাতে পারেন। বিশ্লেষণ, স্কোর ও AI ব্যাখ্যা শেখা ও সিদ্ধান্তে সাহায্যের জন্য। এগুলো আর্থিক পরামর্শ নয়, কেনা-বেচার নির্দেশও নয়।']],
    ['🎯', ['No guaranteed results', 'ফলের নিশ্চয়তা নেই'], ['No win rate or probability shown in the app is a promise. Numbers come from market data, from your own journal, or from simple arithmetic on what you typed. Past results do not guarantee future results. You alone decide and carry every trade.', 'অ্যাপের কোনো উইন রেট বা সম্ভাবনা প্রতিশ্রুতি নয়। সংখ্যাগুলো মার্কেট ডেটা, আপনার জার্নাল বা আপনার লেখা সংখ্যার হিসাব থেকে আসে। আগের ফল ভবিষ্যতের নিশ্চয়তা নয়। প্রতিটা ট্রেডের সিদ্ধান্ত ও দায় আপনার।']],
    ['🔒', ['Your data', 'আপনার ডেটা'], ['Your rules, risk plan, trade log and settings stay on this device. If you are signed in, your trade journal is also saved to your account so you can use it on another device. Your GEMINI_API_KEY stays on this device and is not saved on our server.', 'আপনার রুল, রিস্ক প্ল্যান, ট্রেড লগ ও সেটিংস এই ডিভাইসেই থাকে। সাইন ইন করা থাকলে ট্রেড জার্নাল আপনার অ্যাকাউন্টেও সেভ হয়, অন্য ডিভাইসে পাবেন। আপনার GEMINI_API_KEY এই ডিভাইসেই থাকে, আমাদের সার্ভারে সেভ হয় না।']],
    ['🧠', ['AI can be wrong', 'AI ভুল করতে পারে'], ['SRI AI can make mistakes or miss things. Always check the chart and the numbers yourself.', 'SRI AI ভুল করতে বা কিছু বাদ দিতে পারে। চার্ট ও সংখ্যা নিজে মিলিয়ে নিন।']],
    ['🌐', ['Website reading', 'ওয়েবসাইট পড়া'], ['When you paste a funded-firm link, the page text is sent to Google Gemini using your own key to be read. The result can be wrong or out of date. Always confirm the firm’s rules on its own website before you trade.', 'ফান্ডেড ফার্মের লিংক দিলে পেজের লেখা আপনার নিজের কী দিয়ে Google Gemini-তে পড়ানোর জন্য যায়। ফল ভুল বা পুরনো হতে পারে। ট্রেডের আগে ফার্মের নিয়ম তাদের সাইটে মিলিয়ে নিন।']],
    ['🔔', ['Notifications', 'নোটিফিকেশন'], ['Alerts are sent only if you allow them, and each kind can be switched off in My Desk → Alerts. An alert can arrive late or not at all, so do not rely on it alone for a stop-loss.', 'নোটিফিকেশন শুধু আপনি অনুমতি দিলে আসে, আর প্রতিটা ধরন My Desk → Alerts থেকে বন্ধ করা যায়। অ্যালার্ট দেরিতে আসতে বা না-ও আসতে পারে, তাই শুধু তার ওপর ভরসা করে স্টপ-লস রাখবেন না।']],
    ['🤝', ['Other services', 'অন্য সার্ভিস'], ['The app uses Vela charts, market-data and news providers, Google sign-in and Google Gemini. Their own terms apply to what they provide.', 'অ্যাপ Vela চার্ট, মার্কেট-ডেটা ও নিউজ প্রোভাইডার, Google সাইন-ইন এবং Google Gemini ব্যবহার করে। তাদের সেবার ওপর তাদের নিজেদের শর্ত খাটে।']],
];

export function mountDesk(_ctx: WidgetContext, body: HTMLElement, _header: SidePanelHeader): SidePanelHandle {
    const root = panelRoot(body);
    let tab: Tab = DESK_TAB.current;
    let mode: 'in' | 'up' = 'in';
    let photoErr: string | null = null;
    let editingName = false, shareMsg = '', keyErr: string | null = null, notif: NotifState = notificationState();
    const iName = el('input', { class: 'sri-input', placeholder: L('Your name', 'আপনার নাম'), maxLength: 40, autocomplete: 'name' }) as HTMLInputElement;
    const iEmail = el('input', { class: 'sri-input', type: 'email', placeholder: 'you@email.com', autocomplete: 'email' }) as HTMLInputElement;
    const iPass = el('input', { class: 'sri-input', type: 'password', placeholder: L('Password', 'পাসওয়ার্ড'), autocomplete: 'current-password' }) as HTMLInputElement;
    const iKey = el('input', { class: 'sri-input', type: 'password', autocomplete: 'off', spellcheck: false, placeholder: L('Paste your key', 'আপনার কী পেস্ট করুন'), 'aria-label': 'GEMINI_API_KEY' }) as HTMLInputElement;
    const iRename = el('input', { class: 'sri-input', maxLength: 40 }) as HTMLInputElement;

    const publicUrl = (): string => { const b = apiBase(); if (b) return b; const o = window.location.origin; return /^https?:\/\/(localhost|127\.|\[::1\])/i.test(o) ? '' : o; };
    async function invite() {
        const url = publicUrl(), text = L('Trade smarter with SRI AI Quant: risk rules, news, a journal and an AI assistant on a pro chart.', 'SRI AI Quant দিয়ে স্মার্ট ট্রেড করুন: রিস্ক রুলস, নিউজ, জার্নাল আর প্রো চার্টে AI সহকারী।');
        try {
            if (navigator.share) { await navigator.share(url ? { title: 'SRI AI Quant', text, url } : { title: 'SRI AI Quant', text }); return; }
            await navigator.clipboard.writeText(url ? `${text} ${url}` : text); shareMsg = L('Link copied. Paste it to your friend.', 'লিংক কপি হয়েছে। বন্ধুকে পেস্ট করে পাঠান।');
        } catch { shareMsg = url ? `${L('Could not share. Copy this link: ', 'শেয়ার হয়নি। এই লিংক কপি করুন: ')}${url}` : L('Could not share from this device.', 'এই ডিভাইস থেকে শেয়ার করা গেল না।'); }
        render();
    }

    // ── Account ─────────────────────────────────────────────────────────────
    function accountTab(): HTMLElement {
        const a = authState.get(), wrap = el('div', { class: 'sri-col' });
        if (a.loading) return el('div', { class: 'sri-skel' });
        if (a.user) {
            const u = a.user, sync = syncState.get();
            const custom = getAvatar(u.uid), shown = custom || u.photo;
            const avatar = shown ? el('img', { class: 'sri-avatar', src: shown, alt: '', referrerPolicy: 'no-referrer' }) : el('span', { class: 'sri-hero' }, el('span', { class: 'mark', style: 'width:52px;height:52px;border-radius:50%;font-size:22px;font-weight:800' }, u.name.slice(0, 1).toUpperCase()));
            const picker = el('input', { type: 'file', accept: 'image/*', hidden: true, 'aria-label': L('Choose a profile photo', 'প্রোফাইল ছবি বাছুন') }) as HTMLInputElement;
            picker.addEventListener('change', async () => { const f = picker.files?.[0]; if (!f) return; try { setAvatar(u.uid, await fileToAvatar(f)); photoErr = null; } catch { photoErr = L('That file is not an image.', 'এটা ছবি নয়।'); render(); } });
            iRename.value = u.name;
            wrap.append(
                el('div', { class: 'sri-card' }, el('div', { class: 'sri-row', style: 'gap:12px' }, avatar,
                    el('div', { class: 'sri-grow sri-col', style: 'gap:2px' },
                        editingName ? el('div', { class: 'sri-row' }, iRename, el('button', { class: 'sri-btn sm primary', on: { click: async () => { if (await updateName(iRename.value)) { editingName = false; render(); } } } }, L('Save', 'সেভ')))
                            : el('div', { class: 'sri-row' }, el('b', { class: 'sri-bright', style: 'font-size:16px', text: u.name }), el('button', { class: 'sri-btn sm ghost', title: L('Edit name', 'নাম বদলান'), on: { click: () => { editingName = true; render(); queueMicrotask(() => iRename.focus()); } } }, '✎')),
                        el('span', { class: 'sri-small sri-muted sri-trunc', text: u.email }),
                        el('div', { class: 'sri-row', style: 'margin-top:4px' }, picker, el('button', { class: 'sri-btn sm', on: { click: () => picker.click() } }, `📷 ${L('Change photo', 'ছবি বদলান')}`), custom ? el('button', { class: 'sri-btn sm ghost', on: { click: () => setAvatar(u.uid, null) } }, L('Remove', 'সরান')) : null),
                        photoErr ? el('span', { class: 'sri-tiny sri-down', role: 'alert', text: photoErr }) : null), badge(L('Signed in', 'সাইন ইন'), 'up'))),
                el('div', { class: 'sri-card' }, el('h3', { text: L('Details', 'তথ্য') }), el('dl', { class: 'sri-kv' }, [
                    el('dt', { text: L('Member since', 'যোগ দিয়েছেন') }), el('dd', { text: u.since ? new Date(u.since).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—' }),
                    el('dt', { text: L('Sign-in method', 'সাইন-ইনের ধরন') }), el('dd', { text: u.provider === 'google' ? 'Google' : L('Email', 'ইমেইল') }),
                    el('dt', { text: L('Journal', 'জার্নাল') }), el('dd', { text: `${journal.get().length} · ${sync === 'ok' ? L('backed up', 'ব্যাকআপ আছে') : sync === 'syncing' ? L('syncing…', 'সিঙ্ক হচ্ছে…') : sync === 'error' ? L('backup unreachable', 'ব্যাকআপ যাচ্ছে না') : '—'}` })])),
                el('div', { class: 'sri-card' }, el('h3', { text: L('Invite friends', 'বন্ধুদের আমন্ত্রণ') }), el('button', { class: 'sri-btn primary', on: { click: invite } }, `↗ ${L('Share app link', 'অ্যাপ লিংক শেয়ার')}`), shareMsg ? el('p', { class: 'sri-small sri-muted', text: shareMsg }) : null),
                el('button', { class: 'sri-btn danger block', disabled: a.busy, on: { click: () => logout() } }, L('Log out', 'লগ আউট')));
            return wrap;
        }
        const up = mode === 'up';
        iPass.autocomplete = up ? 'new-password' : 'current-password';
        const submit = async () => { const ok = up ? await emailSignUp(iEmail.value, iPass.value, iName.value) : await emailSignIn(iEmail.value, iPass.value); if (ok) { iPass.value = ''; } };
        iPass.onkeydown = (e) => { if (e.key === 'Enter') void submit(); };
        wrap.append(el('div', { class: 'sri-card' }, el('div', { class: 'sri-row sri-between' }, el('h3', { text: up ? L('Create account', 'অ্যাকাউন্ট খুলুন') : L('Sign in', 'সাইন ইন') }), badge(L('Guest', 'অতিথি'))),
            el('p', { class: 'sri-small sri-muted', text: L('Sign in to back up your journal and use it on every device. Everything else works without an account.', 'জার্নাল ব্যাকআপ রাখতে ও সব ডিভাইসে পেতে সাইন ইন করুন। বাকি সবকিছু অ্যাকাউন্ট ছাড়াই চলে।') }),
            el('button', { class: 'sri-btn block', disabled: a.busy, on: { click: () => googleSignIn() } }, `G  ${L('Continue with Google', 'Google দিয়ে চালিয়ে যান')}`),
            el('div', { class: 'sri-sep' }),
            up ? field(L('Name', 'নাম'), iName) : null, field(L('Email', 'ইমেইল'), iEmail), field(L('Password', 'পাসওয়ার্ড'), iPass, up ? L('At least 6 characters.', 'কমপক্ষে ৬ অক্ষর।') : undefined),
            a.error ? el('p', { class: 'sri-small sri-down', role: 'alert', text: a.error }) : null, a.notice ? el('p', { class: 'sri-small sri-up', text: a.notice }) : null,
            el('button', { class: 'sri-btn primary block', disabled: a.busy, on: { click: () => void submit() } }, a.busy ? '…' : up ? L('Create account', 'অ্যাকাউন্ট খুলুন') : L('Sign in', 'সাইন ইন')),
            el('div', { class: 'sri-row sri-between sri-small' },
                el('button', { class: 'sri-btn sm ghost', on: { click: () => { mode = up ? 'in' : 'up'; clearAuthMessages(); render(); } } }, up ? L('Have an account? Sign in', 'অ্যাকাউন্ট আছে? সাইন ইন') : L('New here? Create account', 'নতুন? অ্যাকাউন্ট খুলুন')),
                !up ? el('button', { class: 'sri-btn sm ghost', on: { click: () => void resetPassword(iEmail.value) } }, L('Forgot password?', 'পাসওয়ার্ড ভুলে গেছেন?')) : null)));
        return wrap;
    }

    // ── Alerts & language ───────────────────────────────────────────────────
    function alertsTab(): HTMLElement {
        const p = getPrefs(), a = p.alerts;
        const row = (label: string, hint: string, key: keyof typeof a) => el('div', { class: 'sri-row sri-between' }, el('div', { class: 'sri-col sri-grow', style: 'gap:1px' }, el('b', { class: 'sri-bright', text: label }), el('span', { class: 'sri-tiny sri-muted', text: hint })), toggle(a[key], (v) => setPrefs({ alerts: { [key]: v } }), label));
        const label = notif === 'granted' ? L('● On', '● চালু') : notif === 'denied' ? L('Blocked', 'বন্ধ করা') : notif === 'unsupported' ? L('Unsupported', 'সাপোর্ট নেই') : L('Off', 'বন্ধ');
        return el('div', { class: 'sri-col' },
            el('div', { class: 'sri-card' }, el('h3', { text: L('Language', 'ভাষা') }), seg<Lang>([['en', 'English'], ['bn', 'বাংলা']], lang.get(), (l) => setLanguage(l))),
            el('div', { class: 'sri-card' }, el('div', { class: 'sri-row sri-between' }, el('h3', { text: L('Notifications', 'নোটিফিকেশন') }), badge(label, notif === 'granted' ? 'up' : notif === 'denied' ? 'down' : '')),
                notif === 'default' ? el('button', { class: 'sri-btn primary', on: { click: async () => { notif = await enableNotifications(); render(); } } }, L('Enable notifications', 'নোটিফিকেশন চালু করুন')) : null,
                notif === 'granted' ? el('button', { class: 'sri-btn', on: { click: () => void sendNotification('SRI AI test 🔔', 'Notifications work on this device.', 'sri-test') } }, L('Send a test', 'টেস্ট পাঠান')) : null,
                notif === 'denied' ? el('p', { class: 'sri-small sri-muted', text: L('Blocked in the browser. Allow notifications for this site in the browser settings.', 'ব্রাউজারে বন্ধ আছে। ব্রাউজার সেটিংসে এই সাইটের নোটিফিকেশন অনুমতি দিন।') }) : null),
            el('div', { class: 'sri-card' }, el('h3', { text: L('Trade alerts', 'ট্রেড অ্যালার্ট') }),
                row(L('Entry filled', 'এন্ট্রি ছুঁয়েছে'), L('When price touches the entry of a journal trade', 'জার্নাল ট্রেডের এন্ট্রিতে প্রাইস লাগলে'), 'entry'),
                row(L('Take-profit hit', 'টেক-প্রফিট লেগেছে'), L('When a journal trade reaches its target', 'জার্নাল ট্রেড টার্গেটে পৌঁছালে'), 'tp'),
                row(L('Stop-loss hit', 'স্টপ-লস লেগেছে'), L('When a journal trade hits its stop', 'জার্নাল ট্রেড স্টপে লাগলে'), 'sl')),
            el('div', { class: 'sri-card' }, el('h3', { text: L('News alerts', 'নিউজ অ্যালার্ট') }),
                row(L('High-impact news', 'বড় নিউজ'), L('Before big economic events', 'বড় অর্থনৈতিক ইভেন্টের আগে'), 'news'),
                el('div', { class: 'sri-col', style: 'gap:6px' }, el('span', { class: 'sri-small sri-muted', text: L('Warn me this early (minutes)', 'কত আগে জানাবে (মিনিট)') }), el('div', { class: 'sri-chips' }, NEWS_LEADS.map((m) => el('button', { class: 'sri-chip', 'aria-pressed': String(p.newsLead === m), on: { click: () => setPrefs({ newsLead: m }) } }, String(m))))),
                row(L('New headline', 'নতুন হেডলাইন'), L('A new market headline for the asset you watch', 'আপনার দেখা অ্যাসেটের নতুন মার্কেট হেডলাইন'), 'headline')),
            el('div', { class: 'sri-card' }, el('h3', { text: L('Risk alerts', 'রিস্ক অ্যালার্ট') }), row(L('Stop trading today', 'আজ ট্রেড বন্ধ'), L('When your daily loss limit is reached', 'আপনার দৈনিক লস সীমা ছুঁলে'), 'risk')));
    }

    // ── AI ──────────────────────────────────────────────────────────────────
    function aiTab(): HTMLElement {
        const p = getPrefs(), saved = getUserKey(), cfg = config.get();
        const save = () => { const k = iKey.value.trim(); if (!isValidKey(k)) { keyErr = L('That does not look like a Gemini key.', 'এটা Gemini কী-এর মতো লাগছে না।'); return render(); } setUserKey(k); iKey.value = ''; keyErr = null; render(); };
        return el('div', { class: 'sri-col' },
            el('div', { class: 'sri-card' }, el('h3', { text: L('SRI AI', 'SRI AI') }),
                el('div', { class: 'sri-row sri-between' }, el('div', { class: 'sri-col sri-grow', style: 'gap:1px' }, el('b', { class: 'sri-bright', text: L('AI assistant', 'AI সহকারী') }), el('span', { class: 'sri-tiny sri-muted', text: L('Chat and voice in the SRI AI panel', 'SRI AI প্যানেলে চ্যাট ও ভয়েস') })), toggle(p.aiOn, (v) => setPrefs({ aiOn: v }), 'AI')),
                el('div', { class: 'sri-row sri-between' }, el('div', { class: 'sri-col sri-grow', style: 'gap:1px' }, el('b', { class: 'sri-bright', text: L('Floating AI bubble', 'ভাসমান AI বাবল') }), el('span', { class: 'sri-tiny sri-muted', text: L('A round button over the chart. Drag it anywhere, tap to open SRI AI', 'চার্টের ওপর একটা গোল বাটন। যেখানে খুশি টেনে নিন, ট্যাপ করলে SRI AI খোলে') })), toggle(p.bubbleOn, (v) => setPrefs({ bubbleOn: v }), 'bubble')),
                el('div', { class: 'sri-row sri-between' }, el('span', { class: 'sri-small sri-muted', text: L('Server AI', 'সার্ভার AI') }), badge(cfg.cloudAi ? L('Available', 'আছে') : L('Not enabled on this server', 'এই সার্ভারে চালু নেই'), cfg.cloudAi ? 'up' : 'warn'))),
            el('div', { class: 'sri-card' }, el('h3', { text: 'GEMINI_API_KEY' }),
                el('p', { class: 'sri-small sri-muted', text: L('Your own free key powers voice and reading a funded firm’s page. It stays on this device and is never saved on our server.', 'আপনার নিজের বিনামূল্যের কী ভয়েস ও ফান্ডেড ফার্মের পেজ পড়ায় কাজে লাগে। এটা এই ডিভাইসেই থাকে, আমাদের সার্ভারে সেভ হয় না।') }),
                saved ? el('div', { class: 'sri-row' }, el('span', { class: 'sri-input sri-mono sri-grow', text: maskKey(saved) }), el('button', { class: 'sri-btn danger', on: { click: () => { setUserKey(null); render(); } } }, L('Remove', 'মুছুন')))
                    : el('div', { class: 'sri-row' }, el('div', { class: 'sri-grow' }, iKey), el('button', { class: 'sri-btn primary', on: { click: save } }, L('Save', 'সেভ'))),
                keyErr ? el('p', { class: 'sri-small sri-down', role: 'alert', text: keyErr }) : null,
                el('details', {}, el('summary', { class: 'sri-small', style: 'cursor:pointer;color:var(--vela-accent,#2962ff)' }, L('How to get it', 'কীভাবে নেবেন?')),
                    el('ol', { class: 'sri-small sri-muted', style: 'padding-left:18px;margin:8px 0 0;display:flex;flex-direction:column;gap:4px' },
                        el('li', {}, L('Open ', 'ব্রাউজারে খুলুন: '), el('a', { href: 'https://aistudio.google.com/apikey', target: '_blank', rel: 'noopener noreferrer', style: 'color:var(--vela-accent,#2962ff)', text: 'aistudio.google.com/apikey' })),
                        el('li', { text: L('Sign in with your Google account.', 'আপনার Google অ্যাকাউন্টে সাইন ইন করুন।') }), el('li', { text: L('Tap “Create API key”.', '“Create API key” চাপুন।') }), el('li', { text: L('Copy the key, paste it here and tap Save.', 'কী-টা কপি করে এখানে পেস্ট করে সেভ চাপুন।') })),
                    el('p', { class: 'sri-tiny sri-faint', style: 'margin-top:8px', text: L('Do not share the key with anyone.', 'কী কাউকে দেখাবেন না।') }))),
            localAiCard());
    }

    // ── On-device AI (installed Android app only) ──
    let selfTest = '';
    function localAiCard(): HTMLElement {
        const card = el('div', { class: 'sri-card' }, el('div', { class: 'sri-row sri-between' }, el('h3', { text: L('On-device AI', 'ডিভাইসেই AI') }), badge(llm.supported() ? L('This phone', 'এই ফোন') : L('Android app only', 'শুধু Android অ্যাপে'), llm.supported() ? 'up' : '')));
        if (!llm.supported()) {
            card.append(el('p', { class: 'sri-small sri-muted', text: L('A small model that answers on your phone with no internet and no key. It runs in the SRI Android app. A browser cannot run it.', 'একটা ছোট মডেল যা আপনার ফোনেই উত্তর দেয়, ইন্টারনেট বা কী ছাড়াই। এটা SRI Android অ্যাপে চলে। ব্রাউজারে চলে না।') }));
            return card;
        }
        const st = llmStatus.get(), cur = llm.tier(), installed = llm.installed();
        card.append(el('div', { class: 'sri-chips' }, llm.tiers().map((t) => chip(`${t.label} · ${fmtMB(t.approxMB)}${installed[t.id as keyof typeof installed] ? ' ✓' : ''}${t.id === llm.recommended() ? ' ★' : ''}`, t.id === cur.id, () => { llm.setTier(t.id); render(); }, t.note))));
        card.append(el('p', { class: 'sri-small sri-muted', text: `${cur.label}: ${cur.note}${llm.ramGb() ? ` · ${L('Your phone', 'আপনার ফোন')}: ${llm.ramGb()} GB RAM` : ''}` }));
        if (st.phase === 'loading' || st.phase === 'checking') card.append(el('p', { class: 'sri-small', text: `${st.message}${st.progress != null ? ` · ${Math.round(st.progress * 100)}%` : ''}` }));
        if (st.phase === 'error') card.append(el('p', { class: 'sri-small sri-down', role: 'alert', text: st.error ?? '' }));
        if (st.phase === 'ready') card.append(el('div', { class: 'sri-row sri-wrap' }, badge(L('Ready', 'প্রস্তুত'), 'up'), st.tps ? badge(`${Math.round(st.tps)} tok/s`) : null));
        if (!hasConsent() && st.phase !== 'ready') card.append(el('p', { class: 'sri-small sri-warn', text: L(`The model file (about ${fmtMB(cur.approxMB)}) is downloaded once to this phone. Use Wi-Fi.`, `মডেল ফাইল (প্রায় ${fmtMB(cur.approxMB)}) একবার এই ফোনে নামবে। Wi-Fi ব্যবহার করুন।`) }));
        card.append(el('div', { class: 'sri-row sri-wrap' },
            st.phase !== 'ready' ? el('button', { class: 'sri-btn primary', disabled: st.phase === 'loading' || st.phase === 'checking', on: { click: () => { giveConsent(); void llm.load().catch(() => { /* the status says why */ }); } } }, hasConsent() ? L('Set up', 'চালু করুন') : L('Download and set up', 'নামান ও চালু করুন')) : null,
            st.phase === 'ready' ? el('button', { class: 'sri-btn', on: { click: async () => { selfTest = L('Testing…', 'পরীক্ষা চলছে…'); render(); const r = await llm.selfTest().catch((e) => ({ ok: false, correct: false, ms: 0, tps: null, text: '', error: String(e?.message ?? e) })); selfTest = r.ok && r.correct ? L(`Works: answered in ${Math.round(r.ms)} ms`, `ঠিক আছে: ${Math.round(r.ms)} ms-এ উত্তর দিয়েছে`) : `${L('Self-test failed', 'পরীক্ষা ব্যর্থ')}: ${r.error ?? r.text}`; render(); } } }, L('Self-test', 'সেলফ-টেস্ট')) : null,
            st.phase === 'ready' || st.phase === 'error' ? el('button', { class: 'sri-btn ghost', on: { click: () => void llm.redownload().catch(() => { /* status */ }) } }, L('Re-download', 'আবার নামান')) : null));
        if (selfTest) card.append(el('p', { class: 'sri-small', text: selfTest }));
        return card;
    }

    // ── About & policy ──────────────────────────────────────────────────────
    function aboutTab(): HTMLElement {
        const bn = lang.get() === 'bn';
        return el('div', { class: 'sri-col' },
            el('div', { class: 'sri-card bad' }, el('b', { class: 'sri-bright', text: L('Important', 'গুরুত্বপূর্ণ') }), el('span', { class: 'sri-small', text: L('Trading is risky. Nothing here is financial advice.', 'ট্রেডিংয়ে ঝুঁকি আছে। এখানকার কিছুই আর্থিক পরামর্শ নয়।') })),
            ...POLICY.map(([icon, t, d], i) => el('details', { class: 'sri-card', ...(i === 0 ? { open: true } : {}) }, el('summary', { style: 'cursor:pointer;font-weight:700;color:var(--vela-fg-bright,#f0f3fa)' }, `${icon}  ${t[bn ? 1 : 0]}`), el('p', { class: 'sri-small sri-muted', style: 'margin-top:8px', text: d[bn ? 1 : 0] }))),
            el('div', { class: 'sri-card' }, el('h3', { text: L('Support', 'সাপোর্ট') }),
                el('a', { class: 'sri-btn', href: TG_COMMUNITY, target: '_blank', rel: 'noopener noreferrer' }, `✈ ${L('Join the community', 'কমিউনিটিতে যোগ দিন')}`),
                el('a', { class: 'sri-btn', href: TG_CREATOR, target: '_blank', rel: 'noopener noreferrer' }, `✉ ${L('Message the founder', 'ফাউন্ডারকে মেসেজ')}`)),
            el('p', { class: 'sri-tiny sri-faint', style: 'text-align:center', text: 'SRI AI Quant Terminal · powered by Vela' }));
    }

    function render() {
        DESK_TAB.current = tab;
        const top = body.scrollTop;
        clear(root);
        const user = authState.get().user;
        root.append(hero('sri-desk', user ? user.name : L('Guest', 'অতিথি'), user ? user.email : L('Account · Alerts · AI · Policy', 'অ্যাকাউন্ট · অ্যালার্ট · AI · পলিসি'), demoNote()),
            seg<Tab>([['ACCOUNT', L('Account', 'অ্যাকাউন্ট')], ['ALERTS', L('Alerts', 'অ্যালার্ট')], ['AI', 'AI'], ['ABOUT', L('About', 'পলিসি')]], tab, (t) => { tab = t; render(); }),
            tab === 'ACCOUNT' ? accountTab() : tab === 'ALERTS' ? alertsTab() : tab === 'AI' ? aiTab() : aboutTab());
        body.scrollTop = top;
    }
    // typing in a field must never be wiped by an unrelated update: auth/journal/config changes re-render only when no field is focused
    const quiet = () => { const ae = document.activeElement; if (!(ae instanceof HTMLInputElement) || !root.contains(ae)) render(); };
    const onAvatar = () => quiet();
    window.addEventListener('sri:avatar', onAvatar);
    const offs = [() => window.removeEventListener('sri:avatar', onAvatar), lang.subscribe(render), authState.subscribe(quiet), syncState.subscribe(quiet), config.subscribe(quiet), subscribePrefs(quiet), llmStatus.subscribe(quiet)];
    void refreshNotificationState().then((s) => { notif = s; quiet(); });
    render();
    return { onOpen: () => { tab = DESK_TAB.current; render(); }, destroy: () => { offs.forEach((f) => f()); root.remove(); } };
}
