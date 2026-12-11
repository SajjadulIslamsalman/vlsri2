// Tiny DOM helpers shared by every SRI panel. No framework: a panel is plain DOM, rendered into
// the side-panel body Vela hands to `registerSidePanel`'s `mount`.
export type Child = Node | string | number | null | undefined | false;
export type Kids = Array<Child | Child[]>;
type Handler = (e: any) => void;
export interface Attrs {
    class?: string;
    style?: string;
    text?: string;
    on?: Record<string, Handler>;
    [k: string]: unknown;
}

function apply(n: Element, attrs?: Attrs | null): void {
    if (!attrs) return;
    for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') n.setAttribute('class', String(v));
        else if (k === 'style') (n as HTMLElement).style.cssText = String(v);
        else if (k === 'text') n.textContent = String(v);
        else if (k === 'on') for (const [ev, fn] of Object.entries(v as Record<string, Handler>)) n.addEventListener(ev, fn);
        else if (!(n instanceof SVGElement) && k in n && k !== 'list') (n as unknown as Record<string, unknown>)[k] = v;
        else n.setAttribute(k, v === true ? '' : String(v));
    }
}

export function append(parent: Node, kids: Kids): void {
    for (const c of kids.flat() as Child[]) {
        if (c == null || c === false) continue;
        parent.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
    }
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs | null, ...kids: Kids): HTMLElementTagNameMap[K] {
    const n = document.createElement(tag);
    apply(n, attrs);
    append(n, kids);
    return n;
}

export function svgEl(tag: string, attrs?: Attrs | null, ...kids: Kids): SVGElement {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    apply(n, attrs);
    append(n, kids);
    return n;
}

export function clear(n: Node): void {
    while (n.firstChild) n.removeChild(n.firstChild);
}

export function replace(n: Node, ...kids: Kids): void {
    clear(n);
    append(n, kids);
}

// ── formatting ──────────────────────────────────────────────────────────────
export const fmt = (x: number | null | undefined, d = 2): string =>
    x == null || !Number.isFinite(x) ? '—' : x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
export const money = (x: number | null | undefined, d = 2): string =>
    x == null || !Number.isFinite(x) ? '—' : `${x < 0 ? '−' : ''}$${Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
export const signed = (x: number, d = 2): string => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}`;
export const pad2 = (n: number): string => String(n).padStart(2, '0');

export function ago(ms: number, now = Date.now()): string {
    const s = Math.max(0, Math.round((now - ms) / 1000));
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    return `${Math.floor(s / 86400)}d`;
}
