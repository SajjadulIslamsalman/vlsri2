import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ALLOWED_APPS, ORDER_WORDS_SOURCE, POLICY, PolicyGate, SCREEN_TOOL_EFFECTS, TOOL_EFFECTS, isOrderLabel, type Decision } from "../../src/agent/policy.ts";
import { SCREEN_TOOL_DECLARATIONS, SCREEN_TOOL_NAMES, TOOL_DECLARATIONS, createToolRunner, toolDeclarations, type ToolDeps } from "../../src/agent/tools.ts";
import { videoFrameMessage } from "../../src/agent/liveProtocol.ts";

const SCREEN_NAMES = ["screen_look", "screen_tap", "screen_swipe", "screen_click_text", "screen_type", "screen_back"];
const OK = { ok: true, message: "OK" };
/** The refusal inside a Decision (a union that TypeScript only narrows on an exact comparison when strictNullChecks is off). */
const refusal = (d: Decision): { code: string; message: string } | null => (d.ok === false ? { code: d.code, message: d.message } : null);

function rig(opts: { screen?: boolean; bridge?: Record<string, (a: any) => any>; look?: any; noBridge?: boolean } = {}) {
  let now = 1_000_000;
  const gate = new PolicyGate(() => now, { screen: () => opts.screen !== false });
  const calls: Array<[string, unknown]> = [];
  const frames: string[] = [];
  const rec = (name: string, dflt: unknown) => async (...a: unknown[]) => { calls.push([name, a]); return opts.bridge?.[name] ? opts.bridge[name](a) : dflt; };
  const deps: ToolDeps = {
    nowMs: () => now,
    asset: () => "XAUUSD",
    fetchOhlc: async () => { throw new Error("not used"); },
    fetchPrices: async () => { throw new Error("not used"); },
    fetchCalendar: async () => { throw new Error("not used"); },
    fetchNews: async () => { throw new Error("not used"); },
    fetchSentimentFeeds: async () => { throw new Error("not used"); },
    fetchForecast: async () => { throw new Error("not used"); },
    fetchWebSearch: async () => ({ hits: [], errors: [] }) as never,
    journal: () => [],
    navigate: () => {},
    launchApp: async () => ({ ok: true }),
    confirm: async () => true,
    sendFrame: (b) => { frames.push(b); },
    screen: opts.noBridge ? undefined : {
      look: rec("look", opts.look ?? { allowed: true, app: "TradingView", width: 1080, height: 2400, labels: ["XAUUSD", "15m", "Indicators"], image: "QUJD", shotMessage: "OK" }) as never,
      tap: rec("tap", OK) as never,
      swipe: rec("swipe", OK) as never,
      clickText: rec("clickText", OK) as never,
      typeText: rec("typeText", OK) as never,
      back: rec("back", OK) as never,
    },
  };
  const runner = createToolRunner(deps, gate);
  const run = (name: string, args: unknown = {}) => runner.run({ id: "1", name, args });
  return { gate, run, calls, frames, advance: (ms: number) => { now += ms; } };
}

// ───────────── policy ─────────────
test("screen control is OFF in the build, and the broader powers stay off for good", () => {
  assert.equal(Object.isFrozen(POLICY), true);
  assert.equal(POLICY.effects.screen, false);
  assert.equal(POLICY.effects.device, false);
  assert.equal(POLICY.effects.trade, false);
  assert.deepEqual(SCREEN_NAMES, SCREEN_TOOL_NAMES);
  assert.deepEqual(Object.keys(SCREEN_TOOL_EFFECTS).sort(), [...SCREEN_NAMES].sort());
  for (const n of SCREEN_NAMES) { assert.equal(SCREEN_TOOL_EFFECTS[n], "screen"); assert.equal(n in TOOL_EFFECTS, false, `${n} must not be in the always-on registry`); }
});

test("without the run-time switch every screen tool is refused with a helpful reason", () => {
  const gate = new PolicyGate(() => 0);
  for (const n of SCREEN_NAMES) {
    const no = refusal(gate.decide(n, {}));
    assert.ok(no, n);
    assert.equal(no!.code, "EFFECT_BLOCKED");
    assert.match(no!.message, /Screen control is switched off/);
    assert.match(no!.message, /Accessibility/);
  }
  for (const n of ["place_order", "close_trade", "device_tap", "buy", "modify_order", "screen_tap_buy"]) {
    assert.equal(refusal(gate.decide(n, {}))?.code, "UNKNOWN_TOOL", n);
  }
});

test("with the switch on, screen tools run without a confirm tap; switching it off stops them again at once", () => {
  let on = true;
  const gate = new PolicyGate(() => 0, { screen: () => on });
  const d = gate.decide("screen_tap", { x: 1, y: 2 });
  assert.ok(d.ok === true && d.effect === "screen" && d.needsConfirm === false);
  on = false;
  assert.equal(gate.decide("screen_tap", { x: 1, y: 2 }).ok, false);
});

test("steps on the screen have their own limit (40 a minute) that neither eats nor is eaten by the other tools' limit (12)", () => {
  let now = 0;
  const gate = new PolicyGate(() => now, { screen: () => true });
  for (let i = 0; i < 40; i++) assert.equal(gate.decide("screen_tap", { x: 1, y: 1 }).ok, true, `step ${i}`);
  assert.equal(refusal(gate.decide("screen_tap", { x: 1, y: 1 }))?.code, "RATE_LIMITED");
  assert.equal(gate.decide("get_news", {}).ok, true, "reading is not blocked by a busy screen task");
  for (let i = 0; i < 11; i++) gate.decide("get_news", {});
  assert.ok(!gate.decide("get_news", {}).ok, "the 12 per minute limit of the other tools still holds");
  assert.ok(!gate.decide("screen_tap", { x: 1, y: 1 }).ok);
  now += 61_000;
  assert.equal(gate.decide("screen_tap", { x: 1, y: 1 }).ok, true, "a minute later it is free again");
});

test("the order-button words: the same list in TypeScript and in the Android service, nothing slips through by spelling", () => {
  const java = readFileSync(new URL("../../android-native/java/SriControlService.java", import.meta.url), "utf8");
  const m = /ORDER_WORDS_REGEX = "([^"]+)";/.exec(java);
  assert.ok(m, "the Java source declares ORDER_WORDS_REGEX");
  assert.equal(m![1].replace(/\\\\/g, "\\"), ORDER_WORDS_SOURCE, "TypeScript and Java must block the same words");

  const blocked = ["Buy", "SELL", "Place Order", "Confirm", "Close position", "Delete", "Modify order", "Submit", "btn_buy", "btnSell", "com.tradingview.tradingviewapp:id/buy_button", "Sell by Market 2043.10", "Buy Limit", "close_all", "ConfirmOrder", "Confirm order"];
  const fine = ["Trade", "Settings", "Indicators", "Horizontal line", "Buyer", "Closed", "Disclose", "Timeframe 15m", "XAUUSD", "Chart", "Quotes", "History", "Journal", "Trendline", "Add indicator", "Search symbol", "Undo", "", "   "];
  for (const s of blocked) assert.equal(isOrderLabel(s), true, `should block: ${s}`);
  for (const s of fine) assert.equal(isOrderLabel(s), false, `should allow: ${JSON.stringify(s)}`);
  assert.equal(isOrderLabel(null), false);
  assert.equal(isOrderLabel(42), false);
});

test("the Android service acts only in the same two apps the agent may open", () => {
  const java = readFileSync(new URL("../../android-native/java/SriControlService.java", import.meta.url), "utf8");
  const pk = /ALLOWED_PACKAGES = \{([^}]+)\}/.exec(java)![1].match(/"([^"]+)"/g)!.map((x) => x.slice(1, -1));
  const nm = /ALLOWED_NAMES = \{([^}]+)\}/.exec(java)![1].match(/"([^"]+)"/g)!.map((x) => x.slice(1, -1));
  assert.deepEqual(pk, Object.values(ALLOWED_APPS).map((a) => a.pkg));
  assert.deepEqual(nm, Object.values(ALLOWED_APPS).map((a) => a.label));
  const xml = readFileSync(new URL("../../android-native/res/xml/sri_control_service.xml", import.meta.url), "utf8");
  assert.doesNotMatch(xml, /android:packageNames/, "a package filter would leave a stale 'last app': the app is checked at every action instead");
  assert.match(xml, /canPerformGestures="true"/);
  assert.match(xml, /typeWindowStateChanged/);
  assert.doesNotMatch(xml, /typeAllMask|typeViewTextChanged|typeViewClicked/, "no keystroke or click events are requested");
});

// ───────────── tools ─────────────
test("declarations: the screen tools exist for the model only while screen control is on, and are valid for Gemini", () => {
  assert.equal(toolDeclarations().some((d) => d.name.startsWith("screen_")), false);
  assert.deepEqual(toolDeclarations({ screen: true }).map((d) => d.name), [...TOOL_DECLARATIONS.map((d) => d.name), ...SCREEN_NAMES]);
  for (const d of SCREEN_TOOL_DECLARATIONS) {
    assert.equal(d.behavior, "BLOCKING");
    if (d.parameters) assert.ok(Object.keys(d.parameters.properties).length > 0, `${d.name}: an OBJECT with no properties is rejected by the API`);
    assert.ok(d.description.length > 40);
  }
  assert.match(SCREEN_TOOL_DECLARATIONS.find((d) => d.name === "screen_tap")!.description, /Buy, Sell, Place, Confirm, Close, Delete and Modify buttons are blocked/);
});

test("screen_look: the model gets the labels and, as live video, a picture of the screen", async () => {
  const r = rig();
  const out = await r.run("screen_look");
  assert.equal(out.response.ok, true);
  assert.deepEqual(out.response.labels, ["XAUUSD", "15m", "Indicators"]);
  assert.equal(out.response.app, "TradingView");
  assert.deepEqual(r.frames, ["QUJD"]);
  assert.match(String(out.response.picture), /live video/);
  assert.match(String(out.response.coordinates), /0 to 1000/);
});

test("screen_look: no picture on an old phone, another app in front, no bridge: each says what to do", async () => {
  const noPic = await rig({ look: { allowed: true, app: "MetaTrader 5", width: 1, height: 1, labels: ["Quotes"], image: null, shotMessage: "SCREENSHOT_NEEDS_ANDROID_11" } }).run("screen_look");
  assert.equal(noPic.response.ok, true);
  assert.match(String(noPic.response.picture), /too old/);
  const away = rig({ look: { allowed: false, app: null, width: 1, height: 1, labels: [], image: null, shotMessage: null } });
  const o2 = await away.run("screen_look");
  assert.equal(o2.response.ok, false);
  assert.match(String(o2.response.error), /not in front/);
  assert.deepEqual(away.frames, [], "nothing is sent from another app's screen");
  const off = await rig({ look: { allowed: false, app: null, width: 0, height: 0, labels: [], image: null, shotMessage: "CONTROL_OFF" } }).run("screen_look");
  assert.match(String(off.response.error), /switched off in Android/);
  const none = await rig({ noBridge: true }).run("screen_look");
  assert.match(String(none.response.error), /not available on this phone/);
});

test("screen_tap and screen_swipe: only points inside 0..1000 reach the phone", async () => {
  const r = rig();
  assert.equal((await r.run("screen_tap", { x: 500.4, y: 250 })).response.ok, true);
  assert.deepEqual(r.calls.at(-1), ["tap", [500, 250]]);
  const n = r.calls.length;
  for (const bad of [{ x: 1001, y: 5 }, { x: -1, y: 5 }, { x: 5 }, { x: "abc", y: 5 }, {}, { x: null, y: 4 }, { x: "", y: 4 }]) {
    const o = await r.run("screen_tap", bad);
    assert.equal(o.response.ok, false, JSON.stringify(bad));
    assert.match(String(o.response.error), /0 to 1000/);
  }
  assert.equal(r.calls.length, n, "a bad point never reaches the phone");
  await r.run("screen_swipe", { x1: 100, y1: 200, x2: 900, y2: 210 });
  assert.deepEqual(r.calls.at(-1), ["swipe", [100, 200, 900, 210, 600]]);
  await r.run("screen_swipe", { x1: 100, y1: 200, x2: 900, y2: 210, duration_ms: 99999 });
  assert.equal((r.calls.at(-1)![1] as number[])[4], 3000);
  assert.equal((await r.run("screen_swipe", { x1: 1, y1: 2, x2: 3 })).response.ok, false);
});

test("screen_click_text: an order button is refused BEFORE it reaches the phone, normal buttons go through", async () => {
  const r = rig();
  for (const t of ["Buy", "Sell by market", "confirm", "Close", "Place Order", "btn_buy", "Delete", "Modify", "Submit"]) {
    const o = await r.run("screen_click_text", { text: t });
    assert.equal(o.response.ok, false, t);
    assert.match(String(o.response.error), /order button/i);
  }
  assert.equal(r.calls.filter((c) => c[0] === "clickText").length, 0);
  for (const t of ["15m", "Horizontal line", "Indicators", "Trade"]) assert.equal((await r.run("screen_click_text", { text: t })).response.ok, true, t);
  assert.equal(r.calls.filter((c) => c[0] === "clickText").length, 4);
  assert.equal((await r.run("screen_click_text", { text: "   " })).response.ok, false);
});

test("screen_type and screen_back", async () => {
  const r = rig();
  assert.equal((await r.run("screen_type", { text: "XAUUSD" })).response.ok, true);
  assert.deepEqual(r.calls.at(-1), ["typeText", ["XAUUSD"]]);
  assert.equal((await r.run("screen_type", { text: "" })).response.ok, false);
  assert.equal((await r.run("screen_back")).response.ok, true);
});

test("when the phone refuses, the model is told in plain words what happened and what to do", async () => {
  const cases: Array<[string, RegExp]> = [["NOT_ALLOWED_APP", /not in front/], ["BLOCKED_ORDER_BUTTON", /never presses it/], ["NOT_FOUND", /Look at the screen again/], ["NO_TEXT_FIELD", /Tap the field first/], ["GESTURE_CANCELLED", /did not go through/]];
  for (const [code, re] of cases) {
    const r = rig({ bridge: { tap: () => ({ ok: false, message: code }) } });
    const o = await r.run("screen_tap", { x: 10, y: 10 });
    assert.equal(o.response.ok, false);
    assert.match(String(o.response.error), re, code);
  }
  const good = await rig().run("screen_tap", { x: 10, y: 10 });
  assert.match(String(good.response.next), /screen_look/);
});

test("the audit log records screen steps as 'screen' and never what was typed", async () => {
  const r = rig();
  await r.run("screen_type", { text: "my secret text 12345" });
  await r.run("screen_tap", { x: 1, y: 1 });
  const e = r.gate.entries();
  assert.deepEqual(e.map((x) => [x.tool, x.effect, x.verdict]), [["screen_tap", "screen", "allowed"], ["screen_type", "screen", "allowed"]]);
  assert.equal(JSON.stringify(e).includes("secret"), false);
});

test("a screen tool is refused when the switch is off, even if somebody calls it", async () => {
  const r = rig({ screen: false });
  const o = await r.run("screen_tap", { x: 1, y: 1 });
  assert.equal(o.response.ok, false);
  assert.equal(o.response.denied, true);
  assert.equal(r.calls.length, 0);
});

test("a picture for the model is one realtime video message", () => {
  assert.deepEqual(videoFrameMessage("QUJD"), { realtimeInput: { video: { data: "QUJD", mimeType: "image/jpeg" } } });
});
