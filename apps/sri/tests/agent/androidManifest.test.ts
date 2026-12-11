import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ALLOWED_APPS } from "../../src/agent/policy.ts";

const SCRIPT = path.resolve("scripts/android-prepare.mjs");

const MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <application
        android:allowBackup="true"
        android:label="@string/app_name"
        android:theme="@style/AppTheme">

        <activity android:name=".MainActivity" android:exported="true">
        </activity>
    </application>

    <uses-permission android:name="android.permission.INTERNET" />
</manifest>
`;
const GRADLE = `android {
    defaultConfig {
        applicationId "app.sri"
        versionCode 1
        versionName "1.0"
    }
    buildTypes {
        release {
            minifyEnabled false
        }
    }
}
`;

function project(manifest = MANIFEST) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sri-android-"));
  fs.mkdirSync(path.join(dir, "android/app/src/main"), { recursive: true });
  fs.writeFileSync(path.join(dir, "android/app/build.gradle"), GRADLE);
  fs.writeFileSync(path.join(dir, "android/app/src/main/AndroidManifest.xml"), manifest);
  return dir;
}
const run = (cwd: string) => {
  const r = spawnSync(process.execPath, [SCRIPT], { cwd, encoding: "utf8", env: { ...process.env, VERSION_CODE: "7", VERSION_NAME: "1.2.3" } });
  assert.equal(r.status, 0, r.stderr || r.stdout);
};
const read = (dir: string) => fs.readFileSync(path.join(dir, "android/app/src/main/AndroidManifest.xml"), "utf8");
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

test("the generated manifest asks for the microphone, once each", () => {
  const dir = project();
  run(dir);
  const m = read(dir);
  for (const perm of ["android.permission.RECORD_AUDIO", "android.permission.MODIFY_AUDIO_SETTINGS", "android.permission.INTERNET"]) {
    assert.equal(count(m, new RegExp(`android:name="${perm.replace(/\./g, "\\.")}"`, "g")), 1, perm);
  }
});

test("the OS-level allowlist: <queries> lists exactly the two apps of the policy, and nothing else", () => {
  const dir = project();
  run(dir);
  const m = read(dir);
  assert.equal(count(m, /<queries>/g), 1);
  assert.equal(count(m, /<\/queries>/g), 1);
  const block = m.slice(m.indexOf("<queries>"), m.indexOf("</queries>"));
  const pkgs = [...block.matchAll(/<package android:name="([^"]+)"/g)].map((x) => x[1]).sort();
  assert.deepEqual(pkgs, Object.values(ALLOWED_APPS).map((a) => a.pkg).sort(), "src/agent/policy.ts and scripts/android-prepare.mjs have drifted apart");
  assert.equal(count(block, /<intent>|<provider|<package /g), 2, "only <package> entries, no intent or provider wildcards");
  assert.ok(m.indexOf("<queries>") < m.indexOf("<application"), "queries sits before the application element");
});

test("running the script again changes nothing (no duplicate permissions or packages)", () => {
  const dir = project();
  run(dir);
  const once = read(dir);
  run(dir);
  assert.equal(read(dir), once);
});

test("an existing <queries> block is extended, not duplicated, and what was in it stays", () => {
  const withQueries = MANIFEST.replace("    <application", `    <queries>\n        <intent><action android:name="android.intent.action.VIEW" /></intent>\n    </queries>\n\n    <application`);
  const dir = project(withQueries);
  run(dir);
  const m = read(dir);
  assert.equal(count(m, /<queries>/g), 1);
  assert.match(m, /<intent><action android:name="android\.intent\.action\.VIEW" \/><\/intent>/);
  for (const a of Object.values(ALLOWED_APPS)) assert.equal(count(m, new RegExp(`<package android:name="${a.pkg.replace(/\./g, "\\.")}" />`, "g")), 1, a.pkg);
});

test("the release version comes from the CI run, and the build still fails loudly on a changed template", () => {
  const dir = project();
  run(dir);
  const g = fs.readFileSync(path.join(dir, "android/app/build.gradle"), "utf8");
  assert.match(g, /versionCode 7/);
  assert.match(g, /versionName "1\.2\.3"/);
  const broken = project(MANIFEST.replace("<application", "<app").replace("</application>", "</app>"));
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: broken, encoding: "utf8" });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /<application> not found/);
});
