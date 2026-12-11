import { test } from "node:test";
import assert from "node:assert/strict";
import { createSentimentClient, type SToWorker, type SWorkerLike } from "../../src/ai/local/sentimentClient.ts";

class W implements SWorkerLike {
  onmessage: SWorkerLike["onmessage"] = null; onerror: SWorkerLike["onerror"] = null;
  sent: SToWorker[] = []; classified: string[][] = []; failLoad = false; badLength = false;
  postMessage(m: SToWorker) {
    this.sent.push(m);
    queueMicrotask(() => {
      const e = (d: any) => this.onmessage?.({ data: d });
      if (m.type === "load") {
        if (this.failLoad) return e({ type: "error", message: "offline" });
        e({ type: "progress", file: "a", loaded: 30, total: 60 }); e({ type: "ready" });
      } else {
        this.classified.push(m.texts);
        const raw = m.texts.map((t) => [{ label: t.includes("up") ? "positive" : "negative", score: 0.9 }, { label: "neutral", score: 0.1 }]);
        e({ type: "result", id: m.id, raw: this.badLength ? raw.slice(1) : raw });
      }
    });
  }
  terminate() {}
}
const make = () => { const w = new W(); return { w, c: createSentimentClient(() => w) }; };

test("load reports progress then ready; repeated load is a no-op", async () => {
  const { w, c } = make();
  const seen: (number | null)[] = [];
  c.subscribe((s) => seen.push(s.progress));
  await c.load(); await c.load();
  assert.equal(w.sent.filter((m) => m.type === "load").length, 1);
  assert.equal(c.status().phase, "ready");
  assert.ok(seen.includes(0.5));
});
test("a failed load ends in error and rejects", async () => {
  const { w, c } = make(); w.failLoad = true;
  await assert.rejects(c.load(), /offline/);
  assert.equal(c.status().phase, "error");
});
test("classify returns probabilities in input order and caches by text", async () => {
  const { w, c } = make(); await c.load();
  const r1 = await c.classify(["stocks up", "stocks down"]);
  assert.ok(r1[0]!.positive > 0.8 && r1[1]!.negative > 0.8);
  const r2 = await c.classify(["stocks down", "stocks up", "new one down"]);
  assert.deepEqual(w.classified, [["stocks up", "stocks down"], ["new one down"]]);
  assert.equal(r2[0]!.negative, r1[1]!.negative);
  await c.classify(["stocks up"]);
  assert.equal(w.classified.length, 2, "fully cached call does not touch the worker");
});
test("duplicate texts in one call are sent once", async () => {
  const { w, c } = make(); await c.load();
  const r = await c.classify(["x up", "x up"]);
  assert.deepEqual(w.classified[0], ["x up"]);
  assert.equal(r.length, 2);
});
test("classify before load fails; a wrong result length is rejected and not cached", async () => {
  const { w, c } = make();
  await assert.rejects(c.classify(["a"]), /not loaded/);
  await c.load();
  w.badLength = true;
  await assert.rejects(c.classify(["a up", "b up"]), /different number/);
  w.badLength = false;
  const r = await c.classify(["a up", "b up"]);
  assert.equal(r.length, 2);
  assert.equal(w.classified.length, 2);
});
test("dispose clears cache and resets", async () => {
  const { c } = make(); await c.load(); await c.classify(["a up"]);
  c.dispose();
  assert.equal(c.status().phase, "idle");
});
