// Run after `npx cap add android` (and after android-prepare.mjs). Adds the two native extras of SRI AI to the generated project:
//   - SriVoiceService : a foreground "microphone" service, so the voice conversation keeps going while TradingView / MetaTrader 5 is in front
//   - SriControlService: an accessibility service that lets SRI AI operate those two apps on the screen (never Buy/Sell/Confirm/Close/Delete)
//   - SriNativePlugin : the Capacitor bridge the page talks to (Capacitor.Plugins.SriNative)
// Everything is copied from android-native/ and every edit of a generated file sits between "sri-native:begin" / "sri-native:end" markers,
// so `--remove` puts the project back exactly as it was. The CI workflow uses that: if the build fails WITH the extras, it removes them and
// builds again, so a problem here can never leave you without an APK.
//
//   node scripts/android-native.mjs            install into ./android
//   node scripts/android-native.mjs --remove   take it out again
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BEGIN = "sri-native:begin";
export const END = "sri-native:end";
const SOURCES = ["SriNativePlugin.java", "SriVoiceService.java", "SriControlService.java"];
const RESOURCES = ["xml/sri_control_service.xml", "values/sri_native_strings.xml"];

/** The Java package of the app (the Gradle `namespace`): the services are declared in the manifest relative to it. */
export function appPackage(gradle) {
  const m = /^\s*namespace\s*=?\s*["']([A-Za-z_][\w.]*)["']/m.exec(gradle);
  if (!m) throw new Error("namespace not found in android/app/build.gradle");
  return m[1];
}

const stripBlocks = (s, open, close) => s.replace(new RegExp(`[ \\t]*${open}${BEGIN}${close}[\\s\\S]*?[ \\t]*${open}${END}${close}[ \\t]*\\r?\\n?`, "g"), "");

// ── AndroidManifest.xml ────────────────────────────────────────────────────
const PERMISSIONS = [
  "android.permission.FOREGROUND_SERVICE",
  "android.permission.FOREGROUND_SERVICE_MICROPHONE", // Android 14+: a foreground service that uses the microphone must declare it
];
const SERVICES = `        <service android:name=".SriVoiceService" android:exported="false" android:foregroundServiceType="microphone" />
        <service
            android:name=".SriControlService"
            android:exported="true"
            android:label="@string/sri_control_label"
            android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE">
            <intent-filter>
                <action android:name="android.accessibilityservice.AccessibilityService" />
            </intent-filter>
            <meta-data android:name="android.accessibilityservice" android:resource="@xml/sri_control_service" />
        </service>`;

export function unpatchManifest(xml) {
  return stripBlocks(xml, "<!-- ", " -->");
}

export function patchManifest(xml) {
  let m = unpatchManifest(xml);
  if (!/<\/manifest>/.test(m)) throw new Error("</manifest> not found in AndroidManifest.xml");
  if (!/<\/application>/.test(m)) throw new Error("</application> not found in AndroidManifest.xml");
  const perms = PERMISSIONS.filter((p) => !m.includes(`android:name="${p}"`)).map((p) => `    <uses-permission android:name="${p}" />`).join("\n");
  if (perms) m = m.replace("</manifest>", `    <!-- ${BEGIN} -->\n${perms}\n    <!-- ${END} -->\n</manifest>`);
  m = m.replace("</application>", `    <!-- ${BEGIN} -->\n${SERVICES}\n        <!-- ${END} -->\n    </application>`);
  return m;
}

// ── MainActivity (registers the plugin: a Capacitor plugin that lives in the app itself must be registered by hand) ──
export function unpatchMainActivity(src) {
  let s = stripBlocks(src, "// ", "");
  s = s.replace(/^[ \t]*import android\.os\.Bundle;[ \t]*\/\/ sri-native[ \t]*\r?\n/m, "");
  s = s.replace(/^[ \t]*registerPlugin\(SriNativePlugin\.class\);[ \t]*\/\/ sri-native[ \t]*\r?\n/m, "");
  s = s.replace(/^[ \t]*registerPlugin\(SriNativePlugin::class\.java\)[ \t]*\/\/ sri-native[ \t]*\r?\n/m, "");
  // an emptied class goes back to the one-line form the template has
  return s.replace(/(class\s+MainActivity\s+extends\s+BridgeActivity\s*)\{\s*\}/, "$1{}").replace(/(class\s+MainActivity\s*:\s*BridgeActivity\(\)\s*)\{\s*\}/, "$1{}");
}

export function patchMainActivity(src, kind = "java") {
  const s = unpatchMainActivity(src);
  if (kind === "kotlin") {
    const empty = /class\s+MainActivity\s*:\s*BridgeActivity\(\)\s*(\{\s*\})?/;
    if (empty.test(s)) {
      const body = `class MainActivity : BridgeActivity() {\n    // ${BEGIN}\n    override fun onCreate(savedInstanceState: android.os.Bundle?) {\n        registerPlugin(SriNativePlugin::class.java)\n        super.onCreate(savedInstanceState)\n    }\n    // ${END}\n}`;
      return s.replace(empty, body);
    }
    if (/super\.onCreate\(savedInstanceState\)/.test(s)) return s.replace(/^([ \t]*)super\.onCreate\(savedInstanceState\)/m, "$1registerPlugin(SriNativePlugin::class.java) // sri-native\n$1super.onCreate(savedInstanceState)");
    throw new Error("MainActivity.kt has a shape this script does not know");
  }
  const empty = /public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{\s*\}/;
  if (empty.test(s)) {
    const body = `public class MainActivity extends BridgeActivity {\n    // ${BEGIN}\n    @Override\n    public void onCreate(Bundle savedInstanceState) {\n        registerPlugin(SriNativePlugin.class);\n        super.onCreate(savedInstanceState);\n    }\n    // ${END}\n}`;
    const withClass = s.replace(empty, body);
    return /import android\.os\.Bundle;/.test(withClass) ? withClass : withClass.replace(/^(import com\.getcapacitor\.BridgeActivity;)/m, "import android.os.Bundle; // sri-native\n$1");
  }
  if (/super\.onCreate\(savedInstanceState\);/.test(s)) {
    const r = s.replace(/^([ \t]*)super\.onCreate\(savedInstanceState\);/m, "$1registerPlugin(SriNativePlugin.class); // sri-native\n$1super.onCreate(savedInstanceState);");
    return /import android\.os\.Bundle;/.test(r) ? r : r.replace(/^(import com\.getcapacitor\.BridgeActivity;)/m, "import android.os.Bundle; // sri-native\n$1");
  }
  throw new Error("MainActivity.java has a shape this script does not know");
}

// ── the whole job ───────────────────────────────────────────────────────────
function findGradle(root) {
  for (const f of ["build.gradle", "build.gradle.kts"]) {
    const p = path.join(root, "app", f);
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`${path.join(root, "app", "build.gradle")} not found: run \`npx cap add android\` first`);
}

function layout(root) {
  const pkg = appPackage(fs.readFileSync(findGradle(root), "utf8"));
  const main = path.join(root, "app", "src", "main");
  const javaDir = path.join(main, "java", ...pkg.split("."));
  const manifest = path.join(main, "AndroidManifest.xml");
  const activity = ["MainActivity.java", "MainActivity.kt"].map((f) => path.join(javaDir, f)).find((p) => fs.existsSync(p));
  return { pkg, main, javaDir, manifest, activity };
}

export function installNative({ root = "android", nativeDir = "android-native", log = console.log } = {}) {
  const L = layout(root);
  if (!fs.existsSync(L.manifest)) throw new Error("AndroidManifest.xml not found");
  if (!L.activity) throw new Error(`MainActivity not found in ${L.javaDir}`);
  // read and check everything first, so a surprise leaves the project untouched
  const act = fs.readFileSync(L.activity, "utf8");
  const patchedActivity = patchMainActivity(act, L.activity.endsWith(".kt") ? "kotlin" : "java");
  const patchedManifest = patchManifest(fs.readFileSync(L.manifest, "utf8"));
  const sources = SOURCES.map((f) => [f, fs.readFileSync(path.join(nativeDir, "java", f), "utf8").replaceAll("__APP_PACKAGE__", L.pkg)]);
  const resources = RESOURCES.map((f) => [f, fs.readFileSync(path.join(nativeDir, "res", f), "utf8")]);

  fs.mkdirSync(L.javaDir, { recursive: true });
  for (const [f, text] of sources) fs.writeFileSync(path.join(L.javaDir, f), text);
  for (const [f, text] of resources) {
    const dest = path.join(L.main, "res", f);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  }
  fs.writeFileSync(L.activity, patchedActivity);
  fs.writeFileSync(L.manifest, patchedManifest);
  log(`native extras installed for ${L.pkg}: ${SOURCES.length} classes, ${RESOURCES.length} resources, manifest and MainActivity patched`);
  return L;
}

export function removeNative({ root = "android", log = console.log } = {}) {
  const L = layout(root);
  for (const f of SOURCES) fs.rmSync(path.join(L.javaDir, f), { force: true });
  for (const f of RESOURCES) fs.rmSync(path.join(L.main, "res", f), { force: true });
  if (L.activity) fs.writeFileSync(L.activity, unpatchMainActivity(fs.readFileSync(L.activity, "utf8")));
  if (fs.existsSync(L.manifest)) fs.writeFileSync(L.manifest, unpatchManifest(fs.readFileSync(L.manifest, "utf8")));
  log("native extras removed");
  return L;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    if (process.argv.includes("--remove")) removeNative();
    else installNative();
  } catch (e) {
    console.error(`android-native: ${e.message}`);
    process.exit(1);
  }
}
