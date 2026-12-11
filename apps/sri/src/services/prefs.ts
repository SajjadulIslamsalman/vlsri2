/**
 * App switches the person controls from My Desk: SRI AI on/off, the floating AI bubble on/off, and which alerts to receive.
 * Stored on this phone only. Everything read back is cleaned, so a damaged value falls back to the default.
 */
export interface AlertPrefs { tp: boolean; sl: boolean; entry: boolean; news: boolean; headline: boolean; risk: boolean }
export interface Prefs { aiOn: boolean; bubbleOn: boolean; alerts: AlertPrefs; /** minutes before a high-impact event */ newsLead: number }

export const NEWS_LEADS = [5, 15, 30, 60] as const;
export const DEFAULT_PREFS: Prefs = { aiOn: true, bubbleOn: true, alerts: { tp: true, sl: true, entry: true, news: true, headline: false, risk: true }, newsLead: 15 };
const KEY = "sri_prefs_v1";

export function sanitizePrefs(raw: unknown): Prefs {
  const o: any = raw && typeof raw === "object" ? raw : {};
  const a: any = o.alerts && typeof o.alerts === "object" ? o.alerts : {};
  const b = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  const d = DEFAULT_PREFS;
  return {
    aiOn: b(o.aiOn, d.aiOn),
    bubbleOn: b(o.bubbleOn, d.bubbleOn),
    alerts: { tp: b(a.tp, d.alerts.tp), sl: b(a.sl, d.alerts.sl), entry: b(a.entry, d.alerts.entry), news: b(a.news, d.alerts.news), headline: b(a.headline, d.alerts.headline), risk: b(a.risk, d.alerts.risk) },
    newsLead: (NEWS_LEADS as readonly number[]).includes(o.newsLead) ? o.newsLead : d.newsLead,
  };
}

let cache: Prefs | null = null;
export function getPrefs(): Prefs {
  if (cache) return cache;
  try { cache = sanitizePrefs(JSON.parse(localStorage.getItem(KEY) || "null")); } catch { cache = sanitizePrefs(null); }
  return cache;
}
export function setPrefs(patch: Partial<Omit<Prefs, "alerts">> & { alerts?: Partial<AlertPrefs> }) {
  const cur = getPrefs();
  cache = sanitizePrefs({ ...cur, ...patch, alerts: { ...cur.alerts, ...(patch.alerts ?? {}) } });
  try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch { /* private mode: works for this visit */ }
  try { window.dispatchEvent(new Event("sri:prefs")); } catch { /* no window */ }
}
export const subscribePrefs = (cb: () => void) => { window.addEventListener("sri:prefs", cb); return () => window.removeEventListener("sri:prefs", cb); };
