// First-run welcome (language, Google / email sign-in, or "explore without an account") and the page a
// password-reset / verify-email link opens. Same decision rules as the original app (services/welcome):
// shown once, never to a signed-in user, never over an email action link, and again after a sign-out.
import { applyActionCode, confirmPasswordReset, verifyPasswordResetCode } from 'firebase/auth';
import { auth } from '../../lib/firebase.ts';
import { authErrorMessage, parseActionLink } from '../../services/authErrors.ts';
import { clearSeen, looksLikeEmail, markSeen, nextAfterAuth, readSeen, welcomeDecision, type KV } from '../../services/welcome.ts';
import { clear, el } from '../dom.ts';
import { ICONS } from '../icons.ts';
import { L, lang, setLanguage, type Lang } from '../lang.ts';
import { authState, clearAuthMessages, emailSignIn, emailSignUp, googleSignIn, resetPassword } from '../state/auth.ts';

const kv: KV = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
    remove: (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

let root: HTMLElement | null = null;
const shell = (): HTMLElement => {
    if (root) return root;
    root = el('div', { class: 'sri-welcome', role: 'dialog', 'aria-modal': 'true', translate: 'no' });
    document.body.appendChild(root);
    return root;
};
const close = () => { root?.remove(); root = null; };

function langToggle(): HTMLElement {
    return el('div', { class: 'lang', role: 'group', 'aria-label': 'Language' }, ([['en', 'EN'], ['bn', 'বাংলা']] as Array<[Lang, string]>).map(([code, label]) =>
        el('button', { type: 'button', 'aria-pressed': String(lang.get() === code), on: { click: () => setLanguage(code) } }, label)));
}
function brand(): HTMLElement {
    const mark = el('span', { class: 'mark' }); mark.innerHTML = ICONS['sri-ai'] ?? '';
    return el('div', { class: 'top' }, el('div', { class: 'brand' }, mark, 'SRI AI'), langToggle());
}

// ── the welcome itself ─────────────────────────────────────────────────────
function mountWelcome(onDone: () => void, openPolicy: () => void): () => void {
    let step: 'start' | 'password' = 'start', mode: 'login' | 'signup' = 'login', showPw = false;
    let local: { tone: 'err' | 'ok'; text: string } | null = null;
    const iEmail = el('input', { type: 'email', autocomplete: 'email', inputMode: 'email', 'aria-label': 'Email' }) as HTMLInputElement;
    const iName = el('input', { type: 'text', autocomplete: 'name', maxLength: 40, 'aria-label': 'Name' }) as HTMLInputElement;
    const iPass = el('input', { type: 'password', 'aria-label': 'Password' }) as HTMLInputElement;
    const note = (n: { tone: 'err' | 'ok'; text: string } | null) => { local = n; render(); };

    const next = (e: Event) => { e.preventDefault(); if (!looksLikeEmail(iEmail.value)) return note({ tone: 'err', text: L('Enter a valid email address.', 'সঠিক ইমেইল ঠিকানা দিন।') }); clearAuthMessages(); local = null; step = 'password'; render(); queueMicrotask(() => iPass.focus()); };
    const submit = async (e: Event) => {
        e.preventDefault(); local = null;
        if (!iPass.value) return note({ tone: 'err', text: L('Enter your password.', 'পাসওয়ার্ড দিন।') });
        if (mode === 'signup' && iPass.value.length < 6) return note({ tone: 'err', text: L('Password must be at least 6 characters.', 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।') });
        const ok = mode === 'signup' ? await emailSignUp(iEmail.value, iPass.value, iName.value.trim() || iEmail.value.split('@')[0]) : await emailSignIn(iEmail.value, iPass.value);
        if (ok) { iPass.value = ''; onDone(); }
    };

    function render() {
        const a = authState.get(), r = shell(), err = local?.tone === 'err' ? local.text : a.error, ok = local?.tone === 'ok' ? local.text : a.notice;
        iEmail.placeholder = L('Enter your email', 'আপনার ইমেইল লিখুন'); iName.placeholder = L('Your name (optional)', 'আপনার নাম (ঐচ্ছিক)');
        iPass.placeholder = mode === 'signup' ? L('Choose a password (6+ characters)', 'পাসওয়ার্ড বানান (৬+ অক্ষর)') : L('Password', 'পাসওয়ার্ড');
        iPass.type = showPw ? 'text' : 'password'; iPass.autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
        r.setAttribute('aria-label', L('Welcome', 'স্বাগতম'));
        const emailOk = looksLikeEmail(iEmail.value);
        const body = step === 'start'
            ? el('div', { class: 'card' },
                el('button', { type: 'button', class: 'btn', disabled: a.busy, on: { click: async () => { if (await googleSignIn()) onDone(); } } }, el('b', { text: 'G' }), a.busy ? L('Please wait…', 'অপেক্ষা করুন…') : L('Continue with Google', 'Google দিয়ে চালিয়ে যান')),
                el('div', { class: 'or', 'aria-hidden': 'true' }, L('OR', 'অথবা')),
                el('form', { novalidate: true, on: { submit: next } }, el('div', { class: 'grow' }, iEmail, el('button', { type: 'submit', class: 'arrow', 'aria-disabled': String(!emailOk), 'aria-label': L('Continue', 'চালিয়ে যান') }, '→'))))
            : el('form', { class: 'card', novalidate: true, on: { submit: (e: Event) => void submit(e) } },
                el('div', { class: 'row' }, el('button', { type: 'button', class: 'back', 'aria-label': L('Back', 'পেছনে'), on: { click: () => { step = 'start'; local = null; clearAuthMessages(); render(); } } }, '‹'),
                    el('div', { class: 'mode', role: 'group' }, ([['login', L('Log in', 'লগইন')], ['signup', L('Create account', 'অ্যাকাউন্ট খুলুন')]] as const).map(([m, label]) => el('button', { type: 'button', 'aria-pressed': String(mode === m), on: { click: () => { mode = m; local = null; clearAuthMessages(); render(); } } }, label)))),
                el('p', { text: iEmail.value }),
                mode === 'signup' ? iName : null,
                el('div', { class: 'grow' }, iPass, el('button', { type: 'button', class: 'link', style: 'position:absolute;right:4px;top:6px', 'aria-pressed': String(showPw), on: { click: () => { showPw = !showPw; render(); } } }, showPw ? L('HIDE', 'লুকান') : L('SHOW', 'দেখান'))),
                el('button', { type: 'submit', class: 'btn go', disabled: a.busy }, a.busy ? L('Please wait…', 'অপেক্ষা করুন…') : mode === 'signup' ? L('Create account', 'অ্যাকাউন্ট খুলুন') : L('Log in', 'লগইন')),
                mode === 'login' ? el('button', { type: 'button', class: 'link', disabled: a.busy, on: { click: async () => { if (!looksLikeEmail(iEmail.value)) return note({ tone: 'err', text: L('Enter a valid email address.', 'সঠিক ইমেইল ঠিকানা দিন।') }); await resetPassword(iEmail.value); } } }, L('Forgot password?', 'পাসওয়ার্ড ভুলে গেছেন?')) : null);
        clear(r);
        r.append(el('div', { class: 'wrap' }, brand(),
            el('div', {}, el('h1', { text: L('Trade with discipline.', 'নিয়ম মেনে ট্রেড করুন।') }), el('p', { class: 'sub', text: L('Real market data. Honest numbers. Risk first.', 'বাস্তব মার্কেট ডেটা। সৎ সংখ্যা। ঝুঁকি আগে।') }),
                el('div', { class: 'pills' }, [L('Pro charts', 'প্রো চার্ট'), L('No fake wins', 'ভুয়া জয় নয়'), L('AI assistant', 'AI সহকারী')].map((t) => el('span', { text: t })))),
            el('div', { class: 'col', style: 'display:flex;flex-direction:column;gap:12px' },
                el('h2', { style: 'margin:0;font-size:17px', text: step === 'password' ? (mode === 'signup' ? L('Create your account', 'অ্যাকাউন্ট খুলুন') : L('Welcome back', 'আবার স্বাগতম')) : L('Get started', 'শুরু করুন') }),
                body, err ? el('p', { class: 'note err', role: 'alert', text: err }) : null, ok ? el('p', { class: 'note ok', role: 'status', text: ok }) : null,
                el('button', { type: 'button', class: 'link', on: { click: onDone } }, `${L('Explore without an account', 'অ্যাকাউন্ট ছাড়াই ঘুরে দেখুন')} →`)),
            el('p', { class: 'fine' }, L('By continuing, you agree to the ', 'চালিয়ে গেলে আপনি '), el('button', { type: 'button', on: { click: openPolicy } }, L('Terms and Privacy Policy', 'শর্তাবলী ও গোপনীয়তা নীতিতে')),
                L(', and you understand that trading can lose money: nothing here is advice.', ' সম্মত হচ্ছেন, এবং বুঝছেন যে ট্রেডিংয়ে টাকা হারাতে পারে: এখানকার কিছুই পরামর্শ নয়।'))));
    }
    const offs = [lang.subscribe(render), authState.subscribe(() => { const ae = document.activeElement; if (!(ae instanceof HTMLInputElement) || !root?.contains(ae)) render(); })];
    iEmail.addEventListener('input', () => { local = null; const arrow = root?.querySelector('.arrow'); if (arrow) arrow.setAttribute('aria-disabled', String(!looksLikeEmail(iEmail.value))); });
    render();
    return () => { offs.forEach((f) => f()); };
}

// ── the page a reset / verify link opens ───────────────────────────────────
function mountActionLink(link: { mode: 'resetPassword' | 'verifyEmail'; code: string }): void {
    let state: 'checking' | 'form' | 'saving' | 'done' | 'error' = 'checking', email: string | null = null, msg = '';
    const iPass = el('input', { type: 'password', autocomplete: 'new-password', 'aria-label': 'New password' }) as HTMLInputElement;
    const finish = () => { try { history.replaceState(null, '', location.pathname); } catch { /* ignore */ } close(); };
    function render() {
        const r = shell();
        clear(r);
        iPass.placeholder = L('New password (6+ characters)', 'নতুন পাসওয়ার্ড (৬+ অক্ষর)');
        r.append(el('div', { class: 'wrap' }, brand(), el('div', { class: 'card' },
            el('h2', { text: link.mode === 'verifyEmail' ? L('Verify email', 'ইমেইল যাচাই') : L('Set a new password', 'নতুন পাসওয়ার্ড দিন') }),
            state === 'checking' ? el('p', { text: L('Checking the link…', 'লিংক দেখা হচ্ছে…') }) : null,
            state === 'form' ? [el('p', { text: email ?? '' }), iPass, el('button', { class: 'btn go', on: { click: async () => {
                if (iPass.value.length < 6) { msg = L('Password must be at least 6 characters.', 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।'); return render(); }
                state = 'saving'; msg = ''; render();
                try { await confirmPasswordReset(auth, link.code, iPass.value); msg = L('Your password was changed. Log in with the new password.', 'আপনার পাসওয়ার্ড বদলেছে। নতুন পাসওয়ার্ড দিয়ে লগইন করুন।'); state = 'done'; } catch (e) { msg = authErrorMessage((e as { code?: string })?.code) || L('This link is invalid or has expired.', 'এই লিংকটি ঠিক নেই বা মেয়াদ শেষ।'); state = 'error'; }
                render(); } } }, L('Save password', 'পাসওয়ার্ড সেভ')) ] : null,
            msg ? el('p', { class: `note ${state === 'error' ? 'err' : 'ok'}`, text: msg }) : null,
            state === 'done' || state === 'error' ? el('button', { class: 'btn', on: { click: finish } }, L('Continue', 'চালিয়ে যান')) : null)));
    }
    lang.subscribe(render);
    render();
    (async () => {
        try {
            if (link.mode === 'verifyEmail') { await applyActionCode(auth, link.code); msg = L('Your email is verified.', 'আপনার ইমেইল যাচাই হয়েছে।'); state = 'done'; }
            else { email = await verifyPasswordResetCode(auth, link.code); state = 'form'; }
        } catch (e) { msg = authErrorMessage((e as { code?: string })?.code) || L('This link is invalid or has expired.', 'এই লিংকটি ঠিক নেই বা মেয়াদ শেষ।'); state = 'error'; }
        render();
    })();
}

/** Decides, once auth has settled, whether the welcome is due. Call after startAuth(). */
export function startWelcome(openPolicy: () => void): void {
    const link = typeof location !== 'undefined' ? parseActionLink(location.search) : null;
    if (link) { mountActionLink(link); return; }
    let seen = readSeen(kv), gaveUp = false, prevSignedIn = false, unmount: (() => void) | null = null;
    const evaluate = () => {
        const a = authState.get(), signedIn = !!a.user;
        const act = nextAfterAuth(prevSignedIn, signedIn, a.loading);
        if (act === 'mark-seen') { markSeen(kv); seen = true; } else if (act === 'clear-seen') { clearSeen(kv); seen = false; }
        if (!a.loading) prevSignedIn = signedIn;
        const d = welcomeDecision({ seen, signedIn, authLoading: a.loading && !gaveUp, actionLink: false });
        if (d === 'show' && !unmount) unmount = mountWelcome(() => { markSeen(kv); seen = true; evaluate(); }, () => { markSeen(kv); seen = true; evaluate(); openPolicy(); });
        else if (d !== 'show' && unmount) { unmount(); unmount = null; close(); }
    };
    setTimeout(() => { gaveUp = true; evaluate(); }, 2500);   // Firebase unreachable: do not block the first screen forever
    authState.subscribe(evaluate);
    evaluate();
}
