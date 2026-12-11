// One language switch for the whole terminal: SRI's own EN/বাংলা dictionary drives the panels and
// the same choice is pushed to Vela's locale (see main.ts), so chrome and panels never disagree.
import { getLang, setLang as persistLang, type Lang } from '../services/i18n.ts';
import { createStore } from './store.ts';

export type { Lang };
export const lang = createStore<Lang>(getLang());
// tell the browser which language the page is in (spell-check, screen readers, and the :lang(bn) typography rule)
const mark = (l: Lang) => { try { document.documentElement.lang = l; } catch { /* no document (tests) */ } };
mark(lang.get());
lang.subscribe(mark);

export function setLanguage(l: Lang): void {
    persistLang(l);
    lang.set(l);
}

/** Inline bilingual text: L('Today', 'আজ'). */
export const L = (en: string, bn: string): string => (lang.get() === 'bn' ? bn : en);
