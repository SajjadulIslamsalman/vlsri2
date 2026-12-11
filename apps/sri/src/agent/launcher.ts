/**
 * Opens TradingView / MetaTrader 5 through the Capacitor AppLauncher plugin (reached through window.Capacitor.Plugins, like the
 * other native plugins here: no @capacitor package is imported). The Capacitor object is injected so this is tested in Node.
 *
 * Third check on the package name (the first two are in policy.ts and tools.ts): anything that is not one of the two allowlisted
 * packages is refused here without touching the plugin. On Android 11+ the manifest <queries> list is a fourth: the OS only lets
 * this app see those two packages at all (scripts/android-prepare.mjs).
 */
import { isAllowedPackage } from "./policy.ts";

interface AppLauncherPlugin {
  canOpenUrl(o: { url: string }): Promise<{ value: boolean }>;
  openUrl(o: { url: string }): Promise<{ completed?: boolean }>;
}
interface CapacitorLike {
  isNativePlatform?: () => boolean;
  Plugins?: { AppLauncher?: AppLauncherPlugin };
}

export type Launch = { ok: true } | { ok: false; reason: string };

export function createLauncher(getCap: () => CapacitorLike | null | undefined = () => (globalThis as { Capacitor?: CapacitorLike }).Capacitor) {
  return async function launchApp(pkg: string): Promise<Launch> {
    if (!isAllowedPackage(pkg)) return { ok: false, reason: "That app is not allowed." };
    const cap = getCap();
    if (!cap || !cap.isNativePlatform?.()) return { ok: false, reason: "Opening other apps works only in the installed Android app." };
    const plugin = cap.Plugins?.AppLauncher;
    if (!plugin) return { ok: false, reason: "This build of the app cannot open other apps." };
    try {
      const can = await plugin.canOpenUrl({ url: pkg });
      if (!can || can.value !== true) return { ok: false, reason: "That app is not installed on this phone." };
      const r = await plugin.openUrl({ url: pkg });
      return r && r.completed === false ? { ok: false, reason: "The phone did not open it." } : { ok: true };
    } catch {
      return { ok: false, reason: "The phone could not open it." };
    }
  };
}
