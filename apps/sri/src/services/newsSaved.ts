/**
 * The last good News screen, kept on the phone.
 *
 * The free calendar feed answers about twice per five minutes per network address, and a phone shares its address with many
 * others, so "the live source did not answer" is a normal thing. When it happens the screen used to show only an error.
 * Now it shows the last REAL copy it received, clearly labelled with its age: nothing is invented, nothing looks fresh when it is not.
 */
import type { CalendarResponse } from "../server/calendar.ts";
import type { NewsItem } from "../server/news.ts";
import { readStore, writeStore } from "../utils/safeStorage.ts";

export const CAL_KEY = "sri_news_cal_v1";
export const NEWS_KEY = "sri_news_items_v1";
const MAX_SELECTIONS = 14;
const IMPACTS = new Set(["High", "Medium", "Low", "Holiday"]);

export interface Saved<T> {
  /** when this copy was received from the live source (ms) */
  at: number;
  data: T;
}

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

function parse(raw: string | null): unknown {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function readMap<T>(key: string): Record<string, Saved<T>> {
  const v = parse(readStore(key));
  return isObj(v) ? (v as Record<string, Saved<T>>) : {};
}

function writeMap<T>(key: string, map: Record<string, Saved<T>>): void {
  // keep only the most recent selections: this is a convenience copy, not an archive
  const keep = Object.entries(map).filter(([, s]) => isObj(s) && typeof s.at === "number").sort((a, b) => b[1].at - a[1].at).slice(0, MAX_SELECTIONS);
  writeStore(key, JSON.stringify(Object.fromEntries(keep)));
}

/** `key`: "ALL" for the News Center's two-week list, the market symbol for the Macro page's own (market-filtered) list. */
export function saveCalendar(cal: CalendarResponse, now: number = Date.now(), key: string = "ALL"): void {
  if (!cal || !Array.isArray(cal.events) || cal.events.length === 0) return;
  const map = readMap<CalendarResponse>(CAL_KEY);
  map[key] = { at: now, data: cal };
  writeMap(CAL_KEY, map);
}

export function loadSavedCalendar(key: string = "ALL"): Saved<CalendarResponse> | null {
  const v = readMap<CalendarResponse>(CAL_KEY)[key];
  if (!isObj(v) || typeof v.at !== "number" || !isObj(v.data) || !Array.isArray(v.data.events)) return null;
  const events = (v.data.events as unknown[]).filter(
    (e) => isObj(e) && typeof e.timeMs === "number" && Number.isFinite(e.timeMs) && typeof e.title === "string" && typeof e.currency === "string" && typeof e.impact === "string" && IMPACTS.has(e.impact),
  );
  if (events.length === 0) return null;
  return { at: v.at, data: { ...(v.data as unknown as CalendarResponse), events: events as unknown as CalendarResponse["events"] } };
}

export function saveHeadlines(key: string, items: NewsItem[], now: number = Date.now()): void {
  if (!Array.isArray(items) || items.length === 0) return;
  const map = readMap<NewsItem[]>(NEWS_KEY);
  map[key] = { at: now, data: items };
  writeMap(NEWS_KEY, map);
}

export function loadSavedHeadlines(key: string): Saved<NewsItem[]> | null {
  const s = readMap<NewsItem[]>(NEWS_KEY)[key];
  if (!isObj(s) || typeof s.at !== "number" || !Array.isArray(s.data)) return null;
  const items = (s.data as unknown[]).filter((n): n is NewsItem => isObj(n) && typeof n.title === "string" && n.title.length > 0 && typeof n.publishedAt === "string" && Number.isFinite(Date.parse(n.publishedAt)));
  return items.length > 0 ? { at: s.at, data: items } : null;
}

/** The reason in an error message such as "News is unavailable right now (Google News: HTTP 429). No headlines were invented." */
export function whyOf(message: string | null | undefined): string | null {
  const m = /\(([^()]{3,200})\)/.exec(String(message ?? ""));
  return m ? m[1].trim() : null;
}
