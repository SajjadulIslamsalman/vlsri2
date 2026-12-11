/**
 * SRI AI, running on the phone itself through Google's LiteRT-LM (via the @capgo/capacitor-llm plugin).
 *
 * The earlier version ran a model inside the web view (transformers.js), which is exactly what low-memory phones and
 * the Android web view are bad at. This one hands the model to the native runtime: native download (with progress),
 * native memory, GPU or CPU, no web-view memory limit. The screens keep the same small API they always had
 * (status / subscribe / load / ask / interrupt), so nothing else in the app changed.
 *
 * Everything outside the phone is injected (plugin, storage, HTTP, clock) so the whole thing is tested in Node with fakes.
 */
import type { ChatMsg } from "./protocol.ts";
import { fmtMB, recommendTier, tierById, TIERS, type Tier, type TierId } from "./tiers.ts";

export type Phase = "idle" | "checking" | "loading" | "ready" | "generating" | "error";
export interface LlmStatus {
  phase: Phase;
  message: string;
  /** 0..1 while downloading, null otherwise */
  progress: number | null;
  /** rough generation speed, tokens per second */
  tps: number | null;
  error: string | null;
  /** id of the selected model: a built-in tier id or "hub:<repo>" */
  tier: string;
  /** a second, technical line for an error (plugin version, memory, what was tried): what to show when asking for help */
  detail?: string | null;
}

/** The slice of @capgo/capacitor-llm that is used. */
export interface LlmPlugin {
  createChat(): Promise<{ id: string }>;
  sendMessage(o: { chatId: string; message: string }): Promise<unknown>;
  setModel(o: { path: string; modelType?: string; maxTokens?: number; topk?: number; temperature?: number }): Promise<unknown>;
  getReadiness(): Promise<{ readiness: string }>;
  getPluginVersion?(): Promise<{ version: string }>;
  downloadModel(o: { url: string; filename?: string }): Promise<{ path: string }>;
  addListener(ev: string, fn: (e: any) => void): Promise<{ remove(): unknown }> | { remove(): unknown };
}

/** Result of the one-tap "does the AI actually work on this phone?" check. */
export interface SelfTest {
  /** the model produced an answer at all */
  ok: boolean;
  /** the answer contained the right result (2 + 2) */
  correct: boolean;
  ms: number;
  /** rough generation speed, tokens per second (null when the answer was too short to time) */
  tps: number | null;
  text: string;
  error?: string;
}

export interface NativeLlmDeps {
  plugin: () => LlmPlugin | null;
  storage: { get(k: string): string | null; set(k: string, v: string): void };
  fetchJson: (url: string, opts?: { timeoutMs?: number }) => Promise<any>;
  ramGb: () => number | null;
  /** longest wait for one answer */
  askTimeoutMs?: number;
}

export interface NativeLlm {
  status(): LlmStatus;
  subscribe(fn: (s: LlmStatus) => void): () => void;
  tiers(): Tier[];
  tier(): Tier;
  /** pick a tier (built-in or Model Hub); nothing is downloaded until load() */
  setTier(id: string): void;
  installed(): Record<TierId, boolean>;
  /** models the user added from the Model Hub (persisted) */
  customs(): Tier[];
  /** remember a Model Hub model so it can be selected like a built-in tier; false when it is not a usable .litertlm entry */
  addCustom(t: Tier): boolean;
  removeCustom(id: string): void;
  /** is the file of ANY model (built-in or hub) already on the phone? */
  isInstalled(id: string): boolean;
  /** forget the saved file of the current model and download it again (a damaged or unusable download) */
  redownload(): Promise<void>;
  /** ask the loaded model a trivial question and time it, so "does the AI work here?" has a real answer */
  selfTest(): Promise<SelfTest>;
  recommended(): TierId;
  /** this phone's RAM in GB as the web view reports it (rounded down to a power of two, capped at 8), null when unknown */
  ramGb(): number | null;
  supported(): boolean;
  load(): Promise<void>;
  ask(messages: ChatMsg[], onText?: (t: string) => void, maxNewTokens?: number): Promise<{ text: string; interrupted: boolean }>;
  interrupt(): void;
  dispose(): void;
}

const TIER_KEY = "sri_ai_tier";
const MODELS_KEY = "sri_ai_models";
const CUSTOM_KEY = "sri_ai_custom";
/** the context size a model last started with on THIS phone (smaller than its own when the phone is short of memory) */
const CTX_KEY = "sri_ai_ctx";
const MAX_CUSTOM = 30;

/**
 * Context sizes to try, biggest first. The context window sets the size of the model's working memory (KV cache). At the
 * model's full size that can be close to a gigabyte, and on a phone with little free memory the engine then refuses to
 * start with a bare "Failed to load model". A smaller window starts, and 1536 tokens still holds the app's chart report.
 */
export function contextLadder(ctx: number, remembered?: number | null): number[] {
  const first = remembered != null && remembered >= 1536 && remembered <= ctx ? remembered : ctx;
  const steps = [first, 2048, 1536].filter((n) => n <= first && n >= 1536);
  return [...new Set(steps.length ? steps : [first])];
}

/** The saved model file is gone or unreadable: only then is it forgotten and downloaded again. */
export function fileIsGone(e: unknown): boolean {
  return /no such file|not found|ENOENT|does not exist|cannot open|can't open|not a (regular )?file|permission denied|EACCES/i.test(String((e as any)?.message ?? e ?? ""));
}

/** a Model Hub entry is only usable when it names a Hugging Face repo and a .litertlm file; everything else is dropped */
export function sanitizeCustom(t: any): Tier | null {
  if (!t || typeof t !== "object") return null;
  const repo = String(t.repo ?? "");
  const fileHint = String(t.fileHint ?? "");
  if (!/^[\w.-]{1,96}\/[\w.-]{1,128}$/.test(repo) || !/^[\w.\-+]{1,160}\.litertlm$/i.test(fileHint)) return null;
  const mb = Number(t.approxMB);
  const ram = Number(t.minRamGb);
  const ctx = Number(t.ctx);
  return {
    id: `hub:${repo}`,
    label: "Hub",
    model: String(t.model ?? repo.split("/")[1]).slice(0, 60),
    repo,
    fileHint,
    approxMB: Number.isFinite(mb) && mb > 0 ? Math.round(mb) : 0,
    minRamGb: Number.isFinite(ram) && ram > 0 ? ram : 3,
    ctx: Number.isFinite(ctx) && ctx >= 512 ? Math.min(32768, Math.round(ctx)) : 4096,
    multilingual: t.multilingual === true,
    noThink: t.noThink === true,
    note: String(t.note ?? "From the Model Hub.").slice(0, 160),
    author: t.author ? String(t.author).slice(0, 60) : repo.split("/")[0],
  };
}

/** Android sends increments; Apple's engine sends the whole text so far. This handles both. */
export function mergeChunk(current: string, chunk: string): string {
  return current && chunk.startsWith(current) ? chunk : current + chunk;
}

/** Everything the model needs in ONE message (the runtime keeps no system prompt of its own). */
export function flattenMessages(messages: ChatMsg[], tier: Pick<Tier, "noThink">): string {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content.trim()).filter(Boolean).join("\n\n");
  const turns = messages.filter((m) => m.role !== "system");
  const last = turns.length ? turns[turns.length - 1] : { role: "user" as const, content: "" };
  const history = turns.slice(0, -1);
  const parts: string[] = [];
  if (system) parts.push(system);
  if (history.length) {
    parts.push("Earlier in this conversation:\n" + history.map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content.trim()}`).join("\n"));
  }
  parts.push(`${history.length || system ? "Now answer this.\n" : ""}${last.content.trim()}`);
  return parts.join("\n\n") + (tier.noThink ? "\n\n/no_think" : "");
}

/** A short, human reason for a failure; never a stack trace. */
export function friendlyError(e: unknown): string {
  const raw = String((e as any)?.message ?? e ?? "").trim();
  if (/401|403|unauthori[sz]ed|forbidden|gated/i.test(raw)) return "This model needs a Hugging Face login, so it cannot be downloaded automatically. Choose another tier.";
  if (/ENOSPC|no space|not enough (free )?(space|storage)|storage/i.test(raw)) return "Not enough free storage on the phone for this model. Free some space or choose a lighter tier.";
  if (/out of memory|OOM|memory|alloc/i.test(raw)) return "The phone ran out of memory loading this model. Choose a lighter tier.";
  if (/timeout|timed out|network|unable to resolve|UnknownHost|connect|offline|interrupted|abort/i.test(raw)) return "No internet, or the download was interrupted. Try again on Wi-Fi.";
  if (/failed to (load|start|initiali[sz]e)( the)? model|could not (load|start)( the)? model|model failed to (load|start)|LiteRtLm\w*Exception/i.test(raw)) return "The AI engine could not start this model on this phone, usually because the phone is short of free memory. Close other apps, or choose the Light model.";
  return raw.slice(0, 160) || "Unknown error";
}

export function createNativeLlm(deps: NativeLlmDeps): NativeLlm {
  const askTimeoutMs = deps.askTimeoutMs ?? 120_000;
  const subs = new Set<(s: LlmStatus) => void>();

  const readModels = (): Record<string, string> => {
    try { const v = JSON.parse(deps.storage.get(MODELS_KEY) || "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; }
  };
  const writeModels = (m: Record<string, string>) => { try { deps.storage.set(MODELS_KEY, JSON.stringify(m)); } catch { /* private mode */ } };
  const readCtx = (): Record<string, number> => {
    try { const v = JSON.parse(deps.storage.get(CTX_KEY) || "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; }
  };
  const writeCtx = (m: Record<string, number>) => { try { deps.storage.set(CTX_KEY, JSON.stringify(m)); } catch { /* private mode */ } };
  const readCustoms = (): Tier[] => {
    try {
      const v = JSON.parse(deps.storage.get(CUSTOM_KEY) || "[]");
      return Array.isArray(v) ? v.map(sanitizeCustom).filter((t): t is Tier => t !== null).slice(0, MAX_CUSTOM) : [];
    } catch { return []; }
  };
  const writeCustoms = (t: Tier[]) => { try { deps.storage.set(CUSTOM_KEY, JSON.stringify(t)); } catch { /* private mode */ } };
  /** built-in tier or saved hub model; anything unknown falls back like tierById always did */
  const findTier = (id: string | null | undefined): Tier => TIERS.find((t) => t.id === id) ?? readCustoms().find((t) => t.id === id) ?? tierById(id);

  let current: Tier = findTier(deps.storage.get(TIER_KEY) ?? recommendTier(deps.ramGb()));
  let loadedTier: string | null = null;
  let st: LlmStatus = { phase: "idle", message: "SRI AI is not set up yet", progress: null, tps: null, error: null, tier: current.id };
  const set = (p: Partial<LlmStatus>) => { st = { ...st, ...p }; subs.forEach((f) => f(st)); };

  const currentPhase = (): Phase => st.phase; // re-read after awaits (the phase may have changed meanwhile)
  let loading: Promise<void> | null = null;
  let busy: Promise<void> | null = null; // a generation the runtime is still finishing (it cannot be cancelled)
  let stop: (() => void) | null = null;
  let failDetail: string | null = null;

  const supported = () => deps.plugin() != null;

  async function resolveFile(tier: Tier): Promise<{ url: string; filename: string }> {
    const direct = { url: `https://huggingface.co/${tier.repo}/resolve/main/${tier.fileHint}?download=true`, filename: tier.fileHint };
    let info: any;
    try {
      info = await deps.fetchJson(`https://huggingface.co/api/models/${tier.repo}`, { timeoutMs: 15_000 });
    } catch {
      // The file LIST could not be fetched (a rate limit, a network hiccup, a blocked API host). The published file name is
      // known, so try the download directly instead of failing before it starts. A wrong name fails honestly in the download.
      return direct;
    }
    if (!Array.isArray(info?.siblings)) return direct;
    const files: string[] = info.siblings.map((s: any) => String(s?.rfilename ?? ""));
    const litert = files.filter((f) => f.toLowerCase().endsWith(".litertlm"));
    const filename = litert.find((f) => f === tier.fileHint) ?? litert[0];
    if (!filename) throw new Error(`No downloadable .litertlm file found for ${tier.model}`);
    return { url: `https://huggingface.co/${tier.repo}/resolve/main/${filename}?download=true`, filename };
  }

  async function doLoad(): Promise<void> {
    const plugin = deps.plugin();
    if (!plugin) throw new Error("This build has no on-device AI engine. Install the Android app; the website cannot run it.");
    const tier = current;
    set({ phase: "checking", message: "Checking your phone…", progress: null, error: null, detail: null, tier: tier.id });

    const models = readModels();
    let path = models[tier.id];
    if (!path) {
      set({ phase: "loading", message: `Preparing ${tier.model}…`, progress: null });
      const file = await resolveFile(tier);
      let best = 0;
      let lastDone = 0, lastTotal = 0;
      const handle = await plugin.addListener("downloadProgress", (e: any) => {
        const p = Number(e?.progress);
        if (!Number.isFinite(p)) return;
        best = Math.max(best, Math.min(1, p / 100)); // never moves backwards
        const done = Number(e?.downloadedBytes), total = Number(e?.totalBytes);
        if (Number.isFinite(done) && Number.isFinite(total) && total > 0) { lastDone = done; lastTotal = total; }
        const sizes = Number.isFinite(done) && Number.isFinite(total) && total > 0 ? ` · ${fmtMB(done / 1e6)} / ${fmtMB(total / 1e6)}` : "";
        set({ phase: "loading", message: `Downloading ${tier.label} model${sizes}`, progress: best });
      });
      try {
        const r = await plugin.downloadModel({ url: file.url, filename: file.filename });
        path = String(r?.path ?? "");
        if (!path) throw new Error("The download finished but no file path came back");
        // a download that ended early would be saved as if it were whole, and then fail to start every time
        if (lastTotal > 0 && lastDone < lastTotal * 0.98) throw new Error(`The download was interrupted (${fmtMB(lastDone / 1e6)} of ${fmtMB(lastTotal / 1e6)})`);
      } finally {
        try { await handle.remove(); } catch { /* listener already gone */ }
      }
      writeModels({ ...readModels(), [tier.id]: path });
    }

    set({ phase: "loading", message: `Starting ${tier.model}…`, progress: 1 });
    const ladder = contextLadder(tier.ctx, readCtx()[tier.id]);
    const tried: number[] = [];
    let ctxUsed = 0;
    let lastErr: unknown = null;
    for (let i = 0; i < ladder.length && !ctxUsed; i++) {
      const ctx = ladder[i];
      tried.push(ctx);
      if (i > 0) set({ phase: "loading", message: `Starting ${tier.model} with less memory…`, progress: 1 });
      try {
        // the first try is exactly what always worked where memory is plentiful; later tries keep only what is needed
        await plugin.setModel(i === 0 ? { path, modelType: "litertlm", maxTokens: ctx, temperature: 0.3, topk: 40 } : { path, modelType: "litertlm", maxTokens: ctx });
        const r = await plugin.getReadiness();
        if (r?.readiness !== "ready") throw Object.assign(new Error(`The model is not ready (${r?.readiness ?? "unknown"})`), { final: true });
        ctxUsed = ctx;
      } catch (e) {
        lastErr = e;
        if ((e as any)?.final || fileIsGone(e)) break; // a smaller window cannot help
      }
    }
    if (!ctxUsed) {
      // Only a file that is really gone is forgotten. Before, ANY failure threw the file away, so a phone that could not start
      // the model re-downloaded hundreds of megabytes on every try and failed the same way.
      const gone = fileIsGone(lastErr);
      if (gone) { const m = readModels(); delete m[tier.id]; writeModels(m); }
      let version: string | null = null;
      try { version = (await Promise.race([plugin.getPluginVersion?.() ?? Promise.resolve(null), new Promise<null>((r) => setTimeout(() => r(null), 1500))]))?.version ?? null; } catch { /* older plugin */ }
      const ram = deps.ramGb();
      failDetail = [`engine plugin ${version ?? "unknown"}`, `phone memory ${ram ? `~${ram} GB` : "unknown"}`, `memory settings tried ${tried.join("/")}`, gone ? "the saved file was missing" : "the downloaded file was kept"].join(" · ");
      throw lastErr;
    }
    if (ctxUsed !== tier.ctx) { const m = readCtx(); m[tier.id] = ctxUsed; writeCtx(m); } else if (readCtx()[tier.id] != null) { const m = readCtx(); delete m[tier.id]; writeCtx(m); }
    failDetail = null;
    loadedTier = tier.id;
    set({ phase: "ready", message: `${tier.label} · ${tier.model}`, progress: null, error: null, detail: ctxUsed !== tier.ctx ? `Started with a smaller working memory (${ctxUsed} tokens) because this phone is short of free memory.` : null });
  }

  function load(): Promise<void> {
    if (st.phase === "ready" && loadedTier === current.id) return Promise.resolve();
    if (loading) return loading;
    loading = doLoad()
      .catch((e) => {
        set({ phase: "error", message: "SRI AI could not start", error: friendlyError(e), progress: null, detail: failDetail });
        throw e;
      })
      .finally(() => { loading = null; });
    return loading;
  }

  async function ask(messages: ChatMsg[], onText?: (t: string) => void): Promise<{ text: string; interrupted: boolean }> {
    const plugin = deps.plugin();
    if (!plugin || st.phase !== "ready") throw new Error("SRI AI is not ready");
    if (busy) {
      // the previous answer is still finishing natively (it cannot be cancelled): wait for it, but not forever
      let t: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([busy, new Promise((r) => { t = setTimeout(r, 30_000); })]);
      clearTimeout(t);
    }
    set({ phase: "generating", tps: null });

    const prompt = flattenMessages(messages, current);
    const started = Date.now();
    let text = "";
    let interrupted = false;
    let settle!: (v: { text: string; interrupted: boolean }) => void;
    let fail!: (e: Error) => void;
    const result = new Promise<{ text: string; interrupted: boolean }>((res, rej) => { settle = res; fail = rej; });
    let isDone = false;
    let nativeDone!: () => void;
    const nativeFinished = new Promise<void>((r) => { nativeDone = r; });
    const markDone = () => { if (!isDone) { isDone = true; nativeDone(); } };
    busy = nativeFinished;

    let chatId = "";
    let hText: { remove(): unknown } | null = null;
    let hFinished: { remove(): unknown } | null = null;
    let hError: { remove(): unknown } | null = null;
    const drop = async (h: { remove(): unknown } | null) => { try { await h?.remove(); } catch { /* listener already gone */ } };
    const timer = setTimeout(() => { fail(new Error("timeout: the model took too long to answer")); markDone(); }, askTimeoutMs);

    try {
      // listeners first: tokens can arrive before sendMessage() returns
      hText = await plugin.addListener("textFromAi", (e: any) => {
        if (e?.chatId !== chatId || interrupted) return;
        text = mergeChunk(text, String(e?.text ?? ""));
        onText?.(text);
        const secs = (Date.now() - started) / 1000;
        if (secs > 0.5) st = { ...st, tps: Math.round((text.length / 4 / secs) * 10) / 10 };
      });
      hFinished = await plugin.addListener("aiFinished", (e: any) => {
        if (e?.chatId !== chatId) return;
        markDone();
        settle({ text, interrupted });
      });
      hError = await plugin.addListener("generationError", (e: any) => {
        if (e?.chatId && e.chatId !== chatId) return;
        markDone();
        fail(new Error(String(e?.error ?? "generation failed")));
      });
      stop = () => { interrupted = true; settle({ text, interrupted: true }); };

      try {
        chatId = (await plugin.createChat()).id;
        await plugin.sendMessage({ chatId, message: prompt });
      } catch (e) {
        markDone(); // nothing is running natively, so the next question must not wait for it
        throw e;
      }
      return await result;
    } finally {
      clearTimeout(timer);
      stop = null;
      await drop(hText);
      // after an interrupt the runtime is still finishing: keep listening for its end so the next question can start the moment it is free
      if (isDone) { await drop(hFinished); await drop(hError); }
      else void nativeFinished.then(async () => { await drop(hFinished); await drop(hError); });
      if (currentPhase() === "generating") set({ phase: "ready" });
    }
  }

  return {
    status: () => st,
    subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
    tiers: () => TIERS,
    tier: () => current,
    setTier(id) {
      if (st.phase === "generating" || loading) return;
      const next = findTier(id);
      if (next.id === current.id) return;
      current = next;
      try { deps.storage.set(TIER_KEY, next.id); } catch { /* ignore */ }
      loadedTier = null;
      set({ phase: "idle", message: "SRI AI is not set up yet", progress: null, error: null, detail: null, tier: next.id });
    },
    installed() {
      const m = readModels();
      return { light: !!m.light, balanced: !!m.balanced, best: !!m.best };
    },
    recommended: () => recommendTier(deps.ramGb()),
    ramGb: () => { const r = deps.ramGb(); return typeof r === "number" && Number.isFinite(r) && r > 0 ? r : null; },
    customs: readCustoms,
    addCustom(t) {
      const clean = sanitizeCustom(t);
      if (!clean) return false;
      const rest = readCustoms().filter((x) => x.id !== clean.id);
      writeCustoms([clean, ...rest].slice(0, MAX_CUSTOM));
      return true;
    },
    removeCustom(id) {
      if (current.id === id && (st.phase === "generating" || loading)) return;
      writeCustoms(readCustoms().filter((x) => x.id !== id));
      const m = readModels(); delete m[id]; writeModels(m);
      if (current.id === id) {
        current = findTier(recommendTier(deps.ramGb()));
        try { deps.storage.set(TIER_KEY, current.id); } catch { /* ignore */ }
        loadedTier = null;
        set({ phase: "idle", message: "SRI AI is not set up yet", progress: null, error: null, tier: current.id });
      }
    },
    isInstalled: (id) => !!readModels()[id],
    async redownload() {
      if (st.phase === "generating" || loading) return;
      const m = readModels(); delete m[current.id]; writeModels(m);
      const c = readCtx(); delete c[current.id]; writeCtx(c);
      loadedTier = null;
      set({ phase: "idle", message: "SRI AI is not set up yet", progress: null, error: null, detail: null });
      return load();
    },
    async selfTest(): Promise<SelfTest> {
      if (st.phase !== "ready") return { ok: false, correct: false, ms: 0, tps: null, text: "", error: "SRI AI is not ready yet. Start it first." };
      const t0 = Date.now();
      try {
        const r = await ask([
          { role: "system", content: "Answer in one short sentence." },
          { role: "user", content: "What is 2 + 2? Reply with just the number." },
        ]);
        const text = r.text.trim();
        return { ok: text.length > 0, correct: /\b4\b|\bfour\b/i.test(text), ms: Date.now() - t0, tps: st.tps, text: text.slice(0, 140) };
      } catch (e) {
        return { ok: false, correct: false, ms: Date.now() - t0, tps: null, text: "", error: friendlyError(e) };
      }
    },
    supported,
    load,
    ask,
    interrupt() { stop?.(); },
    dispose() { subs.clear(); },
  };
}
