import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demoTransport } from '../../src/server/demoTransport.ts';

const get = async (url: string) => { const r = await demoTransport({ url } as never); return { status: r.status, body: await r.json() as any }; };
const now = Math.floor(Date.now() / 1000);
const chart = (sym: string, interval: string, days: number) => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=${interval}&period1=${now - days * 86400}&period2=${now}`;

test('demo candles use the Yahoo shape and are internally consistent', async () => {
    const { status, body } = await get(chart('GC=F', '60m', 5));
    assert.equal(status, 200);
    const r = body.chart.result[0], q = r.indicators.quote[0];
    assert.ok(r.timestamp.length > 40);
    assert.equal(q.close.length, r.timestamp.length);
    for (let i = 0; i < r.timestamp.length; i++) {
        assert.ok(q.high[i] >= Math.max(q.open[i], q.close[i]) - 1e-9, `high @${i}`);
        assert.ok(q.low[i] <= Math.min(q.open[i], q.close[i]) + 1e-9, `low @${i}`);
        if (i) assert.ok(r.timestamp[i] > r.timestamp[i - 1], 'strictly increasing time');
    }
});

test('the same closed candle is identical on every request (the demo never repaints history)', async () => {
    const a = (await get(chart('GC=F', '15m', 3))).body.chart.result[0];
    const b = (await get(chart('GC=F', '15m', 3))).body.chart.result[0];
    const t = a.timestamp[Math.floor(a.timestamp.length / 2)];
    const i = a.timestamp.indexOf(t), j = b.timestamp.indexOf(t);
    assert.deepEqual([a.indicators.quote[0].open[i], a.indicators.quote[0].close[i]], [b.indicators.quote[0].open[j], b.indicators.quote[0].close[j]]);
});

test('weekday FX has no weekend candles, crypto trades 24/7', async () => {
    const fx = (await get(chart('EURUSD=X', '60m', 14))).body.chart.result[0].timestamp as number[];
    const cr = (await get(chart('BTC-USD', '60m', 14))).body.chart.result[0].timestamp as number[];
    assert.ok(fx.every((t) => { const d = new Date(t * 1000); return d.getUTCDay() !== 6; }), 'no FX candle on Saturday');
    assert.ok(cr.some((t) => new Date(t * 1000).getUTCDay() === 6), 'crypto has Saturday candles');
});

test('calendar and news come back labelled as demo; every other host is unreachable like a real outage', async () => {
    const cal = await get('https://nfs.faireconomy.media/ff_calendar_thisweek.json');
    assert.ok(Array.isArray(cal.body) && cal.body.length > 5);
    const news = await demoTransport({ url: 'https://news.google.com/rss/search?q=gold' } as never);
    assert.match(await news.text(), /\[Demo\]/);
    assert.equal((await get('https://api.binance.com/api/v3/ping')).status, 503);
    assert.equal((await get(chart('NOPE', '60m', 1))).status, 404);
});
