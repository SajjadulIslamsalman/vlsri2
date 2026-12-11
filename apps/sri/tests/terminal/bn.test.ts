import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BN_MESSAGES } from '../../src/terminal/i18n/bn.ts';

const en = JSON.parse(readFileSync(new URL('../../../../src/locales/en.json', import.meta.url), 'utf8')) as Record<string, string>;
const names = (s: string) => new Set([...s.matchAll(/\{([a-zA-Z]+)\s*[,}]/g)].map((m) => m[1]));

test('every Bengali message overrides a real Vela message (no typo\'d keys that silently do nothing)', () => {
    const unknown = Object.keys(BN_MESSAGES).filter((k) => !(k in en));
    assert.deepEqual(unknown, []);
});

test('every Bengali message keeps exactly the placeholders of the English one', () => {
    for (const [k, v] of Object.entries(BN_MESSAGES)) {
        assert.deepEqual([...names(v)].sort(), [...names(en[k])].sort(), `${k}: "${v}" vs "${en[k]}"`);
    }
});

test('the pack is substantial and contains Bengali script, not placeholders for English', () => {
    assert.ok(Object.keys(BN_MESSAGES).length >= 250);
    const notBengali = Object.entries(BN_MESSAGES).filter(([, v]) => !/[\u0980-\u09FF]/.test(v) && !/^[A-Z0-9 ·,×.()/-]+$|^\{|^ETF$|^RTH/.test(v));
    assert.deepEqual(notBengali, []);
});
