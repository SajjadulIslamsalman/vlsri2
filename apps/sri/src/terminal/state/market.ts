// The asset every panel talks about. It follows the chart (crypto pairs and SRI symbols map onto the
// 11 assets the SRI engine, news and risk tools know); picking an asset in a panel moves the chart too.
import { SERVER_ASSETS } from '../../server/assets.ts';
import type { AssetSymbol } from '../../types.ts';
import { createStore } from '../store.ts';

export const ASSETS = Object.keys(SERVER_ASSETS) as AssetSymbol[];
export const asset = createStore<AssetSymbol>('XAUUSD');

const CRYPTO = ['BTC', 'ETH', 'SOL'];

/** 'BTCUSDT' | 'BTC-USD' | 'sri:XAUUSD' | 'XAUUSD=X' | 'EUR/USD' -> an SRI asset, or null when the chart shows something SRI has no model for. */
export function assetFromTicker(raw: string): AssetSymbol | null {
    const t = raw.split(':').pop()!.toUpperCase().replace(/[-/_.=\s]/g, '').replace(/X$/, (m) => (raw.toUpperCase().includes('=X') ? '' : m));
    if ((ASSETS as string[]).includes(t)) return t as AssetSymbol;
    for (const b of CRYPTO) if (t === `${b}USDT` || t === `${b}USDC` || t === `${b}PERP`) return `${b}USD` as AssetSymbol;
    return null;
}

/** The ticker the chart should switch to for an asset: crypto on Vela's own real-time feed, the rest on SRI Markets. */
export function tickerForAsset(a: AssetSymbol): string {
    return SERVER_ASSETS[a].category === 'crypto' ? `${a.slice(0, -3)}USDT` : `sri:${a}`;
}

export const assetKind = (a: AssetSymbol): 'metal' | 'forex' | 'crypto' => SERVER_ASSETS[a].category;
