import { BinanceProvider } from '@luxalgo/vela/providers/binance';
import { CoinbaseProvider } from '@luxalgo/vela/providers/coinbase';
import { HyperliquidProvider } from '@luxalgo/vela/providers/hyperliquid';
import { VelaWorkspace } from '@luxalgo/vela/workspace';
import { registerLocale } from '@luxalgo/vela/plugin';
import { BN_PACK } from './i18n/bn.ts';
import { lang } from './lang.ts';
import { registerSriTerminal } from './plugin.ts';
import { SriProvider } from './provider/sriProvider.ts';
import { authState, startAuth } from './state/auth.ts';
import { asset } from './state/market.ts';
import { startBackground } from './state/background.ts';
import { startEventWatch } from './state/events.ts';
import { startJournalWatch } from './state/journal.ts';
import { loadConfig } from './state/session.ts';
import { startLocalAi } from './state/localAi.ts';
import { startVoice } from './state/voice.ts';
import { startWelcome } from './panels/welcome.ts';
import { injectStyles } from './styles.ts';

async function boot(): Promise<void> {
    injectStyles();
    registerSriTerminal();
    registerLocale(BN_PACK);
    startAuth();
    startJournalWatch();
    startEventWatch();
    startVoice();
    startBackground();
    startWelcome(() => window.dispatchEvent(new CustomEvent('sri:open-panel', { detail: { id: 'sri.desk', tab: 'ABOUT' } })));
    startLocalAi();
    const cfg = await loadConfig();

    const ws = new VelaWorkspace('#app', {
        layout: '1',
        // Vela's own default market first; in demo mode (no internet) start on the synthetic SRI feed instead.
        symbol: cfg.demo ? 'sri:XAUUSD' : 'BTCUSDT',
        timeframe: '60',
        providers: {
            binance: () => new BinanceProvider(),
            coinbase: () => new CoinbaseProvider(),
            hyperliquid: () => new HyperliquidProvider(),
            sri: () => new SriProvider(), // gold, silver, FX: delete this line to switch SRI Markets off
        },
        live: true,
        theme: 'dark',
        autofocus: true,
        persist: true,
    });
    // one language switch for everything: SRI panels (My Desk -> Alerts) and Vela's own chrome
    ws.setLocale(lang.get() === 'bn' ? 'bn' : 'en');
    lang.subscribe((l) => ws.setLocale(l === 'bn' ? 'bn' : 'en'));
    (window as unknown as { __ws: VelaWorkspace }).__ws = ws;
    // debugging aid, off unless localStorage.sri_debug = '1': lets tests drive signed-in screens without a real login
    try { if (localStorage.getItem('sri_debug') === '1') (window as unknown as Record<string, unknown>).__sri = { authState, asset, lang }; } catch { /* storage blocked */ }
}

boot().catch((e) => {
    console.error('[SRI] failed to start', e);
    document.body.insertAdjacentHTML('beforeend', `<pre style="color:#f23645;padding:16px">SRI Terminal failed to start: ${String((e as Error)?.message ?? e)}</pre>`);
});
