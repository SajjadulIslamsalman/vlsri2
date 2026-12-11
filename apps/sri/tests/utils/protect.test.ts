import { test } from "node:test";
import assert from "node:assert/strict";
import { installTextProtection, isEditableTarget } from "../../src/utils/protect.ts";
import { tabFromState } from "../../src/utils/tabs.ts";
import { askExactAlarms } from "../../src/utils/notifications.ts";

const editable = { closest: (sel: string) => (/input|textarea|allow-select/.test(sel) ? {} : null) };
const plain = { closest: () => null };

test("text boxes keep working; everything else is protected", () => {
  assert.equal(isEditableTarget(editable), true);
  assert.equal(isEditableTarget(plain), false);
  assert.equal(isEditableTarget(null), false);
  assert.equal(isEditableTarget({}), false);
  // a text node is judged by the element that holds it
  assert.equal(isEditableTarget({ nodeType: 3, parentElement: editable }), true);
  assert.equal(isEditableTarget({ nodeType: 3, parentElement: plain }), false);
});

test("guard blocks select/copy/cut/drag/context-menu outside text boxes, and only there; it can be removed", () => {
  const handlers = new Map<string, (e: any) => void>();
  const doc = { addEventListener: (ev: string, fn: any) => handlers.set(ev, fn), removeEventListener: (ev: string) => handlers.delete(ev) };
  const off = installTextProtection(doc as any);
  assert.deepEqual([...handlers.keys()].sort(), ["contextmenu", "copy", "cut", "dragstart", "selectstart"]);
  for (const ev of handlers.keys()) {
    let blocked = false;
    handlers.get(ev)!({ target: plain, preventDefault: () => { blocked = true; } });
    assert.equal(blocked, true, `${ev} outside inputs`);
    let blockedInput = false;
    handlers.get(ev)!({ target: editable, preventDefault: () => { blockedInput = true; } });
    assert.equal(blockedInput, false, `${ev} inside inputs`);
  }
  off();
  assert.equal(handlers.size, 0);
});

test("tabFromState: only our own history entries move the tab", () => {
  const tabs = ["SCANNER", "JOURNAL"] as const;
  assert.equal(tabFromState({ tab: "JOURNAL" }, tabs), "JOURNAL");
  assert.equal(tabFromState({ tab: "HACK" }, tabs), null);
  assert.equal(tabFromState(null, tabs), null);
  assert.equal(tabFromState({ tab: 5 }, tabs), null);
});

test("exact alarms: asked once when off, nothing when on, harmless on old Android or an old plugin", async () => {
  const calls: string[] = [];
  const off = { checkExactNotificationSetting: async () => ({ exact_alarm: "prompt" }), changeExactNotificationSetting: async () => { calls.push("open"); return { exact_alarm: "prompt" }; } };
  assert.equal(await askExactAlarms(off), "asked");
  assert.deepEqual(calls, ["open"]);
  const on = { checkExactNotificationSetting: async () => ({ exact_alarm: "granted" }), changeExactNotificationSetting: async () => { calls.push("open2"); return { exact_alarm: "granted" }; } };
  assert.equal(await askExactAlarms(on), "granted");
  assert.deepEqual(calls, ["open"], "the settings page is not opened when it is already allowed");
  assert.equal(await askExactAlarms({}), "unsupported");
  assert.equal(await askExactAlarms({ checkExactNotificationSetting: async () => { throw new Error("n/a"); }, changeExactNotificationSetting: async () => ({ exact_alarm: "x" }) }), "unsupported");
});
