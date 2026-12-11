import test from "node:test";
import assert from "node:assert/strict";
import { registerForPush, __resetPushForTests, type PushPlugin } from "../../src/utils/push.ts";

function fake(receive: string, asked = "granted") {
  const listeners: Record<string, (x: any) => void> = {}; let registers = 0;
  const plugin: PushPlugin = {
    checkPermissions: async () => ({ receive }),
    requestPermissions: async () => ({ receive: asked }),
    register: async () => { registers++; listeners.registration?.({ value: "tok-".padEnd(30, "x") }); },
    addListener: (ev, cb) => { listeners[ev] = cb; return {}; },
  };
  return { plugin, listeners, regs: () => registers };
}
const mk = (f: ReturnType<typeof fake>, ask = true) => {
  const posts: any[] = []; const shown: string[][] = [];
  return { posts, shown, deps: { plugin: f.plugin, ask, getIdToken: async () => "id", post: async (u: string, t: string, b: unknown) => { posts.push([u, t, b]); return true; }, showLocal: (a: string, b: string) => shown.push([a, b]) } };
};

test("granted: token is posted with the sign-in token", async () => {
  __resetPushForTests();
  const f = fake("granted"); const m = mk(f);
  assert.equal(await registerForPush(m.deps), "ok");
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(m.posts[0][0], "/api/push/register"); assert.equal(m.posts[0][1], "id");
});
test("foreground push shows a local banner; second call does not duplicate listeners", async () => {
  __resetPushForTests();
  const f = fake("granted"); const m = mk(f);
  await registerForPush(m.deps); await registerForPush(m.deps);
  f.listeners.pushNotificationReceived({ title: "TP", body: "hit" });
  assert.deepEqual(m.shown, [["TP", "hit"]]); assert.equal(f.regs(), 2);
});
test("permission: asks only when allowed; denied and missing plugin are reported", async () => {
  __resetPushForTests();
  assert.equal(await registerForPush(mk(fake("prompt", "denied")).deps), "denied");
  assert.equal(await registerForPush(mk(fake("prompt", "granted"), false).deps), "denied");
  assert.equal(await registerForPush({ ...mk(fake("granted")).deps, plugin: null }), "no-plugin");
});
