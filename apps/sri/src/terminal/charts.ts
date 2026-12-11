// Dependency-free SVG charts for the panels (a handful of simple shapes, themed through currentColor / tokens).
import { svgEl } from './dom.ts';

export function sparkline(values: number[], opts: { w?: number; h?: number; zero?: boolean } = {}): SVGElement {
    const w = opts.w ?? 300, h = opts.h ?? 70, pad = 6;
    const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, width: '100%', height: h, preserveAspectRatio: 'none', role: 'img' });
    const pts = values.length ? [0, ...values] : [0, 0];
    const lo = Math.min(0, ...pts), hi = Math.max(0, ...pts), span = hi - lo || 1;
    const x = (i: number) => pad + (i * (w - pad * 2)) / Math.max(1, pts.length - 1);
    const y = (v: number) => h - pad - ((v - lo) / span) * (h - pad * 2);
    svg.append(svgEl('line', { x1: pad, x2: w - pad, y1: y(0), y2: y(0), stroke: 'var(--vela-border,#2f3547)', 'stroke-dasharray': '3 4' }));
    const last = pts[pts.length - 1];
    const color = last >= 0 ? 'var(--vela-up,#089981)' : 'var(--vela-down,#f23645)';
    const d = pts.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
    svg.append(svgEl('path', { d: `${d}L${x(pts.length - 1).toFixed(1)},${y(0)}L${x(0)},${y(0)}Z`, fill: color, opacity: '0.12' }));
    svg.append(svgEl('path', { d, fill: 'none', stroke: color, 'stroke-width': '2', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    svg.append(svgEl('circle', { cx: x(pts.length - 1), cy: y(last), r: 3.2, fill: color }));
    return svg;
}

/** The 10th-90th percentile band and the median of simulated account paths. */
export function fan(p10: number[], p50: number[], p90: number[], target: number, dd: number): SVGElement {
    const w = 300, h = 120, pad = 8;
    const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, width: '100%', height: h, preserveAspectRatio: 'none', role: 'img' });
    const lo = Math.min(-dd * 1.15, ...p10), hi = Math.max(target * 1.15, ...p90), span = hi - lo || 1;
    const n = p50.length;
    const x = (i: number) => pad + (i * (w - pad * 2)) / Math.max(1, n - 1);
    const y = (v: number) => h - pad - ((v - lo) / span) * (h - pad * 2);
    const line = (a: number[]) => a.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
    const band = `${line(p90)}${[...p10].reverse().map((v, i) => `L${x(n - 1 - i).toFixed(1)},${y(v).toFixed(1)}`).join('')}Z`;
    svg.append(svgEl('line', { x1: pad, x2: w - pad, y1: y(target), y2: y(target), stroke: 'var(--vela-up,#089981)', 'stroke-dasharray': '4 4', opacity: '0.7' }));
    svg.append(svgEl('line', { x1: pad, x2: w - pad, y1: y(-dd), y2: y(-dd), stroke: 'var(--vela-down,#f23645)', 'stroke-dasharray': '4 4', opacity: '0.7' }));
    svg.append(svgEl('line', { x1: pad, x2: w - pad, y1: y(0), y2: y(0), stroke: 'var(--vela-border,#2f3547)' }));
    svg.append(svgEl('path', { d: band, fill: 'var(--vela-accent,#2962ff)', opacity: '0.18' }));
    svg.append(svgEl('path', { d: line(p50), fill: 'none', stroke: 'var(--vela-accent,#2962ff)', 'stroke-width': '2' }));
    return svg;
}

/** Signed daily bars (last N days); `null` = nothing recorded that day. */
export function dayBars(vals: Array<number | null>): SVGElement {
    const w = 300, h = 64, bw = w / vals.length;
    const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, width: '100%', height: h, preserveAspectRatio: 'none', role: 'img' });
    const max = Math.max(1, ...vals.map((v) => Math.abs(v ?? 0)));
    svg.append(svgEl('line', { x1: 0, x2: w, y1: h / 2, y2: h / 2, stroke: 'var(--vela-border,#2f3547)' }));
    vals.forEach((v, i) => {
        if (v == null) { svg.append(svgEl('rect', { x: i * bw + bw * 0.3, y: h / 2 - 1, width: bw * 0.4, height: 2, fill: 'var(--vela-border,#2f3547)' })); return; }
        const bh = Math.max(2, (Math.abs(v) / max) * (h / 2 - 3));
        svg.append(svgEl('rect', { x: i * bw + bw * 0.15, y: v >= 0 ? h / 2 - bh : h / 2, width: bw * 0.7, height: bh, rx: 2, fill: v >= 0 ? 'var(--vela-up,#089981)' : 'var(--vela-down,#f23645)' }));
    });
    return svg;
}

export function ring(pct: number, color: string, centre: string, sub: string, size = 120): SVGElement {
    const r = size / 2 - 9, c = 2 * Math.PI * r, p = Math.max(0, Math.min(100, pct));
    const svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, role: 'img' });
    svg.append(svgEl('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: 'var(--vela-surface-sunken,#0f121a)', 'stroke-width': 9 }));
    svg.append(svgEl('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: color, 'stroke-width': 9, 'stroke-linecap': 'round', 'stroke-dasharray': `${(c * p) / 100} ${c}`, transform: `rotate(-90 ${size / 2} ${size / 2})`, style: 'transition:stroke-dasharray .4s' }));
    const t1 = svgEl('text', { x: size / 2, y: size / 2 + 2, 'text-anchor': 'middle', fill: 'var(--vela-fg-bright,#f0f3fa)', 'font-size': 20, 'font-weight': 800 }); t1.textContent = centre;
    const t2 = svgEl('text', { x: size / 2, y: size / 2 + 19, 'text-anchor': 'middle', fill: 'var(--vela-fg-muted,#868a96)', 'font-size': 10, 'font-weight': 700 }); t2.textContent = sub;
    svg.append(t1, t2);
    return svg;
}

export function meter(label: string, pct: number, tone: 'up' | 'down' | 'warn' | '', right: string): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'sri-col'; wrap.style.gap = '4px';
    wrap.innerHTML = `<div class="sri-row sri-between sri-small"><span class="sri-muted"></span><b class="sri-bright"></b></div><div class="sri-meter ${tone}"><i></i></div>`;
    (wrap.querySelector('span') as HTMLElement).textContent = label;
    (wrap.querySelector('b') as HTMLElement).textContent = right;
    (wrap.querySelector('i') as HTMLElement).style.width = `${Math.max(0, Math.min(100, pct))}%`;
    return wrap;
}
