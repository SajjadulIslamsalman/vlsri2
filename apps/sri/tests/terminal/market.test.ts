import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ASSETS, assetFromTicker, tickerForAsset } from '../../src/terminal/state/market.ts';

test('chart tickers map onto SRI assets', () => {
    assert.equal(assetFromTicker('XAUUSD'), 'XAUUSD');
    assert.equal(assetFromTicker('sri:XAUUSD'), 'XAUUSD');
    assert.equal(assetFromTicker('BTCUSDT'), 'BTCUSD');
    assert.equal(assetFromTicker('coinbase:BTC-USD'), 'BTCUSD');
    assert.equal(assetFromTicker('ETHUSDT'), 'ETHUSD');
    assert.equal(assetFromTicker('SOLUSDC'), 'SOLUSD');
    assert.equal(assetFromTicker('EURUSD=X'), 'EURUSD');
    assert.equal(assetFromTicker('EUR/USD'), 'EURUSD');
});

test('symbols SRI has no model for map to null, never to a guess', () => {
    for (const t of ['AAPL', 'DOGEUSDT', 'SPX', '', 'sri:', 'BTCUSDTX']) assert.equal(assetFromTicker(t), null, t);
});

test('every asset round-trips: the ticker the chart switches to maps back to the same asset', () => {
    assert.equal(ASSETS.length, 11);
    for (const a of ASSETS) assert.equal(assetFromTicker(tickerForAsset(a)), a, a);
});

test('crypto stays on Vela’s real-time feed, the rest uses SRI Markets', () => {
    assert.equal(tickerForAsset('BTCUSD'), 'BTCUSDT');
    assert.equal(tickerForAsset('XAUUSD'), 'sri:XAUUSD');
    assert.equal(tickerForAsset('GBPJPY'), 'sri:GBPJPY');
});
