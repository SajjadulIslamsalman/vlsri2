/**
 * "App feel" protection: outside of text boxes nothing can be long-pressed, selected, copied, dragged or opened with the
 * context menu. Text boxes (login, key box, journal editing) keep working normally.
 *
 * This is a best-effort guard for ordinary users. It cannot stop a screenshot or screen recording (that needs a native
 * secure-window flag), and it does not protect anything that is sent to the phone in the first place.
 */
export const EDITABLE = "input, textarea, select, [contenteditable=''], [contenteditable='true'], .allow-select";

export function isEditableTarget(t: unknown): boolean {
  let el: any = t;
  if (el && el.nodeType === 3) el = el.parentElement; // a text node: look at the element that holds it
  return !!el && typeof el.closest === "function" && !!el.closest(EDITABLE);
}

type Doc = Pick<Document, "addEventListener" | "removeEventListener">;
const EVENTS = ["contextmenu", "selectstart", "copy", "cut", "dragstart"] as const;

/** Returns a function that removes the guard again. */
export function installTextProtection(doc: Doc = document): () => void {
  const block = (e: Event) => { if (!isEditableTarget(e.target)) e.preventDefault(); };
  for (const ev of EVENTS) doc.addEventListener(ev, block);
  return () => { for (const ev of EVENTS) doc.removeEventListener(ev, block); };
}
