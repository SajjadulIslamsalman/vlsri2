/**
 * Decides whether a chat question should trigger an internet search, and formats results for a prompt.
 * Pure and deterministic (shared by the browser and the server).
 */
export type ChatMode = "GENERAL" | "TRADING";

const GREETING = /^(hi|hello|hey|hola|salam|assalamu|thanks|thank you|ok|okay|yes|no|hmm|হ্যালো|হাই|ধন্যবাদ|ঠিক আছে|হ্যাঁ|না)\W*$/i;
const FRESH = /\b(today|tonight|now|latest|current|currently|recent|news|price of|who is|who won|when is|when does|how much|weather|score|release|released|update|202\d)\b|আজ|এখন|সর্বশেষ|খবর|নিউজ|দাম|কত|কে |কবে|আবহাওয়া|বর্তমান/i;
const LEARN = /\b(what is|what are|what does|meaning of|define|explain|how does|how to|difference between|vs\.?|strategy|indicator|pattern|setup)\b|কি\s?\?|কী|মানে|ব্যাখ্যা|কিভাবে|কীভাবে|পার্থক্য|স্ট্র্যাটেজি|ইন্ডিকেটর/i;
// questions about the engine report that is already in the prompt do not need the internet
const ABOUT_REPORT = /\b(this (setup|signal|report|chart|trade)|my (trade|signal)|the report|why (is|did) (it|the)|stop loss|take profit|entry)\b/i;

export function needsSearch(question: string, mode: ChatMode): boolean {
  const q = question.trim();
  if (q.length < 6 || GREETING.test(q)) return false;
  if (mode === "TRADING" && ABOUT_REPORT.test(q) && !FRESH.test(q)) return false;
  if (FRESH.test(q)) return true;
  if (LEARN.test(q)) return true;
  // a longer general question we cannot tell about: GENERAL mode checks the web, TRADING stays on the report
  return mode === "GENERAL" && q.split(/\s+/).length >= 4;
}

/** Query sent to the search service: trading mode adds context so ambiguous words resolve to markets. */
export function searchQueryFor(question: string, mode: ChatMode, asset?: string): string {
  const q = question.replace(/[?؟!]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
  if (mode === "TRADING" && !/trad|forex|crypto|gold|bitcoin|market|ট্রেড/i.test(q)) return `${q} trading${asset ? ` ${asset}` : ""}`;
  return q;
}

export interface PromptHit { title: string; snippet: string; source: string; url?: string }

/** Compact numbered block placed into a small model's prompt; empty string when there is nothing. */
export function formatSources(hits: PromptHit[], maxItems = 4, maxChars = 700): string {
  const lines: string[] = [];
  let used = 0;
  hits.slice(0, maxItems).forEach((h, i) => {
    const line = `[${i + 1}] ${h.title} (${h.source}): ${h.snippet}`.replace(/\s+/g, " ").trim();
    if (used + line.length > maxChars) return;
    used += line.length;
    lines.push(line);
  });
  return lines.join("\n");
}
