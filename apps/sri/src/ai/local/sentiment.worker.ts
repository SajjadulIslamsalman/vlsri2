/// <reference lib="webworker" />
/** DistilRoBERTa financial-news sentiment, quantised (q8), on WASM: small enough to run on any phone/laptop. */
import { pipeline } from "@huggingface/transformers";
import type { SFromWorker, SToWorker } from "./sentimentClient";

const post = (m: SFromWorker) => (self as unknown as Worker).postMessage(m);
let clf: any = null;

async function load(modelId: string) {
  try {
    clf = await pipeline("text-classification", modelId, {
      dtype: "q8",
      device: "wasm",
      progress_callback: (x: any) => {
        if (x?.status === "progress" && typeof x.loaded === "number" && typeof x.total === "number") post({ type: "progress", file: String(x.file ?? ""), loaded: x.loaded, total: x.total });
      },
    });
    post({ type: "ready" });
  } catch (e: any) {
    clf = null;
    post({ type: "error", message: String(e?.message ?? e) });
  }
}

async function classify(id: number, texts: string[]) {
  if (!clf) return post({ type: "error", id, message: "Model is not loaded." });
  try {
    const raw: unknown[] = [];
    for (const t of texts) raw.push(await clf(t, { top_k: null }));   // all three class scores per headline
    post({ type: "result", id, raw });
  } catch (e: any) {
    post({ type: "error", id, message: String(e?.message ?? e) });
  }
}

self.addEventListener("message", (e: MessageEvent<SToWorker>) => {
  const m = e.data;
  if (m.type === "load") void load(m.modelId);
  else if (m.type === "classify") void classify(m.id, m.texts);
});
