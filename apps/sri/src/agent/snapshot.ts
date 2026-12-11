/**
 * "What is the market doing right now?" for the voice agent: the same market read the Sentiment panel uses, packed into one small JSON.
 * Pure apart from the injected data functions, so it is tested in Node with fake candles.
 *
 *   closed candles -> deterministic engine report (the only source of levels)
 *   real live price -> where the plan stands now (WAIT / NEAR / TRIGGERED / ...), only when the price is really live
 *   one longer timeframe -> top-down check
 *   economic calendar -> high-impact news risk
 *
 * Nothing is estimated here. When a piece of data is missing the field says so (and `notes` explains) instead of being filled in.
 */
import type { AssetSymbol, TimeframeLabel } from "../types.ts";
import type { OhlcResponse } from "../server/marketData.ts";
import type { CalendarResponse } from "../server/calendar.ts";
import type { PriceSnapshot } from "../server/priceBook.ts";
import { buildReportView, formatAge } from "../services/technicalReport.ts";
import { summarizeReport } from "../ai/local/prompt.ts";
import { evaluateLive } from "../services/liveSignal.ts";
import { eventWarning } from "../services/eventRisk.ts";
import { mtfRow, summarizeMtf } from "../services/mtf.ts";
import { htfOf } from "../timeframes.ts";

export interface SnapshotDeps {
  nowMs(): number;
  fetchOhlc(asset: AssetSymbol, tf: TimeframeLabel, o?: { limit?: number }): Promise<OhlcResponse>;
  fetchPrices(): Promise<{ prices: Record<string, PriceSnapshot> }>;
  fetchCalendar(asset: AssetSymbol, o?: { impact?: "High" }): Promise<CalendarResponse>;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 160);

export async function buildSnapshot(d: SnapshotDeps, asset: AssetSymbol, tf: TimeframeLabel): Promise<Record<string, unknown>> {
  const nowMs = d.nowMs();
  const nowSec = Math.floor(nowMs / 1000);
  const htf = htfOf(tf);
  const [ohlcR, priceR, calR, htfR] = await Promise.allSettled([
    d.fetchOhlc(asset, tf, { limit: 300 }),
    d.fetchPrices(),
    d.fetchCalendar(asset, { impact: "High" }),
    htf ? d.fetchOhlc(asset, htf, { limit: 300 }) : Promise.resolve(null),
  ]);
  if (ohlcR.status === "rejected") return { ok: false, error: `Could not load the ${tf} candles for ${asset}: ${msg(ohlcR.reason)}` };

  const view = buildReportView(ohlcR.value, nowSec);
  const rep = view.report;
  const notes: string[] = [];
  if (view.proxy) notes.push("These candles come from a futures contract that stands in for spot, so levels can differ a little from your broker.");
  if (view.stale) notes.push("The candle data is older than expected.");
  const out: Record<string, unknown> = {
    ok: true,
    asset,
    timeframe: tf,
    candles: { source: view.source, lastClosedAge: formatAge(view.lastClosedAgeSec) },
    notes,
  };
  if (rep.status !== "OK") {
    out.engine = { status: rep.status, message: "There are not enough closed candles to analyse yet." };
    return out;
  }

  // the report's own "price" is the close of the last CLOSED candle: name it so it is not mistaken for the live price
  const { price: lastClose, ...engine } = summarizeReport(asset, tf, rep);
  out.engine = { ...engine, lastClosedCandleClose: lastClose };

  // live price (only a real, recent one is used to judge the plan)
  const snap: PriceSnapshot | null = priceR.status === "fulfilled" ? priceR.value.prices?.[asset] ?? null : null;
  const hasPrice = !!snap && snap.price != null && Number.isFinite(snap.price) && (snap.status === "live" || snap.status === "quiet");
  out.price = {
    live: hasPrice ? snap!.price : null,
    status: snap ? snap.status : "unavailable",
    ageSec: snap ? snap.ageSec : null,
    source: snap ? snap.source : null,
    meaning: "live is the current market price; engine.lastClosedCandleClose is the close of the last finished candle",
  };
  if (!hasPrice) notes.push("There is no live price right now, so the plan cannot be compared with the market.");
  else if (snap!.status === "quiet") notes.push("The market looks quiet or closed: the last trade is not recent.");

  out.planNow = null;
  if (rep.plan && snap && snap.status === "live" && snap.price != null && rep.atr != null) {
    const lc = evaluateLive({ plan: rep.plan, atr: rep.atr, asOfSec: rep.asOfTime, intervalSec: rep.intervalSec, nowSec, price: snap.price });
    out.planNow = { state: lc.state, tradable: lc.tradable, headline: lc.headline, detail: lc.detail, order: lc.order, rrNow: lc.rrNow, targetsReached: lc.targetsReached, warnings: lc.warnings };
  }

  // top-down check on the next longer timeframe
  const dir = rep.plan ? rep.plan.direction : rep.bias === "BULLISH" ? "BULL" : rep.bias === "BEARISH" ? "BEAR" : null;
  if (htf) {
    if (htfR.status === "fulfilled" && htfR.value) {
      const row = mtfRow(htf, buildReportView(htfR.value, nowSec).report);
      const s = summarizeMtf(tf, dir, [row]);
      out.higherTimeframe = { timeframe: htf, trend: row.trend, bias: row.bias, verdict: s.verdict, blocksTheTrade: s.blocks, message: s.message };
    } else {
      out.higherTimeframe = { timeframe: htf, verdict: "NO_DATA", message: `The ${htf} chart could not be loaded.` };
    }
  } else {
    out.higherTimeframe = null;
  }

  // news risk
  if (calR.status === "fulfilled") {
    const w = eventWarning(calR.value.events, nowMs);
    out.newsRisk = w.level === "none" ? { level: "none" } : { level: w.level, event: w.title, currency: w.currency, minutes: w.minutes };
  } else {
    out.newsRisk = null;
    notes.push("The economic calendar could not be loaded, so news risk is unknown.");
  }
  return out;
}
