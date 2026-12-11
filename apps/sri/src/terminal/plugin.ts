// Everything SRI adds to Vela goes through Vela's public plugin API: side panels, a topbar action,
// one attachment. Nothing in Vela's own source is edited, so Vela keeps working exactly as before
// and can be upgraded independently.
import { registerSidePanel, registerWidgetAttachment, registerWidgetAction, type SidePanelDescriptor } from '@luxalgo/vela/plugin';
import { registerSriIcons } from './icons.ts';
import { L } from './lang.ts';
import { warning } from './state/events.ts';
import { asset, assetFromTicker } from './state/market.ts';
import { mountNews } from './panels/news.ts';
import { AI_VIEW, mountAi } from './panels/ai.ts';
import { DESK_TAB, mountDesk } from './panels/desk.ts';
import { mountJournal } from './panels/journal.ts';
import { mountBubble } from './panels/bubble.ts';
import { mountVoiceOverlay } from './panels/voiceView.ts';
import { mountRisk } from './panels/risk.ts';
import { mountSentiment } from './panels/sentiment.ts';

type PanelDef = Omit<SidePanelDescriptor, 'placement' | 'resizable' | 'minWidth' | 'maxWidth' | 'maximizable'> & { wide?: boolean };

/** One definition per panel keeps width, placement and behaviour identical across the product. */
function panel(def: PanelDef): void {
    const { wide, ...rest } = def;
    registerSidePanel({ ...rest, placement: 'column', resizable: true, minWidth: 320, maxWidth: wide ? 720 : 560, maximizable: true });
}

export function registerSriTerminal(): void {
    registerSriIcons();

    panel({ id: 'sri.ai', title: 'SRI AI', icon: 'sri-ai', order: 10, width: 420, mount: mountAi });
    panel({ id: 'sri.sentiment', title: 'Market Sentiment', icon: 'sri-sentiment', order: 31, width: 400, mount: mountSentiment });
    panel({ id: 'sri.news', title: 'News & Calendar', icon: 'sri-news', order: 30, width: 400, mount: mountNews });
    panel({ id: 'sri.desk', title: 'My Desk', icon: 'sri-desk', order: 40, width: 400, mount: mountDesk });
    panel({ id: 'sri.journal', title: 'Trade Journal', icon: 'sri-journal', order: 34, width: 400, mount: mountJournal });
    panel({ id: 'sri.risk', title: 'Risk & Rules', icon: 'sri-risk', order: 32, width: 400, mount: mountRisk });

    // The panels follow the chart: whenever the chart shows a symbol SRI has a model for, the shared asset follows it.
    registerWidgetAttachment({
        id: 'sri.follow-chart',
        mount: (ctx) => {
            const sync = () => { const a = assetFromTicker(ctx.symbol); if (a && a !== asset.get()) asset.set(a); };
            sync();
            const id = setInterval(sync, 800);
            return () => clearInterval(id);
        },
    });

    // the voice agent outlives its panel: the Allow bar, the live pill and "show me the news" navigation
    registerWidgetAttachment({ id: 'sri.voice', mount: (ctx) => mountVoiceOverlay(ctx, () => { AI_VIEW.current = 'VOICE'; }) });

    // "open this panel" from anywhere outside a panel (the welcome screen's policy link, the voice agent)
    registerWidgetAttachment({
        id: 'sri.open-panel',
        mount: (ctx) => {
            const on = (e: Event) => { const d = (e as CustomEvent<{ id: string; tab?: 'ACCOUNT' | 'ALERTS' | 'AI' | 'ABOUT' }>).detail; if (!d?.id) return; if (d.id === 'sri.desk' && d.tab) DESK_TAB.current = d.tab; ctx.togglePanel(d.id, true); };
            window.addEventListener('sri:open-panel', on);
            return () => window.removeEventListener('sri:open-panel', on);
        },
    });

    // the floating AI bubble (My Desk -> AI switches it on or off)
    registerWidgetAttachment({ id: 'sri.bubble', mount: (ctx) => mountBubble(ctx, () => { AI_VIEW.current = 'CHAT'; ctx.togglePanel('sri.ai', true); }) });

    // the account button (right end of the topbar): opens My Desk, where the SRI sign-in lives
    registerWidgetAction({
        id: 'sri.account', target: 'topbar', label: L('Account', 'অ্যাকাউন্ট'), icon: 'sri-desk', iconOnly: true, align: 'right', order: 90,
        run: (ctx) => { DESK_TAB.current = 'ACCOUNT'; ctx.togglePanel('sri.desk'); },
    });

    // a red-folder event close by: badge on the News button (the watch itself also sends the notification)
    registerWidgetAttachment({
        id: 'sri.event-badge',
        mount: (ctx) => {
            const paint = () => { const w = warning.get(); ctx.sidebar.setBadge('sri.news', w.level === 'none' ? null : '!'); };
            paint();
            return warning.subscribe(paint);
        },
    });
}
