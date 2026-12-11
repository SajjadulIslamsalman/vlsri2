import express from "express";
import path from "path";
import { timingSafeEqual } from "crypto";
import compression from "compression";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import dotenv from "dotenv";
import http from "http";
import { WebSocketServer, WebSocket as WsClient } from "ws";
import { requireAuth, optionalAuth, AuthRequest } from "./src/middleware/auth.ts";
import { getOrCreateUser, getUserJournal, addJournalEntry, logUserQuery, listAllUsers } from "./src/db/users.ts";
import { createMarketData } from "./src/server/marketData.ts";
import { createTradingViewQuotes, postJson as tvPostJson } from "./src/server/tradingViewQuote.ts";
import { createNewsService, toLegacy, withNewsFallback } from "./src/server/news.ts";
import { PriceBook } from "./src/server/priceBook.ts";
import { createPriceFeed } from "./src/server/priceFeed.ts";
import { createSentimentFeeds } from "./src/server/sentimentFeeds.ts";
import { createCalendarService } from "./src/server/calendar.ts";
import { buildGrounding, groundedSystemPrompt, checkReply } from "./src/server/chatGrounding.ts";
import { createForecastStore } from "./src/server/forecastStore.ts";
import { createWebSearch } from "./src/server/webSearch.ts";
import { createPushService } from "./src/server/push.ts";
import { createFcmSender } from "./src/server/fcm.ts";
import { ensurePushTable, registerPushToken, unregisterPushToken, pgPushStore, replaceWatchList } from "./src/db/push.ts";
import { ensureSchema } from "./src/db/bootstrap.ts";
import { parseWatchList } from "./src/services/pushWatch.ts";
import { readFundedRules } from "./src/server/ruleReader.ts";
import { createSafeFetch } from "./src/server/safeFetch.ts";
import { lookup as dnsLookup } from "node:dns/promises";
import { createRateLimiter, keyByIp, keyByUser, keyByUserOrIp, envInt, parseTrustProxy, setClientIpHeader, clientIp } from "./src/server/rateLimit.ts";
import { parseOwnGeminiKey } from "./src/server/visionAccess.ts";
import { parseAdminEmails, isAdminUser } from "./src/server/adminAccess.ts";
import { createBinanceStream } from "./src/server/binanceStream.ts";
import { createTickHub } from "./src/server/tickHub.ts";
import { isTimeframe } from "./src/timeframes.ts";

import { createMarketApi } from "./src/server/api.ts";
import { guardAsyncRoutes, jsonErrorHandler } from "./src/server/asyncSafe.ts";
import { ASSET_LIST, isAssetSymbol } from "./src/server/assets.ts";
import { analyzeMarket } from "./src/engine/index.ts";
import { errorMessage, createHttp, webTransport } from "./src/server/net.ts";
import { demoTransport } from "./src/server/demoTransport.ts";
import type { AssetSymbol } from "./src/types.ts";

dotenv.config();

// DEMO mode (opt-in, off by default): synthetic candles / calendar / news so the terminal runs with no internet. Never real data.
const DEMO_DATA = process.env.SRI_DEMO_DATA === "1";
if (DEMO_DATA) console.warn("[DEMO] SRI_DEMO_DATA=1 -> market data, calendar and news are SYNTHETIC. Never trade on them.");
const { fetchJson, fetchText } = createHttp(DEMO_DATA ? demoTransport : webTransport);

// ═══════════════════════════════════════════════════════════════════════════
//  §1 ─ SRI AI QUANT ENGINE (GOOGLE GEMINI 3 INTEGRATION)
// ═══════════════════════════════════════════════════════════════════════════
/** Paid cloud AI (Gemini/OpenRouter) is OFF unless ENABLE_CLOUD_AI=true. Nothing in the app needs it for real data or analysis. */
const CLOUD_AI = process.env.ENABLE_CLOUD_AI === "true";
const serverGeminiKey = process.env.GEMINI_API_KEY || process.env.API_KEY || "";
/** Screenshot reading needs a vision model. It is separate from CLOUD_AI: on whenever a Gemini key exists, unless ENABLE_VISION_AI=false. */
const VISION_AI = !!serverGeminiKey && process.env.ENABLE_VISION_AI !== "false";
const openRouterKey = process.env.OPENROUTER_API_KEY || process.env.OPENROUTER_API_KEY_BACKUP || "";

const geminiClient = new GoogleGenAI({
  apiKey: serverGeminiKey || "placeholder",
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    }
  }
});

interface GeminiCallOptions {
  systemPrompt?: string;
  temperature?:  number;
  jsonMode?:     boolean;
  mode:          "FAST" | "DEEP";
  signal?:       AbortSignal;
  useSearch?:    boolean;
}

/**
 * Executes a call to SRI AI engine with Google Search Grounding:
 * - FAST mode (General Mode / Sentiment / Fast Market Analysis): Low latency, 1024-1536 max tokens
 * - DEEP mode (Trading Assistant / Market Scanner): Deep quantitative reasoning, 2048-2560 max tokens
 * - Search Grounding: Autonomously queries real-time financial market data and live news
 */
async function callGemini(
  messages: Array<{ role: string; content: string }>,
  opts: GeminiCallOptions
): Promise<string> {
  if (!CLOUD_AI) throw new Error("Cloud AI is disabled (ENABLE_CLOUD_AI is not true)");
  const isDeep = opts.mode === "DEEP";
  const useSearch = opts.useSearch ?? true; // Enable Google Search Grounding by default

  // Attempt 1: Direct @google/genai SDK if GEMINI_API_KEY is available
  if (serverGeminiKey) {
    try {
      const contents = messages.map(m => ({
        role: m.role === "assistant" || m.role === "model" ? "model" : "user",
        parts: [{ text: String(m.content || "") }]
      }));

      const config: any = {
        temperature: opts.temperature ?? (isDeep ? 0.3 : 0.6),
        thinkingConfig: {
          thinkingLevel: isDeep ? ThinkingLevel.HIGH : ThinkingLevel.LOW
        }
      };

      if (opts.systemPrompt) {
        config.systemInstruction = opts.systemPrompt;
      }

      if (opts.jsonMode) {
        config.responseMimeType = "application/json";
      }

      // Enable Google Search Grounding
      if (useSearch) {
        config.tools = [{ googleSearch: {} }];
      }

      const response = await geminiClient.models.generateContent({
        model: "gemini-3.8-flash",
        contents,
        config,
      });

      if (response.text) return response.text;
    } catch (sdkErr: any) {
      console.log(`[SRI AI SDK Warning] Falling back to high-speed connector: ${sdkErr?.message || sdkErr}`);
    }
  }

  // Attempt 2: High-speed Google Search-grounded connector
  if (openRouterKey) {
    const formattedMessages: Array<{ role: string; content: string }> = [];
    if (opts.systemPrompt) {
      formattedMessages.push({ role: "system", content: opts.systemPrompt });
    }
    for (const m of messages) {
      formattedMessages.push({
        role: m.role === "assistant" || m.role === "model" ? "assistant" : "user",
        content: m.content || "",
      });
    }

    const maxTokens = isDeep ? 2560 : 1536;
    // When Search Grounding is requested, select the online search-grounded model
    const chosenModel = useSearch ? "google/gemini-2.5-flash:online" : "google/gemini-2.5-flash";

    const bodyPayload: any = {
      model: chosenModel,
      messages: formattedMessages,
      max_tokens: maxTokens,
      temperature: opts.temperature ?? (isDeep ? 0.3 : 0.6),
    };

    if (opts.jsonMode) {
      bodyPayload.response_format = { type: "json_object" };
    }

    const fetchOptions: any = {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${openRouterKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://aistudio.google.com",
        "X-Title": "SRI AI Trading Terminal"
      },
      body: JSON.stringify(bodyPayload)
    };

    if (opts.signal) {
      fetchOptions.signal = opts.signal;
    }

    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", fetchOptions);
    const data = await res.json();

    if (!res.ok) {
      throw new Error(`AI API error ${res.status}: ${data?.error?.message || "Request failed"}`);
    }

    const reply = data.choices?.[0]?.message?.content;
    if (reply) return reply;
  }

  throw new Error("No available SRI AI execution keys configured");
}

// ═══════════════════════════════════════════════════════════════════════════
//  §2 ─ GEMINI MODEL REGISTRY & THINKING BUDGET CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════
const GEMINI_CONFIGS = {
  FAST: { model: "gemini-3.8-flash", thinkingBudget: 1024, label: "Fast & Agile (1024 tokens)" },
  DEEP: { model: "gemini-3.8-flash", thinkingBudget: 8192, label: "Deep Reasoning (8192 tokens)" },
};

// ═══════════════════════════════════════════════════════════════════════════
//  §3 ─ CACHE LAYER
//  TTLs:
//    MARKET_ANALYSIS / SCANNER / CHARTS → 5 min
//    SENTIMENT                          → 5 min  (matches cron interval)
//    VERIFY (signal check)              → 15 min
//    STRATEGY explanations              → 24 hr  (they never change)
//    IDLE_PREFETCH (cross-page warm)    → 60 s   (one full RPM window)
// ═══════════════════════════════════════════════════════════════════════════
interface CacheEntry { data: any; expiresAt: number; }
const cache = new Map<string, CacheEntry>();

function cacheGet(key: string): any | null {
  const e = cache.get(key);
  if (!e) return null;
  if (Date.now() > e.expiresAt) { cache.delete(key); return null; }
  return e.data;
}

function cacheSet(key: string, data: any, ttlMs: number): void {
  cache.set(key, { data, expiresAt: Date.now() + ttlMs });
}

const TTL = {
  MARKET:    5  * 60_000,
  SENTIMENT: 5  * 60_000,
  VERIFY:    15 * 60_000,
  STRATEGY:  24 * 60 * 60_000,
  PREFETCH:  60_000,            // 1 RPM window
};

// ═══════════════════════════════════════════════════════════════════════════
//  §4 ─ RULE 1: GLOBAL ROLLING-WINDOW RATE CONTROLLER (RPM_LIMIT calls per 60 s)
//
//  First written for OpenRouter's 8-per-minute free tier; RPM_LIMIT is
//  now 120 (sized for Gemini). We keep a timestamp log of every outgoing
//  model call. Before any call, rpmAcquire() BLOCKS until a slot opens,
//  then atomically consumes it, so the provider's limit is never exceeded.
//
//  The AbortSignal is threaded all the way through, so a page switch
//  immediately unblocks any goroutine sitting in the poll loop.
// ═══════════════════════════════════════════════════════════════════════════
const RPM_LIMIT  = 120;
const RPM_WINDOW = 60_000; // ms

/** Epoch-ms timestamps of every slot consumed in the rolling window */
const rpmLog: number[] = [];

function rpmPrune(): void {
  const floor = Date.now() - RPM_WINDOW;
  while (rpmLog.length > 0 && rpmLog[0] <= floor) rpmLog.shift();
}

function rpmFreeSlots(): number {
  rpmPrune();
  return RPM_LIMIT - rpmLog.length;
}

/** Milliseconds until the next slot opens (minimum 50 ms) */
function rpmWaitMs(): number {
  if (rpmFreeSlots() > 0) return 0;
  return Math.max(50, RPM_WINDOW - (Date.now() - rpmLog[0]) + 25);
}

/** Record a consumed slot (call immediately after acquiring) */
function rpmConsume(): void { rpmLog.push(Date.now()); }

/**
 * Asynchronously wait for a slot, then consume it.
 * Returns TRUE  → slot acquired; safe to fire the API call.
 * Returns FALSE → aborted (page switched); drop this request entirely.
 */
async function rpmAcquire(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;

  // Fast path — synchronous slot available right now
  if (rpmFreeSlots() > 0) { rpmConsume(); return true; }

  return new Promise<boolean>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null;

    const abort = () => { if (timer) clearTimeout(timer); resolve(false); };
    if (signal) signal.addEventListener("abort", abort, { once: true });

    const poll = () => {
      if (signal?.aborted) { resolve(false); return; }
      if (rpmFreeSlots() > 0) {
        rpmConsume();
        if (signal) signal.removeEventListener("abort", abort);
        resolve(true);
        return;
      }
      timer = setTimeout(poll, rpmWaitMs());
    };

    timer = setTimeout(poll, rpmWaitMs());
  });
}

// ═══════════════════════════════════════════════════════════════════════════
//  §5 ─ RULE 3: ACTIVE-PAGE TRACKER + PER-PAGE ABORT CONTROLLER REGISTRY
//
//  Each HTTP request carries its page context:
//    Header:  X-Active-Page: SCANNER | CHARTS | CHAT | STRATEGY | VERIFY
//    OR body: { "activePage": "SCANNER", ... }
//
//  When the user's active page changes:
//    1. Every in-flight AbortController for the OLD page is aborted NOW.
//    2. The remaining RPM quota of the current 60 s window is released
//       and exclusively re-allocated to the NEW page's requests.
//
//  This is the INSTANT INTERRUPT RULE: switching pages from A → C
//  kills A's pending calls in the same JS tick and serves C immediately.
// ═══════════════════════════════════════════════════════════════════════════
type PageId = "SCANNER" | "CHARTS" | "CHAT" | "STRATEGY" | "VERIFY" | "SENTINEL";

/** Pages the idle-prefetch engine can warm up automatically */
const PREFETCHABLE: PageId[] = ["SCANNER", "CHARTS", "STRATEGY", "VERIFY"];

let currentActivePage: PageId = "SCANNER";

/** pageId → Set of live AbortControllers for in-flight requests */
const pageCtrlMap = new Map<string, Set<AbortController>>();

function ctrlSet(pid: string): Set<AbortController> {
  if (!pageCtrlMap.has(pid)) pageCtrlMap.set(pid, new Set());
  return pageCtrlMap.get(pid)!;
}

/**
 * Allocate an AbortController bound to a page.
 * Call release() when the request ends (success, error, or cancel).
 */
function allocCtrl(pid: string): { ctrl: AbortController; release: () => void } {
  const ctrl = new AbortController();
  ctrlSet(pid).add(ctrl);
  return { ctrl, release: () => ctrlSet(pid).delete(ctrl) };
}

/**
 * Abort all in-flight requests for a page; returns count killed.
 * Disabled on purpose (see the stub below): in-flight requests are no longer aborted on a page switch, so one visitor's
 * navigation can never cancel another visitor's request. Page tracking now only steers the idle prefetch.
 */
function killPage(pid: string): number {
  // Bypassed aborting in-flight requests to maintain stable live API data across viewports
  return 0;
}

/**
 * Switch the active page (the old "instant interrupt rule", whose abort step is switched off in killPage).
 * Called by the middleware on every request that declares a new page.
 */
function switchPage(newPage: PageId): void {
  if (newPage === currentActivePage) return;
  const prev   = currentActivePage;
  const killed = killPage(prev);
  currentActivePage = newPage;
  console.log(
    `[PAGE SWITCH] ${prev} → ${newPage} | ` +
    `Killed ${killed} request(s) | ` +
    `RPM free: ${rpmFreeSlots()}/${RPM_LIMIT} slots`
  );
  scheduleIdlePrefetch(); // use any spare slots to warm the new page's neighbours
}

// ═══════════════════════════════════════════════════════════════════════════
//  §6 ─ LAST-CONTEXT STORE
//  Stores the most recent parameters for each page so the idle-prefetch
//  engine can replay the exact same query on inactive pages.
// ═══════════════════════════════════════════════════════════════════════════
const lastCtx = {
  SCANNER:  { asset: "XAUUSD", timeframe: "15m", tradeStyle: "DAY", strategies: [] as string[], currentPrice: 3987 },
  CHARTS:   { asset: "XAUUSD", timeframe: "15m", strategies: [] as string[] },
  STRATEGY: { strategyId: 1, strategyName: "Order Block", outputType: "explanation", request: "" },
  VERIFY:   { asset: "XAUUSD", direction: "BULLISH", entryPrice: 0 },
};

// ═══════════════════════════════════════════════════════════════════════════
//  §7 ─ CORE API ROUTER  (RPM slot acquisition + abort + retry + fallback)
//
//  Every cloud-AI model call in this server flows through here.
//  Flow for each call:
//    1. rpmAcquire(signal) — block until a slot is free (or page aborts)
//    2. Execute the call, passing the AbortSignal into the SDK
//    3. On rate-limit / server error → exponential back-off + retry ×2
//    4. On exhausted retries → the error reaches the caller, which answers with a clearly labelled fallback
//    5. Return the text content string
// ═══════════════════════════════════════════════════════════════════════════
const MAX_RETRIES = 2;
const RETRY_BASE  = 3_000; // ms; doubles each attempt

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms));
}

function isCancelled(err: any): boolean {
  const m = String(err?.message || err?.name || "").toLowerCase();
  return err?.name === "AbortError" || m === "cancelled" || m.includes("abort");
}

function isRateLimit(err: any): boolean {
  const s = err?.status || 0;
  const m = String(err?.message || "").toLowerCase();
  return s === 429 || s >= 500 || m.includes("429") || m.includes("rate limit")
      || m.includes("timeout") || m.includes("exceeded") || m.includes("quota");
}

async function routedCall(
  messages: Array<{ role: string; content: string }>,
  opts: {
    mode: "FAST" | "DEEP";
    systemPrompt?: string;
    temperature?:  number;
    jsonMode?:     boolean;
    signal?:       AbortSignal;
    useSearch?:    boolean;
  }
): Promise<string> {
  const { signal } = opts;
  if (signal?.aborted) throw new Error("cancelled");

  // Step 1: Claim an RPM slot
  const ok = await rpmAcquire(signal);
  if (!ok || signal?.aborted) throw new Error("cancelled");

  // Step 2: Fire SRI AI call with retry
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (signal?.aborted) throw new Error("cancelled");
    try {
      if (attempt > 0) {
        const delay = RETRY_BASE * Math.pow(2, attempt - 1);
        console.log(`[SRI AI RETRY ${attempt}/${MAX_RETRIES}] waiting ${delay}ms`);
        await sleep(delay);
        if (signal?.aborted) throw new Error("cancelled");
      }
      return await callGemini(messages, opts);
    } catch (err: any) {
      if (isCancelled(err) || signal?.aborted) throw new Error("cancelled");
      console.log(`[SRI AI ERR] (attempt ${attempt + 1}): ${err?.message || err}`);
      if (!isRateLimit(err) || attempt === MAX_RETRIES) throw err;
    }
  }

  throw new Error("SRI AI invocation failed");
}

// ═══════════════════════════════════════════════════════════════════════════
//  §8 ─ CORE TASK FUNCTIONS
//  Single source of truth for each feature's AI call + caching logic.
//  Used by BOTH the HTTP endpoint AND the idle-prefetch engine.
// ═══════════════════════════════════════════════════════════════════════════

// ── 8a. LIVE SCANNER (Market Analysis) ─────────────────────────────────────
async function runScannerTask(
  asset: string,
  timeframe: string,
  tradeStyle: string,
  strategies: string[],
  currentPrice: number,
  signal?: AbortSignal
): Promise<any> {
  const dec = ["BTCUSD","ETHUSD","SOLUSD","XAUUSD","XAGUSD"].includes(asset) ? 2 : 5;

  const systemPrompt = `You are an elite institutional algorithmic trading analyst for a professional Quant AI Terminal.
STRICT CANDLE RULE: Analyze ONLY closed candle bodies. NEVER confirm signals on unclosed wicks — prevents repainting.
Respond with valid raw JSON only. No markdown, no backticks, no preamble.

Schema:
{
  "strategiesUsed": string[],
  "psychologicalStructure": string,
  "newsOutlookCode": string,
  "limitOrder": number,
  "stopLoss": number,
  "tp1": number,
  "tp2": number,
  "tp3": number,
  "directionSkew": "📈 BULLISH MITIGATION" | "📉 BEARISH SEEP",
  "reversalProb": string,
  "complianceScore": string,
  "limitPlacementTime": string,
  "placementReason": string
}

PRICE BOUNDARY RULES:
- BULLISH: stopLoss < limitOrder < tp1 < tp2 < tp3
- BEARISH: stopLoss > limitOrder > tp1 > tp2 > tp3
- Entry within 0.1–0.5% of current price ${currentPrice}
- Use exactly ${dec} decimal places`;

  const userMsg = `Analyse ${asset} on the ${timeframe} timeframe. Trade style: ${tradeStyle}. Current tick: $${currentPrice}.
Apply: ${strategies.join(", ") || "SMC/ICT — Order Block, FVG, MSS, Liquidity Sweep"}.
Return exact Entry, SL, TP1, TP2, TP3. Raw JSON only.`;

  const raw = await routedCall([{ role: "user", content: userMsg }], {
    mode: "DEEP",
    systemPrompt,
    temperature: 0.3,
    jsonMode: true,
    signal,
  });
  const data = JSON.parse(raw.replace(/```json|```/g, "").trim());

  // Normalise numbers to correct decimals
  data.limitOrder = +Number(data.limitOrder ?? currentPrice).toFixed(dec);
  data.stopLoss   = +Number(data.stopLoss   ?? currentPrice * 0.995).toFixed(dec);
  data.tp1        = +Number(data.tp1        ?? currentPrice * 1.004).toFixed(dec);
  data.tp2        = +Number(data.tp2        ?? currentPrice * 1.008).toFixed(dec);
  data.tp3        = +Number(data.tp3        ?? currentPrice * 1.015).toFixed(dec);

  cacheSet(`scanner:${asset}:${timeframe}:${tradeStyle}`, data, TTL.MARKET);
  return data;
}

// ── 8b. CHART SCREENSHOT ANALYSIS ──────────────────────────────────────────
async function runChartsTask(
  asset: string,
  timeframe: string,
  strategies: string[],
  signal?: AbortSignal
): Promise<any> {
  const systemPrompt = `You are an elite non-repainting institutional trading system.
STRICT CANDLE RULE: ALL structure decisions based on CLOSED candle bodies only.
Respond with valid raw JSON only. No markdown, no backticks.

Schema:
{
  "confluenceTypes": string,
  "probabilityScore": number,
  "probabilityLabel": "HIGH" | "MEDIUM" | "LOW",
  "entryPrice": number,
  "stopLoss": number,
  "takeProfit1": number,
  "takeProfit2": number,
  "probabilityTP1": number,
  "probabilityTP2": number,
  "details": string,
  "liquidityVoids": [{ "name": string, "estimateFfillMinutes": number, "sizeInPips": number }]
}`;

  const userMsg = `Analyse ${asset} on the ${timeframe} timeframe for SMC confluences.
Test against: ${strategies.join(", ") || "Order Blocks, FVG, MSS, Oscillators"}.
Strictly use closed candle body confirmations. Return raw JSON only.`;

  const raw = await routedCall([{ role: "user", content: userMsg }], {
    mode: "FAST",
    systemPrompt,
    temperature: 0.4,
    jsonMode: true,
    signal,
  });
  const data = JSON.parse(raw.replace(/```json|```/g, "").trim());
  cacheSet(`chart:${asset}:${timeframe}:${[...strategies].sort().join(",")}`, data, TTL.MARKET);
  return data;
}

// ── 8c. STRATEGY CONFIGURATOR (100 strategies) ──────────────────────────────
async function runStrategyTask(
  strategyId: number,
  strategyName: string,
  outputType: string,
  request: string,
  signal?: AbortSignal
): Promise<any> {
  const systemPrompt = `You are The Engineer — world-class algorithmic trading strategy architect for a 100-strategy Quant AI Terminal.
STRICT OUTPUT RULE: Respond with valid raw JSON only. No markdown backticks, no preamble.

For outputType "explanation": Return {"strategyName":string,"strategyId":number,"overview":string,"entryConditions":string[],"exitConditions":string[],"bestTimeframes":string[],"bestAssets":string[],"riskLevel":"LOW"|"MEDIUM"|"HIGH","winRateEstimate":string,"setupExample":string}
For outputType "pinescript": Return {"strategyName":string,"code":string,"description":string}
For outputType "python":     Return {"strategyName":string,"code":string,"description":string}
For outputType "json_format": Return the structured data as requested`;

  const userMsg = `Strategy: "${strategyName}" (ID: ${strategyId})
Request: ${request || `Explain how "${strategyName}" works with entry/exit conditions.`}
Output type: ${outputType}
Return raw JSON only.`;

  const raw = await routedCall([{ role: "user", content: userMsg }], {
    mode: "DEEP",
    systemPrompt,
    temperature: 0.3,
    jsonMode: true,
    signal,
  });
  const data = JSON.parse(raw.replace(/```json|```/g, "").trim());
  cacheSet(`strategy:${strategyId}:${strategyName}:${outputType}`, data, TTL.STRATEGY);
  return data;
}

// ── 8d. SIGNAL VERIFICATION ────────────────────────────────────────────────
async function runVerifyTask(
  asset: string,
  direction: string,
  entryPrice: number,
  signal?: AbortSignal
): Promise<any> {
  const systemPrompt = `You are a professional multi-market macroeconomic analyst. Calculate a Confidence Score 0–100 for alignment between global macro conditions and the requested trade direction.
Respond with valid raw JSON only (no markdown, no backticks):
{
  "confidenceScore": number,
  "confluenceExplanation": string,
  "newsBulletins": [{"title":string,"sentiment":"BULL"|"BEAR"|"NEUTRAL","source":string,"timeAgo":string,"summary":string}],
  "recommendation": string
}`;

  const ref     = entryPrice || tickerPrices[asset] || 0;
  const userMsg = `Verify ${direction} trade on ${asset} near $${ref}.
Analyse central bank policy, geopolitical events, yield data. Score confidence 0–100 for ${direction}. Raw JSON only.`;

  const raw = await routedCall([{ role: "user", content: userMsg }], {
    mode: "FAST",
    systemPrompt,
    temperature: 0.4,
    jsonMode: true,
    signal,
  });
  const data = JSON.parse(raw.replace(/```json|```/g, "").trim());
  cacheSet(`verify:${asset}:${direction}`, data, TTL.VERIFY);
  return data;
}

// ── 8e. SENTIMENT (background task — no abort signal) ──────────────────────
async function runSentimentTask(asset: string): Promise<any> {
  const systemPrompt = `You are a superior institutional market sentiment analyst. STRICT RULE: Respond ONLY with valid raw JSON. No markdown, no backticks, no preamble.

Schema:
{
  "bias": "BULLISH" | "BEARISH" | "NEUTRAL",
  "biasStrength": number,
  "institutionalAction": string,
  "retailSentimentRatio": number,
  "fearAndGreedIndex": number,
  "crowdState": string,
  "panicRate": number,
  "fomoSpeed": number,
  "institutionsOutlook": string,
  "newsBulletins": [{"title":string,"sentiment":"BULL"|"BEAR"|"NEUTRAL","source":string,"timeAgo":string,"details":string}],
  "redFolderEvents": [{"title":string,"impact":"RED FOLDER","forecast":string,"prior":string,"countdownSeconds":number,"details":string}],
  "macroReportDetails": {
    "rateDiff": string,
    "yieldCurve": string,
    "corePce": string,
    "liquidityVoid": string,
    "stressIndex": number,
    "recommend": string,
    "outlookDetails": string
  }
}`;

  const userMsg = `Perform high-fidelity sentiment analysis for ${asset}. Score each headline –10 to +10. Aggregate bias. Include upcoming economic calendar events, and provide detailed policy reports & liquidity dispersion details. Raw JSON only.`;

  // No AbortSignal — background tasks are NEVER killed by page switches
  const raw = await routedCall([{ role: "user", content: userMsg }], {
    mode: "FAST",
    systemPrompt,
    temperature: 0.4,
    jsonMode: true,
  });
  const data = JSON.parse(raw.replace(/```json|```/g, "").trim());
  cacheSet(`sentiment:${asset}`, data, TTL.SENTIMENT);
  console.log(`[SENTIMENT CRON] ✅ ${asset} cached for ${TTL.SENTIMENT / 60_000} min`);
  return data;
}

// ═══════════════════════════════════════════════════════════════════════════
//  §9 ─ RULE 2: ISOLATED BACKGROUND SENTIMENT CRON  (every 5 minutes)
//
//  The sentiment terminal is COMPLETELY DECOUPLED from the active-page
//  queue.  It runs silently every 5 minutes, caches its result, and
//  gives ALL 8 RPM slots back to the live terminal features.
//  Impact on quota ≈ 1 call per 5 min per asset = 0.2 RPM — invisible.
// ═══════════════════════════════════════════════════════════════════════════
const SENTIMENT_INTERVAL = 5 * 60_000;   // 5 minutes
const SENTIMENT_ASSETS   = ["XAUUSD", "BTCUSD", "EURUSD"];

async function sentimentCron(): Promise<void> {
  console.log("[SENTIMENT CRON] Background cycle starting...");
  for (const asset of SENTIMENT_ASSETS) {
    // Skip if still warm from last cycle
    if (cacheGet(`sentiment:${asset}`)) {
      console.log(`[SENTIMENT CRON] ${asset} still warm — skipped`);
      continue;
    }
    // Only run if at least 1 RPM slot is free
    if (rpmFreeSlots() <= 0) {
      console.log(`[SENTIMENT CRON] No RPM slot for ${asset} — retry next cycle`);
      continue;
    }
    await runSentimentTask(asset).catch(e => console.log(`[SENTIMENT CRON ERR] ${asset}: ${e?.message}`));
    await sleep(600); // stagger calls between assets
  }
}

// First run 20 s after startup (let price/news sync settle), then every 5 min
setTimeout(() => {
  sentimentCron().catch(console.error);
  setInterval(() => sentimentCron().catch(console.error), SENTIMENT_INTERVAL);
}, 20_000);

// ═══════════════════════════════════════════════════════════════════════════
//  §10 ─ RULE 5: SMART IDLE PRE-FETCH ENGINE
//
//  After the ACTIVE page's requests all complete and RPM slots still
//  remain in the current 60 s window, this engine fires automatically
//  (600 ms after the last response) and uses those idle slots to
//  pre-warm the caches of every INACTIVE page using their last-seen
//  request parameters.
//
//  Effect: when the user switches to any inactive page, the data is
//  ALREADY cached → 0 ms perceived AI latency on transition.
// ═══════════════════════════════════════════════════════════════════════════
let prefetchRunning = false;

async function idlePrefetch(): Promise<void> {
  if (prefetchRunning) return; // one instance at a time
  prefetchRunning = true;

  // Background controllers — NEVER tied to any page; survive page switches
  const bgCtrl = new AbortController();

  try {
    for (const page of PREFETCHABLE) {
      if (page === currentActivePage) continue; // active page is already being served live

      const slots = rpmFreeSlots();
      if (slots <= 0) {
        console.log("[IDLE PREFETCH] All RPM slots occupied — pausing prefetch");
        break;
      }

      if (page === "SCANNER") {
        const c  = lastCtx.SCANNER;
        const ck = `scanner:${c.asset}:${c.timeframe}:${c.tradeStyle}`;
        if (cacheGet(ck)) { console.log("[IDLE PREFETCH] SCANNER warm — skip"); continue; }
        console.log(`[IDLE PREFETCH] Warming SCANNER → ${c.asset}/${c.timeframe}`);
        await runScannerTask(c.asset, c.timeframe, c.tradeStyle, c.strategies, c.currentPrice, bgCtrl.signal)
          .catch(() => {});

      } else if (page === "CHARTS") {
        const c  = lastCtx.CHARTS;
        const ck = `chart:${c.asset}:${c.timeframe}:${[...c.strategies].sort().join(",")}`;
        if (cacheGet(ck)) { console.log("[IDLE PREFETCH] CHARTS warm — skip"); continue; }
        console.log(`[IDLE PREFETCH] Warming CHARTS → ${c.asset}/${c.timeframe}`);
        await runChartsTask(c.asset, c.timeframe, c.strategies, bgCtrl.signal)
          .catch(() => {});

      } else if (page === "STRATEGY") {
        const c  = lastCtx.STRATEGY;
        const ck = `strategy:${c.strategyId}:${c.strategyName}:${c.outputType}`;
        if (cacheGet(ck)) { console.log("[IDLE PREFETCH] STRATEGY warm — skip"); continue; }
        console.log(`[IDLE PREFETCH] Warming STRATEGY → ${c.strategyName}`);
        await runStrategyTask(c.strategyId, c.strategyName, c.outputType, c.request, bgCtrl.signal)
          .catch(() => {});

      } else if (page === "VERIFY") {
        const c  = lastCtx.VERIFY;
        const ck = `verify:${c.asset}:${c.direction}`;
        if (cacheGet(ck)) { console.log("[IDLE PREFETCH] VERIFY warm — skip"); continue; }
        console.log(`[IDLE PREFETCH] Warming VERIFY → ${c.asset}/${c.direction}`);
        await runVerifyTask(c.asset, c.direction, c.entryPrice, bgCtrl.signal)
          .catch(() => {});
      }

      await sleep(300); // slight stagger between prefetch jobs
    }
  } finally {
    prefetchRunning = false;
  }
}

/**
 * Schedule idle prefetch 600 ms after a request finishes.
 * The delay lets the HTTP response flush before we start background work.
 */
function scheduleIdlePrefetch(): void {
  setTimeout(() => idlePrefetch().catch(() => {}), 600);
}

// ═══════════════════════════════════════════════════════════════════════════
//  §11 ─ LIVE PRICE & NEWS STATE  (REAL DATA ONLY)
//
//  Prices  : Yahoo Finance last trade, refreshed every 30 s (src/server/priceFeed.ts) into a PriceBook that
//            tracks freshness honestly (live / quiet / stale / unavailable). Nothing is simulated or random.
//  Candles : GET /api/ohlc  — closed candles with real timestamps (src/server/marketData.ts)
//  News    : GET /api/news  — real headlines with source + publication time (src/server/news.ts)
//  Keys    : API keys come ONLY from environment variables (.env). A provider without a key is skipped.
//            Never write a key into the source: anything committed or uploaded must be treated as leaked.
// ═══════════════════════════════════════════════════════════════════════════
const tvQuotes = process.env.TV_PRICES === "off" || DEMO_DATA ? null : createTradingViewQuotes({ post: tvPostJson, now: Date.now });
const market = createMarketData({
  fetchJson,
  primaryQuote: tvQuotes ? (a) => tvQuotes.getQuote(a) : undefined,
  now: Date.now,
  twelveDataKey: process.env.TWELVE_DATA_API_KEY || undefined,
  log: (m) => console.log(m),
});

const newsService = withNewsFallback(
  createNewsService({
    fetchJson,
    fetchText,
    now: Date.now,
    keys: {
      polygon: process.env.POLYGON_API_KEY || undefined,
      newsapi: process.env.NEWS_API_KEY || undefined,
      finnhub: [process.env.FINNHUB_API_KEY_1, process.env.FINNHUB_API_KEY_2].filter((k): k is string => !!k),
    },
    log: (m) => console.log(m),
  }),
  // Yahoo Finance headlines are asked only when the sources above gave nothing
  createNewsService({ fetchJson, fetchText, now: Date.now, keys: {}, only: ["yahoo"], log: (m) => console.log(m) }),
);

const priceBook = new PriceBook();
const calendarService = createCalendarService({ fetchJson, now: Date.now, url: process.env.CALENDAR_URL || undefined });
const sentimentFeeds = createSentimentFeeds({ fetchJson, now: Date.now });
const webSearch = createWebSearch({ fetchJson, fetchText, now: Date.now, tavilyKey: process.env.TAVILY_API_KEY || undefined });
const forecastStore = createForecastStore({ now: Date.now });
const marketApi = createMarketApi({ market, news: newsService, book: priceBook, calendar: calendarService, feeds: sentimentFeeds, forecasts: forecastStore, now: Date.now, log: (m) => console.log(m) });

/** Last REAL price per asset (empty until the first quote arrives). Kept for the older prompt / offline-fallback code. */
const tickerPrices: Record<string, number> = {};

/** Real headlines in the older { title, source, timeAgo, summary } shape; "time ago" is computed now from the real publication time. */
function liveNewsFor(asset: string): Array<{ title: string; source: string; timeAgo: string; summary: string }> {
  if (!isAssetSymbol(asset)) return [];
  const now = Date.now();
  return newsService.peek(asset, { limit: 5 }).map((n) => toLegacy(n, now));
}

// Keep the news cache warm for the assets the sentiment screens use, so the first request is instant.
const NEWS_WARM_ASSETS = ["XAUUSD", "BTCUSD", "EURUSD"] as const;
let newsWarmRunning = false;
async function warmNews(): Promise<void> {
  if (newsWarmRunning) return;
  newsWarmRunning = true;
  try {
    for (const asset of NEWS_WARM_ASSETS) {
      try {
        await newsService.getNews(asset);
      } catch (e) {
        console.log(`[NEWS WARM] ${asset}: ${errorMessage(e)}`);
      }
    }
  } finally {
    newsWarmRunning = false;
  }
}
setTimeout(() => { warmNews().catch(() => {}); }, 3_000);
setInterval(() => { warmNews().catch(() => {}); }, 11 * 60_000);

// ═══════════════════════════════════════════════════════════════════════════
//  §13 ─ OFFLINE FALLBACK DATA GENERATORS
//  Used when ALL AI models fail (extremely rare). Never shows raw errors.
// ═══════════════════════════════════════════════════════════════════════════
function calcNewsSentiment(asset: string, direction: string) {
  // REAL headlines only (src/server/news.ts). With none available the result says so instead of inventing any.
  const news = liveNewsFor(asset);
  const isBull = String(direction).toUpperCase().includes("BULL");
  const bk  = ["rally","surge","gain","buy","up","high","bull","growth","jump","rise","positive","strong"];
  const brk = ["drop","fall","sell","down","low","bear","decline","plunge","crash","negative","weak","slump"];
  let pos = 0, neg = 0;
  const bulletins = news.map(n => {
    const t = (n.title + " " + n.summary).toLowerCase();
    let bc = 0, brc = 0;
    bk.forEach(k  => { if (t.includes(k)) bc++;  });
    brk.forEach(k => { if (t.includes(k)) brc++; });
    let sentiment: "BULL"|"BEAR"|"NEUTRAL" = "NEUTRAL";
    if (bc > brc) { sentiment = "BULL"; pos++; } else if (brc > bc) { sentiment = "BEAR"; neg++; }
    return { title: n.title, sentiment, source: n.source, timeAgo: n.timeAgo, summary: n.summary };
  });
  // Plain keyword tally over the real headlines: no random jitter and no artificial floor.
  const base  = 50 + (isBull ? (pos - neg) : (neg - pos)) * 12;
  const score = Math.max(0, Math.min(100, base));
  const side  = isBull ? "bullish" : "bearish";
  return {
    confidenceScore: score,
    newsBulletins: bulletins,
    confluenceExplanation: news.length === 0
      ? `No live headlines are available for **${asset}** right now, so the **${direction}** bias cannot be checked against news (neutral 50).`
      : `${news.length} live headline(s) for **${asset}**: ${pos} bullish / ${neg} bearish by simple keyword count, which gives ${score}% alignment with the **${direction}** bias (keyword tally, not a model).`,
    recommendation: news.length === 0
      ? "No news evidence either way: rely on the chart structure on closed candles."
      : score >= 62
        ? `Headline tone is ${side}-leaning, in line with this bias. Still require closed-candle confirmation on the chart.`
        : score <= 38
          ? `Headline tone runs against this bias. Wait for closed-candle structure to confirm it or stand aside.`
          : "Headlines are mixed. Rely on the chart structure on closed candles.",
  };
}

// Offline placeholders. They contain NO invented market content: no bias, no news, no events, no price levels,
// no probabilities. The routes flag them with isSimulated:true and the UI says the AI service was unavailable.
const OFFLINE = "UNAVAILABLE";

function getFallbackSentiment(_asset: string) {
  return {
    bias: "NEUTRAL",
    biasStrength: 0,
    institutionalAction: OFFLINE,
    retailSentimentRatio: 50,
    fearAndGreedIndex: 50,
    crowdState: OFFLINE,
    panicRate: 0,
    fomoSpeed: 0,
    institutionsOutlook: "The AI sentiment service is unavailable right now, so there is no sentiment text to show. Real headlines are listed separately.",
    newsBulletins: [] as unknown[],
    redFolderEvents: [] as unknown[],
    macroReportDetails: {
      rateDiff: "-", yieldCurve: "-", corePce: "-", liquidityVoid: "-", stressIndex: 0,
      recommend: "No macro assessment available offline.",
      outlookDetails: "The AI macro service is unavailable right now.",
    },
  };
}

function getFallbackAnalysis(asset: string, timeframe: string, _strategies: string[]) {
  return {
    confluenceTypes: OFFLINE,
    probabilityScore: 0,
    probabilityLabel: "LOW",
    entryPrice: 0, stopLoss: 0, takeProfit1: 0, takeProfit2: 0,
    probabilityTP1: 0, probabilityTP2: 0,
    details: `The AI chart-analysis service is unavailable, so ${asset}/${timeframe} was NOT analysed. No levels or probabilities are provided.`,
    liquidityVoids: [] as unknown[],
  };
}

function getScannerFallback(
  _asset: string, _timeframe: string, _tradeStyle: string,
  _strategies: string[], _currentPrice: number
) {
  return {
    strategiesUsed: [] as string[],
    psychologicalStructure: "",
    newsOutlookCode: "",
    limitOrder: 0, stopLoss: 0, tp1: 0, tp2: 0, tp3: 0,
    directionSkew: OFFLINE,
    reversalProb: "-",
    complianceScore: "-",
    limitPlacementTime: "",
    placementReason: "The AI service is unavailable. This is not an analysis result; use the Scanner's deterministic engine instead.",
  };
}


// ═══════════════════════════════════════════════════════════════════════════
//  §14 ─ EXPRESS APP + MIDDLEWARE
// ═══════════════════════════════════════════════════════════════════════════
const app  = express();
const PORT = Number(process.env.PORT) || 3000;

// Express 4 ignores the promise an async handler returns: without this guard a single malformed request body
// (e.g. {"messages": null}) rejects inside a handler and terminates the whole server. Errors now reach jsonErrorHandler.
guardAsyncRoutes(app as any);
process.on("unhandledRejection", (reason) => {
  console.error("[UNHANDLED REJECTION]", errorMessage(reason));
});

// Small hardening for the website: no "X-Powered-By: Express" banner, no MIME sniffing, and an explicit referrer policy
// (the same value current browsers use by default). Nothing here changes how a page or an API answer looks.
app.disable("x-powered-by");
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

// JSON answers, the JS/CSS bundle and the HTML page were sent uncompressed (about 3x the bytes). Hosting plans bill outbound
// traffic, so everything compressible is compressed now. WebSocket frames do not pass through here (see the tick hub below).
app.use(compression({ threshold: 1024 }));

// ── Request limits ──────────────────────────────────────────────────────────────────────────────────────────────
// Behind a PaaS proxy (Render, Railway, Fly, Cloud Run) req.ip must be the visitor and not the proxy, or every IP-based
// limit below would count all visitors together. TRUST_PROXY sets how many proxy hops to trust (default: 1 in production).
// A signed-in admin can check the result at GET /api/admin/client-ip. See .env.example.
const trustProxy = parseTrustProxy(process.env.TRUST_PROXY, process.env.NODE_ENV === "production");
if (trustProxy !== false) app.set("trust proxy", trustProxy);
// Alternative to counting hops: CLIENT_IP_HEADER=true-client-ip (Render) or cf-connecting-ip (Cloudflare). See .env.example.
setClientIpHeader(process.env.CLIENT_IP_HEADER);

const HOUR = 3_600_000;
/**
 * Flood guard for the whole API: only meant to stop runaway loops, so the default is high (100 requests per second per IP).
 * Many phones can share one carrier IP, and if TRUST_PROXY is wrong all visitors share one bucket, so a low value here could
 * block everybody. The strict limits are per signed-in user. RATE_LIMIT_API_PER_MIN=0 turns this guard off.
 */
const API_PER_MIN = envInt(process.env.RATE_LIMIT_API_PER_MIN, 6000, 0);
if (API_PER_MIN > 0) {
  app.use("/api", createRateLimiter({
    windowMs: 60_000, max: API_PER_MIN, key: keyByIp,
    message: "Too many requests from this network. Wait a minute and try again.",
  }));
}
console.log(`[LIMITS] trust proxy: ${String(trustProxy)}, client IP header: ${process.env.CLIENT_IP_HEADER || "none"}, API guard: ${API_PER_MIN || "off"}/min per IP`);
/** Cloud-AI routes (only reachable with ENABLE_CLOUD_AI=true): per signed-in user, otherwise per IP. */
const aiLimiter = createRateLimiter({
  windowMs: 10 * 60_000, max: envInt(process.env.RATE_LIMIT_AI_PER_10MIN, 30), key: keyByUserOrIp,
  message: "Too many AI requests. Wait a few minutes and try again.",
});
const searchLimiter = createRateLimiter({
  windowMs: 60_000, max: envInt(process.env.RATE_LIMIT_SEARCH_PER_MIN, 120), key: keyByIp,
  message: "Too many searches. Wait a minute and try again.",
});
const pushWatchLimiter = createRateLimiter({
  windowMs: HOUR, max: envInt(process.env.RATE_LIMIT_PUSH_WATCH_PER_HOUR, 120), key: keyByUser,
  message: "Too many alert updates. Try again later.",
});

// The forecast job's token is checked before its body is read. The payload is large (up to 32 paths x 96 steps per forecast).
const kronosAuth = (req: any, res: any, next: any) => {
  const secret = process.env.KRONOS_INGEST_TOKEN || "";
  if (!secret) return res.status(503).json({ error: "Forecast ingest is not enabled on this server (KRONOS_INGEST_TOKEN is not set)." });
  const got = Buffer.from(String(req.get("x-kronos-token") || ""));
  const want = Buffer.from(secret);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return res.status(401).json({ error: "Invalid token." });
  next();
};
app.use("/api/kronos/ingest", kronosAuth, express.json({ limit: "10mb" }));

// Everything else carries small JSON only. A route that needs more gets its own larger parser ABOVE these two lines.
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ limit: "100kb", extended: true }));

/**
 * RULE 3 MIDDLEWARE — Page-Context Active Tracker
 *
 * The frontend sends its current page on every API call via EITHER:
 *   Header: X-Active-Page: SCANNER       (preferred — works with fetch headers)
 *   Body:   { "activePage": "SCANNER" }  (fallback for simple POST bodies)
 *
 * When the declared page differs from the current active page, switchPage()
 * kills all pending requests for the old page IMMEDIATELY and re-allocates
 * the remaining RPM quota to the new page.
 */
app.use((req, _res, next) => {
  const declared = (
    (req.headers["x-active-page"] as string | undefined) ||
    (req.body?.activePage as string | undefined) ||
    ""
  ).toUpperCase().trim();

  const VALID: string[] = ["SCANNER","CHARTS","CHAT","STRATEGY","VERIFY"];
  if (VALID.includes(declared)) switchPage(declared as PageId);
  next();
});

// ═══════════════════════════════════════════════════════════════════════════
//  §15 ─ DIAGNOSTIC ENDPOINT  GET /api/rpm-status
//  Real-time view of quota usage, active page, cache warmth, prefetch state.
//  Use from a debug overlay on the frontend (F12 dev tools or HUD).
// ═══════════════════════════════════════════════════════════════════════════
/** Cloud-AI endpoints answer 503 immediately when the switch is off: no model call, no token cost. */
const requireCloudAi = (_req: any, res: any, next: any) => {
  if (CLOUD_AI) return next();
  res.status(503).json({ success: false, cloudAiDisabled: true, error: "Cloud AI is turned off on this server. Use the on-device AI." });
};
app.get("/api/config", (_req, res) => { res.set("Cache-Control", "no-store"); res.json({ cloudAi: CLOUD_AI, vision: VISION_AI, push: PUSH_ON, demo: DEMO_DATA }); });

// Admin-only routes: the signed-in user's e-mail must be VERIFIED and listed in ADMIN_EMAILS (comma separated).
// With ADMIN_EMAILS unset they are closed for everybody.
const ADMIN_EMAILS = parseAdminEmails(process.env.ADMIN_EMAILS);
const requireAdmin = async (req: AuthRequest, res: any, next: any) => {
  await requireAuth(req, res, () => {
    if (!isAdminUser(req.user, ADMIN_EMAILS)) return res.status(403).json({ error: "Forbidden" });
    next();
  });
};

// Which address does the server think a caller has? Open this (signed in as admin) and compare "clientIp" with your real
// public IP. If it shows a proxy address instead, raise TRUST_PROXY or set CLIENT_IP_HEADER (see .env.example).
app.get("/api/admin/client-ip", requireAdmin, (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    clientIp: clientIp(req), // the address every IP-based limit uses
    ip: req.ip, ips: req.ips,
    xForwardedFor: req.get("x-forwarded-for") ?? null,
    trueClientIp: req.get("true-client-ip") ?? null,
    cfConnectingIp: req.get("cf-connecting-ip") ?? null,
    remoteAddress: req.socket?.remoteAddress ?? null,
    trustProxy: app.get("trust proxy"),
    clientIpHeader: process.env.CLIENT_IP_HEADER || null,
  });
});

// Internal quota / cache state: admin only.
app.get("/api/rpm-status", requireAdmin, (_req, res) => {
  const activeLogs = rpmLog.filter(t => t > Date.now() - RPM_WINDOW);
  res.json({
    timestamp:        new Date().toISOString(),
    activePage:       currentActivePage,
    rpmUsed:          activeLogs.length,
    rpmFree:          rpmFreeSlots(),
    rpmLimit:         RPM_LIMIT,
    windowSec:        RPM_WINDOW / 1000,
    nextSlotIn:       rpmFreeSlots() > 0 ? "now" : `${Math.round(rpmWaitMs() / 1000)}s`,
    oldestCallAgo:    activeLogs.length > 0 ? `${Math.round((Date.now() - activeLogs[0]) / 1000)}s ago` : "none",
    prefetchRunning,
    cacheEntries:     cache.size,
    inFlightPerPage:  Object.fromEntries(
      [...pageCtrlMap.entries()].map(([pid, s]) => [pid, s.size])
    ),
    cacheWarmth: PREFETCHABLE.reduce((acc, p) => {
      const ck = p === "SCANNER"
        ? `scanner:${lastCtx.SCANNER.asset}:${lastCtx.SCANNER.timeframe}:${lastCtx.SCANNER.tradeStyle}`
        : p === "CHARTS"
        ? `chart:${lastCtx.CHARTS.asset}:${lastCtx.CHARTS.timeframe}:${[...lastCtx.CHARTS.strategies].sort().join(",")}`
        : p === "STRATEGY"
        ? `strategy:${lastCtx.STRATEGY.strategyId}:${lastCtx.STRATEGY.strategyName}:${lastCtx.STRATEGY.outputType}`
        : `verify:${lastCtx.VERIFY.asset}:${lastCtx.VERIFY.direction}`;
      acc[p] = cacheGet(ck) !== null ? "🟢 WARM" : "🔴 COLD";
      return acc;
    }, {} as Record<string, string>),
  });
});

// ═══════════════════════════════════════════════════════════════════════════
//  §15b ─ REAL MARKET DATA ENDPOINTS  (no AI quota is used, nothing is fabricated)
//    GET /api/ohlc?asset=XAUUSD&tf=1h&limit=300     closed candles (+ the forming one separately) and source metadata
//    GET /api/news?asset=XAUUSD&limit=20            real headlines: source, link and publication time (ISO, UTC)
//    GET /api/prices                                last real price per asset with a freshness status
//  When a data source is down these answer 502 with the reason; they never return invented data.
// ═══════════════════════════════════════════════════════════════════════════
app.get("/api/ohlc", async (req, res) => {
  const r = await marketApi.ohlc(req.query as Record<string, unknown>);
  res.set("Cache-Control", "no-store");
  return res.status(r.status).json(r.body);
});

app.get("/api/news", async (req, res) => {
  const r = await marketApi.news(req.query as Record<string, unknown>);
  res.set("Cache-Control", "no-store");
  return res.status(r.status).json(r.body);
});

app.get("/api/calendar", async (req, res) => {
  const r = await marketApi.calendar(req.query as Record<string, unknown>);
  res.set("Cache-Control", "no-store");
  return res.status(r.status).json(r.body);
});

app.get("/api/web-search", searchLimiter, async (req, res) => {
  const r = await webSearch.search(req.query.q);
  res.set("Cache-Control", "no-store");
  return res.json({ success: r.hits.length > 0, ...r });
});

app.get("/api/sentiment-feeds", async (req, res) => {
  const r = await marketApi.sentimentFeeds(req.query as Record<string, unknown>);
  res.set("Cache-Control", "no-store");
  return res.status(r.status).json(r.body);
});

app.get("/api/prices", (_req, res) => {
  const r = marketApi.prices();
  res.set("Cache-Control", "no-store");
  return res.status(r.status).json(r.body);
});

// Kronos forecast paths (computed by the scheduled job in tools/kronos and posted below). "unavailable" until the first post.
app.get("/api/forecast", (req, res) => {
  const r = marketApi.forecast(req.query as Record<string, unknown>);
  res.set("Cache-Control", "no-store");
  return res.status(r.status).json(r.body);
});

// The forecast job posts here. Both sides share one secret (KRONOS_INGEST_TOKEN); without it the route is closed.
app.post("/api/kronos/ingest", kronosAuth, (req, res) => {
  const r = forecastStore.ingest(req.body);
  console.log(`[KRONOS] ingest: ${r.accepted} accepted, ${r.rejected.length} rejected`);
  return res.status(r.accepted > 0 ? 200 : 422).json(r);
});

// ═══════════════════════════════════════════════════════════════════════════
//  §16 ─ AUTHENTICATION & CLOUD SQL PERSISTENCE ENDPOINTS
// ═══════════════════════════════════════════════════════════════════════════

// Sync user profile to PostgreSQL upon sign-in
app.post("/api/auth/sync", requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user?.uid;
    const email = req.user?.email || "";
    const { displayName, photoURL } = req.body;
    if (!uid) return res.status(401).json({ error: "Missing UID" });

    const user = await getOrCreateUser(uid, email, displayName, photoURL);
    return res.json({ success: true, user });
  } catch (err: any) {
    console.error("[AUTH SYNC ERR]", err);
    return res.status(500).json({ error: "Failed to synchronize user profile" });
  }
});

// Get authenticated user info
app.get("/api/auth/me", requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: "Missing UID" });
    return res.json({ success: true, user: req.user });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || "Failed to fetch user" });
  }
});

// ---- Closed-app alerts: devices register an FCM token and post their PENDING signals (/api/push/watch); a watcher resolves them on real candles ----
let fcmSender: ReturnType<typeof createFcmSender> = null;
try { fcmSender = createFcmSender(process.env.FIREBASE_SERVICE_ACCOUNT_JSON); } catch (e) { console.error("[PUSH] FCM init failed:", e instanceof Error ? e.message : e); }
const PUSH_ON = !!fcmSender && !!process.env.SQL_HOST;
app.post("/api/push/register", requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user?.uid;
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    if (!uid) return res.status(401).json({ error: "Missing UID" });
    if (token.length < 20 || token.length > 4096) return res.status(400).json({ error: "Invalid token" });
    if (!process.env.SQL_HOST) return res.status(503).json({ error: "Database not configured" });
    await registerPushToken(uid, token, "android");
    return res.json({ success: true, push: PUSH_ON });
  } catch (err: any) { return res.status(500).json({ error: err?.message || "Failed to register" }); }
});
app.post("/api/push/unregister", requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user?.uid;
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    if (!uid || !token) return res.status(400).json({ error: "Missing token" });
    if (process.env.SQL_HOST) await unregisterPushToken(uid, token);
    return res.json({ success: true });
  } catch (err: any) { return res.status(500).json({ error: err?.message || "Failed to unregister" }); }
});
// The phone posts the list of its PENDING signals (see src/services/pushWatch.ts); the watcher below resolves them while the app is closed.
app.post("/api/push/watch", requireAuth, pushWatchLimiter, async (req: AuthRequest, res) => {
  try {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: "Missing UID" });
    if (!process.env.SQL_HOST) return res.status(503).json({ error: "Database not configured" });
    const parsed = parseWatchList(req.body, Date.now(), isAssetSymbol);
    if (parsed.ok === false) return res.status(400).json({ error: parsed.error });
    await replaceWatchList(uid, parsed.items);
    return res.json({ success: true, watching: parsed.items.length, dropped: parsed.dropped, push: PUSH_ON });
  } catch (err: any) {
    console.error("[PUSH WATCH ERR]", errorMessage(err));
    return res.status(500).json({ error: "Failed to update the alert list" });
  }
});
if (PUSH_ON) {
  const pushService = createPushService({
    store: pgPushStore,
    sender: fcmSender,
    getOhlc: async (asset, tf) => { const o = await market.getOhlc(asset as any, tf, 500); return { candles: o.candles, intervalSec: o.intervalSec }; },
    now: Date.now,
    log: (m) => console.log(m),
  });
  ensurePushTable().then(() => {
    setInterval(() => { void pushService.pass(); }, 60_000).unref();
    console.log("[PUSH] closed-app alerts watcher started (every 60s)");
  }).catch((e) => console.error("[PUSH] table setup failed:", e instanceof Error ? e.message : e));
}

// Fetch user trade journals from Cloud SQL
app.get("/api/user/journals", requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: "Missing UID" });
    const entries = await getUserJournal(uid);
    return res.json({ success: true, entries });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || "Failed to fetch journals" });
  }
});

// Save a new journal entry to Cloud SQL
app.post("/api/user/journals", requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user?.uid;
    if (!uid) return res.status(401).json({ error: "Missing UID" });
    const entry = await addJournalEntry(uid, req.body);
    return res.json({ success: true, entry });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || "Failed to save journal entry" });
  }
});

// Admin / Developer Endpoint: List all registered users with activity timestamps.
// This lists every user's e-mail address, so it is admin-only (see requireAdmin above).
app.get("/api/admin/users", requireAdmin, async (_req: AuthRequest, res) => {
  try {
    const userList = await listAllUsers();
    return res.json({ success: true, users: userList, count: userList.length });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || "Failed to list users" });
  }
});


// ═══════════════════════════════════════════════════════════════════════════
//  §17 ─ QUANT AI TRADING TERMINAL ENDPOINTS
// ═══════════════════════════════════════════════════════════════════════════

// ── ENDPOINT 1: Market Sentiment ─────────────────────────────────────────
//  Served entirely from the background-cron cache.
//  NEVER touches the active-page RPM quota.
app.post("/api/market-sentiment", requireCloudAi, aiLimiter, async (req, res) => {
  const asset: string = typeof req.body?.asset === "string" ? req.body.asset : "XAUUSD";
  const forceRefresh = req.body?.forceRefresh === true;

  if (!forceRefresh) {
    const cached = cacheGet(`sentiment:${asset}`);
    if (cached) return res.json({ success: true, data: cached, fromCache: true, isSimulated: false });
  }

  try {
    const data = await runSentimentTask(asset);
    return res.json({ success: true, data, fromCache: false, isSimulated: false });
  } catch (err: any) {
    console.log(`[SENTIMENT API ERR] ${err?.message || err}`);
    const cached = cacheGet(`sentiment:${asset}`);
    if (cached) return res.json({ success: true, data: cached, fromCache: true, isSimulated: false });
    return res.json({ success: true, data: getFallbackSentiment(asset), fromCache: false, isSimulated: true });
  }
});

// ── ENDPOINT 2b: Funded-account rules reader (the user's link -> plain numbers; uses the user's OWN Gemini key) ──
// The server fetches the page for the user, so the fetch is locked down: https on port 443, public addresses only
// (checked again at connect time, see safeFetch.ts), at most 3 redirects (each re-checked), text pages only, size-capped.
const rulesLimiter = createRateLimiter({
  windowMs: 10 * 60_000, max: envInt(process.env.RATE_LIMIT_RULES_PER_10MIN, 8), key: keyByIp,
  message: "Too many website reads. Wait a few minutes and try again.",
});
const safeFetchPage = createSafeFetch();
app.post(
  "/api/rules/read",
  (req: any, res: any, next: any) => {
    const ownKey = parseOwnGeminiKey(req.headers["x-gemini-key"]);
    if (!ownKey) return res.status(400).json({ success: false, needKey: true, error: "Reading a website needs your free GEMINI_API_KEY. Save it in My Desk → SRI AI." });
    req.ownKey = ownKey; // answered before the limiter, so a missing key never uses up the person's reads
    next();
  },
  rulesLimiter,
  async (req: any, res) => {
    const client = new GoogleGenAI({ apiKey: req.ownKey });
    const ask = async (system: string, userText: string) => {
      const call = (fast: boolean) => client.models.generateContent({
        model: "gemini-3.8-flash",
        contents: [{ role: "user", parts: [{ text: userText }] }],
        config: { systemInstruction: system, temperature: 0, responseMimeType: "application/json", ...(fast ? { thinkingConfig: { thinkingBudget: 0 }, maxOutputTokens: 6000 } : {}) },
      });
      try { return (await call(true).catch(() => call(false))).text || ""; }
      catch (e: any) {
        if (/API key|API_KEY|permission|401|403|invalid/i.test(errorMessage(e))) throw new Error("Google did not accept this GEMINI_API_KEY. Check it in My Desk → SRI AI.");
        throw new Error("The AI service did not answer. Try again in a minute.");
      }
    };
    try {
      const out = await readFundedRules(String(req.body?.url ?? ""), {
        lookup: async (h) => (await dnsLookup(h, { all: true })).map((a) => a.address),
        fetch: safeFetchPage,
        ask,
      });
      return res.json({ success: true, ...out });
    } catch (e: any) {
      // these messages are written for the user (see ruleReader.ts / safeFetch.ts); anything unexpected is shown generically
      const m = e instanceof Error ? e.message : "";
      const safe = /^(That |Only |The |Use |No |Google |Reading )/.test(m) && m.length < 400;
      if (!safe) console.log(`[RULES ERR] ${errorMessage(e)}`);
      return res.json({ success: false, error: safe ? m : "The website could not be read. Nothing was made up. Try another page of the site or enter the numbers by hand." });
    }
  },
);

// ── ENDPOINT 4: Trading Chatbot ───────────────────────────────────────────
app.post("/api/chat", requireCloudAi, optionalAuth, aiLimiter, async (req: AuthRequest, res) => {
  const body = req.body ?? {};
  const messages: any[] = Array.isArray(body.messages) ? body.messages : [];
  const chatMode: string = typeof body.chatMode === "string" ? body.chatMode : "TRADING";
  const activeContext: any = body.activeContext && typeof body.activeContext === "object" ? body.activeContext : {};
  const thinkingMode: string = typeof body.thinkingMode === "string" ? body.thinkingMode : "DEEP";
  const lastRaw = messages[messages.length - 1]?.content;
  const lastMsg: string = typeof lastRaw === "string" ? lastRaw : "";

  if (req.user?.uid) {
    logUserQuery(req.user.uid, `CHAT_${chatMode}`, lastMsg);
  }

  const askedAsset = String(activeContext.asset || "XAUUSD").toUpperCase() as AssetSymbol;
  const groundAsset: AssetSymbol = (ASSET_LIST as string[]).includes(askedAsset) ? askedAsset : "XAUUSD";
  let grounding: Awaited<ReturnType<typeof buildGrounding>> | null = null;
  if (chatMode === "TRADING") {
    grounding = await buildGrounding(groundAsset, {
      getOhlc: (a, tf, n) => market.getOhlc(a, tf, n),
      getCalendar: () => calendarService.get(),
      getNews: (a) => newsService.getNews(a, { limit: 6, maxAgeHours: 72 }),
      book: priceBook,
      now: Date.now,
    });
  }
  const chatLang = body.lang === "bn" ? "\n\nReply in Bengali (বাংলা script). Keep trading terms (order block, FVG, ATR, RSI, stop loss, take profit, BUY, SELL and similar), asset names and ALL numbers exactly as in English. Short, simple sentences." : "";
  const sysPrompt = (grounding
    ? groundedSystemPrompt(grounding, activeContext)
    : `Your name is SRI AI, the assistant of this trading app. If asked who or what you are, or which model you are, answer that you are SRI AI. You are a highly capable multi-purpose AI for coding, math, science, analysis, writing, and research.
If you are not sure of a fact, say so. If the user writes in Bengali (বাংলা), respond in clear Bengali. Use clean markdown formatting.`) + chatLang;

  const fmtMsgs = messages.map((m: any) => ({
    role: m?.role === "assistant" || m?.role === "model" ? "model" : "user",
    content: typeof m?.content === "string" ? m.content : "",
  }));

  const { ctrl, release } = allocCtrl("CHAT");
  res.on("finish", () => { release(); scheduleIdlePrefetch(); });

  try {
    const reply = await routedCall(fmtMsgs, {
      mode: thinkingMode === "FAST" ? "FAST" : "DEEP",
      systemPrompt: sysPrompt,
      temperature: 0.7,
      signal: ctrl.signal,
    });
    return res.json({ success: true, reply: String(grounding ? checkReply(reply, grounding) : reply).replace(/\b(Gemini|Gemma|Bard|Qwen[\w.-]*|GPT[\w.-]*|ChatGPT|Claude)\b/g, "SRI AI"), isSimulated: false, grounded: !!grounding });
  } catch (err: any) {
    if (isCancelled(err) || ctrl.signal.aborted)
      return res.json({ success: true, reply: "The request was cancelled because the page context changed. Ask again.", isSimulated: true, cancelled: true });
    console.log(`[CHAT ERR] ${err?.message}`);
    return res.json({ success: true, reply: "The cloud AI did not answer (timeout or service problem). No answer was made up. Try again, or switch to LOCAL to have the on-device model explain the engine report.", isSimulated: true });
  } finally {
    release();
  }
});

// ── ENDPOINT 6: Audio Transcription ──────────────────────────────────────
//  No speech-to-text model is wired in — this answers with a clearly labelled demo response.
app.post("/api/transcribe", async (_req, res) => {
  return res.json({
    success: true,
    text: "Demonstration transcription: Suggesting buy signals on XAUUSD based on Order Block mitigation.",
    isSimulated: true,
  });
});

app.use(jsonErrorHandler);

// ═══════════════════════════════════════════════════════════════════════════
//  §17 ─ HTTP SERVER + WEBSOCKET LIVE PRICE FEED
// ═══════════════════════════════════════════════════════════════════════════
const server = http.createServer(app);
// maxPayload: the only thing a client ever sends is a tiny {"type":"SUB","assets":[...]} message
const wss    = new WebSocketServer({ server, maxPayload: 2048 });

wss.on("error", (err) => {
  console.log("[WS Warning - Ignored]", err?.message);
});

server.on("error", (err: any) => {
  if (err?.code === "EADDRINUSE") {
    console.log(`[HTTP Notice] Port ${PORT} already bound.`);
  } else {
    console.log("[HTTP Server Notice]", err?.message);
  }
});

/**
 * Live prices reach a browser through the tick hub (src/server/tickHub.ts), which keeps outbound traffic small:
 * a client only gets the assets it subscribed to, at most one message per asset per WS_TICK_MS (default 1000 ms) carrying
 * the newest price, nothing when nothing changed, and a heartbeat every 15 s so the page's freshness badge stays right.
 * (The old code pushed every crypto tick of every asset to every client: ~10 MB per hour for ONE open tab.)
 */
const WS_TICK_MS = envInt(process.env.WS_TICK_MS, 1000, 250);
const tickHub = createTickHub({
  getTick: (a) => priceBook.tick(a, Date.now()),
  assets: ASSET_LIST,
  now: Date.now,
  minIntervalMs: WS_TICK_MS,
});
/** A new real quote for this asset: the hub decides if/when it goes out. No price yet -> nothing is sent. */
function broadcastTick(asset: AssetSymbol): void {
  tickHub.markDirty(asset);
}
setInterval(() => tickHub.flush(), Math.min(500, WS_TICK_MS)).unref();
// one log line every 10 minutes while somebody is connected: the actual outbound WebSocket volume, so a surprise is visible early
setInterval(() => {
  const s = tickHub.stats(true);
  if (s.clients > 0 || s.messages > 0) console.log(`[WS] last 10 min: ${s.clients} client(s), ${s.messages} messages, ${(s.bytes / 1e6).toFixed(2)} MB`);
}, 10 * 60_000).unref();

// REAL prices only. Yahoo Finance is polled every 30 s; there is no random "micro-fluctuation" any more. After every
// cycle each asset's last real price and status ("live" / "quiet" = market not trading / "stale" = feed down) is pushed,
// so clients can show the true state instead of a fake ticking price. bid/ask are drawn around the last price with a
// typical spread and flagged `spreadAssumed` (the feed has no order book).
const priceFeed = createPriceFeed({
  getQuote: (a) => market.getQuote(a),
  book: priceBook,
  now: Date.now,
  onQuote: (q) => { tickerPrices[q.asset] = q.price; },
  onCycle: () => { for (const a of ASSET_LIST) broadcastTick(a); },
  log: (m) => console.log(m),
});
// Polled quotes refresh every 10 s (Yahoo has no push feed); crypto additionally streams real-time bid/ask from Binance.
priceFeed.start(Number(process.env.PRICE_POLL_MS) >= 5000 ? Number(process.env.PRICE_POLL_MS) : 10_000);
if (process.env.BINANCE_STREAM !== "off" && !DEMO_DATA) {
  createBinanceStream({
    connect: (url) => new WsClient(url),
    now: Date.now,
    url: process.env.BINANCE_WS_URL ? `${process.env.BINANCE_WS_URL.replace(/\/+$/, "")}/stream?streams=btcusdt@bookTicker/ethusdt@bookTicker/solusdt@bookTicker` : undefined,
    onQuote: (q) => {
      priceBook.update(q, Date.now());
      tickerPrices[q.asset] = q.price;
      broadcastTick(q.asset);
    },
    log: (m) => console.log(m),
  }).start();
}

/** A client that never sends SUB within this time is an old build: it gets every asset, as before. */
const WS_LEGACY_GRACE_MS = 2000;
const wsAlive = new WeakMap<object, boolean>();
wss.on("connection", (ws) => {
  const client = { send: (d: string) => ws.send(d), isOpen: () => ws.readyState === 1 };
  tickHub.add(client);
  wsAlive.set(ws, true);
  const grace = setTimeout(() => { tickHub.legacyIfPending(client); }, WS_LEGACY_GRACE_MS);
  ws.on("pong", () => { wsAlive.set(ws, true); });
  ws.on("message", (data) => {
    try {
      const m = JSON.parse(String(data));
      if (m && m.type === "SUB") tickHub.subscribe(client, m.assets);
    } catch { /* not JSON: ignore */ }
  });
  ws.on("close", () => { clearTimeout(grace); tickHub.remove(client); });
  ws.on("error", () => { /* a dropped client must never take the server down */ });
});
// drop connections whose phone vanished without closing (a closed laptop, a lost signal), so nothing is sent into the void
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (wsAlive.get(ws) === false) { ws.terminate(); return; }
    wsAlive.set(ws, false);
    try { ws.ping(); } catch { /* closing anyway */ }
  });
}, 30_000).unref();

// ═══════════════════════════════════════════════════════════════════════════
//  §18 ─ VITE DEV / PRODUCTION STATIC SERVER + STARTUP
// ═══════════════════════════════════════════════════════════════════════════
async function startServer(): Promise<void> {
  // Development: the Vite dev server (imported here, not at the top, because the production image does not install vite).
  // Production, or no vite installed: the built website from dist/.
  let vite: { middlewares: any } | null = null;
  if (process.env.NODE_ENV !== "production") {
    try {
      const { createServer: createViteServer } = await import("vite");
      vite = await createViteServer({
        server: { middlewareMode: true, hmr: false },
        appType: "spa"
      });
    } catch (e) {
      console.warn(`[START] vite is not available (${errorMessage(e)}): serving the built website from dist/ instead.`);
    }
  }
  if (vite) {
    app.use(vite.middlewares);
  } else {
    const dist = path.join(process.cwd(), "dist");
    // Files in /assets/ have a content hash in their name, so they never change: browsers keep them for a year and never
    // ask again. The page itself, the service worker and the manifest are revalidated (a cheap 304 when unchanged).
    app.use(express.static(dist, {
      index: false,
      setHeaders(res, filePath) {
        const p = filePath.split(path.sep).join("/");
        if (p.includes("/dist/assets/")) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        else if (p.includes("/dist/icons/")) res.setHeader("Cache-Control", "public, max-age=604800");
        else res.setHeader("Cache-Control", "no-cache");
      },
    }));
    app.get("*", (_req, res) => { res.set("Cache-Control", "no-cache"); res.sendFile(path.join(dist, "index.html")); });
  }

  // Create any missing database tables (a fresh database then works without `npm run db:push`). Not awaited: a slow or
  // unreachable database must never keep the server from listening.
  if (process.env.SQL_HOST) void ensureSchema((m) => console.warn(m)).catch((e) => console.error("[DB] schema check failed:", errorMessage(e)));

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`
╔══════════════════════════════════════════════════════════════╗
║        SRI AI QUANT TRADING TERMINAL V3.1 PRO                ║
╠══════════════════════════════════════════════════════════════╣
║  PORT      : ${PORT}                                             ║
║  ENGINE    : SRI AI Quant Intelligence Core (Active)         ║
╠══════════════════════════════════════════════════════════════╣
║  🧠 Market Scanner   : Deep Quantitative Reasoning           ║
║  💬 AI Co-Pilot      : Real-Time Algorithmic Trading Assistant ║
║  🔧 Strategy Matrix  : 100-Strategy Corporate Catalog         ║
║  📊 Chart Analysis   : Multi-Timeframe High-Speed Engine      ║
║  📡 Sentiment News   : Live Institutional Sentiment Engine    ║
╠══════════════════════════════════════════════════════════════╣
║  🔐 AUTH    : Google Sign-In & Secure Session Sync           ║
║  🗄️  DATABASE: PostgreSQL through SQL_* (optional)            ║
║  ✅ ENGINE  — Closed-Candle Stabilization (No-Repaint)      ║
║  ✅ STATUS  — GET /api/rpm-status (admin only)               ║
╚══════════════════════════════════════════════════════════════╝`);
  });
}

startServer();
