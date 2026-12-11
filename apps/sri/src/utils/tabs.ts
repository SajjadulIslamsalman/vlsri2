/** The tab stored in a history entry, or null when the entry is not one of ours (so Back can step through tabs). */
export function tabFromState<T extends string>(state: unknown, tabs: readonly T[]): T | null {
  const t = (state as { tab?: unknown } | null)?.tab;
  return typeof t === "string" && (tabs as readonly string[]).includes(t) ? (t as T) : null;
}
