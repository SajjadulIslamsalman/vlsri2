// Small building blocks every panel shares, so the panels read as one product.
import { config } from './state/session.ts';
import { el, type Kids } from './dom.ts';
import { ICONS } from './icons.ts';
import { ASSETS, asset } from './state/market.ts';
import type { AssetSymbol } from '../types.ts';

export function panelRoot(body: HTMLElement, cls = ''): HTMLElement {
    const root = el('div', { class: `sri ${cls}`.trim() });
    body.appendChild(root);
    return root;
}

export function hero(icon: string, title: string, sub: string, ...extra: Kids): HTMLElement {
    const mark = el('span', { class: 'mark' });
    mark.innerHTML = ICONS[icon] ?? '';
    return el('div', { class: 'sri-hero' }, mark, el('div', { class: 'sri-grow' }, el('b', { text: title }), el('small', { text: sub })), ...extra);
}

export function seg<T extends string>(items: Array<[T, string]>, value: T, onChange: (v: T) => void): HTMLElement {
    return el('div', { class: 'sri-seg', role: 'tablist' }, items.map(([v, label]) =>
        el('button', { type: 'button', role: 'tab', 'aria-pressed': String(v === value), on: { click: () => onChange(v) } }, label)));
}

export function chip(label: string, on: boolean, onClick: () => void, title?: string): HTMLElement {
    return el('button', { type: 'button', class: 'sri-chip', 'aria-pressed': String(on), title, on: { click: onClick } }, label);
}

export function badge(text: string, tone: '' | 'up' | 'down' | 'warn' | 'brand' = ''): HTMLElement {
    return el('span', { class: `sri-badge ${tone}`.trim(), text });
}

export function empty(title: string, sub?: string, ...actions: Kids): HTMLElement {
    return el('div', { class: 'sri-empty' }, el('b', { text: title }), sub ? el('span', { text: sub }) : null, ...actions);
}

export function skeletons(n = 4): HTMLElement {
    return el('div', { class: 'sri-col' }, Array.from({ length: n }, () => el('div', { class: 'sri-skel' })));
}

export function field(label: string, input: HTMLElement, hint?: string): HTMLElement {
    return el('label', { class: 'sri-field' }, el('span', { text: label }), input, hint ? el('small', { class: 'sri-faint', text: hint }) : null);
}

export function toggle(checked: boolean, onChange: (v: boolean) => void, label?: string): HTMLElement {
    const b = el('button', { type: 'button', class: 'sri-switch', role: 'switch', 'aria-checked': String(checked), 'aria-label': label ?? 'toggle' });
    b.addEventListener('click', () => { const v = b.getAttribute('aria-checked') !== 'true'; b.setAttribute('aria-checked', String(v)); onChange(v); });
    return b;
}

export function stat(label: string, value: string, tone = ''): HTMLElement {
    return el('div', { class: 'sri-stat' }, el('small', { text: label }), el('b', { class: tone, text: value }));
}

/** The loud, permanent marker shown while the server runs on synthetic demo data. */
export function demoNote(): HTMLElement | null {
    return config.get().demo ? el('span', { class: 'sri-demo', title: 'Synthetic data (SRI_DEMO_DATA=1). Never trade on it.' }, 'DEMO DATA') : null;
}

/** Asset picker used by every asset-aware panel: it moves the shared selection (and the chart with it). */
export function assetChips(current: AssetSymbol, onPick: (a: AssetSymbol) => void, all = ASSETS): HTMLElement {
    return el('div', { class: 'sri-chips' }, all.map((a) => chip(a, a === current, () => { asset.set(a); onPick(a); })));
}
