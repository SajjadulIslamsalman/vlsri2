/**
 * Prompt construction and answer checking for the local explainer.
 * The language model never produces a trade: it only explains the deterministic engine's report, and every
 * number it writes is checked against that report afterwards.
 */
import type { TechnicalReport, Zone } from "../../engine/index.ts";
import type { ChatMsg } from "./protocol.ts";
import { languageInstruction } from "../../services/i18n.ts";

const r = (x: number | null | undefined, d = 5) => (x == null || !Number.isFinite(x) ? null : Number(x.toFixed(d)));
const zoneBrief = (z: Zone) => ({ kind: z.kind, side: z.direction, top: r(z.top), bottom: r(z.bottom) });

/** The only facts the model is given. Kept small: a 0.6B model loses track of long contexts. */
export function summarizeReport(asset: string, tf: string, rep: TechnicalReport) {
  const p = rep.plan;
  return {
    asset, timeframe: tf,
    candleOpenTimeUtc: rep.asOfTime ? new Date(rep.asOfTime * 1000).toISOString() : null,
    price: r(rep.price), atr: r(rep.atr), rsi: r(rep.rsi, 1),
    trend: rep.structure.trend, swings: rep.structure.swingPattern, zone: rep.structure.pdZone,
    lastStructureEvent: rep.structure.lastEvent ? { type: rep.structure.lastEvent.type, side: rep.structure.lastEvent.direction, level: r(rep.structure.lastEvent.level) } : null,
    bias: rep.bias,
    confluence: { net: rep.confluence.net, factors: rep.confluence.items.map((i) => `${i.label} (${i.points > 0 ? "+" : ""}${i.points})`) },
    nearZones: [...rep.zones.orderBlocks.slice(-2), ...rep.zones.fvg.slice(-2), ...rep.zones.support.slice(-1), ...rep.zones.resistance.slice(-1)].map(zoneBrief),
    plan: p ? { side: p.direction, order: p.orderType, entry: r(p.entry), stopLoss: r(p.stopLoss), takeProfits: p.takeProfits.map((x) => r(x)), riskReward: p.rr, basis: p.basis, invalidation: p.invalidation } : null,
    noTradeReasons: rep.noTradeReasons,
    facts: rep.reasons,
    warnings: rep.warnings,
  };
}

export const SYSTEM_PROMPT = [
  "Your name is SRI AI, the assistant built into this trading app. If anyone asks who or what you are, or which model you are, answer that you are SRI AI. You explain trading charts.",
  "You receive a JSON REPORT produced by a deterministic rules engine from closed candles. The REPORT is the only source of truth.",
  "Rules:",
  "1. Use ONLY numbers that appear in the REPORT. Never invent, estimate, round differently or extrapolate prices, levels, percentages or probabilities.",
  "2. If REPORT.plan is null, say there is no trade and explain why using noTradeReasons. Do not suggest levels.",
  "3. Never promise profit and never give a win probability. The confluence score is a checklist count, not a probability.",
  "4. If the question needs data that is not in the REPORT (news, live price, other timeframes), say you do not have it.",
  "5. Be concise: at most 6 short sentences. Answer in the language of the user's question.",
].join("\n");

const NO_THINK = " /no_think";

/** History is trimmed to the last 4 turns so the context stays small. */
export function buildMessages(summary: unknown, history: ChatMsg[], question: string): ChatMsg[] {
  const turns = history.filter((m) => m.role !== "system").slice(-4);
  return [
    { role: "system", content: `${SYSTEM_PROMPT}\n\nREPORT:\n${JSON.stringify(summary)}` },
    ...turns,
    { role: "user", content: question.trim() + NO_THINK },
  ];
}

export const GENERAL_SYSTEM_PROMPT = [
  "Your name is SRI AI, the assistant built into this trading app, running on the user's device. If anyone asks who or what you are, or which model you are, answer that you are SRI AI.",
  "Answer any topic clearly and honestly. If you are not sure, say so instead of guessing.",
  "If SOURCES are given, base facts on them and mention the source number like [1]. Never invent facts that are not in SOURCES for current events, prices or people.",
  "Answer in the language of the user's question (Bengali questions get Bengali answers). Be concise: at most 8 short sentences.",
].join("\n");

export const TRADING_CHAT_PROMPT = [
  "Your name is SRI AI, the trading assistant built into this app, running on the user's device. If anyone asks who or what you are, or which model you are, answer that you are SRI AI. You can talk about anything, but you focus on trading, markets and risk.",
  "If a REPORT (JSON from a deterministic rules engine) is given, it is the only source of truth for this chart: use only numbers that appear in it, never invent levels or probabilities, never promise profit.",
  "If SOURCES are given, use them for facts and cite like [1]. If neither REPORT nor SOURCES has the answer, say you do not have it.",
  "Remind the user briefly about risk when they ask for a trade decision. Answer in the language of the question. At most 8 short sentences.",
].join("\n");

/** General / trading chat for the on-device model, with optional engine report and web sources. */
export function buildChatMessages(
  mode: "GENERAL" | "TRADING",
  history: ChatMsg[],
  question: string,
  extra: { summary?: unknown; sources?: string; lang?: "en" | "bn" } = {},
): ChatMsg[] {
  const turns = history.filter((m) => m.role !== "system").slice(-4);
  let sys = mode === "GENERAL" ? GENERAL_SYSTEM_PROMPT : TRADING_CHAT_PROMPT;
  if (mode === "TRADING" && extra.summary) sys += `\n\nREPORT:\n${JSON.stringify(extra.summary)}`;
  if (extra.sources) sys += `\n\nSOURCES (web search just now):\n${extra.sources}`;
  if (extra.lang === "bn") sys += `\n\n${languageInstruction("bn")}`;
  return [{ role: "system", content: sys }, ...turns, { role: "user", content: question.trim() + NO_THINK }];
}

export const EXPLAIN_QUESTION = "Explain this report: what is the market structure, what is the engine's plan (or why is there no trade), and what would invalidate it?";

/** Qwen3 may emit <think>...</think> (possibly unterminated while streaming). Remove it. */
export function stripThink(s: string): string {
  return s.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/<think>[\s\S]*$/, "").replace(/^\s+/, "");
}

function collectNumbers(x: unknown, out: number[]) {
  if (typeof x === "number" && Number.isFinite(x)) out.push(x);
  else if (typeof x === "string") for (const m of x.matchAll(/-?\d[\d,]*\.?\d*/g)) { const n = Number(m[0].replace(/,/g, "")); if (Number.isFinite(n)) out.push(n); }
  else if (Array.isArray(x)) x.forEach((v) => collectNumbers(v, out));
  else if (x && typeof x === "object") Object.values(x).forEach((v) => collectNumbers(v, out));
}

/**
 * Numbers in `answer` that do not occur in the report. Small whole numbers (<= 20, e.g. "2 reasons", "TP1") are
 * ignored; a number written with fewer decimals than the report's counts as the same number (2043.1 ~ 2043.12).
 */
export function unsupportedNumbers(answer: string, summary: unknown, alsoAllowed: readonly number[] = []): string[] {
  const allowed: number[] = [1, 2, 3, ...alsoAllowed];
  collectNumbers(summary, allowed);
  const bad: string[] = [];
  for (const m of answer.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const raw = m[0].replace(/,/g, "");
    const n = Number(raw);
    if (!Number.isFinite(n)) continue;
    const dec = raw.includes(".") ? raw.split(".")[1].length : 0;
    if (dec === 0 && n <= 20) continue;
    const tol = 0.5 * Math.pow(10, -dec) + 1e-9;
    if (!allowed.some((a) => Math.abs(a - n) <= tol)) bad.push(m[0]);
  }
  return [...new Set(bad)];
}

/** The assistant is branded SRI AI everywhere: never show the underlying model's own name. */
export function brandName(text: string): string {
  return text
    .replace(/\bQwen[\w.-]*/gi, "SRI AI")
    .replace(/\bAlibaba(?: Cloud)?\b/gi, "the SRI team")
    .replace(/\bTongyi\w*/gi, "SRI AI");
}
