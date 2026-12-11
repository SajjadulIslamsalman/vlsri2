import type { LlmPlugin } from "./nativeLlm.ts";

/** The LLM plugin as exposed by the Capacitor bridge, whatever name it registered under (found by what it can do). */
export function findLlmPlugin(g: any = globalThis): LlmPlugin | null {
  const cap = g?.Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  const all = cap.Plugins ?? {};
  for (const key of Object.keys(all)) {
    const p = all[key];
    if (p && typeof p.createChat === "function" && typeof p.sendMessage === "function" && typeof p.setModel === "function") return p as LlmPlugin;
  }
  return null;
}
