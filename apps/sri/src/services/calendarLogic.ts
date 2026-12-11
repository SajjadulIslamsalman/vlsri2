import type { CalendarEvent } from "../server/calendar.ts";

export interface CalendarRow extends CalendarEvent {
  /** seconds until the event (negative = already released) */
  inSec: number;
  state: "upcoming" | "soon" | "released";
}

/** Splits events into rows relative to `nowMs`. "soon" = within 60 min. Events released over 6 h ago are dropped. */
export function toRows(events: CalendarEvent[], nowMs: number): CalendarRow[] {
  return events
    .map((e) => {
      const inSec = Math.round((e.timeMs - nowMs) / 1000);
      const state: CalendarRow["state"] = inSec <= 0 ? "released" : inSec <= 3600 ? "soon" : "upcoming";
      return { ...e, inSec, state };
    })
    .filter((r) => r.inSec > -6 * 3600);
}

export function countdown(inSec: number): string {
  if (inSec <= 0) return "released";
  const d = Math.floor(inSec / 86400), h = Math.floor((inSec % 86400) / 3600), m = Math.floor((inSec % 3600) / 60), s = inSec % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return d > 0 ? `${d}d ${p(h)}h ${p(m)}m` : `${p(h)}h ${p(m)}m ${p(s)}s`;
}
