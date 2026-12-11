// Run after `npx cap add android`. Makes the generated Android project releasable:
//  - versionCode / versionName from the CI run
//  - release signing from KEYSTORE_PATH / KEYSTORE_PASSWORD / KEY_ALIAS (when provided)
//  - permissions in the manifest (notifications, on-time alarms, restore alerts after a reboot, microphone for SRI AI voice)
//  - <queries>: the ONLY two other apps this app may see or open (TradingView, MetaTrader 5). On Android 11+ the OS hides
//    every other installed app from us, so the voice agent's allowlist (src/agent/policy.ts) also holds at system level.
//  - minimum Android 8 (needed by the on-device AI engine) and the GPU libraries it may use
// It fails loudly if the template changed, instead of silently producing an unsigned or wrong build.
import fs from "node:fs";

const gradlePath = "android/app/build.gradle";
let g = fs.readFileSync(gradlePath, "utf8");

const versionCode = Number(process.env.VERSION_CODE || 1);
const versionName = process.env.VERSION_NAME || "1.0.0";
if (!/versionCode\s+\d+/.test(g)) throw new Error("versionCode not found in build.gradle");
g = g.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`).replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`);

if (process.env.KEYSTORE_PATH) {
  if (!/buildTypes\s*\{\s*release\s*\{/.test(g)) throw new Error("release buildType not found in build.gradle");
  const signing = `signingConfigs {
        release {
            storeFile file(System.getenv("KEYSTORE_PATH"))
            storePassword System.getenv("KEYSTORE_PASSWORD")
            keyAlias System.getenv("KEY_ALIAS")
            keyPassword System.getenv("KEYSTORE_PASSWORD")
        }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.release`;
  g = g.replace(/buildTypes\s*\{\s*release\s*\{/, signing);
}
fs.writeFileSync(gradlePath, g);

const manPath = "android/app/src/main/AndroidManifest.xml";
let m = fs.readFileSync(manPath, "utf8");
for (const perm of [
  "android.permission.POST_NOTIFICATIONS",
  "android.permission.INTERNET",
  "android.permission.SCHEDULE_EXACT_ALARM", // news alerts at the exact minute (Android 12+)
  "android.permission.RECEIVE_BOOT_COMPLETED", // queued alerts survive a reboot
  "android.permission.RECORD_AUDIO", // SRI AI voice: the page asks for the microphone when you tap the orb
  "android.permission.MODIFY_AUDIO_SETTINGS", // WebView audio capture needs it declared next to RECORD_AUDIO
]) {
  if (!m.includes(perm)) m = m.replace("</manifest>", `    <uses-permission android:name="${perm}" />\n</manifest>`);
}
// The only apps SRI AI may see or launch. Keep in step with ALLOWED_APPS in src/agent/policy.ts (a test compares the two).
const VISIBLE_APPS = ["com.tradingview.tradingviewapp", "net.metaquotes.metatrader5"];
for (const pkg of VISIBLE_APPS) {
  if (m.includes(`android:name="${pkg}"`)) continue;
  if (/<queries>/.test(m)) m = m.replace("</queries>", `    <package android:name="${pkg}" />\n    </queries>`);
  else if (/<application[\s>]/.test(m)) m = m.replace(/<application[\s>]/, (open) => `<queries>\n        <package android:name="${pkg}" />\n    </queries>\n    ${open}`);
  else throw new Error("<application> not found in AndroidManifest.xml");
}
// the on-device AI engine (LiteRT-LM) uses the GPU when it can; Android 12+ only lets an app load these libraries if it says so
if (!/<\/application>/.test(m)) throw new Error("</application> not found in AndroidManifest.xml");
for (const lib of ["libOpenCL.so", "libOpenCL-pixel.so", "libOpenCL-car.so"]) {
  if (!m.includes(lib)) m = m.replace("</application>", `    <uses-native-library android:name="${lib}" android:required="false" />\n    </application>`);
}
fs.writeFileSync(manPath, m);

const varsPath = "android/variables.gradle";
if (fs.existsSync(varsPath)) {
  let v = fs.readFileSync(varsPath, "utf8");
  v = v.replace(/minSdkVersion\s*=\s*(\d+)/, (all, n) => (Number(n) < 26 ? "minSdkVersion = 26" : all));
  fs.writeFileSync(varsPath, v);
}
console.log(`android project prepared: versionCode=${versionCode} versionName=${versionName} signed=${!!process.env.KEYSTORE_PATH}`);
