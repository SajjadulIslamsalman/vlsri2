// SRI Markets as one more Vela data provider: gold, silver, the main FX pairs and the three crypto
// pairs, served by the SRI server's /api/ohlc (closed candles + the forming candle). Vela's own
// providers (Binance, Coinbase, Hyperliquid) are untouched: this only adds symbols to the search.
// Remove the one `sri:` line in main.ts to switch it off.
import type { DataProvider, OHLCV, ProviderInfo, SymbolDescriptor } from '@luxalgo/vela/plugin';
import { fetchOhlc } from '../../services/api.ts';
import type { AssetSymbol, TimeframeLabel } from '../../types.ts';
import { SERVER_ASSETS } from '../../server/assets.ts';

/** Vela timeframe code -> SRI label */
const TF: Record<string, TimeframeLabel> = {
    '1': '1m', '5': '5m', '10': '10m', '15': '15m', '30': '30m', '60': '1h', '120': '2h', '180': '3h', '240': '4h', '360': '6h', '720': '12h',
    D: 'Daily', '1D': 'Daily', W: 'Weekly', '1W': 'Weekly',
};

const DESC: Record<string, string> = {
    XAUUSD: 'Gold / US Dollar', XAGUSD: 'Silver / US Dollar', BTCUSD: 'Bitcoin / US Dollar', ETHUSD: 'Ethereum / US Dollar', SOLUSD: 'Solana / US Dollar',
    EURUSD: 'Euro / US Dollar', GBPUSD: 'British Pound / US Dollar', USDJPY: 'US Dollar / Japanese Yen', AUDUSD: 'Australian Dollar / US Dollar',
    USDCAD: 'US Dollar / Canadian Dollar', GBPJPY: 'British Pound / Japanese Yen',
};
const KIND: Record<string, string> = { metal: 'commodity', forex: 'forex', crypto: 'crypto' };

export const isSriAsset = (t: string): t is AssetSymbol => Object.prototype.hasOwnProperty.call(SERVER_ASSETS, t);

export class SriProvider implements DataProvider {
    info(): ProviderInfo {
        return {
            name: 'sri',
            displayName: 'SRI Markets',
            capabilities: { enumerate: true, stream: true, symbolInfo: false },
            supportedTimeframes: Object.keys(TF),
        };
    }

    async listSymbols(): Promise<SymbolDescriptor[]> {
        return (Object.keys(SERVER_ASSETS) as AssetSymbol[]).map((t) => ({
            ticker: t,
            description: DESC[t] ?? t,
            type: KIND[SERVER_ASSETS[t].category] ?? 'forex',
            group: SERVER_ASSETS[t].category === 'metal' ? 'Metals' : SERVER_ASSETS[t].category === 'crypto' ? 'Crypto' : 'Forex',
            market: 'SRI',
            default: t === 'XAUUSD',
        }));
    }

    async getBars(ticker: string, timeframe: string, range: { from?: number; to?: number; limit?: number }): Promise<OHLCV[]> {
        const tf = TF[timeframe];
        if (!tf) throw new Error(`SRI Markets does not serve the ${timeframe} timeframe.`);
        if (!isSriAsset(ticker)) throw new Error(`SRI Markets has no symbol ${ticker}.`);
        const res = await fetchOhlc(ticker, tf, { limit: Math.min(Math.max(range.limit ?? 300, 10), 600) });
        const all = res.forming ? [...res.candles, res.forming] : res.candles;
        const bars: OHLCV[] = all.map((c) => ({ time: c.time * 1000, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }));
        return range.to != null ? bars.filter((b) => b.time <= (range.to as number)) : bars;
    }

    /** The server has no push feed for candles (Yahoo is polled), so the live bar is polled here: the last two bars every few seconds. */
    subscribe(ticker: string, timeframe: string, onBar: (bar: OHLCV) => void): () => void {
        let stopped = false;
        const tick = async () => {
            if (stopped) return;
            try {
                const bars = await this.getBars(ticker, timeframe, { limit: 10 });
                for (const b of bars.slice(-2)) if (!stopped) onBar(b);
            } catch { /* keep the last good bar; the next poll retries */ }
        };
        const id = setInterval(tick, 8000);
        return () => { stopped = true; clearInterval(id); };
    }
}
