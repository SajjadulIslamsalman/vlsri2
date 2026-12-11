// Risk & Rules: the discipline desk. Today (go / careful / no-go verdict, trade log, mood, cool-down),
// Plan (position size, day plan, challenge simulation), Rules (personal checklist + limits) and
// Funded (read a prop firm's rules, turn them into dollars). All numbers come from SRI's own
// riskCalc/rulesStore, so every result matches the original app.
import type { SidePanelHandle, SidePanelHeader } from '@luxalgo/vela/plugin';
import type { WidgetContext } from '@luxalgo/vela/widget';
import { getAppFetch } from '../../data/runtime.ts';
import { fetchPrices } from '../../services/api.ts';
import {
    challengePlan, dayPlan, dayStatus, positionSize, round, simulate, targetPlan, valuePerUnit, type FundedRules,
} from '../../services/riskCalc.ts';
import { MOODS, dayKey, lastDays, n, type Inputs, type Mood, type RulesState } from '../../services/rulesStore.ts';
import { getUserKey } from '../../services/userKey.ts';
import type { AssetSymbol } from '../../types.ts';
import { dayBars, fan, meter, ring, sparkline } from '../charts.ts';
import { append, clear, el, fmt, money, pad2, signed, type Child } from '../dom.ts';
import { L, lang } from '../lang.ts';
import { ASSETS, asset } from '../state/market.ts';
import { patchRisk, risk } from '../state/risk.ts';
import { badge, chip, empty, field, hero, panelRoot, seg } from '../ui.ts';

type Tab = 'TODAY' | 'PLAN' | 'RULES' | 'FUNDED';
const BLANK: FundedRules = {
    firm: null, planName: null, steps: null, accountSizes: [], accountSize: null, profitTargetPct: null, phase2TargetPct: null, dailyLossPct: null, maxDrawdownPct: null,
    drawdownType: 'unknown', minTradingDays: null, maxTradingDays: null, profitSplitPct: null, newsRule: null, weekendRule: null, consistencyRule: null, otherRules: [],
};
const SESSIONS = [
    { id: 'SYD', en: 'Sydney', bn: 'সিডনি', from: 22, to: 7 }, { id: 'TKY', en: 'Tokyo', bn: 'টোকিও', from: 0, to: 9 },
    { id: 'LDN', en: 'London', bn: 'লন্ডন', from: 7, to: 16 }, { id: 'NYC', en: 'New York', bn: 'নিউ ইয়র্ক', from: 12, to: 21 },
];
const isOpen = (h: number, s: { from: number; to: number }) => (s.from < s.to ? h >= s.from && h < s.to : h >= s.from || h < s.to);
const MOOD_ICON: Record<Mood, string> = { calm: '😌', ok: '🙂', rushed: '😬', tired: '🥱', angry: '😡' };
const MOOD_LABEL: Record<Mood, [string, string]> = { calm: ['Calm', 'শান্ত'], ok: ['OK', 'ঠিক আছে'], rushed: ['Rushed', 'তাড়াহুড়ো'], tired: ['Tired', 'ক্লান্ত'], angry: ['Angry', 'রাগ'] };
const tone = (v: number): string => (v > 0 ? 'sri-up' : v < 0 ? 'sri-down' : '');

interface View { el: HTMLElement; update(): void; dispose?(): void }

/** An input that writes into RulesState.inputs without re-rendering the field being typed in. */
function numField(label: string, key: keyof Inputs, suffix?: string, placeholder?: string): HTMLElement {
    const input = el('input', { class: 'sri-input', inputMode: 'decimal', autocomplete: 'off', placeholder: placeholder ?? '', value: risk.get().inputs[key] });
    input.addEventListener('input', () => risk.set((s) => ({ ...s, inputs: { ...s.inputs, [key]: input.value } })));
    risk.subscribe((s) => { if (document.activeElement !== input && input.value !== s.inputs[key]) input.value = s.inputs[key]; });
    return field(suffix ? `${label} (${suffix})` : label, input);
}

const resultCard = (title: string, rows: Array<[string, string, string?]>, extra?: Child): HTMLElement =>
    el('div', { class: 'sri-card' }, el('h3', { text: title }),
        el('dl', { class: 'sri-kv' }, rows.flatMap(([k, v, t]) => [el('dt', { text: k }), el('dd', { class: t ?? '', text: v })])), extra);

const problem = (text: string): HTMLElement => el('p', { class: 'sri-small sri-warn', role: 'alert', text });

// ── TODAY ───────────────────────────────────────────────────────────────────────────────────────
function todayView(): View {
    const root = el('div', { class: 'sri-col' });
    const custom = el('input', { class: 'sri-input', inputMode: 'decimal', placeholder: L('P/L in $ (e.g. 25 or -10)', 'লাভ/লস $ (যেমন 25 বা -10)') });
    let now = Date.now();

    const addTrade = (usd: number) => {
        if (!Number.isFinite(usd)) return;
        const st = risk.get(), I = st.inputs, today = dayKey();
        const todays = st.log.day === today ? st.log.usd : [];
        const next = [...todays, round(usd)].slice(-200);
        const cool = n(I.cooldownMin) > 0 && usd < 0 ? { cooldownUntil: Date.now() + Math.min(600, n(I.cooldownMin)) * 60_000 } : {};
        patchRisk({ log: { day: today, usd: next }, pnlDays: { ...st.pnlDays, [today]: round(next.reduce((a, b) => a + b, 0)) }, ...cool });
    };
    const undo = () => {
        const st = risk.get(), today = dayKey();
        const next = (st.log.day === today ? st.log.usd : []).slice(0, -1);
        patchRisk({ log: { day: today, usd: next }, pnlDays: { ...st.pnlDays, [today]: round(next.reduce((a, b) => a + b, 0)) }, cooldownUntil: 0 });
    };

    function update() {
        const st = risk.get(), I = st.inputs, today = dayKey();
        const day = dayPlan({ balance: n(I.balance), riskPct: n(I.riskPct), dailyLossPct: n(I.dailyLossPct), rr: n(I.rr), winRatePct: n(I.winRatePct) });
        const todays = st.log.day === today ? st.log.usd : [];
        const status = dayStatus({ balance: n(I.balance), dailyLossPct: n(I.dailyLossPct), dailyTargetPct: n(I.dailyTargetPct), maxLossStreak: n(I.maxLossStreak) || 0, maxTrades: n(I.maxTrades) || 0, trades: todays });
        const riskUsd = day.ok ? day.v.riskPerTrade : 0;
        const winUsd = day.ok ? round(riskUsd * n(I.rr)) : 0;
        const mood = st.mood.day === today ? st.mood.v : null;
        const coolLeft = Math.max(0, st.cooldownUntil - now);
        const coolTxt = `${pad2(Math.floor(coolLeft / 60000))}:${pad2(Math.floor((coolLeft % 60000) / 1000))}`;
        const ticked = new Set<string>(st.checks.day === today ? st.checks.ids : []);
        const doneCount = st.rules.filter((r) => ticked.has(r.id)).length;
        const rulesPct = st.rules.length ? (doneCount / st.rules.length) * 100 : 100;
        const budgetPct = status.lossLimit > 0 ? Math.max(0, 100 - status.lossUsedPct) : 100;
        const readiness = status.state === 'STOP' ? 0 : Math.round(Math.max(0, Math.min(100, budgetPct * 0.5 + rulesPct * 0.35 + Math.max(0, 100 - status.streak * 35) * 0.15)));
        const moodPenalty = mood === 'angry' ? 40 : mood === 'rushed' || mood === 'tired' ? 18 : 0;
        const ready = coolLeft > 0 ? Math.min(readiness, 20) : Math.max(0, readiness - moodPenalty);
        const blockers: string[] = [], warns: string[] = [];
        if (status.state === 'STOP') blockers.push(L("Today's limit is reached", 'আজকের সীমা ছুঁয়েছে'));
        if (coolLeft > 0) blockers.push(L(`Cool-down after a loss: ${coolTxt}`, `হারের পর বিরতি: ${coolTxt}`));
        if (mood === 'angry') blockers.push(L('You feel angry. Do not trade now', 'রাগ হচ্ছে। এখন ট্রেড নয়'));
        if (st.rules.length && doneCount < st.rules.length) warns.push(L(`${st.rules.length - doneCount} rule(s) not ticked`, `${st.rules.length - doneCount}টা রুল টিক হয়নি`));
        if (mood === 'rushed' || mood === 'tired') warns.push(L('You feel rushed or tired', 'তাড়াহুড়ো বা ক্লান্ত লাগছে'));
        if (mood == null) warns.push(L('Check how you feel', 'নিজের মেজাজ বেছে নিন'));
        if (status.streak >= 1 && status.state !== 'STOP') warns.push(L(`${status.streak} loss(es) in a row`, `টানা ${status.streak}টা হার`));
        const verdict = blockers.length ? 'NO' : warns.length ? 'CAREFUL' : 'GO';
        const vTone = verdict === 'NO' ? 'bad' : verdict === 'CAREFUL' ? 'warn' : 'good';
        const vColor = verdict === 'NO' ? 'var(--vela-down,#f23645)' : verdict === 'CAREFUL' ? '#f5a524' : 'var(--vela-up,#089981)';
        const vWord = verdict === 'NO' ? L('NO-GO', 'ট্রেড নয়') : verdict === 'CAREFUL' ? L('CAREFUL', 'সাবধানে') : L('GO', 'যেতে পারেন');
        const hr = new Date(now).getUTCHours();
        const open = SESSIONS.filter((x) => isOpen(hr, x));
        const days14 = Array.from({ length: 14 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - (13 - i)); return st.pnlDays[dayKey(d)] ?? null; });
        const rec = days14.filter((v): v is number => v != null);
        const cum: number[] = []; todays.reduce((a, v) => { cum.push(round(a + v)); return a + v; }, 0);
        const totalR = riskUsd > 0 ? round(status.pnl / riskUsd, 2) : null;

        clear(root);
        root.append(
            el('div', { class: `sri-card ${vTone}` },
                el('div', { class: 'sri-row', style: 'gap:14px' }, ring(ready, vColor, vWord, L('readiness', 'প্রস্তুতি')),
                    el('div', { class: 'sri-col sri-grow', style: 'gap:6px' },
                        el('div', { class: 'sri-row sri-wrap' }, badge(status.state === 'STOP' ? L('STOP', 'থামুন') : status.state === 'CAUTION' ? L('CAUTION', 'সাবধান') : L('SAFE', 'নিরাপদ'), status.state === 'STOP' ? 'down' : status.state === 'CAUTION' ? 'warn' : 'up'), coolLeft > 0 ? badge(`⏱ ${coolTxt}`, 'warn') : null),
                        ...[...blockers.map((t) => el('div', { class: 'sri-small sri-down', text: `⛔ ${t}` })), ...warns.map((t) => el('div', { class: 'sri-small sri-warn', text: `• ${t}` })), ...status.reasons.map((t) => el('div', { class: 'sri-small sri-muted', text: t }))],
                        verdict === 'GO' ? el('div', { class: 'sri-small sri-up', text: L('All clear. Trade your plan.', 'সব ঠিক আছে। প্ল্যান মেনে ট্রেড করুন।') }) : null))),
            el('div', { class: 'sri-grid2' },
                el('div', { class: 'sri-stat' }, el('small', { text: L('P/L today', 'আজকের লাভ/লস') }), el('b', { class: tone(status.pnl), text: `${money(status.pnl)}${totalR != null ? ` · ${signed(totalR, 2)}R` : ''}` })),
                el('div', { class: 'sri-stat' }, el('small', { text: L('Trades', 'ট্রেড') }), el('b', { text: `${status.count}  ` }, el('span', { class: 'sri-small sri-muted', text: `${status.wins}W / ${status.losses}L` })))),
            el('div', { class: 'sri-card' },
                meter(L('Loss budget left', 'লস বাজেট বাকি'), budgetPct, budgetPct > 50 ? 'up' : budgetPct > 25 ? 'warn' : 'down', status.lossLimit > 0 ? `${money(status.remaining)} / ${money(status.lossLimit)}` : '—'),
                meter(L('Rules ticked', 'রুল টিক'), rulesPct, '', `${doneCount}/${st.rules.length}`),
                meter(L('Loss streak', 'টানা হার'), Math.max(0, 100 - status.streak * 35), status.streak >= 2 ? 'down' : status.streak === 1 ? 'warn' : 'up', String(status.streak)),
                status.targetPct != null ? meter(`${L('Daily target', 'দৈনিক টার্গেট')} ${money(status.targetAmount)}`, status.targetPct, 'up', `${Math.round(status.targetPct)}%`) : null),
            el('div', { class: 'sri-card' }, el('h3', { text: L('Log a trade', 'ট্রেড লগ করুন') }),
                el('div', { class: 'sri-grid2' },
                    el('button', { class: 'sri-btn', disabled: !(riskUsd > 0), on: { click: () => addTrade(winUsd) } }, `✓ ${L('Win', 'জয়')} ${winUsd ? `+${money(winUsd)}` : ''}`),
                    el('button', { class: 'sri-btn danger', disabled: !(riskUsd > 0), on: { click: () => addTrade(-riskUsd) } }, `✗ ${L('Loss', 'হার')} ${riskUsd ? `−${money(riskUsd)}` : ''}`)),
                el('div', { class: 'sri-row' }, el('div', { class: 'sri-grow' }, custom),
                    el('button', { class: 'sri-btn primary', on: { click: () => { const v = Number(custom.value.replace(/,/g, '')); if (Number.isFinite(v) && v !== 0) { addTrade(v); custom.value = ''; } } } }, L('Add', 'যোগ')),
                    el('button', { class: 'sri-btn ghost', disabled: !todays.length, on: { click: undo } }, '↶')),
                !(riskUsd > 0) ? el('p', { class: 'sri-tiny sri-faint', text: L('Set balance and risk % in Plan to enable one-tap win/loss.', 'এক-ট্যাপ জয়/হার চালু করতে Plan-এ ব্যালেন্স ও রিস্ক % দিন।') }) : null,
                cum.length ? sparkline(cum) : null),
            el('div', { class: 'sri-card' }, el('h3', { text: L('How do you feel?', 'আপনার মেজাজ কেমন?') }),
                el('div', { class: 'sri-chips' }, MOODS.map((m) => chip(`${MOOD_ICON[m]} ${MOOD_LABEL[m][lang.get() === 'bn' ? 1 : 0]}`, mood === m, () => patchRisk({ mood: { day: today, v: m } }))))),
            el('div', { class: 'sri-card' }, el('div', { class: 'sri-row sri-between' }, el('h3', { text: L('Sessions open now (UTC)', 'এখন খোলা সেশন (UTC)') }), open.length >= 2 && isOpen(hr, SESSIONS[2]) && isOpen(hr, SESSIONS[3]) ? badge(L('London × New York overlap', 'লন্ডন × নিউ ইয়র্ক ওভারল্যাপ'), 'brand') : null),
                el('div', { class: 'sri-chips' }, SESSIONS.map((s) => badge(`${isOpen(hr, s) ? '●' : '○'} ${lang.get() === 'bn' ? s.bn : s.en}`, isOpen(hr, s) ? 'up' : '')))),
            el('div', { class: 'sri-card' }, el('div', { class: 'sri-row sri-between' }, el('h3', { text: L('Last 14 days', 'শেষ ১৪ দিন') }), rec.length ? el('b', { class: tone(rec.reduce((a, b) => a + b, 0)), text: money(round(rec.reduce((a, b) => a + b, 0))) }) : null),
                rec.length ? [dayBars(days14), el('p', { class: 'sri-tiny sri-faint', text: `${rec.filter((v) => v > 0).length} ${L('green days of', 'সবুজ দিন, মোট')} ${rec.length}` })] : el('p', { class: 'sri-small sri-muted', text: L('Log trades to build your 14-day picture.', 'আপনার ১৪ দিনের ছবি বানাতে ট্রেড লগ করুন।') })));
    }
    const timer = setInterval(() => { now = Date.now(); if (risk.get().cooldownUntil > now - 2000) update(); }, 1000);
    const off = risk.subscribe(update);
    update();
    return { el: root, update, dispose: () => { clearInterval(timer); off(); } };
}

// ── PLAN ────────────────────────────────────────────────────────────────────────────────────────
function planView(): View {
    const root = el('div', { class: 'sri-col' });
    const results = el('div', { class: 'sri-col' });
    const sym = el('div', { class: 'sri-chips' });
    const slider = el('input', { type: 'range', min: '0.1', max: '3', step: '0.05', class: 'sri-grow', 'aria-label': 'risk per trade' }) as HTMLInputElement;
    slider.value = String(Math.min(3, Math.max(0.1, n(risk.get().inputs.riskPct) || 0.1)));
    slider.addEventListener('input', () => risk.set((s) => ({ ...s, inputs: { ...s.inputs, riskPct: String(round(Number(slider.value), 2)) } })));

    async function pickSymbol(a: AssetSymbol) {
        asset.set(a);
        let price = n(risk.get().inputs.entry);
        if (!Number.isFinite(price) || price <= 0) { try { price = (await fetchPrices()).prices[a]?.price ?? 0; } catch { price = 0; } }
        patchRisk({ inputs: { ...risk.get().inputs, symbol: a, valuePerUnit: String(round(valuePerUnit(a, price || 1), 2)) } });
    }
    async function fillEntry() {
        try {
            const p = (await fetchPrices()).prices[risk.get().inputs.symbol as AssetSymbol]?.price;
            if (p) patchRisk({ inputs: { ...risk.get().inputs, entry: String(p) } });
        } catch { /* no live price: the user types it */ }
    }

    function renderChips() {
        clear(sym);
        const cur = risk.get().inputs.symbol;
        sym.append(...ASSETS.map((a) => chip(a, a === cur, () => pickSymbol(a))));
    }

    function update() {
        const I = risk.get().inputs;
        renderChips();
        if (document.activeElement !== slider) slider.value = String(Math.min(3, Math.max(0.1, n(I.riskPct) || 0.1)));
        const day = dayPlan({ balance: n(I.balance), riskPct: n(I.riskPct), dailyLossPct: n(I.dailyLossPct), rr: n(I.rr), winRatePct: n(I.winRatePct) });
        const size = positionSize({ balance: n(I.balance), riskPct: n(I.riskPct), entry: n(I.entry), stop: n(I.stop), valuePerUnit: n(I.valuePerUnit), lotStep: n(I.lotStep) || 0.01 });
        const tgt = targetPlan({ balance: n(I.balance), targetPct: n(I.targetPct), riskPct: n(I.riskPct), rr: n(I.rr), winRatePct: n(I.winRatePct) });
        const riskN = n(I.riskPct), ddN = n(I.maxDdPct);
        const sim = simulate({ riskPct: riskN, rr: n(I.rr), winRatePct: n(I.winRatePct), targetPct: n(I.targetPct), maxDdPct: ddN });
        const lossesToBlow = riskN > 0 && riskN < 100 && ddN > 0 && ddN < 100 ? Math.ceil(Math.log(1 - ddN / 100) / Math.log(1 - riskN / 100) - 1e-9) : null;
        const streakRows = riskN > 0 && riskN < 100 ? [1, 2, 3, 4, 5, 6].map((k) => ({ k, pct: round((1 - Math.pow(1 - riskN / 100, k)) * 100, 2) })) : [];
        const growth = n(I.growthPct), bal = n(I.balance);
        const growRows = Number.isFinite(growth) && growth > -100 && growth <= 100 && bal > 0 ? [1, 3, 6, 12, 24].map((m) => ({ m, v: round(bal * Math.pow(1 + growth / 100, m), 0) })) : [];
        const entryN = n(I.entry), stopN = n(I.stop);

        clear(results);
        append(results, [
            day.ok ? resultCard(L('Day plan', 'দিনের প্ল্যান'), [
                [L('Risk per trade', 'প্রতি ট্রেডে রিস্ক'), money(day.v.riskPerTrade)], [L('Daily loss limit', 'দৈনিক লস সীমা'), money(day.v.dailyLossLimit), 'sri-down'],
                [L('Losses before you stop', 'থামার আগে হার'), String(day.v.lossesBeforeStop)], [L('Break-even win rate', 'ব্রেক-ইভেন উইন রেট'), `${fmt(day.v.breakevenWinRatePct, 1)}%`],
                [L('Expectancy', 'প্রত্যাশা'), `${signed(day.v.expectancyR, 2)}R`, tone(day.v.expectancyR)], [L('Expected per trade', 'প্রতি ট্রেডে প্রত্যাশিত'), money(day.v.expectedPerTrade), tone(day.v.expectedPerTrade)],
                [L('Chance to hit the limit today', 'আজ সীমা ছোঁয়ার সম্ভাবনা'), `${fmt(day.v.stopOutChancePct, 1)}%`],
            ]) : problem(day.reason),
            size.ok ? resultCard(L('Position size', 'পজিশন সাইজ'), [
                [L('Lots (rounded down)', 'লট (নিচে রাউন্ড)'), String(size.v.lotsRounded), 'sri-bright'], [L('Money at risk', 'ঝুঁকির অর্থ'), money(size.v.actualRisk), 'sri-down'],
                [L('Target risk', 'লক্ষ্য ঝুঁকি'), money(size.v.riskAmount)], [L('Stop distance', 'স্টপ দূরত্ব'), String(size.v.stopDistance)],
            ], Number.isFinite(entryN) && Number.isFinite(stopN) ? el('div', { class: 'sri-col', style: 'gap:4px' }, [1, 2, 3].map((k) => {
                const price = round(entryN + (entryN > stopN ? 1 : -1) * Math.abs(entryN - stopN) * k, 5);
                return el('div', { class: 'sri-row sri-between sri-small' }, el('span', { class: 'sri-muted', text: `${k}R ${L('target', 'টার্গেট')}` }), el('span', {}, el('b', { class: 'sri-bright', text: String(price) }), el('span', { class: 'sri-up', text: `  +${money(size.v.actualRisk * k)}` })));
            })) : undefined) : (I.entry || I.stop) ? problem(size.reason) : null,
            resultCard(L('Reaching the target', 'টার্গেটে পৌঁছানো'), tgt.ok ? [
                [L('Profit to make', 'যে লাভ করতে হবে'), money(tgt.v.targetAmount), 'sri-up'], [L('Winners needed', 'দরকারি জয়'), String(tgt.v.winsNeeded)],
                [L('Trades at your win rate', 'আপনার উইন রেটে ট্রেড'), tgt.v.tradesNeeded != null ? String(tgt.v.tradesNeeded) : L('never (negative edge)', 'কখনো নয় (নেগেটিভ এজ)'), tgt.v.tradesNeeded == null ? 'sri-down' : ''],
            ] : [[L('Check', 'দেখুন'), tgt.reason]],
            sim.ok ? el('div', { class: 'sri-col' },
                fan(sim.v.p10, sim.v.p50, sim.v.p90, (bal * n(I.targetPct)) / 100 || 1, (bal * ddN) / 100 || 1),
                el('div', { class: 'sri-row sri-wrap' }, badge(`${L('Pass', 'পাস')} ${fmt(sim.v.passPct, 1)}%`, 'up'), badge(`${L('Fail', 'ফেল')} ${fmt(sim.v.failPct, 1)}%`, 'down'), badge(`${L('Unfinished', 'অসমাপ্ত')} ${fmt(sim.v.unfinishedPct, 1)}%`), sim.v.medianTradesToPass ? badge(`${L('Median', 'মিডিয়ান')} ${sim.v.medianTradesToPass} ${L('trades', 'ট্রেড')}`) : null),
                el('p', { class: 'sri-tiny sri-faint', text: L('A simulation of your own numbers, not a prediction of the market.', 'আপনার নিজের সংখ্যার সিমুলেশন, বাজারের ভবিষ্যদ্বাণী নয়।') })) : undefined),
            lossesToBlow != null ? el('div', { class: 'sri-card' }, el('div', { class: 'sri-row sri-between' }, el('span', { class: 'sri-muted', text: L('Losses in a row to hit max drawdown', 'টানা কত হারে ড্রডাউন সীমা') }), el('b', { class: 'sri-down', text: String(lossesToBlow) })),
                el('div', { class: 'sri-row sri-wrap sri-small sri-muted', style: 'gap:4px 12px' }, streakRows.map((r) => el('span', {}, `${r.k}×: `, el('b', { class: 'sri-bright', text: `−${r.pct}%` }))))) : null,
            growRows.length ? el('div', { class: 'sri-card' }, el('h3', { text: L('If you grow steadily', 'ধারাবাহিকভাবে বাড়লে') }), el('dl', { class: 'sri-kv' }, growRows.flatMap((r) => [el('dt', { text: `${r.m} ${L('mo', 'মাস')}` }), el('dd', { text: money(r.v, 0) })]))) : null]);
    }

    root.append(
        el('div', { class: 'sri-card' }, el('h3', { text: L('Account & risk', 'অ্যাকাউন্ট ও রিস্ক') }),
            el('div', { class: 'sri-grid2' }, numField(L('Balance', 'ব্যালেন্স'), 'balance', '$'), numField(L('Daily loss limit', 'দৈনিক লস সীমা'), 'dailyLossPct', '%'), numField(L('Reward : risk', 'রিওয়ার্ড : রিস্ক'), 'rr', 'R'), numField(L('Win rate', 'উইন রেট'), 'winRatePct', '%')),
            el('div', { class: 'sri-row' }, el('span', { class: 'sri-small sri-muted', text: L('Risk per trade', 'প্রতি ট্রেডে রিস্ক') }), slider, numField('', 'riskPct', '%'))),
        el('div', { class: 'sri-card' }, el('h3', { text: L('Position size', 'পজিশন সাইজ') }), sym,
            el('div', { class: 'sri-grid2' }, numField(L('Entry', 'এন্ট্রি'), 'entry'), numField(L('Stop-loss', 'স্টপ-লস'), 'stop'), numField(L('$ per 1.0 move, 1 lot', '১ লটে ১.০ মুভে $'), 'valuePerUnit'), numField(L('Lot step', 'লট স্টেপ'), 'lotStep')),
            el('button', { class: 'sri-btn sm', on: { click: fillEntry } }, `↻ ${L('Use live price as entry', 'লাইভ প্রাইস এন্ট্রিতে বসান')}`)),
        el('div', { class: 'sri-card' }, el('h3', { text: L('Challenge & growth', 'চ্যালেঞ্জ ও গ্রোথ') }),
            el('div', { class: 'sri-grid2' }, numField(L('Profit target', 'প্রফিট টার্গেট'), 'targetPct', '%'), numField(L('Max drawdown', 'সর্বোচ্চ ড্রডাউন'), 'maxDdPct', '%'), numField(L('Monthly return aim', 'মাসিক রিটার্ন লক্ষ্য'), 'growthPct', '%'))),
        results);
    const off = risk.subscribe(update);
    update();
    return { el: root, update, dispose: off };
}

// ── RULES ───────────────────────────────────────────────────────────────────────────────────────
function rulesView(): View {
    const root = el('div', { class: 'sri-col' });
    const list = el('div', { class: 'sri-col' });
    const addInput = el('input', { class: 'sri-input', placeholder: L('Add a rule of your own…', 'নিজের একটা রুল যোগ করুন…'), maxLength: 200 }) as HTMLInputElement;
    let editing: string | null = null;

    const commit = (rules: RulesState['rules'], ids: string[]) => {
        const st = risk.get(), today = dayKey();
        const keep = ids.filter((x) => rules.some((r) => r.id === x));
        const history = { ...st.history, [today]: { done: keep.length, total: rules.length } };
        const keys = Object.keys(history).sort().slice(-60);
        patchRisk({ rules, checks: { day: today, ids: keep }, history: Object.fromEntries(keys.map((k) => [k, history[k]])) });
    };
    const addRule = () => {
        const text = addInput.value.trim(); if (!text) return;
        const st = risk.get(), today = dayKey();
        commit([...st.rules, { id: `u${Date.now().toString(36)}`, text: text.slice(0, 200) }].slice(0, 40), st.checks.day === today ? st.checks.ids : []);
        addInput.value = '';
    };
    addInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addRule(); });

    function update() {
        const st = risk.get(), today = dayKey();
        const ticked = new Set<string>(st.checks.day === today ? st.checks.ids : []);
        clear(list);
        for (const r of st.rules) {
            const on = ticked.has(r.id);
            const box = el('button', { class: 'sri-switch', role: 'checkbox', 'aria-checked': String(on), 'aria-label': L('Followed today', 'আজ মেনেছি'), on: { click: () => { const s = new Set(ticked); on ? s.delete(r.id) : s.add(r.id); commit(st.rules, [...s]); } } });
            const text = editing === r.id
                ? (() => { const i = el('input', { class: 'sri-input', value: r.text, maxLength: 200 }) as HTMLInputElement; i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { editing = null; patchRisk({ rules: risk.get().rules.map((x) => (x.id === r.id ? { ...x, text: i.value.slice(0, 200) } : x)) }); } }); queueMicrotask(() => i.focus()); return i; })()
                : el('span', { class: `sri-grow ${on ? 'sri-muted' : 'sri-bright'}`, style: on ? 'text-decoration:line-through' : '', text: r.text });
            list.append(el('div', { class: 'sri-card', style: 'flex-direction:row;align-items:center;gap:10px;padding:8px 10px' }, box, text,
                el('button', { class: 'sri-btn sm ghost', title: L('Edit', 'এডিট'), on: { click: () => { editing = editing === r.id ? null : r.id; update(); } } }, '✎'),
                el('button', { class: 'sri-btn sm ghost', title: L('Delete', 'মুছুন'), on: { click: () => commit(st.rules.filter((x) => x.id !== r.id), [...ticked].filter((x) => x !== r.id)) } }, '✕')));
        }
        if (!st.rules.length) list.append(empty(L('No rules yet', 'এখনো কোনো রুল নেই'), L('Write the rules you keep breaking.', 'যে রুলগুলো বারবার ভাঙেন, সেগুলো লিখুন।')));
        const week = lastDays(st.history, today, 7);
        weekEl.replaceChildren(el('h3', { text: L('Rules followed, last 7 days', 'গত ৭ দিনে রুল মানা') }),
            el('div', { class: 'sri-row', style: 'gap:6px;align-items:flex-end;height:54px' }, week.map((d) => el('div', { class: 'sri-grow sri-col', style: 'gap:3px;align-items:center', title: `${d.day}: ${d.pct ?? '—'}%` },
                el('div', { style: `width:100%;border-radius:4px;height:${Math.max(3, ((d.pct ?? 0) / 100) * 40)}px;background:${d.pct == null ? 'var(--vela-border,#2f3547)' : d.pct >= 80 ? 'var(--vela-up,#089981)' : d.pct >= 50 ? '#f5a524' : 'var(--vela-down,#f23645)'}` }),
                el('span', { class: 'sri-tiny sri-faint', text: d.day.slice(-2) })))));
    }
    const weekEl = el('div', { class: 'sri-card' });
    root.append(list, el('div', { class: 'sri-row' }, el('div', { class: 'sri-grow' }, addInput), el('button', { class: 'sri-btn primary', on: { click: addRule } }, '+')), weekEl,
        el('div', { class: 'sri-card' }, el('h3', { text: L('Hard limits', 'কঠিন সীমা') }),
            el('div', { class: 'sri-grid2' }, numField(L('Stop after losses in a row', 'টানা কত হারে থামবেন'), 'maxLossStreak'), numField(L('Max trades a day (0 = none)', 'দিনে সর্বোচ্চ ট্রেড (০ = নেই)'), 'maxTrades'), numField(L('Daily profit target', 'দৈনিক প্রফিট টার্গেট'), 'dailyTargetPct', '%', '—'), numField(L('Cool-down after a loss (0 = off)', 'হারের পর বিরতি (০ = বন্ধ)'), 'cooldownMin', 'min'))));
    const off = risk.subscribe(update);
    update();
    return { el: root, update, dispose: off };
}

// ── FUNDED ──────────────────────────────────────────────────────────────────────────────────────
function fundedView(): View {
    const root = el('div', { class: 'sri-col' });
    const urlInput = el('input', { class: 'sri-input', type: 'url', placeholder: 'https://…', value: risk.get().fundedUrl }) as HTMLInputElement;
    urlInput.addEventListener('input', () => risk.set((s) => ({ ...s, fundedUrl: urlInput.value })));
    let reading = false, readErr: string | null = null, source: string | null = null, edit = false;

    async function read() {
        readErr = null; source = null;
        const url = risk.get().fundedUrl.trim();
        if (!url) { readErr = L('Paste the website link first.', 'আগে ওয়েবসাইটের লিংক বসান।'); return update(); }
        if (!getUserKey()) { readErr = L('Reading a website needs your free GEMINI_API_KEY. Save it in My Desk. You can also type the numbers by hand.', 'ওয়েবসাইট পড়তে আপনার বিনামূল্যের GEMINI_API_KEY লাগবে। My Desk-এ সেভ করুন। চাইলে নিজে সংখ্যা লিখতেও পারেন।'); return update(); }
        reading = true; update();
        try {
            const res = await getAppFetch()('/api/rules/read', { method: 'POST', headers: { 'content-type': 'application/json', 'x-gemini-key': getUserKey() || '' }, body: JSON.stringify({ url }) });
            const j = (await res.json().catch(() => null)) as { success?: boolean; plans?: FundedRules[]; rules?: FundedRules; sourceUrl?: string; error?: string } | null;
            const list: FundedRules[] = Array.isArray(j?.plans) && j!.plans!.length ? j!.plans! : j?.rules ? [j.rules] : [];
            if (j?.success && list.length) { patchRisk({ plans: list, planIdx: 0, funded: { ...BLANK, ...list[0] } }); source = String(j.sourceUrl || ''); }
            else readErr = String(j?.error || L('The website could not be read.', 'ওয়েবসাইটটা পড়া গেল না।'));
        } catch { readErr = L('Cannot reach the server. Check your internet.', 'সার্ভারে পৌঁছানো যাচ্ছে না। ইন্টারনেট দেখুন।'); }
        reading = false; update();
    }

    function update() {
        const st = risk.get();
        const f = st.funded ?? BLANK;
        const cp = challengePlan(f);
        const has = st.funded != null && !!(f.accountSize || f.profitTargetPct || f.dailyLossPct || f.maxDrawdownPct || f.newsRule || f.otherRules.length);
        const setF = (p: Partial<FundedRules>) => patchRisk({ funded: { ...f, ...p } });
        const numF = (k: 'accountSize' | 'profitTargetPct' | 'phase2TargetPct' | 'dailyLossPct' | 'maxDrawdownPct' | 'minTradingDays' | 'profitSplitPct') => (v: string) => { const x = v.trim() === '' ? null : Number(v.replace(/,/g, '')); setF({ [k]: x != null && Number.isFinite(x) ? x : null } as Partial<FundedRules>); };
        const stepsLabel = (p: FundedRules) => (p.steps === 0 ? L('Instant', 'ইনস্ট্যান্ট') : p.steps ? `${p.steps}-${L('Step', 'স্টেপ')}` : L('Account', 'অ্যাকাউন্ট'));
        const applyToCalc = () => {
            const next: Inputs = { ...st.inputs };
            if (f.accountSize) next.balance = String(f.accountSize);
            if (f.dailyLossPct) next.dailyLossPct = String(round(f.dailyLossPct * 0.6, 2));
            if (f.profitTargetPct) next.targetPct = String(f.profitTargetPct);
            if (f.maxDrawdownPct) next.maxDdPct = String(f.maxDrawdownPct);
            if (cp.suggestedRiskPct) next.riskPct = String(cp.suggestedRiskPct);
            patchRisk({ inputs: next });
        };
        const row = (label: string, value: number | null, onCommit: (v: string) => void, suffix?: string) => {
            const i = el('input', { class: 'sri-input', inputMode: 'decimal', value: value != null ? String(value) : '' }) as HTMLInputElement;
            i.addEventListener('change', () => onCommit(i.value));
            return field(suffix ? `${label} (${suffix})` : label, i);
        };
        const keep = urlInput.parentElement; void keep;
        clear(root);
        root.append(
            el('div', { class: 'sri-card' }, el('h3', { text: L('Read a firm’s rules', 'ফার্মের রুল পড়ুন') }),
                el('p', { class: 'sri-small sri-muted', text: L('Paste the firm’s rules page. SRI reads the numbers (account size, targets, drawdown) and turns them into dollars. Check them against the firm’s own page.', 'ফার্মের রুলস পেজের লিংক বসান। SRI সংখ্যাগুলো (অ্যাকাউন্ট সাইজ, টার্গেট, ড্রডাউন) পড়ে ডলারে বদলে দেবে। ফার্মের নিজের পেজের সাথে মিলিয়ে নিন।') }),
                urlInput,
                el('div', { class: 'sri-row' }, el('button', { class: 'sri-btn primary sri-grow', disabled: reading, on: { click: read } }, reading ? L('Reading…', 'পড়ছি…') : L('Read rules', 'রুল পড়ুন')), el('button', { class: 'sri-btn ghost', title: L('Edit numbers', 'সংখ্যা এডিট'), on: { click: () => { edit = !edit; update(); } } }, '⚙')),
                readErr ? problem(readErr) : null, source ? el('p', { class: 'sri-tiny sri-faint', text: `${L('Source', 'সোর্স')}: ${source}` }) : null));
        if (st.plans.length > 1) root.append(el('div', { class: 'sri-chips' }, st.plans.map((p, i) => chip(`${p.planName || p.firm || L('Plan', 'প্ল্যান')} · ${stepsLabel(p)}${p.accountSize ? ` · ${p.accountSize >= 1000 ? `${round(p.accountSize / 1000, 1)}K` : p.accountSize}` : ''}`, i === st.planIdx, () => patchRisk({ planIdx: i, funded: { ...BLANK, ...st.plans[i] } })))));
        if (edit || (!has && st.funded)) root.append(el('div', { class: 'sri-card' }, el('h3', { text: L('Numbers', 'সংখ্যা') }), el('div', { class: 'sri-grid2' },
            row(L('Account size', 'অ্যাকাউন্ট সাইজ'), f.accountSize, numF('accountSize'), '$'), row(L('Profit target', 'প্রফিট টার্গেট'), f.profitTargetPct, numF('profitTargetPct'), '%'),
            row(L('Daily loss limit', 'দৈনিক লস সীমা'), f.dailyLossPct, numF('dailyLossPct'), '%'), row(L('Max drawdown', 'সর্বোচ্চ ড্রডাউন'), f.maxDrawdownPct, numF('maxDrawdownPct'), '%'),
            row(L('Min trading days', 'ন্যূনতম ট্রেডিং দিন'), f.minTradingDays, numF('minTradingDays')), row(L('Profit split', 'প্রফিট ভাগ'), f.profitSplitPct, numF('profitSplitPct'), '%'))));
        if (has) {
            root.append(resultCard(`${f.firm || L('Funded account', 'ফান্ডেড অ্যাকাউন্ট')}${f.planName ? ` · ${f.planName}` : ''}`, [
                [L('Account size', 'অ্যাকাউন্ট সাইজ'), f.accountSize ? money(f.accountSize, 0) : '—'], [L('Profit target', 'প্রফিট টার্গেট'), f.profitTargetPct != null ? `${f.profitTargetPct}%${cp.profitTargetAmount ? ` · ${money(cp.profitTargetAmount, 0)}` : ''}` : '—', 'sri-up'],
                [L('Daily loss limit', 'দৈনিক লস সীমা'), f.dailyLossPct != null ? `${f.dailyLossPct}%${cp.dailyLossAmount ? ` · ${money(cp.dailyLossAmount, 0)}` : ''}` : '—', 'sri-down'], [L('Max drawdown', 'সর্বোচ্চ ড্রডাউন'), f.maxDrawdownPct != null ? `${f.maxDrawdownPct}% ${f.drawdownType !== 'unknown' ? `(${f.drawdownType})` : ''}${cp.maxLossAmount ? ` · ${money(cp.maxLossAmount, 0)}` : ''}` : '—', 'sri-down'],
                [L('Min trading days', 'ন্যূনতম ট্রেডিং দিন'), f.minTradingDays != null ? String(f.minTradingDays) : '—'], [L('Profit split', 'প্রফিট ভাগ'), f.profitSplitPct != null ? `${f.profitSplitPct}%` : '—'],
            ]));
            root.append(el('div', { class: 'sri-card' }, el('h3', { text: L('Your safe plan', 'আপনার নিরাপদ প্ল্যান') }),
                el('dl', { class: 'sri-kv' }, [el('dt', { text: L('Suggested risk per trade', 'প্রস্তাবিত ঝুঁকি/ট্রেড') }), el('dd', { text: cp.suggestedRiskPct != null ? `${cp.suggestedRiskPct}%` : '—' }), el('dt', { text: L('Daily target to finish on time', 'সময়মতো শেষ করতে দৈনিক টার্গেট') }), el('dd', { text: cp.perDayTargetPct != null ? `${cp.perDayTargetPct}%` : '—' })]),
                ...cp.notes.map((t) => el('p', { class: 'sri-small sri-muted', text: `• ${t}` })),
                el('button', { class: 'sri-btn primary', on: { click: applyToCalc } }, L('Use in my calculator', 'আমার ক্যালকুলেটরে ব্যবহার করুন'))));
            const rules = [f.newsRule && [L('News rule', 'নিউজ রুল'), f.newsRule], f.weekendRule && [L('Weekend rule', 'উইকএন্ড রুল'), f.weekendRule], f.consistencyRule && [L('Consistency rule', 'কনসিসটেন্সি রুল'), f.consistencyRule]].filter(Boolean) as string[][];
            if (rules.length || f.otherRules.length) root.append(el('div', { class: 'sri-card' }, el('h3', { text: L('Other rules to respect', 'যেসব রুল মানতে হবে') }), ...rules.map(([k, v]) => el('p', { class: 'sri-small' }, el('b', { class: 'sri-bright', text: `${k}: ` }), v)), ...f.otherRules.map((t) => el('p', { class: 'sri-small sri-muted', text: `• ${t}` }))));
        } else if (!st.funded) root.append(empty(L('No funded account yet', 'এখনো কোনো ফান্ডেড অ্যাকাউন্ট নেই'), L('Read a firm’s rules page above, or type the numbers by hand with ⚙.', 'উপরে ফার্মের রুলস পেজ পড়ান, অথবা ⚙ দিয়ে হাতে সংখ্যা লিখুন।')));
    }
    update();
    return { el: root, update };
}

// ── panel ───────────────────────────────────────────────────────────────────────────────────────
export function mountRisk(_ctx: WidgetContext, body: HTMLElement, _header: SidePanelHeader): SidePanelHandle {
    const root = panelRoot(body);
    let tab: Tab = 'TODAY';
    let view: View | null = null;
    const content = el('div', { class: 'sri-col' });

    function show() {
        view?.dispose?.();
        view = ({ TODAY: todayView, PLAN: planView, RULES: rulesView, FUNDED: fundedView } as Record<Tab, () => View>)[tab]();
        clear(content); content.append(view.el);
    }
    function render() {
        clear(root);
        root.append(hero('sri-risk', L('Discipline desk', 'ডিসিপ্লিন ডেস্ক'), L('Trade only when the numbers say you can.', 'সংখ্যা যখন বলে, তখনই ট্রেড করুন।')),
            seg<Tab>([['TODAY', L('Today', 'আজ')], ['PLAN', L('Plan', 'প্ল্যান')], ['RULES', L('Rules', 'রুলস')], ['FUNDED', L('Funded', 'ফান্ডেড')]], tab, (t) => { tab = t; render(); }), content);
        show();
    }
    const offLang = lang.subscribe(render);
    render();
    return { destroy: () => { view?.dispose?.(); offLang(); root.remove(); } };
}
