// Trade journal: log a trade (or take one from your Risk plan), watch it resolve against real
// candles, and read your own numbers in R. Nothing here is invented: every result comes from the
// trades you logged and the candles that printed after them.
import type { SidePanelHandle, SidePanelHeader } from '@luxalgo/vela/plugin';
import type { WidgetContext } from '@luxalgo/vela/widget';
import { fetchPrices } from '../../services/api.ts';
import { rMultiple, totalR } from '../../services/journalLogic.ts';
import { n } from '../../services/rulesStore.ts';
import type { AssetSymbol, JournalRecord, TimeframeLabel } from '../../types.ts';
import { ago, clear, el, fmt, signed } from '../dom.ts';
import { L, lang } from '../lang.ts';
import { ASSETS, asset } from '../state/market.ts';
import { addRecord, journal, journalNote, newId, removeRecord, restoreRecord, setOutcome, syncState } from '../state/journal.ts';
import { risk } from '../state/risk.ts';
import { authState } from '../state/auth.ts';
import { badge, chip, empty, field, hero, panelRoot, stat } from '../ui.ts';

type Filter = 'ALL' | 'OPEN' | 'WIN' | 'LOSS' | 'ARCHIVED';
const TFS: TimeframeLabel[] = ['5m', '15m', '30m', '1h', '4h', 'Daily'];

export function mountJournal(_ctx: WidgetContext, body: HTMLElement, _header: SidePanelHeader): SidePanelHandle {
    const root = panelRoot(body);
    let filter: Filter = 'ALL', formOpen = false, err: string | null = null, confirmId: string | null = null;
    let fAsset: AssetSymbol = asset.get(), fTf: TimeframeLabel = '15m', fProb: JournalRecord['probabilityLabel'] = 'MEDIUM';
    const iEntry = el('input', { class: 'sri-input', inputMode: 'decimal', placeholder: '0.00' }) as HTMLInputElement;
    const iStop = el('input', { class: 'sri-input', inputMode: 'decimal', placeholder: '0.00' }) as HTMLInputElement;
    const iTp = el('input', { class: 'sri-input', inputMode: 'decimal', placeholder: '0.00' }) as HTMLInputElement;
    const iWhy = el('input', { class: 'sri-input', placeholder: L('Why this trade? (optional)', 'কেন এই ট্রেড? (ঐচ্ছিক)'), maxLength: 160 }) as HTMLInputElement;

    async function livePrice() {
        try { const p = (await fetchPrices()).prices[fAsset]?.price; if (p) { iEntry.value = String(p); } } catch { err = L('No live price right now. Type the entry.', 'এখন লাইভ প্রাইস নেই। এন্ট্রি লিখুন।'); render(); }
    }
    function fromRisk() {
        const I = risk.get().inputs;
        if (I.entry) iEntry.value = I.entry; if (I.stop) iStop.value = I.stop;
        if (I.symbol && (ASSETS as string[]).includes(I.symbol)) fAsset = I.symbol as AssetSymbol;
        const e = n(I.entry), s = n(I.stop), r = n(I.rr);
        if (Number.isFinite(e) && Number.isFinite(s) && r > 0) iTp.value = String(Number((e + (e > s ? 1 : -1) * Math.abs(e - s) * r).toFixed(5)));
        render();
    }
    function add() {
        const E = parseFloat(iEntry.value), S = parseFloat(iStop.value), T = parseFloat(iTp.value);
        if (![E, S, T].every(Number.isFinite)) { err = L('Enter the entry, stop-loss and take-profit prices.', 'এন্ট্রি, স্টপ-লস ও টেক-প্রফিট প্রাইস দিন।'); return render(); }
        if (!((T > E && S < E) || (T < E && S > E))) { err = L('The stop must be on the other side of the entry from the target.', 'স্টপ আর টার্গেট এন্ট্রির দুই দিকে হতে হবে।'); return render(); }
        err = null;
        addRecord({ id: newId(), asset: fAsset, timestamp: new Date(), timeframe: fTf, strategyConfluences: iWhy.value.trim() || 'Manual', entryPrice: E, stopLoss: S, takeProfit: T, probabilityLabel: fProb, outcome: 'PENDING' });
        iEntry.value = iStop.value = iTp.value = iWhy.value = ''; formOpen = false; render();
    }
    function exportCsv() {
        const rows = [['id', 'time', 'asset', 'timeframe', 'entry', 'stop', 'target', 'result', 'R', 'confluence'], ...journal.get().map((s) => [s.id, new Date(s.timestamp).toISOString(), s.asset, s.timeframe, s.entryPrice, s.stopLoss, s.takeProfit, s.isArchived ? 'ARCHIVED' : s.outcome, fmt(rMultiple(s), 2), `"${s.strategyConfluences.replace(/"/g, "'")}"`])];
        try { const url = URL.createObjectURL(new Blob([rows.map((r) => r.join(',')).join('\n')], { type: 'text/csv' })); const a = el('a', { href: url, download: 'sri-journal.csv' }); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000); } catch { /* download not available */ }
    }

    function render() {
        const list = journal.get();
        const live = list.filter((s) => !s.isArchived), resolved = live.filter((s) => s.outcome !== 'PENDING'), wins = resolved.filter((s) => s.outcome === 'WIN'), open = live.filter((s) => s.outcome === 'PENDING');
        const tr = totalR(resolved), winPct = resolved.length ? Math.round((wins.length / resolved.length) * 100) : null;
        const grossWin = wins.reduce((a, s) => a + rMultiple(s), 0), losses = resolved.length - wins.length;
        const pf = losses > 0 ? Math.round((grossWin / losses) * 100) / 100 : grossWin > 0 ? null : 0;
        const shown = list.filter((s) => (filter === 'ALL' ? !s.isArchived : filter === 'ARCHIVED' ? !!s.isArchived : s.isArchived ? false : filter === 'OPEN' ? s.outcome === 'PENDING' : s.outcome === filter));
        const user = authState.get().user, sync = syncState.get();
        clear(root);
        root.append(hero('sri-journal', L('Your trades, in R', 'আপনার ট্রেড, R-এ'), user ? (sync === 'ok' ? L('Backed up to your account', 'আপনার অ্যাকাউন্টে ব্যাকআপ আছে') : sync === 'syncing' ? L('Syncing…', 'সিঙ্ক হচ্ছে…') : sync === 'error' ? L('Backup unreachable, saved on this device', 'ব্যাকআপ যাচ্ছে না, এই ডিভাইসে সেভ আছে') : L('Saved on this device', 'এই ডিভাইসে সেভ আছে')) : L('Saved on this device. Sign in to back up.', 'এই ডিভাইসে সেভ আছে। ব্যাকআপে সাইন ইন করুন।'),
            el('button', { class: 'sri-btn sm ghost', title: L('Export CSV', 'CSV এক্সপোর্ট'), on: { click: exportCsv } }, '⭳')));
        root.append(el('div', { class: 'sri-grid2' },
            stat(L('Win rate', 'উইন রেট'), winPct == null ? '—' : `${winPct}%`, winPct == null ? '' : winPct >= 50 ? 'sri-up' : 'sri-warn'),
            stat(L('Total result', 'মোট ফল'), `${signed(tr, 2)}R`, tr > 0 ? 'sri-up' : tr < 0 ? 'sri-down' : ''),
            stat(L('Open', 'খোলা'), String(open.length), 'sri-warn'),
            stat(L('Profit factor', 'প্রফিট ফ্যাক্টর'), pf == null ? '∞' : resolved.length ? String(pf) : '—')));
        root.append(el('p', { class: 'sri-tiny sri-faint', text: L('Computed from your own resolved trades, in R. Open trades are checked against real closed candles; if one candle touches both stop and target, the stop counts first.', 'আপনার নিজের শেষ হওয়া ট্রেড থেকে R-এ হিসাব। খোলা ট্রেড আসল ক্লোজড ক্যান্ডেলে মেলানো হয়; এক ক্যান্ডেলে স্টপ ও টার্গেট দুটোই ছুঁলে স্টপ আগে ধরা হয়।') }));
        if (journalNote.get()) root.append(el('div', { class: 'sri-card warn sri-small', text: journalNote.get() }));

        const form = el('div', { class: 'sri-card' }, el('div', { class: 'sri-row sri-between' }, el('h3', { text: L('Log a trade', 'ট্রেড লগ করুন') }), el('button', { class: 'sri-btn sm ghost', on: { click: () => { formOpen = !formOpen; render(); } } }, formOpen ? '−' : '+')));
        if (formOpen) {
            form.append(
                el('div', { class: 'sri-chips' }, ASSETS.map((a) => chip(a, a === fAsset, () => { fAsset = a; render(); }))),
                el('div', { class: 'sri-chips' }, TFS.map((t) => chip(t, t === fTf, () => { fTf = t; render(); })), (['HIGH', 'MEDIUM', 'LOW'] as const).map((p) => chip(p, p === fProb, () => { fProb = p; render(); }))),
                el('div', { class: 'sri-grid2' }, field(L('Entry', 'এন্ট্রি'), iEntry), field(L('Stop-loss', 'স্টপ-লস'), iStop), field(L('Take-profit', 'টেক-প্রফিট'), iTp), field(L('Reason', 'কারণ'), iWhy)),
                el('div', { class: 'sri-row sri-wrap' }, el('button', { class: 'sri-btn sm', on: { click: livePrice } }, `↻ ${L('Live price', 'লাইভ প্রাইস')}`), el('button', { class: 'sri-btn sm', on: { click: fromRisk } }, `⚖ ${L('From Risk plan', 'রিস্ক প্ল্যান থেকে')}`)),
                ...(err ? [el('p', { class: 'sri-small sri-warn', role: 'alert', text: err })] : []),
                el('button', { class: 'sri-btn primary block', on: { click: add } }, L('Add to journal', 'জার্নালে যোগ করুন')));
        }
        root.append(form);

        const counts: Array<[Filter, string, number]> = [['ALL', L('All', 'সব'), live.length], ['OPEN', L('Open', 'খোলা'), open.length], ['WIN', L('Win', 'জয়'), wins.length], ['LOSS', L('Loss', 'হার'), losses], ['ARCHIVED', L('Archived', 'আর্কাইভ'), list.length - live.length]];
        root.append(el('div', { class: 'sri-chips' }, counts.map(([id, label, c]) => chip(`${label} ${c}`, filter === id, () => { filter = id; render(); }))));
        if (!shown.length) root.append(empty(L('Nothing here', 'এখানে কিছু নেই'), L('Log a trade above and it will resolve itself against real candles.', 'উপরে একটা ট্রেড লগ করুন, আসল ক্যান্ডেলে মিলিয়ে নিজে থেকেই ফল ঠিক হবে।')));
        for (const s of shown) {
            const r = rMultiple(s);
            root.append(el('div', { class: 'sri-card' },
                el('div', { class: 'sri-row sri-between' },
                    el('div', { class: 'sri-row sri-wrap' }, el('b', { class: 'sri-bright', text: s.asset }), badge(s.timeframe), badge(s.probabilityLabel, s.probabilityLabel === 'HIGH' ? 'brand' : ''), s.isArchived ? badge(L('ARCHIVED', 'আর্কাইভ')) : null),
                    s.outcome === 'PENDING' ? badge(L('OPEN', 'খোলা'), 'warn') : badge(`${s.outcome === 'WIN' ? L('WIN', 'জয়') : L('LOSS', 'হার')} ${signed(r, 2)}R`, s.outcome === 'WIN' ? 'up' : 'down')),
                el('div', { class: 'sri-grid2', style: 'grid-template-columns:repeat(3,1fr)' }, [[L('Entry', 'এন্ট্রি'), s.entryPrice, ''], [L('Stop', 'স্টপ'), s.stopLoss, 'sri-down'], [L('Target', 'টার্গেট'), s.takeProfit, 'sri-up']].map(([k, v, c]) => el('div', { class: 'sri-col', style: 'gap:1px' }, el('span', { class: 'sri-tiny sri-muted', text: String(k) }), el('b', { class: String(c), text: String(v) })))),
                el('div', { class: 'sri-small sri-muted', text: s.strategyConfluences }),
                el('div', { class: 'sri-row sri-between' }, el('span', { class: 'sri-tiny sri-faint', text: `${ago(new Date(s.timestamp).getTime())} ${L('ago', 'আগে')}` }),
                    el('div', { class: 'sri-row' },
                        s.isArchived ? el('button', { class: 'sri-btn sm', on: { click: () => restoreRecord(s.id) } }, L('Restore', 'ফিরিয়ে আনুন')) : null,
                        s.outcome === 'PENDING' && !s.isArchived ? [el('button', { class: 'sri-btn sm', on: { click: () => setOutcome(s.id, 'WIN') } }, `✓ ${L('Win', 'জয়')}`), el('button', { class: 'sri-btn sm danger', on: { click: () => setOutcome(s.id, 'LOSS') } }, `✗ ${L('Loss', 'হার')}`)] : null,
                        confirmId === s.id ? el('button', { class: 'sri-btn sm danger', on: { click: () => { removeRecord(s.id); confirmId = null; } } }, L('Delete?', 'মুছবেন?')) : el('button', { class: 'sri-btn sm ghost', title: L('Delete', 'মুছুন'), on: { click: () => { confirmId = s.id; render(); } } }, '🗑')))));
        }
    }
    const offs = [lang.subscribe(render), journal.subscribe(() => { if (!root.contains(document.activeElement) || document.activeElement === document.body) render(); }), journalNote.subscribe(render), syncState.subscribe(render), authState.subscribe(render)];
    render();
    return { destroy: () => { offs.forEach((f) => f()); root.remove(); } };
}
