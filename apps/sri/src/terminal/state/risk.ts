// The trader's discipline state (inputs, rules, today's log, funded-account numbers) as one store,
// saved on every change by SRI's own rulesStore. The "daily limit reached" alert lives here, not in
// the panel, so it fires even while the panel is closed.
import { dayStatus } from '../../services/riskCalc.ts';
import { dayKey, loadState, n, saveState, type RulesState } from '../../services/rulesStore.ts';
import { getPrefs } from '../../services/prefs.ts';
import { sendNotification } from '../../utils/notifications.ts';
import { createStore } from '../store.ts';
import { L } from '../lang.ts';

export const risk = createStore<RulesState>(loadState());
risk.subscribe(saveState);
export const patchRisk = (p: Partial<RulesState>): void => risk.set((s) => ({ ...s, ...p }));

let stopSentFor: string | null = null;
risk.subscribe((st) => {
    const today = dayKey();
    const trades = st.log.day === today ? st.log.usd : [];
    if (!trades.length || stopSentFor === today) return;
    const I = st.inputs;
    const s = dayStatus({ balance: n(I.balance), dailyLossPct: n(I.dailyLossPct), dailyTargetPct: n(I.dailyTargetPct), maxLossStreak: n(I.maxLossStreak) || 0, maxTrades: n(I.maxTrades) || 0, trades });
    if (s.state === 'STOP') {
        stopSentFor = today;
        if (getPrefs().alerts.risk) void sendNotification(L('⛔ Stop trading today', '⛔ আজ ট্রেড বন্ধ'), s.reasons[0] ?? L('Your daily limit is reached.', 'আজকের সীমা ছুঁয়েছে।'), `risk-${today}`);
    }
});
