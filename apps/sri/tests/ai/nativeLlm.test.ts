import { test } from "node:test";
import assert from "node:assert/strict";
import { contextLadder, createNativeLlm, fileIsGone, flattenMessages, friendlyError, mergeChunk, type LlmPlugin } from "../../src/ai/local/nativeLlm.ts";
import { fmtMB, recommendTier, tierById, TIERS } from "../../src/ai/local/tiers.ts";
import { findLlmPlugin } from "../../src/ai/local/llmPlugin.ts";

type Handler = (e: any) => void;

class FakePlugin implements LlmPlugin {
  handlers = new Map<string, Set<Handler>>();
  calls: Array<[string, any]> = [];
  readiness = "ready";
  failSetModel: Error | null = null;
  failDownload: Error | null = null;
  chatSeq = 0;
  /** what the "model" says for the next message, as deltas */
  script: string[] = ["Gold ", "is ", "bullish."];
  cumulative = false;
  autoFinish = true;
  errorAfter: string | null = null;
  progress = [{ progress: 10, downloadedBytes: 36e6, totalBytes: 356e6 }, { progress: 55, downloadedBytes: 196e6, totalBytes: 356e6 }, { progress: 40 }, { progress: 100, downloadedBytes: 356e6, totalBytes: 356e6 }];

  emit(ev: string, e: any) { for (const h of [...(this.handlers.get(ev) ?? [])]) h(e); }
  async addListener(ev: string, fn: Handler) {
    if (!this.handlers.has(ev)) this.handlers.set(ev, new Set());
    this.handlers.get(ev)!.add(fn);
    return { remove: async () => { this.handlers.get(ev)!.delete(fn); } };
  }
  async createChat() { this.calls.push(["createChat", null]); return { id: `chat${++this.chatSeq}` }; }
  async sendMessage(o: { chatId: string; message: string }) {
    this.calls.push(["sendMessage", o]);
    queueMicrotask(() => {
      let so = "";
      for (const d of this.script) { so += d; this.emit("textFromAi", { chatId: o.chatId, text: this.cumulative ? so : d }); }
      if (this.errorAfter) this.emit("generationError", { chatId: o.chatId, error: this.errorAfter });
      else if (this.autoFinish) this.emit("aiFinished", { chatId: o.chatId });
    });
    return {};
  }
  async setModel(o: any) { this.calls.push(["setModel", o]); if (this.failSetModel) throw this.failSetModel; return {}; }
  async getReadiness() { return { readiness: this.readiness }; }
  async downloadModel(o: { url: string; filename?: string }) {
    this.calls.push(["downloadModel", o]);
    for (const p of this.progress) this.emit("downloadProgress", p);
    if (this.failDownload) throw this.failDownload;
    return { path: `/data/user/0/app/files/${o.filename}` };
  }
}

const store = () => { const m = new Map<string, string>(); return { m, get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => { m.set(k, v); } }; };
const hf = (repo: string, files: string[]) => async (url: string) => {
  assert.ok(url.includes(`/api/models/${repo}`), url);
  return { siblings: files.map((f) => ({ rfilename: f })) };
};

function make(over: Partial<Parameters<typeof createNativeLlm>[0]> & { plugin?: FakePlugin | null; ram?: number | null; files?: string[] } = {}) {
  const plugin = over.plugin === undefined ? new FakePlugin() : over.plugin;
  const storage = (over.storage as any) ?? store();
  const llm = createNativeLlm({
    plugin: () => plugin,
    storage,
    fetchJson: over.fetchJson ?? (async (url: string) => ({ siblings: (over.files ?? ["README.md", "SmolLM2-360M-Instruct.litertlm", "Qwen3-0.6B.litertlm", "gemma-4-E2B-it.litertlm", "other.task"]).map((f) => ({ rfilename: f })) })),
    ramGb: () => (over.ram === undefined ? 4 : over.ram),
    askTimeoutMs: over.askTimeoutMs ?? 2000,
  });
  return { llm, plugin: plugin as FakePlugin, storage };
}

test("tiers: three open-licence tiers, smallest to largest, sizes as published", () => {
  assert.deepEqual(TIERS.map((t) => t.id), ["light", "balanced", "best"]);
  const sizes = TIERS.map((t) => t.approxMB);
  assert.deepEqual([...sizes].sort((a, b) => a - b), sizes);
  assert.ok(TIERS.every((t) => t.repo.startsWith("litert-community/") && t.fileHint.endsWith(".litertlm")));
  assert.equal(tierById("nope").id, "balanced");
  assert.equal(fmtMB(356), "356 MB");
  assert.equal(fmtMB(2583), "2.6 GB");
});

test("recommendTier follows the phone's RAM (deviceMemory is rounded and capped at 8)", () => {
  assert.equal(recommendTier(null), "balanced");
  assert.equal(recommendTier(NaN), "balanced");
  assert.equal(recommendTier(1), "light");
  assert.equal(recommendTier(2), "light");
  assert.equal(recommendTier(4), "balanced");
  assert.equal(recommendTier(8), "best");
});

test("a fresh engine pre-selects the recommended tier and is idle", () => {
  assert.equal(make({ ram: 8 }).llm.tier().id, "best");
  assert.equal(make({ ram: 2 }).llm.tier().id, "light");
  const { llm } = make({ ram: 4 });
  assert.equal(llm.status().phase, "idle");
  assert.equal(llm.supported(), true);
  assert.deepEqual(llm.installed(), { light: false, balanced: false, best: false });
});

test("first load: resolves the file, downloads with rising progress, starts the model, remembers the path", async () => {
  const { llm, plugin, storage } = make({ ram: 4 });
  const seen: Array<[string, number | null]> = [];
  llm.subscribe((s) => seen.push([s.phase, s.progress]));
  await llm.load();
  const dl = plugin.calls.find((c) => c[0] === "downloadModel")![1];
  assert.equal(dl.url, "https://huggingface.co/litert-community/Qwen3-0.6B/resolve/main/Qwen3-0.6B.litertlm?download=true");
  assert.equal(dl.filename, "Qwen3-0.6B.litertlm");
  const sm = plugin.calls.find((c) => c[0] === "setModel")![1];
  assert.equal(sm.path, "/data/user/0/app/files/Qwen3-0.6B.litertlm");
  assert.equal(sm.modelType, "litertlm");
  assert.equal(sm.maxTokens, 4096);
  assert.equal(llm.status().phase, "ready");
  assert.match(llm.status().message, /Balanced · Qwen3 0\.6B/);
  assert.deepEqual(llm.installed(), { light: false, balanced: true, best: false });
  assert.ok(storage.m.get("sri_ai_models")!.includes("Qwen3-0.6B.litertlm"));
  const progress = seen.filter(([p]) => p === "loading").map(([, v]) => v).filter((v): v is number => v != null);
  assert.ok(progress.length >= 3);
  assert.deepEqual([...progress].sort((a, b) => a - b), progress, "progress never goes backwards (the 40% event after 55% is ignored)");
  assert.equal(plugin.handlers.get("downloadProgress")!.size, 0, "the progress listener is removed");
});

test("a second start (new session, same storage) reuses the saved file: no resolve, no download", async () => {
  const storage = store();
  const first = make({ storage, ram: 4 });
  await first.llm.load();
  let resolved = 0;
  const second = make({ storage, ram: 4, fetchJson: async () => { resolved++; return { siblings: [] }; } });
  await second.llm.load();
  assert.equal(resolved, 0);
  assert.equal(second.plugin.calls.filter((c) => c[0] === "downloadModel").length, 0);
  assert.equal(second.plugin.calls.filter((c) => c[0] === "setModel").length, 1);
  assert.equal(second.llm.status().phase, "ready");
});

test("load() while loading shares the same work; load() when ready does nothing", async () => {
  const { llm, plugin } = make();
  await Promise.all([llm.load(), llm.load()]);
  assert.equal(plugin.calls.filter((c) => c[0] === "downloadModel").length, 1);
  await llm.load();
  assert.equal(plugin.calls.filter((c) => c[0] === "setModel").length, 1);
});

test("a saved file that no longer loads is forgotten, the error is friendly, and the next try downloads again", async () => {
  const { llm, plugin, storage } = make({ ram: 4 });
  await llm.load();
  const again = make({ storage, ram: 4 });
  again.plugin.failSetModel = new Error("file not found");
  await assert.rejects(again.llm.load());
  assert.equal(again.llm.status().phase, "error");
  assert.ok(again.llm.status().error);
  assert.equal(storage.m.get("sri_ai_models"), "{}");
  again.plugin.failSetModel = null;
  await again.llm.load();
  assert.equal(again.plugin.calls.filter((c) => c[0] === "downloadModel").length, 1);
  assert.equal(again.llm.status().phase, "ready");
  void plugin;
});

test("download problems become short messages: gated, offline, storage", async () => {
  for (const [msg, re] of [
    ["HTTP 401 Unauthorized", /Hugging Face login/],
    ["java.net.UnknownHostException: huggingface.co", /Wi-Fi/],
    ["ENOSPC: no space left on device", /free storage/],
    ["java.lang.OutOfMemoryError", /lighter tier/],
  ] as const) {
    const { llm, plugin } = make();
    plugin.failDownload = new Error(msg);
    await assert.rejects(llm.load());
    assert.match(llm.status().error!, re);
    assert.equal(llm.status().phase, "error");
  }
  assert.equal(friendlyError(new Error("x".repeat(500))).length, 160);
  assert.equal(friendlyError(""), "Unknown error");
});

test("no .litertlm file in the repo -> a clear error and no download", async () => {
  const { llm, plugin } = make({ files: ["README.md", "model.task"] });
  await assert.rejects(llm.load());
  assert.match(llm.status().error!, /No downloadable|\.litertlm/);
  assert.equal(plugin.calls.filter((c) => c[0] === "downloadModel").length, 0);
});

test("if the preferred file name is missing, the first .litertlm file is used", async () => {
  const { llm, plugin } = make({ files: ["README.md", "Qwen3-0.6B_v2.litertlm"] });
  await llm.load();
  assert.equal(plugin.calls.find((c) => c[0] === "downloadModel")![1].filename, "Qwen3-0.6B_v2.litertlm");
});

test("a model that is not 'ready' after setModel is an error", async () => {
  const { llm, plugin } = make();
  plugin.readiness = "unavailable";
  await assert.rejects(llm.load());
  assert.match(llm.status().error!, /not ready/);
});

test("the website (no plugin): load() fails with an explanation and nothing is downloaded", async () => {
  const { llm } = make({ plugin: null as any });
  assert.equal(llm.supported(), false);
  await assert.rejects(llm.load());
  assert.equal(llm.status().phase, "error");
  assert.match(llm.status().error!, /Android app|on-device/i);
});

test("ask(): the answer streams, the prompt carries system + question, and the phase returns to ready", async () => {
  const { llm, plugin } = make();
  await llm.load();
  const chunks: string[] = [];
  const phases: string[] = [];
  llm.subscribe((s) => phases.push(s.phase));
  const r = await llm.ask([
    { role: "system", content: "You explain trading reports." },
    { role: "user", content: "Why long?" },
    { role: "assistant", content: "Because of the order block." },
    { role: "user", content: "And the stop?" },
  ], (t) => chunks.push(t));
  assert.equal(r.text, "Gold is bullish.");
  assert.equal(r.interrupted, false);
  assert.deepEqual(chunks, ["Gold ", "Gold is ", "Gold is bullish."]);
  const sent = plugin.calls.find((c) => c[0] === "sendMessage")![1].message as string;
  assert.match(sent, /You explain trading reports\./);
  assert.match(sent, /User: Why long\?/);
  assert.match(sent, /Assistant: Because of the order block\./);
  assert.match(sent, /And the stop\?/);
  assert.match(sent, /\/no_think$/, "the Qwen3 tier is told not to think out loud");
  assert.equal(llm.status().phase, "ready");
  assert.ok(phases.includes("generating"));
  for (const set of plugin.handlers.values()) assert.equal(set.size, 0, "all answer listeners are removed");
});

test("ask(): engines that send the whole text so far (not deltas) are handled too", async () => {
  const { llm, plugin } = make();
  await llm.load();
  plugin.cumulative = true;
  const r = await llm.ask([{ role: "user", content: "hi" }]);
  assert.equal(r.text, "Gold is bullish.");
});

test("ask(): events of another chat are ignored", async () => {
  const { llm, plugin } = make();
  await llm.load();
  plugin.autoFinish = false;
  const p = llm.ask([{ role: "user", content: "hi" }]);
  await new Promise((r) => setTimeout(r, 5));
  plugin.emit("textFromAi", { chatId: "someone-else", text: "NOISE" });
  plugin.emit("aiFinished", { chatId: "someone-else" });
  plugin.emit("aiFinished", { chatId: "chat1" });
  const r = await p;
  assert.equal(r.text, "Gold is bullish.");
});

test("ask(): a generation error rejects and the engine stays usable", async () => {
  const { llm, plugin } = make();
  await llm.load();
  plugin.errorAfter = "BUSY: quota";
  await assert.rejects(llm.ask([{ role: "user", content: "hi" }]), /BUSY/);
  assert.equal(llm.status().phase, "ready");
  plugin.errorAfter = null;
  assert.equal((await llm.ask([{ role: "user", content: "again" }])).text, "Gold is bullish.");
});

test("ask(): if the runtime refuses to start a chat, the error is shown and the next question is not held up", async () => {
  const { llm, plugin } = make();
  await llm.load();
  const real = plugin.createChat.bind(plugin);
  plugin.createChat = async () => { throw new Error("engine busy"); };
  await assert.rejects(llm.ask([{ role: "user", content: "hi" }]), /engine busy/);
  assert.equal(llm.status().phase, "ready");
  plugin.createChat = real;
  const started = Date.now();
  assert.equal((await llm.ask([{ role: "user", content: "again" }])).text, "Gold is bullish.");
  assert.ok(Date.now() - started < 1000, "did not wait for a generation that never started");
});

test("ask(): not ready -> refuses; a stuck model times out instead of hanging forever", async () => {
  const { llm, plugin } = make({ askTimeoutMs: 40 });
  await assert.rejects(llm.ask([{ role: "user", content: "hi" }]), /not ready/);
  await llm.load();
  plugin.autoFinish = false;
  await assert.rejects(llm.ask([{ role: "user", content: "hi" }]), /timeout/);
  assert.equal(llm.status().phase, "ready");
});

test("interrupt(): returns what was said so far, ignores later words, and the next question waits for the runtime", async () => {
  const { llm, plugin } = make();
  await llm.load();
  plugin.autoFinish = false;
  plugin.script = ["One ", "two "];
  const chunks: string[] = [];
  const p = llm.ask([{ role: "user", content: "count" }], (t) => chunks.push(t));
  await new Promise((r) => setTimeout(r, 5));
  llm.interrupt();
  const r = await p;
  assert.equal(r.interrupted, true);
  assert.equal(r.text, "One two ");
  plugin.emit("textFromAi", { chatId: "chat1", text: "three" });
  assert.deepEqual(chunks, ["One ", "One two "], "words after the stop are not shown");

  plugin.script = ["Next."]; plugin.autoFinish = true;
  const next = llm.ask([{ role: "user", content: "next" }]);
  await new Promise((r2) => setTimeout(r2, 5));
  assert.equal(plugin.calls.filter((c) => c[0] === "createChat").length, 1, "waits until the old answer has really finished");
  const freed = Date.now();
  plugin.emit("aiFinished", { chatId: "chat1" });
  assert.equal((await next).text, "Next.");
  assert.ok(Date.now() - freed < 1000, "starts the moment the runtime is free (the interrupted answer's end is still heard)");
});

test("switching tier: goes back to idle, the other model is downloaded, both stay installed", async () => {
  const { llm, plugin } = make({ ram: 4 });
  await llm.load();
  llm.setTier("light");
  assert.equal(llm.status().phase, "idle");
  assert.equal(llm.tier().id, "light");
  await llm.load();
  assert.match(llm.status().message, /Light · SmolLM2/);
  assert.deepEqual(llm.installed(), { light: true, balanced: true, best: false });
  const loads = plugin.calls.filter((c) => c[0] === "setModel").map((c) => c[1].maxTokens);
  assert.deepEqual(loads, [4096, 2048]);
});

test("the chosen tier survives a restart", () => {
  const storage = store();
  make({ storage, ram: 4 }).llm.setTier("best");
  assert.equal(make({ storage, ram: 2 }).llm.tier().id, "best");
});

test("flattenMessages: system first, history labelled, question last; no suffix on tiers that do not need it", () => {
  const m = flattenMessages([{ role: "system", content: "S" }, { role: "user", content: "Q1" }, { role: "assistant", content: "A1" }, { role: "user", content: "Q2" }], { noThink: false });
  assert.ok(m.indexOf("S") < m.indexOf("Q1") && m.indexOf("Q1") < m.indexOf("A1") && m.indexOf("A1") < m.indexOf("Q2"));
  assert.ok(!m.includes("/no_think"));
  assert.equal(flattenMessages([{ role: "user", content: "just this" }], { noThink: false }), "just this");
  assert.equal(flattenMessages([], { noThink: false }), "");
});

test("mergeChunk: deltas are appended, cumulative text replaces", () => {
  assert.equal(mergeChunk("", "He"), "He");
  assert.equal(mergeChunk("He", "llo"), "Hello");
  assert.equal(mergeChunk("Hello", "Hello world"), "Hello world");
});

test("findLlmPlugin: found by what it can do, under any registered name, and only inside the installed app", () => {
  const p = { createChat() {}, sendMessage() {}, setModel() {} };
  assert.equal(findLlmPlugin({}), null);
  assert.equal(findLlmPlugin({ Capacitor: { isNativePlatform: () => false, Plugins: { X: p } } }), null);
  assert.equal(findLlmPlugin({ Capacitor: { isNativePlatform: () => true, Plugins: { LocalNotifications: {}, WhateverItIsCalled: p } } }), p);
  assert.equal(findLlmPlugin({ Capacitor: { isNativePlatform: () => true, Plugins: { A: { createChat() {} } } } }), null);
});

test("the file list cannot be fetched -> the published file name is downloaded directly instead of failing", async () => {
  const { llm, plugin } = make({ fetchJson: async () => { throw new Error("HTTP 429"); } });
  await llm.load();
  assert.equal(llm.status().phase, "ready");
  const dl = plugin.calls.find((c) => c[0] === "downloadModel")![1];
  assert.equal(dl.filename, "Qwen3-0.6B.litertlm");
  assert.equal(dl.url, "https://huggingface.co/litert-community/Qwen3-0.6B/resolve/main/Qwen3-0.6B.litertlm?download=true");
});

test("a file list without a 'siblings' array also falls back to the direct download", async () => {
  const { llm, plugin } = make({ fetchJson: async () => ({ error: "rate limited" }) });
  await llm.load();
  assert.equal(llm.status().phase, "ready");
  assert.equal(plugin.calls.filter((c) => c[0] === "downloadModel").length, 1);
});

// ───────────── Model Hub models + self-test ─────────────

const hubModel = { repo: "acme/Tiny-1B-Instruct", fileHint: "Tiny-1B-Instruct.litertlm", model: "Tiny 1B", approxMB: 700, minRamGb: 3, ctx: 4096, multilingual: false, noThink: false, note: "test", author: "acme" };
const tinyFiles = async () => ({ siblings: [{ rfilename: "README.md" }, { rfilename: "Tiny-1B-Instruct.litertlm" }] });

test("addCustom accepts a .litertlm hub model and refuses anything that cannot be downloaded and run", () => {
  const { llm } = make();
  assert.equal(llm.addCustom(hubModel as any), true);
  assert.deepEqual(llm.customs().map((t) => t.id), ["hub:acme/Tiny-1B-Instruct"]);
  assert.equal(llm.addCustom({ ...hubModel, fileHint: "weights.safetensors" } as any), false, "not a .litertlm file");
  assert.equal(llm.addCustom({ ...hubModel, repo: "no-slash" } as any), false, "not owner/name");
  assert.equal(llm.addCustom({ ...hubModel, repo: "../../etc/passwd" } as any), false, "path tricks");
  assert.equal(llm.addCustom(null as any), false);
  assert.equal(llm.customs().length, 1);
  // adding the same model again replaces it instead of duplicating it
  llm.addCustom({ ...hubModel, approxMB: 710 } as any);
  assert.equal(llm.customs().length, 1);
  assert.equal(llm.customs()[0].approxMB, 710);
});

test("a hub model is selected, downloaded from ITS repo, remembered, and restored in the next session", async () => {
  const storage = store();
  const a = make({ storage, ram: 4, fetchJson: tinyFiles });
  a.llm.addCustom(hubModel as any);
  a.llm.setTier("hub:acme/Tiny-1B-Instruct");
  assert.equal(a.llm.tier().model, "Tiny 1B");
  assert.equal(a.llm.isInstalled("hub:acme/Tiny-1B-Instruct"), false);
  await a.llm.load();
  const dl = a.plugin.calls.find((c) => c[0] === "downloadModel")![1];
  assert.equal(dl.url, "https://huggingface.co/acme/Tiny-1B-Instruct/resolve/main/Tiny-1B-Instruct.litertlm?download=true");
  assert.equal(a.llm.status().phase, "ready");
  assert.equal(a.llm.status().tier, "hub:acme/Tiny-1B-Instruct");
  assert.equal(a.llm.isInstalled("hub:acme/Tiny-1B-Instruct"), true);
  assert.deepEqual(a.llm.installed(), { light: false, balanced: false, best: false }, "the built-in map keeps its shape");

  const b = make({ storage, ram: 4, fetchJson: async () => { throw new Error("must not resolve again"); } });
  assert.equal(b.llm.tier().id, "hub:acme/Tiny-1B-Instruct", "the choice survives a restart");
  await b.llm.load();
  assert.equal(b.plugin.calls.filter((c) => c[0] === "downloadModel").length, 0, "the saved file is reused");
});

test("removing the selected hub model falls back to the recommended built-in tier and forgets the file", async () => {
  const { llm, storage } = make({ ram: 8, fetchJson: tinyFiles });
  llm.addCustom(hubModel as any);
  llm.setTier("hub:acme/Tiny-1B-Instruct");
  await llm.load();
  llm.removeCustom("hub:acme/Tiny-1B-Instruct");
  assert.equal(llm.customs().length, 0);
  assert.equal(llm.isInstalled("hub:acme/Tiny-1B-Instruct"), false);
  assert.equal(llm.tier().id, "best");
  assert.equal(llm.status().phase, "idle");
  assert.ok(!String(storage.m.get("sri_ai_models")).includes("Tiny-1B"));
});

test("a corrupted custom list in storage is ignored, never thrown", () => {
  const storage = store();
  storage.set("sri_ai_custom", "{not json");
  assert.deepEqual(make({ storage }).llm.customs(), []);
  storage.set("sri_ai_custom", JSON.stringify([{ repo: "x", fileHint: "y" }, hubModel]));
  assert.deepEqual(make({ storage }).llm.customs().map((t) => t.id), ["hub:acme/Tiny-1B-Instruct"]);
  storage.set("sri_ai_tier", "hub:gone/Model");
  assert.equal(make({ storage, ram: 4 }).llm.tier().id, "balanced", "an unknown saved id falls back instead of crashing");
});

test("selfTest: not ready => says so; ready => times a real answer and checks it", async () => {
  const { llm, plugin } = make({ ram: 4 });
  const early = await llm.selfTest();
  assert.equal(early.ok, false);
  assert.match(early.error!, /not ready/i);
  await llm.load();
  plugin.script = ["The answer ", "is 4."];
  const r = await llm.selfTest();
  assert.equal(r.ok, true);
  assert.equal(r.correct, true);
  assert.equal(r.text, "The answer is 4.");
  assert.ok(r.ms >= 0);
  assert.equal(llm.status().phase, "ready", "the engine is usable again straight after the test");
  plugin.script = ["I do not know."];
  const wrong = await llm.selfTest();
  assert.equal(wrong.ok, true);
  assert.equal(wrong.correct, false);
});

test("selfTest reports a generation error in plain words instead of throwing", async () => {
  const { llm, plugin } = make({ ram: 4 });
  await llm.load();
  plugin.script = [];
  plugin.errorAfter = "out of memory while decoding";
  const r = await llm.selfTest();
  assert.equal(r.ok, false);
  assert.match(r.error!, /out of memory|lighter/i);
});

// ───────────── "Failed to load model": a model that downloads fine but will not start on the phone ─────────────
const setModelCalls = (p: FakePlugin) => p.calls.filter((c) => c[0] === "setModel").map((c) => c[1]);
const downloads = (p: FakePlugin) => p.calls.filter((c) => c[0] === "downloadModel").length;

test("contextLadder: the model's own size first, then smaller windows that still hold the chart report", () => {
  assert.deepEqual(contextLadder(4096), [4096, 2048, 1536]);
  assert.deepEqual(contextLadder(2048), [2048, 1536]);
  assert.deepEqual(contextLadder(1536), [1536]);
  assert.deepEqual(contextLadder(4096, 2048), [2048, 1536], "a size that worked on this phone is tried first");
  assert.deepEqual(contextLadder(4096, 99999), [4096, 2048, 1536], "a remembered size above the model's own is ignored");
  assert.deepEqual(contextLadder(1000), [1000], "a model smaller than every step is left alone");
});

test("a phone that cannot start the model at full size: it starts again with less memory, remembers that, keeps the file", async () => {
  const { llm, plugin, storage } = make({ ram: 4 });
  plugin.setModel = async (o: any) => { plugin.calls.push(["setModel", o]); if (o.maxTokens > 2048) throw new Error("Failed to load model"); return {}; };
  await llm.load();
  assert.equal(llm.status().phase, "ready");
  assert.deepEqual(setModelCalls(plugin).map((o) => o.maxTokens), [4096, 2048]);
  assert.equal(downloads(plugin), 1, "one download only");
  assert.match(llm.status().detail ?? "", /2048/);
  const again = make({ storage, ram: 4 });
  again.plugin.setModel = async (o: any) => { again.plugin.calls.push(["setModel", o]); return {}; };
  await again.llm.load();
  assert.deepEqual(setModelCalls(again.plugin).map((o) => o.maxTokens), [2048], "the next session starts straight at the size that worked");
  assert.equal(downloads(again.plugin), 0);
});

test("the first try is exactly the old call, sampling options included; the later tries keep only what is needed", async () => {
  const { llm, plugin } = make({ ram: 4 });
  plugin.failSetModel = new Error("Failed to load model");
  await assert.rejects(llm.load());
  const calls = setModelCalls(plugin);
  assert.deepEqual(calls[0], { path: "/data/user/0/app/files/Qwen3-0.6B.litertlm", modelType: "litertlm", maxTokens: 4096, temperature: 0.3, topk: 40 });
  assert.deepEqual(calls[1], { path: "/data/user/0/app/files/Qwen3-0.6B.litertlm", modelType: "litertlm", maxTokens: 2048 });
  assert.deepEqual(calls.map((o) => o.maxTokens), [4096, 2048, 1536]);
});

test("when every attempt fails the downloaded file is KEPT, the message is plain and the detail says what was tried", async () => {
  const { llm, plugin, storage } = make({ ram: 4 });
  plugin.failSetModel = new Error("Failed to load model");
  (plugin as any).getPluginVersion = async () => ({ version: "8.2.4" });
  await assert.rejects(llm.load());
  const st = llm.status();
  assert.equal(st.phase, "error");
  assert.match(st.error!, /short of free memory/);
  assert.match(st.error!, /Light model/);
  assert.match(st.detail!, /8\.2\.4/);
  assert.match(st.detail!, /4096\/2048\/1536/);
  assert.match(st.detail!, /kept/);
  assert.ok(storage.m.get("sri_ai_models")!.includes("Qwen3-0.6B.litertlm"), "the saved path is still there");
  plugin.failSetModel = null;
  await llm.load();
  assert.equal(downloads(plugin), 1, "Retry does not download hundreds of megabytes again");
  assert.equal(llm.status().phase, "ready");
  assert.equal(llm.status().detail ?? null, null, "the old error detail is gone once it works");
});

test("a file that is really gone is still forgotten (downloaded again) and a smaller window is not tried", async () => {
  const first = make({ ram: 4 });
  await first.llm.load();
  const again = make({ storage: first.storage, ram: 4 });
  again.plugin.failSetModel = new Error("java.io.FileNotFoundException: /data/user/0/app/files/Qwen3-0.6B.litertlm: open failed: ENOENT (No such file or directory)");
  await assert.rejects(again.llm.load());
  assert.equal(setModelCalls(again.plugin).length, 1);
  assert.equal(first.storage.m.get("sri_ai_models"), "{}");
  assert.match(again.llm.status().detail!, /missing/);
  assert.ok(fileIsGone(new Error("No such file or directory")) && !fileIsGone(new Error("Failed to load model")));
});

test("'not ready' is not a memory problem: no smaller window is tried", async () => {
  const { llm, plugin } = make();
  plugin.readiness = "unavailable";
  await assert.rejects(llm.load());
  assert.equal(setModelCalls(plugin).length, 1);
  assert.match(llm.status().error!, /not ready/);
});

test("a download that ended early (fewer bytes than announced) is an error and is not saved as a model", async () => {
  const { llm, plugin, storage } = make({ ram: 4 });
  (plugin as any).progress = [{ progress: 40, downloadedBytes: 234e6, totalBytes: 586e6 }];
  await assert.rejects(llm.load());
  assert.match(llm.status().error!, /interrupted/);
  assert.equal(storage.m.get("sri_ai_models") ?? "{}", "{}");
  assert.equal(setModelCalls(plugin).length, 0);
});

test("redownload(): forgets the saved file and the remembered size, downloads again and starts", async () => {
  const { llm, plugin } = make({ ram: 4 });
  await llm.load();
  assert.equal(llm.isInstalled("balanced"), true);
  await llm.redownload();
  assert.equal(downloads(plugin), 2);
  assert.equal(llm.status().phase, "ready");
});

test("friendlyError: the engine's bare failure gets a plain explanation, other messages stay as they were", () => {
  assert.match(friendlyError(new Error("Failed to load model")), /short of free memory/);
  assert.match(friendlyError("com.google.ai.edge.litertlm.LiteRtLmJniException: nativeCreateEngine"), /short of free memory/);
  assert.equal(friendlyError(new Error("No downloadable .litertlm file found for X")), "No downloadable .litertlm file found for X");
  assert.match(friendlyError(new Error("This build has no on-device AI engine. Install the Android app")), /Android app/);
});
