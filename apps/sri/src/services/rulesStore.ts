/**
 * What the Rules page remembers on this phone: the calculator inputs, the user's own trading rules, today's ticks and
 * the funded-account numbers. Storage is wrapped in try/catch (private mode can throw) and everything read back is cleaned,
 * so a damaged value can never break the page.
 */
import type { FundedRules } from "./riskCalc.ts";

export type Mood = "calm" | "ok" | "rushed" | "tired" | "angry";
export const MOODS: Mood[] = ["calm", "ok", "rushed", "tired", "angry"];
export interface PersonalRule { id: string; text: string }
export interface Inputs { balance: string; riskPct: string; dailyLossPct: string; rr: string; winRatePct: string; targetPct: string; entry: string; stop: string; symbol: string; valuePerUnit: string; lotStep: string; maxLossStreak: string; maxTrades: string; dailyTargetPct: string; maxDdPct: string; growthPct: string; cooldownMin: string }
export interface RulesState { inputs: Inputs; rules: PersonalRule[]; checks: { day: string; ids: string[] }; /** today's trades as profit/loss dollars, oldest first */ log: { day: string; usd: number[] }; /** how many of my rules I ticked on each recent day */ history: Record<string, { done: number; total: number }>; /** profit/loss dollars per day (last month) */ pnlDays: Record<string, number>; /** how I feel today */ mood: { day: string; v: Mood | null }; /** epoch ms until which I wait after a loss (0 = none) */ cooldownUntil: number; funded: FundedRules | null; /** every account type read from the firm's page */ plans: FundedRules[]; planIdx: number; fundedUrl: string }

export const DEFAULT_RULES: PersonalRule[] = [
  { id: "r1", text: "Risk at most 1% of the account on one trade." },
  { id: "r2", text: "Stop for the day after 2 losing trades in a row." },
  { id: "r3", text: "Always set the stop-loss before entering." },
  { id: "r4", text: "No trade 15 minutes before or after big news." },
  { id: "r5", text: "Never move the stop-loss further away." },
  { id: "r6", text: "No revenge trades. Wait 30 minutes after a loss." },
];

export const DEFAULT_INPUTS: Inputs = { balance: "1000", riskPct: "1", dailyLossPct: "3", rr: "2", winRatePct: "45", targetPct: "10", entry: "", stop: "", symbol: "XAUUSD", valuePerUnit: "100", lotStep: "0.01", maxLossStreak: "2", maxTrades: "0", dailyTargetPct: "", maxDdPct: "10", growthPct: "5", cooldownMin: "30" };

export const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const KEY = "sri_rules_v1";

const clip = (v: unknown, n: number, fallback = ""): string => (typeof v === "string" ? v.slice(0, n) : typeof v === "number" && Number.isFinite(v) ? String(v).slice(0, n) : fallback);
const numOrNull = (v: unknown, lo: number, hi: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

export function sanitizeFunded(f: any): FundedRules | null {
  if (!f || typeof f !== "object") return null;
  return {
    firm: typeof f.firm === "string" ? f.firm.slice(0, 80) : null,
    accountSize: numOrNull(f.accountSize, 1, 1e9), profitTargetPct: numOrNull(f.profitTargetPct, 0, 100), dailyLossPct: numOrNull(f.dailyLossPct, 0, 100), maxDrawdownPct: numOrNull(f.maxDrawdownPct, 0, 100),
    drawdownType: f.drawdownType === "static" || f.drawdownType === "trailing" ? f.drawdownType : "unknown",
    minTradingDays: numOrNull(f.minTradingDays, 0, 3650), maxTradingDays: numOrNull(f.maxTradingDays, 0, 3650), profitSplitPct: numOrNull(f.profitSplitPct, 0, 100),
    newsRule: typeof f.newsRule === "string" ? f.newsRule.slice(0, 300) : null, weekendRule: typeof f.weekendRule === "string" ? f.weekendRule.slice(0, 300) : null, consistencyRule: typeof f.consistencyRule === "string" ? f.consistencyRule.slice(0, 300) : null,
    otherRules: Array.isArray(f.otherRules) ? f.otherRules.filter((x: unknown) => typeof x === "string").map((x: string) => x.slice(0, 200)).slice(0, 10) : [],
    planName: typeof f.planName === "string" ? f.planName.slice(0, 60) : null,
    steps: numOrNull(f.steps, 0, 3),
    accountSizes: Array.isArray(f.accountSizes) ? f.accountSizes.filter((x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 1 && x <= 1e9).slice(0, 12) : [],
    phase2TargetPct: numOrNull(f.phase2TargetPct, 0, 100),
  };
}

export function sanitizeState(raw: unknown, today = dayKey()): RulesState {
  const o: any = raw && typeof raw === "object" ? raw : {};
  const i: any = o.inputs && typeof o.inputs === "object" ? o.inputs : {};
  const inputs = Object.fromEntries((Object.keys(DEFAULT_INPUTS) as Array<keyof Inputs>).map((k) => [k, clip(i[k], 24, DEFAULT_INPUTS[k])])) as unknown as Inputs;
  const rules: PersonalRule[] = Array.isArray(o.rules)
    ? o.rules.filter((r: any) => r && typeof r.id === "string" && typeof r.text === "string").slice(0, 40).map((r: any) => ({ id: r.id.slice(0, 20), text: r.text.slice(0, 200) }))
    : DEFAULT_RULES;
  const ids = new Set(rules.map((r) => r.id));
  const c: any = o.checks && typeof o.checks === "object" ? o.checks : {};
  // ticks belong to one day: a new day starts with everything unticked
  const checks = c.day === today && Array.isArray(c.ids) ? { day: today, ids: c.ids.filter((x: unknown): x is string => typeof x === "string" && ids.has(x)) } : { day: today, ids: [] };
  const lg: any = o.log && typeof o.log === "object" ? o.log : {};
  const log = lg.day === today && Array.isArray(lg.usd) ? { day: today, usd: lg.usd.filter((x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && Math.abs(x) < 1e9).slice(0, 200) } : { day: today, usd: [] };
  const hs: any = o.history && typeof o.history === "object" && !Array.isArray(o.history) ? o.history : {};
  const history: Record<string, { done: number; total: number }> = {};
  for (const k of Object.keys(hs).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(-14)) {
    const h = hs[k];
    if (h && Number.isInteger(h.done) && Number.isInteger(h.total) && h.total > 0 && h.total <= 40 && h.done >= 0 && h.done <= h.total) history[k] = { done: h.done, total: h.total };
  }
  const pd: any = o.pnlDays && typeof o.pnlDays === "object" && !Array.isArray(o.pnlDays) ? o.pnlDays : {};
  const pnlDays: Record<string, number> = {};
  for (const k of Object.keys(pd).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(-31)) if (typeof pd[k] === "number" && Number.isFinite(pd[k]) && Math.abs(pd[k]) < 1e9) pnlDays[k] = pd[k];
  const mo: any = o.mood && typeof o.mood === "object" ? o.mood : {};
  const mood = { day: today, v: mo.day === today && (MOODS as string[]).includes(mo.v) ? (mo.v as Mood) : null };
  const cooldownUntil = typeof o.cooldownUntil === "number" && Number.isFinite(o.cooldownUntil) && o.cooldownUntil > 0 && o.cooldownUntil < 4e12 ? o.cooldownUntil : 0;
  const plans: FundedRules[] = Array.isArray(o.plans) ? o.plans.slice(0, 8).map(sanitizeFunded).filter((x: FundedRules | null): x is FundedRules => x != null) : [];
  return { inputs, rules, checks, log, history, pnlDays, mood, cooldownUntil, funded: sanitizeFunded(o.funded), plans, planIdx: Number.isInteger(o.planIdx) && o.planIdx >= 0 && o.planIdx < plans.length ? o.planIdx : 0, fundedUrl: clip(o.fundedUrl, 600) };
}

export function loadState(): RulesState {
  try { return sanitizeState(JSON.parse(localStorage.getItem(KEY) || "null")); } catch { return sanitizeState(null); }
}
export function saveState(s: RulesState) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode: the page still works for this visit */ }
}

/** parse what the user typed ("1,000" or "0.5"); empty or broken text is NaN */
export const n = (s: string): number => (s.trim() === "" ? NaN : Number(s.replace(/,/g, "")));

/** the last `days` calendar days ending today, oldest first, with the share of rules followed (null = no record) */
export function lastDays(history: RulesState["history"], today: string, days = 7): Array<{ day: string; pct: number | null }> {
  const [y, m, d] = today.split("-").map(Number);
  const out: Array<{ day: string; pct: number | null }> = [];
  for (let k = days - 1; k >= 0; k--) {
    const dt = new Date(y, m - 1, d - k);
    const key = dayKey(dt);
    const h = history[key];
    out.push({ day: key, pct: h ? Math.round((h.done / h.total) * 100) : null });
  }
  return out;
}
