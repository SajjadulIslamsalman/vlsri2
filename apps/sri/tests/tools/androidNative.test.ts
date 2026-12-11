import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appPackage, installNative, patchMainActivity, patchManifest, removeNative, unpatchMainActivity, unpatchManifest } from "../../scripts/android-native.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:label="SRI AI">
        <activity android:name=".MainActivity" android:exported="true" />
        <uses-native-library android:name="libOpenCL.so" android:required="false" />
    </application>
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
</manifest>
`;
const ACTIVITY = `package sri.quant.terminal;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {}
`;
const GRADLE = `apply plugin: 'com.android.application'

android {
    namespace = "sri.quant.terminal"
    compileSdk = rootProject.ext.compileSdkVersion
    defaultConfig {
        applicationId "sri.quant.terminal"
    }
}
`;

/** A generated-looking Android project in a temp folder, plus a copy of android-native/ next to it. */
function project(over: { gradle?: string; activity?: string | null; manifest?: string | null } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "sri-native-"));
  const root = path.join(dir, "android");
  const javaDir = path.join(root, "app/src/main/java/sri/quant/terminal");
  mkdirSync(javaDir, { recursive: true });
  writeFileSync(path.join(root, "app/build.gradle"), over.gradle ?? GRADLE);
  if (over.manifest !== null) writeFileSync(path.join(root, "app/src/main/AndroidManifest.xml"), over.manifest ?? MANIFEST);
  if (over.activity !== null) writeFileSync(path.join(javaDir, "MainActivity.java"), over.activity ?? ACTIVITY);
  cpSync(path.join(REPO, "android-native"), path.join(dir, "android-native"), { recursive: true });
  const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
  const files = () => {
    const out: string[] = [];
    const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(path.relative(root, p).split(path.sep).join("/")); } };
    walk(root);
    return out.sort();
  };
  return { dir, root, nativeDir: path.join(dir, "android-native"), read, files, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("appPackage reads the namespace in the styles Gradle files come in", () => {
  assert.equal(appPackage(GRADLE), "sri.quant.terminal");
  assert.equal(appPackage(`android {\n    namespace "a.b.c"\n}`), "a.b.c");
  assert.equal(appPackage(`android {\n    namespace 'x.y'\n}`), "x.y");
  assert.equal(appPackage(`android {\n  namespace = "app.kts.style"\n}`), "app.kts.style");
  assert.throws(() => appPackage("android { }"), /namespace not found/);
});

test("manifest: both services and the two permissions are added once, and removing them restores the file exactly", () => {
  const p = patchManifest(MANIFEST);
  assert.match(p, /android\.permission\.FOREGROUND_SERVICE"/);
  assert.match(p, /android\.permission\.FOREGROUND_SERVICE_MICROPHONE"/);
  assert.match(p, /<service android:name="\.SriVoiceService" android:exported="false" android:foregroundServiceType="microphone"/);
  assert.match(p, /android:name="\.SriControlService"[\s\S]*android:permission="android\.permission\.BIND_ACCESSIBILITY_SERVICE"/);
  assert.match(p, /android:resource="@xml\/sri_control_service"/);
  assert.match(p, /<action android:name="android\.accessibilityservice\.AccessibilityService" \/>/);
  assert.equal(patchManifest(p), p, "running it twice changes nothing");
  assert.equal((p.match(/SriVoiceService/g) ?? []).length, 1);
  assert.equal(unpatchManifest(p), MANIFEST);
  assert.ok(p.indexOf("uses-native-library") < p.indexOf("SriVoiceService"), "what was there stays where it was");
});

test("manifest: a permission the manifest already has is not added twice; a manifest of an unexpected shape is refused", () => {
  const withIt = MANIFEST.replace("</manifest>", `    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />\n</manifest>`);
  assert.equal((patchManifest(withIt).match(/android\.permission\.FOREGROUND_SERVICE"/g) ?? []).length, 1);
  assert.throws(() => patchManifest("<manifest></manifest>"), /<\/application>/);
  assert.throws(() => patchManifest("<application></application>"), /<\/manifest>/);
});

test("MainActivity: the plugin is registered before super.onCreate, in an empty class and in one that already has onCreate", () => {
  const a = patchMainActivity(ACTIVITY);
  assert.match(a, /import android\.os\.Bundle;/);
  assert.match(a, /registerPlugin\(SriNativePlugin\.class\);\s+super\.onCreate\(savedInstanceState\);/);
  assert.equal(patchMainActivity(a), a);
  assert.equal(unpatchMainActivity(a), ACTIVITY);

  const own = `package x;\n\nimport android.os.Bundle;\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {\n    @Override\n    public void onCreate(Bundle savedInstanceState) {\n        super.onCreate(savedInstanceState);\n    }\n}\n`;
  const b = patchMainActivity(own);
  assert.match(b, /registerPlugin\(SriNativePlugin\.class\); \/\/ sri-native\n\s+super\.onCreate/);
  assert.equal(unpatchMainActivity(b), own);

  const kt = `package x\n\nimport com.getcapacitor.BridgeActivity\n\nclass MainActivity : BridgeActivity() {}\n`;
  const k = patchMainActivity(kt, "kotlin");
  assert.match(k, /registerPlugin\(SriNativePlugin::class\.java\)/);
  assert.equal(unpatchMainActivity(k), kt);

  assert.throws(() => patchMainActivity("public class MainActivity extends BridgeActivity { void x() {} }"), /shape/);
});

test("install: sources land in the app's package with the package name filled in, resources are added, the project is patched", () => {
  const p = project();
  try {
    const lines: string[] = [];
    installNative({ root: p.root, nativeDir: p.nativeDir, log: (m: string) => lines.push(m) });
    const f = p.files();
    for (const want of ["SriControlService.java", "SriNativePlugin.java", "SriVoiceService.java"]) assert.ok(f.includes(`app/src/main/java/sri/quant/terminal/${want}`), want);
    assert.ok(f.includes("app/src/main/res/xml/sri_control_service.xml"));
    assert.ok(f.includes("app/src/main/res/values/sri_native_strings.xml"));
    for (const want of ["SriControlService", "SriNativePlugin", "SriVoiceService"]) {
      const src = p.read(`app/src/main/java/sri/quant/terminal/${want}.java`);
      assert.match(src, /^package sri\.quant\.terminal;/);
      assert.equal(src.includes("__APP_PACKAGE__"), false, `${want} still has the placeholder`);
    }
    assert.match(p.read("app/src/main/java/sri/quant/terminal/SriVoiceService.java"), /"sri\.quant\.terminal\.action\.STOP_VOICE"/);
    assert.match(p.read("app/src/main/java/sri/quant/terminal/MainActivity.java"), /registerPlugin\(SriNativePlugin\.class\)/);
    assert.match(p.read("app/src/main/AndroidManifest.xml"), /SriControlService/);
    assert.match(lines.join("\n"), /installed for sri\.quant\.terminal/);
  } finally { p.done(); }
});

test("install twice is the same as once; remove puts the whole project back exactly as it was", () => {
  const p = project();
  try {
    const before = p.files();
    installNative({ root: p.root, nativeDir: p.nativeDir, log: () => {} });
    const once = { man: p.read("app/src/main/AndroidManifest.xml"), act: p.read("app/src/main/java/sri/quant/terminal/MainActivity.java") };
    installNative({ root: p.root, nativeDir: p.nativeDir, log: () => {} });
    assert.equal(p.read("app/src/main/AndroidManifest.xml"), once.man);
    assert.equal(p.read("app/src/main/java/sri/quant/terminal/MainActivity.java"), once.act);
    removeNative({ root: p.root, log: () => {} });
    assert.deepEqual(p.files(), before, "no file is left behind");
    assert.equal(p.read("app/src/main/AndroidManifest.xml"), MANIFEST);
    assert.equal(p.read("app/src/main/java/sri/quant/terminal/MainActivity.java"), ACTIVITY);
  } finally { p.done(); }
});

test("a surprise leaves the project untouched: nothing is half-installed", () => {
  for (const [label, over, re] of [
    ["no MainActivity", { activity: null }, /MainActivity not found/],
    ["no manifest", { manifest: null }, /AndroidManifest\.xml not found/],
    ["odd MainActivity", { activity: "public class MainActivity extends BridgeActivity { void x() {} }" }, /shape/],
    ["no namespace", { gradle: "android { }" }, /namespace not found/],
    ["manifest without application", { manifest: "<manifest></manifest>" }, /<\/application>/],
  ] as const) {
    const p = project(over as never);
    try {
      const before = p.files();
      assert.throws(() => installNative({ root: p.root, nativeDir: p.nativeDir, log: () => {} }), re, label);
      assert.deepEqual(p.files(), before, `${label}: no file was written`);
    } finally { p.done(); }
  }
});

test("the command line: installs, and --remove undoes it; a missing project exits with an error and a clear message", () => {
  const p = project();
  try {
    const script = path.join(REPO, "scripts/android-native.mjs");
    const run = (...a: string[]) => spawnSync(process.execPath, [script, ...a], { cwd: p.dir, encoding: "utf8" });
    const r1 = run();
    assert.equal(r1.status, 0, r1.stderr);
    assert.match(r1.stdout, /native extras installed/);
    assert.ok(existsSync(path.join(p.root, "app/src/main/java/sri/quant/terminal/SriControlService.java")));
    const r2 = run("--remove");
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(existsSync(path.join(p.root, "app/src/main/java/sri/quant/terminal/SriControlService.java")), false);
    assert.equal(p.read("app/src/main/AndroidManifest.xml"), MANIFEST);
    rmSync(p.root, { recursive: true, force: true });
    const r3 = run();
    assert.notEqual(r3.status, 0);
    assert.match(r3.stderr, /android-native:/);
  } finally { p.done(); }
});

test("what the manifest declares matches what the Java code uses", () => {
  const p = patchManifest(MANIFEST);
  const voice = readFileSync(path.join(REPO, "android-native/java/SriVoiceService.java"), "utf8");
  assert.match(voice, /FOREGROUND_SERVICE_TYPE_MICROPHONE/);
  assert.match(p, /foregroundServiceType="microphone"/);
  assert.match(p, /FOREGROUND_SERVICE_MICROPHONE/);
  const plugin = readFileSync(path.join(REPO, "android-native/java/SriNativePlugin.java"), "utf8");
  assert.match(plugin, /@CapacitorPlugin\(name = "SriNative"\)/, "the page looks for Capacitor.Plugins.SriNative");
  const bridge = readFileSync(path.join(REPO, "src/agent/native.ts"), "utf8");
  assert.match(bridge, /Plugins\?\.SriNative/);
  for (const method of ["status", "openAccessibilitySettings", "startVoiceService", "stopVoiceService", "look", "tap", "swipe", "clickText", "typeText", "back"]) {
    assert.match(plugin, new RegExp(`@PluginMethod\\s+public void ${method}\\(`), `the Java plugin has ${method}()`);
    assert.match(bridge, new RegExp(`plugin\\.${method}\\(|act\\("${method}"`), `the page calls ${method}`);
  }
  assert.match(readFileSync(path.join(REPO, "android-native/res/values/sri_native_strings.xml"), "utf8"), /sri_control_description/);
  assert.match(readFileSync(path.join(REPO, "android-native/res/xml/sri_control_service.xml"), "utf8"), /@string\/sri_control_description/);
});

test("the APK workflow installs the extras on their own and, if the build with them fails, builds again without them", () => {
  const wf = readFileSync(path.join(REPO, ".github/workflows/android-apk.yml"), "utf8");
  assert.match(wf, /id: native\s+continue-on-error: true\s+run: \|\s+node scripts\/android-native\.mjs\s+echo "NATIVE=1" >> "\$GITHUB_ENV"/);
  assert.match(wf, /id: build_release[\s\S]*?continue-on-error: \$\{\{ env\.NATIVE == '1' \}\}/);
  assert.match(wf, /id: build_debug[\s\S]*?continue-on-error: \$\{\{ env\.NATIVE == '1' \}\}/);
  assert.match(wf, /if: env\.NATIVE == '1' && \(steps\.build_release\.outcome == 'failure' \|\| steps\.build_debug\.outcome == 'failure'\)/);
  assert.match(wf, /node scripts\/android-native\.mjs --remove\s+cd android\s+\.\/gradlew clean/);
  // the install comes after the project exists and before the first build
  const at = (s: string) => wf.indexOf(s);
  assert.ok(at("npx cap add android") < at("id: native") && at("id: native") < at("id: build_release") && at("id: build_release") < at("Rebuild WITHOUT the native extras"));
});
