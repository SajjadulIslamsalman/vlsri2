/**
 * Which markets a news item touches, and how a surprise is usually read. Pure, rule-based, no AI, nothing invented.
 *
 *  - eventHint(): for an economic-calendar row (title, currency, impact): its category, the markets it touches, and the usual
 *    reaction if the real number comes out HIGHER or LOWER than the forecast (a rule of thumb, never a prediction).
 *  - classifyHeadline(): a keyword-based estimate of impact (High / Medium / Low) and affected currencies / assets for a headline.
 *
 * The free calendar feed carries forecast and previous values but not the actual result, so the "if higher / if lower"
 * reading is shown for the trader to apply when the number is out.
 */
import type { AssetSymbol } from "../types.ts";
import { ASSET_CURRENCIES, type CalendarImpact } from "../server/calendar.ts";

export type EventCategory = "RATE" | "INFLATION" | "JOBS" | "GROWTH" | "TRADE" | "SPEECH" | "HOLIDAY" | "OTHER";

/** The app's own assets, in the order they are defined. */
const ASSETS = Object.keys(ASSET_CURRENCIES) as AssetSymbol[];

/** Assets of the app that move with a currency (USD news moves gold, crypto and every dollar pair). */
export function affectedAssets(currency: string): AssetSymbol[] {
  const c = currency.toUpperCase();
  return ASSETS.filter((a) => ASSET_CURRENCIES[a].includes(c));
}

/** Markets outside the app that the same currency also moves (text for the trader). */
const ALSO: Record<string, string> = {
  USD: "US indices, Treasury yields, the dollar index (DXY), oil",
  EUR: "EUR crosses, European stocks (DAX, Euro Stoxx)",
  GBP: "GBP crosses, FTSE 100",
  JPY: "JPY crosses, Nikkei, Japanese bond yields",
  AUD: "AUD crosses, iron ore and commodities",
  CAD: "CAD crosses, oil (WTI)",
  NZD: "NZD crosses, dairy prices",
  CHF: "CHF crosses, safe-haven flows",
  CNY: "China-linked markets: AUD, copper, gold demand, risk assets",
};
export function alsoMoves(currency: string): string {
  return ALSO[currency.toUpperCase()] ?? `${currency.toUpperCase()} pairs`;
}

export interface Reaction {
  asset: AssetSymbol;
  move: "UP" | "DOWN";
}

const METALS_AND_CRYPTO = new Set<string>(["XAUUSD", "XAGUSD", "BTCUSD", "ETHUSD", "SOLUSD"]);

/** What a STRONGER currency usually does to each of the app's assets it touches. A rule of thumb, not a prediction. */
export function strongerMoves(currency: string): Reaction[] {
  const c = currency.toUpperCase();
  const out: Reaction[] = [];
  for (const asset of affectedAssets(c)) {
    if (METALS_AND_CRYPTO.has(asset)) {
      // gold, silver and crypto are quoted in dollars and usually move against the dollar
      if (c === "USD") out.push({ asset, move: "DOWN" });
      continue;
    }
    if (asset.slice(0, 3) === c) out.push({ asset, move: "UP" }); // base currency strengthens: the pair rises
    else if (asset.slice(3) === c) out.push({ asset, move: "DOWN" }); // quote currency strengthens: the pair falls
  }
  return out;
}

const flip = (r: Reaction[]): Reaction[] => r.map((x) => ({ asset: x.asset, move: x.move === "UP" ? "DOWN" : "UP" }));

const RE = {
  holiday: /\bholiday\b/,
  centralBank: /\b(fomc|ecb|boe|boj|boc|rba|rbnz|snb|fed|mpc)\b/,
  rate: /(interest rate|rate decision|rate statement|rate votes|monetary policy|policy rate|federal funds|cash rate|bank rate|refinancing rate|deposit facility|policy statement|meeting minutes|\brate\b.*\bstatement\b)/,
  inflation: /(\bcpi\b|\bppi\b|\bpce\b|inflation|deflator|\bhicp\b|\brpi\b|price index|prices (paid|received))/,
  jobs: /(non-?farm|payroll|employment|unemployment|jobless|claimant|\badp\b|average (hourly )?earnings|\bjolts\b|job openings|labou?r)/,
  lowerIsStronger: /(unemployment rate|unemployment claims|jobless claims|claimant count|initial claims|continuing claims|continued claims|unemployed)/,
  growth: /(\bgdp\b|retail sales|\bpmi\b|\bism\b|industrial production|manufacturing|services|durable goods|consumer (confidence|sentiment|spending)|business (confidence|climate|conditions)|factory orders|housing|building permits|home sales|housing starts|\bzew\b|\bifo\b|tankan|sentiment|confidence|capacity utilization|empire state|philly fed|leading (index|indicators)|core retail)/,
  trade: /(trade balance|current account|\bexports\b|\bimports\b|budget balance|\btic\b|capital flows)/,
  speech: /(speaks|speech|testifies|testimony|press conference|statement|remarks)/,
};

export function eventCategory(title: string, impact?: CalendarImpact): EventCategory {
  const t = title.toLowerCase();
  if (impact === "Holiday" || RE.holiday.test(t)) return "HOLIDAY";
  if (RE.rate.test(t) || (RE.centralBank.test(t) && /(press conference|statement|minutes|rate)/.test(t))) return "RATE";
  if (RE.inflation.test(t)) return "INFLATION";
  if (RE.jobs.test(t)) return "JOBS";
  if (RE.growth.test(t)) return "GROWTH";
  if (RE.trade.test(t)) return "TRADE";
  if (RE.speech.test(t)) return "SPEECH";
  return "OTHER";
}

export type EventKind = "HIGHER_STRONGER" | "LOWER_STRONGER" | "VOLATILITY" | "HOLIDAY";

export interface EventHint {
  category: EventCategory;
  kind: EventKind;
  /** the app's assets this event touches */
  assets: AssetSymbol[];
  /** other markets the same currency moves (text) */
  also: string;
  /** usual reaction if the real number is HIGHER than the forecast (empty when direction is not readable) */
  ifHigher: Reaction[];
  /** ... and if it is LOWER */
  ifLower: Reaction[];
}

export function eventHint(ev: { title: string; currency: string; impact?: CalendarImpact }): EventHint {
  const category = eventCategory(ev.title, ev.impact);
  const assets = affectedAssets(ev.currency);
  const also = alsoMoves(ev.currency);
  if (category === "HOLIDAY") return { category, kind: "HOLIDAY", assets, also, ifHigher: [], ifLower: [] };
  const stronger = strongerMoves(ev.currency);
  const weaker = flip(stronger);
  if (category === "SPEECH" || category === "OTHER") return { category, kind: "VOLATILITY", assets, also, ifHigher: [], ifLower: [] };
  if (category === "JOBS" && RE.lowerIsStronger.test(ev.title.toLowerCase())) {
    return { category, kind: "LOWER_STRONGER", assets, also, ifHigher: weaker, ifLower: stronger };
  }
  return { category, kind: "HIGHER_STRONGER", assets, also, ifHigher: stronger, ifLower: weaker };
}

// ── headlines ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface HeadlineTag {
  impact: "High" | "Medium" | "Low";
  currencies: string[];
  assets: AssetSymbol[];
}

const HEADLINE_CCY: Array<[string, RegExp]> = [
  ["USD", /\b(dollar|usd|greenback|fed|fomc|powell|federal reserve|treasur(y|ies)|wall street|u\.s\.|american)\b/],
  ["EUR", /\b(euro|eur|ecb|lagarde|eurozone|euro zone|germany|german|france|french|italy|italian)\b/],
  ["GBP", /\b(pound|sterling|gbp|boe|bank of england|bailey|u\.k\.|uk|britain|british)\b/],
  ["JPY", /\b(yen|jpy|boj|bank of japan|ueda|japan|japanese|nikkei)\b/],
  ["AUD", /\b(aussie|aud|rba|reserve bank of australia|australia|australian)\b/],
  ["CAD", /\b(loonie|cad|boc|bank of canada|canada|canadian|oil|crude|opec|wti|brent)\b/],
  ["NZD", /\b(kiwi|nzd|rbnz|new zealand)\b/],
  ["CHF", /\b(franc|chf|snb|swiss)\b/],
  ["CNY", /\b(yuan|cny|renminbi|pboc|china|chinese)\b/],
];
const HEADLINE_ASSET: Array<[AssetSymbol[], RegExp]> = [
  [["XAUUSD"], /\b(gold|xau|bullion)\b/],
  [["XAGUSD"], /\bsilver\b/],
  [["BTCUSD"], /\b(bitcoin|btc)\b/],
  [["ETHUSD"], /\b(ethereum|ether|eth)\b/],
  [["SOLUSD"], /\b(solana)\b/],
  [["BTCUSD", "ETHUSD", "SOLUSD"], /\b(crypto|cryptocurrency|cryptocurrencies|altcoins?)\b/],
];
const HEADLINE_HIGH =
  /\b(fed|fomc|federal reserve|powell|ecb|lagarde|boe|bank of england|boj|bank of japan|ueda|rba|rate (cut|cuts|hike|hikes|decision)|interest rates?|cpi|inflation|nonfarm|non-farm|payrolls|gdp|recession|tariffs?|sanctions?|war|invasion|missile|attack|default|bailout|crash|collapse|shutdown)\b/;
const HEADLINE_MEDIUM =
  /\b(pmi|ism|retail sales|jobless|unemployment|housing|consumer (confidence|sentiment)|oil|opec|yields?|dollar index|dxy|record (high|low)|surges?|plunges?|tumbles?|soars?|jumps?|slides?|rallies|rally)\b/;

export function classifyHeadline(title: string, summary = ""): HeadlineTag {
  const t = `${title} ${summary}`.toLowerCase();
  const score = (HEADLINE_HIGH.test(t) ? 2 : 0) + (HEADLINE_MEDIUM.test(t) ? 1 : 0);
  const currencies = HEADLINE_CCY.filter(([, re]) => re.test(t)).map(([c]) => c);
  const assets = new Set<AssetSymbol>();
  for (const c of currencies) for (const a of affectedAssets(c)) assets.add(a);
  for (const [list, re] of HEADLINE_ASSET) if (re.test(t)) for (const a of list) assets.add(a);
  return { impact: score >= 2 ? "High" : score === 1 ? "Medium" : "Low", currencies, assets: ASSETS.filter((a) => assets.has(a)) };
}
