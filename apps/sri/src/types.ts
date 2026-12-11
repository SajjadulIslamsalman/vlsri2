export type AssetSymbol = "XAUUSD" | "BTCUSD" | "EURUSD" | "GBPUSD" | "USDJPY" | "ETHUSD" | "SOLUSD" | "AUDUSD" | "USDCAD" | "GBPJPY" | "XAGUSD";

export interface AssetInfo {
  symbol: AssetSymbol;
  name: string;
  category: "crypto" | "forex" | "metal";
  basePrice: number;
}

import type { TimeframeLabel } from "./timeframes.ts";
export type { TimeframeLabel };

export interface StrategyItem {
  id: number;
  name: string;
  category: "SMC/ICT" | "Price Action" | "Oscillators" | "Mathematical" | "Volatility";
  description: string;
  structuralBias: "Bullish" | "Bearish" | "Neutral";
  weight: number;
}

export interface NewsFeedItem {
  title: string;
  sentiment: "BULL" | "BEAR";
  source: string;
  timeAgo: string;
  details: string;
}

export interface RedFolderEvent {
  title: string;
  impact: "RED FOLDER";
  forecast: string;
  prior: string;
  countdownSeconds: number;
  details: string;
}

export interface MacroReportDetails {
  rateDiff: string;
  yieldCurve: string;
  corePce: string;
  liquidityVoid: string;
  stressIndex: number;
  recommend: string;
  outlookDetails: string;
}

export interface MarketSentimentData {
  bias: "BULLISH" | "BEARISH" | "NEUTRAL";
  biasStrength: number;
  institutionalAction: string;
  retailSentimentRatio: number;
  fearAndGreedIndex: number;
  crowdState: string;
  panicRate: number;
  fomoSpeed: number;
  institutionsOutlook: string;
  newsBulletins: NewsFeedItem[];
  redFolderEvents: RedFolderEvent[];
  macroReportDetails?: MacroReportDetails;
}

export interface LiquidityVoid {
  name: string;
  estimateFfillMinutes: number;
  sizeInPips: number;
}

export interface TechnicalAnalysisResult {
  confluenceTypes: string;
  probabilityScore: number;
  probabilityLabel: "HIGH" | "MEDIUM" | "LOW";
  entryPrice: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  probabilityTP1: number;
  probabilityTP2: number;
  details: string;
  liquidityVoids: LiquidityVoid[];
  /** screenshot reading by the vision model (levels above come from the engine, not from this) */
  reading?: {
    chartReadable: boolean;
    assetOnChart: string | null;
    timeframeOnChart: string | null;
    bias: "BULLISH" | "BEARISH" | "NEUTRAL" | "UNCLEAR";
    observations: string[];
    patterns: string[];
    visibleLevels: Array<{ label: string; price: number }>;
    caveats: string[];
    agreement: "AGREES" | "CONFLICTS" | "PARTIAL" | "UNKNOWN";
    warnings: string[];
    hasEnginePlan: boolean;
  };
}

export interface JournalRecord {
  id: string;
  asset: AssetSymbol;
  timestamp: Date;
  timeframe: TimeframeLabel;
  strategyConfluences: string;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  probabilityLabel: "HIGH" | "MEDIUM" | "LOW";
  outcome: "WIN" | "LOSS" | "PENDING";
  yieldAm?: number;
  isArchived?: boolean;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: Date;
  attachedImages?: string[];
  isSimulated?: boolean;
}
