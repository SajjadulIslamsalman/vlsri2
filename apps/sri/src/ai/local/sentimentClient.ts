/**
 * Page-side controller for the headline-tone worker. Worker injected for testing. Results are cached by headline
 * text, so re-opening the panel or refreshing the news never re-runs the model for headlines it has already seen.
 */
import { SENTIMENT_MODEL_ID, toProbs, type Probs } from "./sentiment.ts";

export const SENTIMENT_APPROX_MB = 85;

export type SToWorker =
  | { type: "load"; modelId: string }
  | { type: "classify"; id: number; texts: string[] };
export type SFromWorker =
  | { type: "progress"; file: string; loaded: number; total: number }
  | { type: "ready" }
  | { type: "result"; id: number; raw: unknown[] }
  | { type: "error"; id?: number; message: string };

export interface SWorkerLike {
  postMessage(m: SToWorker): void;
  terminate(): void;
  onmessage: ((e: { data: SFromWorker }) => void) | null;
  onerror: ((e: { message?: string }) => void) | null;
}

export interface SStatus { phase: "idle" | "loading" | "ready" | "error"; progress: number | null; error: string | null }

export interface SentimentClient {
  status(): SStatus;
  subscribe(fn: (s: SStatus) => void): () => void;
  load(): Promise<void>;
  /** one entry per input text, null when the model output was unusable */
  classify(texts: string[]): Promise<(Probs | null)[]>;
  dispose(): void;
}

export function createSentimentClient(createWorker: () => SWorkerLike): SentimentClient {
  let worker: SWorkerLike | null = null;
  let st: SStatus = { phase: "idle", progress: null, error: null };
  const subs = new Set<(s: SStatus) => void>();
  const cache = new Map<string, Probs | null>();
  const files = new Map<string, { loaded: number; total: number }>();
  let loadP: Promise<void> | null = null;
  let loadRes: { ok: () => void; fail: (e: Error) => void } | null = null;
  const pending = new Map<number, { ok: (raw: unknown[]) => void; fail: (e: Error) => void }>();
  let nextId = 1;

  const set = (p: Partial<SStatus>) => { st = { ...st, ...p }; subs.forEach((f) => f(st)); };
  const failAll = (msg: string) => {
    set({ phase: "error", error: msg });
    loadRes?.fail(new Error(msg)); loadRes = null; loadP = null;
    pending.forEach((p) => p.fail(new Error(msg))); pending.clear();
  };

  function handle(m: SFromWorker) {
    if (m.type === "progress") {
      files.set(m.file, { loaded: m.loaded, total: m.total });
      let l = 0, t = 0; files.forEach((v) => { l += v.loaded; t += v.total; });
      set({ progress: t > 0 ? Math.min(1, l / t) : null });
    } else if (m.type === "ready") {
      set({ phase: "ready", progress: 1, error: null }); loadRes?.ok(); loadRes = null;
    } else if (m.type === "result") {
      const p = pending.get(m.id); pending.delete(m.id); p?.ok(m.raw);
    } else if (m.type === "error") {
      if (m.id != null && pending.has(m.id)) { const p = pending.get(m.id)!; pending.delete(m.id); p.fail(new Error(m.message)); }
      else failAll(m.message);
    }
  }

  return {
    status: () => st,
    subscribe(fn) { subs.add(fn); fn(st); return () => subs.delete(fn); },
    load() {
      if (st.phase === "ready") return Promise.resolve();
      if (!loadP) {
        set({ phase: "loading", progress: null, error: null });
        worker ??= createWorker();
        worker.onmessage = (e) => handle(e.data);
        worker.onerror = (e) => failAll(e?.message || "Worker crashed");
        loadP = new Promise<void>((ok, fail) => { loadRes = { ok, fail }; worker!.postMessage({ type: "load", modelId: SENTIMENT_MODEL_ID }); });
        loadP.catch(() => {});
      }
      return loadP;
    },
    async classify(texts) {
      const todo = [...new Set(texts.filter((t) => !cache.has(t)))];
      if (todo.length) {
        if (st.phase !== "ready") throw new Error("Sentiment model is not loaded");
        const id = nextId++;
        const raw = await new Promise<unknown[]>((ok, fail) => { pending.set(id, { ok, fail }); worker!.postMessage({ type: "classify", id, texts: todo }); });
        if (raw.length !== todo.length) throw new Error("Sentiment model returned a different number of results");
        todo.forEach((t, i) => cache.set(t, toProbs(raw[i])));
      }
      return texts.map((t) => cache.get(t) ?? null);
    },
    dispose() { worker?.terminate(); worker = null; subs.clear(); pending.clear(); loadP = null; loadRes = null; cache.clear(); set({ phase: "idle", progress: null, error: null }); },
  };
}
