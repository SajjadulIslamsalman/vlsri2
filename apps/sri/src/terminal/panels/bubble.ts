// The floating AI bubble: a round button you can drag anywhere over the chart (position is remembered).
// A tap opens the SRI AI panel. It hides while that panel is open and can be switched off in
// My Desk -> AI ("Floating AI bubble"), exactly like the original app.
import type { WidgetContext } from '@luxalgo/vela/widget';
import { getPrefs, subscribePrefs } from '../../services/prefs.ts';
import { el } from '../dom.ts';
import { ICONS } from '../icons.ts';
import { L, lang } from '../lang.ts';

const SIZE = 52, KEY = 'sri_ai_bubble';
type Pos = { x: number; y: number };

export function mountBubble(ctx: WidgetContext, open: () => void): () => void {
    const host = ctx.host;
    const clamp = (p: Pos): Pos => { const w = host.clientWidth || window.innerWidth, h = host.clientHeight || window.innerHeight; return { x: Math.min(Math.max(4, p.x), Math.max(4, w - SIZE - 4)), y: Math.min(Math.max(4, p.y), Math.max(4, h - SIZE - 4)) }; };
    const initial = (): Pos => {
        try { const v = JSON.parse(localStorage.getItem(KEY) || 'null'); if (v && Number.isFinite(v.x) && Number.isFinite(v.y)) return clamp(v); } catch { /* ignore */ }
        return clamp({ x: 64, y: (host.clientHeight || window.innerHeight) - SIZE - 112 }); // over the chart, clear of the docked panel on the right
    };
    let pos = initial();
    const btn = el('button', { type: 'button', class: 'sri-bubble', translate: 'no' }) as HTMLButtonElement;
    btn.innerHTML = `<span class="ring"></span><span class="face">${(ICONS['sri-ai'] ?? '').replace('width="24" height="24"', 'width="20" height="20"')}<b>AI</b></span>`;
    const place = () => { btn.style.left = `${pos.x}px`; btn.style.top = `${pos.y}px`; };
    host.appendChild(btn); place();

    let drag: { id: number; dx: number; dy: number; sx: number; sy: number; moved: boolean } | null = null;
    btn.addEventListener('pointerdown', (e) => { btn.setPointerCapture(e.pointerId); drag = { id: e.pointerId, dx: e.clientX - pos.x, dy: e.clientY - pos.y, sx: e.clientX, sy: e.clientY, moved: false }; });
    btn.addEventListener('pointermove', (e) => {
        if (!drag || drag.id !== e.pointerId) return;
        if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 7) return; // a small wobble is still a tap
        drag.moved = true; pos = clamp({ x: e.clientX - drag.dx, y: e.clientY - drag.dy }); place();
    });
    btn.addEventListener('pointerup', (e) => {
        if (!drag || drag.id !== e.pointerId) return;
        const d = drag; drag = null;
        if (d.moved) { try { localStorage.setItem(KEY, JSON.stringify(pos)); } catch { /* ignore */ } } else open();
    });
    btn.addEventListener('pointercancel', () => { drag = null; });
    btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });

    const paint = () => { btn.hidden = !getPrefs().bubbleOn || ctx.panels.openId() === 'sri.ai'; btn.setAttribute('aria-label', L('Open SRI AI', 'SRI AI খুলুন')); };
    const onResize = () => { pos = clamp(pos); place(); };
    window.addEventListener('resize', onResize);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(onResize) : null; ro?.observe(host);
    const offs = [subscribePrefs(paint), ctx.panels.onDidChange(paint), lang.subscribe(paint)];
    paint();
    return () => { offs.forEach((f) => f()); window.removeEventListener('resize', onResize); ro?.disconnect(); btn.remove(); };
}
