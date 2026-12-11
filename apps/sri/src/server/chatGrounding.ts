/**
 * Grounds the cloud chat in the app's REAL data. The server collects the last real price, the deterministic engine
 * report on three timeframes, the next high-impact calendar events and recent real headlines, and hands them to the
 * model as the only source of numbers. The answer is then checked: any figure that is not in that data is listed
 * in a warning, so a wrong or invented number cannot pass silently.
 */
import { analyzeMarket } from "../engine/index.ts";
import { summarizeReport, unsupportedNumbers } from "../ai/local/prompt.ts";
import type { AssetSymbol } from "../types.ts";
import type { CalendarEvent } from "./calendar.ts";
import { ASSET_CURRENCIES } from "./calendar.ts";
import type { OhlcResponse } from "./marketData.ts";
import type { PriceBook } from "./priceBook.ts";

export const GROUNDING_TFS = ["15m", "1h", "4h"] as const;

export interface GroundingDeps {
  getOhlc: (asset: AssetSymbol, tf: string, limit: number) => Promise<OhlcResponse>;
  getCalendar: () => Promise<{ events: CalendarEvent[] }>;
  getNews: (asset: AssetSymbol) => Promise<{ items: Array<{ title: string; source: string; publishedAt: string }> }>;
  book: PriceBook;
  now: () => number;
}

/** Each source is optional: one that fails is reported as unavailable instead of failing the whole answer. */
export async function buildGrounding(asset: AssetSymbol, d: GroundingDeps) {
  const nowMs = d.now();
  const unavailable: string[] = [];
  const snap = d.book.snapshot(asset, nowMs);
  const timeframes: Record<string, unknown> = {};
  await Promise.all(GROUNDING_TFS.map(async (tf) => {
    try {
      const o = await d.getOhlc(asset, tf, 300);
      timeframes[tf] = summarizeReport(asset, tf, analyzeMarket(o.candles, undefined, { intervalSec: o.intervalSec, nowSec: Math.floor(nowMs / 1000) }));
    } catch { unavailable.push(`${tf} candles`); }
  }));
  let events: unknown[] = [];
  try {
    const cur = ASSET_CURRENCIES[asset] ?? ["USD"];
    events = (await d.getCalendar()).events
      .filter((e) => e.impact === "High" && cur.includes(e.currency) && e.timeMs > nowMs - 2 * 3600_000)
      .slice(0, 6)
      .map((e) => ({ currency: e.currency, title: e.title, timeUtc: e.time, minutesFromNow: Math.round((e.timeMs - nowMs) / 60_000), forecast: e.forecast, previous: e.previous }));
  } catch { unavailable.push("economic calendar"); }
  let headlines: unknown[] = [];
  try {
    headlines = (await d.getNews(asset)).items.slice(0, 6).map((n) => ({ title: n.title, source: n.source, publishedUtc: n.publishedAt }));
  } catch { unavailable.push("news"); }
  return {
    asset,
    serverTimeUtc: new Date(nowMs).toISOString(),
    price: snap.price, priceStatus: snap.status, priceAgeSec: snap.ageSec, priceSource: snap.source, priceIsFuturesProxy: snap.proxy,
    engineReports: timeframes,
    highImpactEvents: events,
    headlines,
    unavailable,
  };
}

export type Grounding = Awaited<ReturnType<typeof buildGrounding>>;

export function groundedSystemPrompt(g: Grounding, extra: { entryPrice?: unknown; stopLoss?: unknown; takeProfit?: unknown } = {}): string {
  const sig = extra.entryPrice ? `User's own signal: entry ${extra.entryPrice}, SL ${extra.stopLoss}, TP ${extra.takeProfit}.` : "";
  return [
    "Your name is SRI AI, the trading assistant inside this app. If asked who or what you are, or which model you are, answer that you are SRI AI.",
    "The DATA block below is real: live price, a deterministic rules-engine report on closed candles (15m/1h/4h), real scheduled high-impact events and real headlines.",
    "Rules:",
    "1. Every price, level, indicator value and time you state about this market must come from DATA. Never invent or estimate them.",
    "2. If DATA.unavailable lists something, or the question needs data that is not in DATA, say so plainly instead of guessing.",
    "3. You may use web search for background research. Say it is from the web, give the source name, and never use a web number as the current price.",
    "4. A confluence score is a checklist count, not a probability. Never promise profit or give a win probability. Remind the user that any plan can lose.",
    "5. Analyse closed candles only. If engineReports plan is null, there is no engine trade: explain why using noTradeReasons and do not make up levels.",
    "6. If a high-impact event is within 60 minutes, warn about it first.",
    "7. If the user writes Bengali, answer in clear Bengali; keep numbers, symbols and levels as they appear in DATA.",
    sig,
    `DATA:\n${JSON.stringify(g)}`,
  ].filter(Boolean).join("\n");
}

/** Appends a warning listing numbers that are not in DATA (they may come from web research: verify them at the source). */
export function checkReply(reply: string, g: Grounding): string {
  const bad = unsupportedNumbers(reply, g);
  const note = bad.length ? `\n\n⚠️ These numbers are not in the app's real data (they may come from web research or be wrong). Verify them at the source before trading: ${bad.slice(0, 12).join(", ")}` : "";
  return reply + note + "\n\n_Grounded in the app's real data. A plan can still lose; this is not financial advice._";
}
