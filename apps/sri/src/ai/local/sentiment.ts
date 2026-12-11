/**
 * Headline tone scoring helpers (pure). The classifier is a DistilRoBERTa model fine-tuned on financial news; it rates
 * the TONE of a headline (positive / negative / neutral). That is not a price forecast: good news for a company is
 * not necessarily good for gold or the dollar, so the UI calls the result "headline tone".
 */
export const SENTIMENT_MODEL_ID = "Xenova/distilroberta-finetuned-financial-news-sentiment-analysis";

export interface Probs { positive: number; negative: number; neutral: number }
export type Tone = "POSITIVE" | "NEGATIVE" | "NEUTRAL";

/** Raw pipeline output (`top_k: null`) -> normalised probabilities. Returns null for unusable output. */
export function toProbs(raw: unknown): Probs | null {
  const arr = Array.isArray(raw) && Array.isArray(raw[0]) ? raw[0] : raw;
  if (!Array.isArray(arr)) return null;
  const p: Probs = { positive: 0, negative: 0, neutral: 0 };
  let seen = 0;
  for (const x of arr) {
    const label = String((x as any)?.label ?? "").toLowerCase();
    const score = Number((x as any)?.score);
    if (!Number.isFinite(score) || score < 0) continue;
    if (label in p) { (p as any)[label] += score; seen++; }
  }
  const sum = p.positive + p.negative + p.neutral;
  if (seen === 0 || sum <= 0) return null;
  return { positive: p.positive / sum, negative: p.negative / sum, neutral: p.neutral / sum };
}

export function toneOf(p: Probs): Tone {
  const top = Math.max(p.positive, p.negative, p.neutral);
  if (p.neutral === top) return "NEUTRAL";
  return p.positive === top ? "POSITIVE" : "NEGATIVE";
}

/** Headline key for duplicate detection: lower-case words, no punctuation, no trailing " - Source". */
export function titleKey(title: string): string[] {
  const t = title.replace(/\s[-–—|]\s[^-–—|]{2,40}$/, "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ");
  return [...new Set(t.split(/\s+/).filter((w) => w.length > 2))].sort();
}

function jaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const sb = new Set(b);
  let inter = 0;
  for (const x of a) if (sb.has(x)) inter++;
  return inter / (a.length + b.length - inter);
}

export interface HasTitleTime { title: string; publishedAt: string }

/** Near-duplicate headlines (same story from several outlets) are collapsed; the earliest publication is kept. */
export function dedupeHeadlines<T extends HasTitleTime>(items: T[], threshold = 0.8): T[] {
  const sorted = [...items].sort((x, y) => Date.parse(x.publishedAt) - Date.parse(y.publishedAt));
  const kept: { item: T; key: string[] }[] = [];
  for (const it of sorted) {
    const key = titleKey(it.title);
    if (!kept.some((k) => jaccard(k.key, key) >= threshold)) kept.push({ item: it, key });
  }
  return kept.map((k) => k.item).sort((x, y) => Date.parse(y.publishedAt) - Date.parse(x.publishedAt));
}

export interface Scored { publishedAt: string; probs: Probs }
export interface Aggregate {
  label: "POSITIVE" | "NEGATIVE" | "MIXED" | "INSUFFICIENT";
  /** weighted mean of (positive - negative), -1..1 */
  score: number | null;
  n: number;
  counts: Record<Tone, number>;
  note: string;
}

export const MIN_HEADLINES = 3;
export const HALF_LIFE_HOURS = 6;
export const TONE_THRESHOLD = 0.15;

/** Recent headlines weigh more (half-life 6 h). Fewer than 3 usable headlines -> INSUFFICIENT, never a verdict. */
export function aggregate(items: Scored[], nowMs: number): Aggregate {
  const counts: Record<Tone, number> = { POSITIVE: 0, NEGATIVE: 0, NEUTRAL: 0 };
  let wSum = 0, sSum = 0, n = 0;
  for (const it of items) {
    const t = Date.parse(it.publishedAt);
    if (!Number.isFinite(t)) continue;
    const ageH = Math.max(0, (nowMs - t) / 3_600_000);
    const w = Math.pow(0.5, ageH / HALF_LIFE_HOURS);
    counts[toneOf(it.probs)]++;
    wSum += w; sSum += w * (it.probs.positive - it.probs.negative); n++;
  }
  if (n < MIN_HEADLINES || wSum <= 0) return { label: "INSUFFICIENT", score: null, n, counts, note: `Only ${n} headline(s): at least ${MIN_HEADLINES} are needed for a tone summary.` };
  const score = sSum / wSum;
  const label = score > TONE_THRESHOLD ? "POSITIVE" : score < -TONE_THRESHOLD ? "NEGATIVE" : "MIXED";
  return { label, score, n, counts, note: "Tone of recent headlines (newer count more). Not a price forecast." };
}
