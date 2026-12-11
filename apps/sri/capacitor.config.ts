import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Android app. The app opens its OWN bundled files (the built website in dist/), so there is no "waking up" page and no
 * website address inside the APK. Market data comes from the server address given to the build (VITE_API_BASE, see
 * .github/workflows/android-apk.yml) or, when none was given, from the phone itself.
 */
const config: CapacitorConfig = {
  appId: "sri.quant.terminal",
  appName: "SRI AI",
  webDir: "dist",
  backgroundColor: "#030303",
  server: { androidScheme: "https" },
  plugins: { FirebaseAuthentication: { skipNativeAuth: true, providers: ["google.com"] } },
  android: { allowMixedContent: false, webContentsDebuggingEnabled: false },
};
export default config;
