import type { AssetSymbol } from "../types.ts";

/**
 * Everything the server needs to know about each tradable symbol: where its candles / prices come from,
 * how to search for its news and which keywords make a headline relevant to it.
 *
 * NOTE on gold and silver: the primary Yahoo symbols (XAUUSD=X, XAGUSD=X) are the spot quotes. If Yahoo does not
 * serve them, the COMEX futures (GC=F, SI=F) are used as a PROXY. Futures trade at a premium/discount to spot, so
 * responses built from them are flagged `proxy: true` and the UI must say so.
 */
export interface ServerAsset {
  symbol: AssetSymbol;
  category: "crypto" | "forex" | "metal";
  /** Yahoo Finance symbols in order of preference */
  yahoo: string[];
  /** the subset of `yahoo` that is NOT the spot instrument */
  yahooProxy: string[];
  /** Twelve Data symbol */
  twelve: string;
  /** Google News RSS / NewsAPI search query */
  newsQuery: string;
  /** Finnhub /news category */
  finnhubCategory: "general" | "forex" | "crypto";
  /** Polygon news ticker */
  polygonTicker: string;
  /** lower-case keywords; a headline from a GENERAL feed must contain one of them (as a whole word / phrase) */
  keywords: string[];
  /** typical dealer spread in price units (ASSUMED, used only to draw bid/ask around the last price) */
  assumedSpread: number;
}

export const SERVER_ASSETS: Record<AssetSymbol, ServerAsset> = {
  XAUUSD: {
    symbol: "XAUUSD", category: "metal",
    yahoo: ["XAUUSD=X", "GC=F"], yahooProxy: ["GC=F"], twelve: "XAU/USD",
    newsQuery: "gold price OR XAUUSD OR bullion", finnhubCategory: "general", polygonTicker: "C:XAUUSD",
    keywords: ["gold", "xau", "xauusd", "bullion", "precious metals", "safe haven", "safe-haven"],
    assumedSpread: 0.35,
  },
  XAGUSD: {
    symbol: "XAGUSD", category: "metal",
    yahoo: ["XAGUSD=X", "SI=F"], yahooProxy: ["SI=F"], twelve: "XAG/USD",
    newsQuery: "silver price OR XAGUSD", finnhubCategory: "general", polygonTicker: "C:XAGUSD",
    keywords: ["silver", "xag", "xagusd", "precious metals"],
    assumedSpread: 0.015,
  },
  BTCUSD: {
    symbol: "BTCUSD", category: "crypto",
    yahoo: ["BTC-USD"], yahooProxy: [], twelve: "BTC/USD",
    newsQuery: "bitcoin OR BTC price", finnhubCategory: "crypto", polygonTicker: "X:BTCUSD",
    keywords: ["bitcoin", "btc", "crypto", "cryptocurrency", "cryptocurrencies"],
    assumedSpread: 15,
  },
  ETHUSD: {
    symbol: "ETHUSD", category: "crypto",
    yahoo: ["ETH-USD"], yahooProxy: [], twelve: "ETH/USD",
    newsQuery: "ethereum OR ETH price", finnhubCategory: "crypto", polygonTicker: "X:ETHUSD",
    keywords: ["ethereum", "ether", "eth", "crypto", "cryptocurrency", "cryptocurrencies"],
    assumedSpread: 1.15,
  },
  SOLUSD: {
    symbol: "SOLUSD", category: "crypto",
    yahoo: ["SOL-USD"], yahooProxy: [], twelve: "SOL/USD",
    newsQuery: "solana OR SOL crypto", finnhubCategory: "crypto", polygonTicker: "X:SOLUSD",
    keywords: ["solana", "sol", "crypto", "cryptocurrency", "cryptocurrencies"],
    assumedSpread: 0.15,
  },
  EURUSD: {
    symbol: "EURUSD", category: "forex",
    yahoo: ["EURUSD=X"], yahooProxy: [], twelve: "EUR/USD",
    newsQuery: "EURUSD OR euro dollar OR ECB", finnhubCategory: "forex", polygonTicker: "C:EURUSD",
    keywords: ["euro", "eur", "eurusd", "eur/usd", "ecb", "european central bank", "eurozone", "dollar", "fed", "federal reserve"],
    assumedSpread: 0.00014,
  },
  GBPUSD: {
    symbol: "GBPUSD", category: "forex",
    yahoo: ["GBPUSD=X"], yahooProxy: [], twelve: "GBP/USD",
    newsQuery: "GBPUSD OR sterling dollar OR Bank of England", finnhubCategory: "forex", polygonTicker: "C:GBPUSD",
    keywords: ["pound", "sterling", "gbp", "gbpusd", "gbp/usd", "boe", "bank of england", "dollar", "fed", "federal reserve"],
    assumedSpread: 0.00018,
  },
  USDJPY: {
    symbol: "USDJPY", category: "forex",
    yahoo: ["USDJPY=X", "JPY=X"], yahooProxy: [], twelve: "USD/JPY",
    newsQuery: "USDJPY OR yen dollar OR Bank of Japan", finnhubCategory: "forex", polygonTicker: "C:USDJPY",
    keywords: ["yen", "jpy", "usdjpy", "usd/jpy", "boj", "bank of japan", "dollar", "fed", "federal reserve"],
    assumedSpread: 0.012,
  },
  AUDUSD: {
    symbol: "AUDUSD", category: "forex",
    yahoo: ["AUDUSD=X"], yahooProxy: [], twelve: "AUD/USD",
    newsQuery: "AUDUSD OR Australian dollar OR RBA", finnhubCategory: "forex", polygonTicker: "C:AUDUSD",
    keywords: ["aussie", "australian dollar", "aud", "audusd", "aud/usd", "rba", "reserve bank of australia", "dollar", "fed", "federal reserve"],
    assumedSpread: 0.00011,
  },
  USDCAD: {
    symbol: "USDCAD", category: "forex",
    yahoo: ["USDCAD=X", "CAD=X"], yahooProxy: [], twelve: "USD/CAD",
    newsQuery: "USDCAD OR Canadian dollar OR Bank of Canada", finnhubCategory: "forex", polygonTicker: "C:USDCAD",
    keywords: ["loonie", "canadian dollar", "cad", "usdcad", "usd/cad", "boc", "bank of canada", "dollar", "fed", "federal reserve"],
    assumedSpread: 0.00015,
  },
  GBPJPY: {
    symbol: "GBPJPY", category: "forex",
    yahoo: ["GBPJPY=X"], yahooProxy: [], twelve: "GBP/JPY",
    newsQuery: "GBPJPY OR sterling yen", finnhubCategory: "forex", polygonTicker: "C:GBPJPY",
    keywords: ["pound", "sterling", "gbp", "yen", "jpy", "gbpjpy", "gbp/jpy", "boe", "boj", "bank of england", "bank of japan"],
    assumedSpread: 0.025,
  },
};

export const ASSET_LIST = Object.keys(SERVER_ASSETS) as AssetSymbol[];

export function isAssetSymbol(x: unknown): x is AssetSymbol {
  return typeof x === "string" && Object.prototype.hasOwnProperty.call(SERVER_ASSETS, x);
}
