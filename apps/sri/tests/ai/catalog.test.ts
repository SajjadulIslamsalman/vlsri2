import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assessFit, builtinModels, estimateRamGb, filterModels, fmtCount, fmtDate, fmtRam, loadBookmarks, parseHubDetail, parseHubList,
  searchHub, sortModels, taskLabel, toTier, toggleBookmark,
} from "../../src/ai/local/catalog.ts";
import type { HubModel } from "../../src/ai/local/catalog.ts";
import { sanitizeCustom } from "../../src/ai/local/nativeLlm.ts";

const mk = (o: Partial<HubModel> = {}): HubModel => ({
  id: "hub:acme/Tiny", name: "Tiny", author: "acme", repo: "acme/Tiny", fileHint: "Tiny.litertlm", sizeMB: 500, ramGb: estimateRamGb(500), task: "TEXT GENERATION",
  downloads: 100, date: "2026-08-26T00:00:00.000Z", likes: 3, multilingual: false, noThink: false, ctx: 2048, note: "", builtin: false, ...o,
});

test("RAM estimate grows with the file and matches what users see in other hubs (362 MB ~ 1 GB)", () => {
  assert.equal(fmtRam(estimateRamGb(362)), "~1 GB");
  assert.ok(estimateRamGb(2583) > 3.5 && estimateRamGb(2583) < 4.5);
  assert.equal(estimateRamGb(0), 1);
  assert.equal(estimateRamGb(NaN), 1);
  assert.ok(estimateRamGb(100) >= 0.5);
});

test("device fit: the same model is great on a big phone and a warning on a small one, with the wording users expect", () => {
  const m = { ramGb: 1.3 };
  assert.equal(assessFit(m, 8).level, "great");
  assert.equal(assessFit(m, 4).level, "great");
  assert.equal(assessFit(m, 2).level, "slow");
  assert.equal(assessFit(m, 1).level, "toobig");
  assert.match(assessFit(m, 2).text, /^May run slowly — your device has 2 GB, model needs ~1\.5 GB$/);
  assert.match(assessFit({ ramGb: 3.9 }, 4).text, /^Too big for this phone/);
  assert.equal(assessFit({ ramGb: 3.9 }, 8).level, "ok");
  assert.equal(assessFit(m, null).level, "unknown");
  assert.equal(assessFit(m, 0).level, "unknown");
  assert.match(assessFit(m, 2, true).text, /ধীর চলতে পারে/);
});

test("built-in models mirror the three tiers and every one runs on its documented minimum RAM", () => {
  const b = builtinModels();
  assert.deepEqual(b.map((m) => m.id), ["light", "balanced", "best"]);
  assert.ok(b.every((m) => m.builtin && m.fileHint.endsWith(".litertlm")));
  // the tier notes say Light=2GB+, Balanced=3GB+: the fit check must not call them hopeless there
  assert.notEqual(assessFit(b[0], 2).level, "toobig");
  assert.notEqual(assessFit(b[1], 3).level, "toobig");
  assert.equal(assessFit(b[2], 4).level, "toobig", "Gemma 4 E2B does not belong on a 4 GB phone");
  assert.equal(assessFit(b[2], 8).level, "ok");
});

test("Recommended sorts by fit for THIS phone; Newest, Popular and Trending sort by their own key", () => {
  const small = mk({ id: "hub:a/small", repo: "a/small", name: "small", sizeMB: 300, ramGb: estimateRamGb(300), downloads: 10, date: "2026-01-01T00:00:00Z", likes: 0 });
  const mid = mk({ id: "hub:a/mid", repo: "a/mid", name: "mid", sizeMB: 900, ramGb: estimateRamGb(900), downloads: 500, date: "2026-06-01T00:00:00Z", likes: 40 });
  const huge = mk({ id: "hub:a/huge", repo: "a/huge", name: "huge", sizeMB: 4000, ramGb: estimateRamGb(4000), downloads: 90_000, date: "2026-10-01T00:00:00Z", likes: 900 });
  const all = [huge, small, mid];
  assert.deepEqual(sortModels(all, "recommended", 4).map((m) => m.name), ["mid", "small", "huge"], "big-but-fits first, the model that is too big last");
  assert.deepEqual(sortModels(all, "popular", 4).map((m) => m.name), ["huge", "mid", "small"]);
  assert.deepEqual(sortModels(all, "newest", 4).map((m) => m.name), ["huge", "mid", "small"]);
  assert.equal(sortModels(all, "trending", 4)[0].name, "huge");
  assert.deepEqual(all.map((m) => m.name), ["huge", "small", "mid"], "the input list is never mutated");
});

test("search filter matches every word in name, author, repo or task", () => {
  const a = mk({ name: "Qwen3 0.6B", repo: "litert-community/Qwen3-0.6B", author: "litert-community" });
  const b = mk({ name: "SmolLM2 360M", repo: "litert-community/SmolLM2", author: "litert-community", task: "IMAGE TEXT TO TEXT" });
  assert.deepEqual(filterModels([a, b], "qwen").map((m) => m.name), ["Qwen3 0.6B"]);
  assert.deepEqual(filterModels([a, b], "litert image").map((m) => m.name), ["SmolLM2 360M"]);
  assert.equal(filterModels([a, b], "  ").length, 2);
  assert.equal(filterModels([a, b], "zzz").length, 0);
});

test("formatting: task labels, dates and counts read like the store cards", () => {
  assert.equal(taskLabel("text-generation"), "TEXT GENERATION");
  assert.equal(taskLabel("image-text-to-text"), "IMAGE TEXT TO TEXT");
  assert.equal(taskLabel(undefined), "TEXT GENERATION");
  assert.equal(fmtDate("2026-08-26T10:00:00.000Z"), "26 Aug 2026");
  assert.equal(fmtDate("garbage"), "");
  assert.equal(fmtDate(null), "");
  assert.equal(fmtCount(19740), "19,740");
  assert.equal(fmtCount(null), "");
});

test("parseHubList: keeps valid public repos, skips private/malformed ones, survives junk", () => {
  const list = parseHubList([
    { id: "litert-community/Qwen3-0.6B", downloads: 19740, likes: 12, createdAt: "2026-08-26T00:00:00.000Z", pipeline_tag: "text-generation" },
    { id: "litert-community/Gated", gated: "manual" },
    { id: "bad id with spaces" },
    { id: "x/private", private: true },
    null,
    { modelId: "acme/Old-Shape", downloads: "many" },
  ]);
  assert.deepEqual(list.map((c) => c.id), ["litert-community/Qwen3-0.6B", "litert-community/Gated", "acme/Old-Shape"]);
  assert.equal(list[0].downloads, 19740);
  assert.equal(list[1].gated, true);
  assert.equal(list[2].downloads, null);
  assert.deepEqual(parseHubList({ error: "rate limited" }), []);
  assert.deepEqual(parseHubList(null), []);
});

test("parseHubDetail: finds the .litertlm file and its size, prefers the smaller real model, refuses repos without one", () => {
  const d = parseHubDetail({ lastModified: "2026-09-01T00:00:00Z", siblings: [{ rfilename: "README.md", size: 1000 }, { rfilename: "m-int8.litertlm", size: 900e6 }, { rfilename: "m-int4.litertlm", size: 586e6 }, { rfilename: "stub.litertlm", size: 100 }] });
  assert.deepEqual(d, { file: "m-int4.litertlm", sizeMB: 586, updated: "2026-09-01T00:00:00Z" });
  assert.equal(parseHubDetail({ siblings: [{ rfilename: "model.safetensors", size: 5e9 }] }), null);
  assert.equal(parseHubDetail({ siblings: [{ rfilename: "../evil.litertlm" }] }), null, "path separators are rejected");
  assert.equal(parseHubDetail({}), null);
  assert.equal(parseHubDetail(null), null);
  assert.equal(parseHubDetail({ siblings: [{ rfilename: "a.litertlm", lfs: { size: 300e6 } }] })!.sizeMB, 300, "lfs size is used when size is missing");
});

test("searchHub: builds the right URLs, verifies each repo, drops gated / non-litertlm / built-in repos, never throws", async () => {
  const urls: string[] = [];
  const fetchJson = async (url: string) => {
    urls.push(url);
    if (url.includes("/api/models?")) {
      return [
        { id: "litert-community/Tiny-1B", downloads: 5000, likes: 4, createdAt: "2026-10-01T00:00:00Z", pipeline_tag: "text-generation" },
        { id: "litert-community/Locked", gated: "auto", downloads: 9 },
        { id: "litert-community/NoLitert", downloads: 7 },
        { id: "litert-community/Qwen3-0.6B", downloads: 99999 }, // already a built-in tier
        { id: "litert-community/Broken", downloads: 1 },
      ];
    }
    if (url.includes("/Tiny-1B?blobs=true")) return { siblings: [{ rfilename: "Tiny-1B.litertlm", size: 700e6 }] };
    if (url.includes("/NoLitert?blobs=true")) return { siblings: [{ rfilename: "weights.task", size: 700e6 }] };
    if (url.includes("/Qwen3-0.6B?blobs=true")) return { siblings: [{ rfilename: "Qwen3-0.6B.litertlm", size: 586e6 }] };
    throw new Error("503");
  };
  const r = await searchHub(fetchJson, { query: "tiny model", sort: "newest" });
  assert.equal(r.error, undefined);
  assert.deepEqual(r.models.map((m) => m.repo), ["litert-community/Tiny-1B"]);
  const m = r.models[0];
  assert.equal(m.id, "hub:litert-community/Tiny-1B");
  assert.equal(m.sizeMB, 700);
  assert.equal(m.downloads, 5000);
  assert.equal(m.builtin, false);
  assert.ok(urls[0].startsWith("https://huggingface.co/api/models?author=litert-community&sort=createdAt&direction=-1&limit=24"));
  assert.ok(urls[0].includes("search=tiny%20model"));
  assert.ok(!urls.some((u) => u.includes("Locked")), "gated repos are never even opened");
  // the model can be handed to the engine as-is
  assert.ok(sanitizeCustom(toTier(m)), "a verified hub model is accepted by the engine");
});

test("searchHub: a dead network is an error message, not an exception", async () => {
  const r = await searchHub(async () => { throw new Error("Unable to resolve host"); });
  assert.deepEqual(r.models, []);
  assert.match(r.error!, /resolve host/);
  const r2 = await searchHub(async () => ({ error: "Too many requests" }));
  assert.deepEqual(r2.models, []);
});

test("searchHub: cancelling stops the repo checks", async () => {
  const signal = { cancelled: false };
  let detail = 0;
  const fetchJson = async (url: string) => {
    if (url.includes("/api/models?")) return Array.from({ length: 10 }, (_, i) => ({ id: `litert-community/M${i}` }));
    detail++;
    signal.cancelled = true;
    return { siblings: [{ rfilename: "m.litertlm", size: 300e6 }] };
  };
  await searchHub(fetchJson, { signal, concurrency: 1 });
  assert.equal(detail, 1);
});

test("toTier: built-ins keep their own id, hub models get hub:<repo> and survive the engine's validation", () => {
  const b = builtinModels()[1];
  assert.equal(toTier(b).id, "balanced");
  assert.equal(toTier(b).label, "Balanced");
  const t = toTier(mk());
  assert.equal(t.id, "hub:acme/Tiny");
  assert.ok(sanitizeCustom(t));
  assert.equal(sanitizeCustom({ ...t, fileHint: "x.bin" }), null);
});

test("bookmarks: toggle on/off, newest first, junk in storage is ignored", () => {
  const m = new Map<string, string>();
  const kv = { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => { m.set(k, v); } };
  assert.deepEqual(loadBookmarks(kv), []);
  assert.deepEqual(toggleBookmark(kv, "a"), ["a"]);
  assert.deepEqual(toggleBookmark(kv, "b"), ["b", "a"]);
  assert.deepEqual(toggleBookmark(kv, "a"), ["b"]);
  m.set("sri_hub_bookmarks", "{oops");
  assert.deepEqual(loadBookmarks(kv), []);
  m.set("sri_hub_bookmarks", JSON.stringify(["x", 5, null, "y"]));
  assert.deepEqual(loadBookmarks(kv), ["x", "y"]);
});

test("parseRepoInput / verifyRepo: accepts owner/model or a link, explains every refusal in plain words", async () => {
  const { parseRepoInput, verifyRepo } = await import("../../src/ai/local/catalog.ts");
  assert.equal(parseRepoInput("litert-community/Qwen3-0.6B"), "litert-community/Qwen3-0.6B");
  assert.equal(parseRepoInput("https://huggingface.co/litert-community/Qwen3-0.6B/tree/main?x=1"), "litert-community/Qwen3-0.6B");
  assert.equal(parseRepoInput("https://huggingface.co/acme/Tiny/blob/main/Tiny.litertlm"), "acme/Tiny");
  assert.equal(parseRepoInput("not a repo"), null);
  assert.equal(parseRepoInput("../../etc/passwd"), null);
  assert.equal(parseRepoInput(""), null);

  const ok = await verifyRepo(async () => ({ downloads: 42, likes: 2, createdAt: "2026-11-01T00:00:00Z", pipeline_tag: "text-generation", siblings: [{ rfilename: "Tiny.litertlm", size: 640e6 }] }), "acme/Tiny");
  assert.equal(ok.error, undefined);
  assert.equal(ok.model!.repo, "acme/Tiny");
  assert.equal(ok.model!.sizeMB, 640);
  assert.equal(ok.model!.downloads, 42);
  assert.match((await verifyRepo(async () => ({}), "nope")).error!, /owner\/model/);
  assert.match((await verifyRepo(async () => ({ gated: "manual", siblings: [] }), "acme/Locked")).error!, /gated/);
  assert.match((await verifyRepo(async () => ({ siblings: [{ rfilename: "w.safetensors", size: 9e9 }] }), "acme/Wrong")).error!, /\.litertlm/);
  assert.match((await verifyRepo(async () => { throw new Error("HTTP 404"); }, "acme/Missing")).error!, /not found|private/i);
  assert.match((await verifyRepo(async () => { throw new Error("timeout"); }, "acme/Slow")).error!, /Could not reach/);
});

test("fromTier: a saved hub model comes back as a card with the same download target", async () => {
  const { fromTier, hubId } = await import("../../src/ai/local/catalog.ts");
  const m = mk();
  const back = fromTier(toTier(m));
  assert.equal(hubId(back), "hub:acme/Tiny");
  assert.equal(back.repo, m.repo);
  assert.equal(back.fileHint, m.fileHint);
  assert.equal(back.sizeMB, m.sizeMB);
  assert.equal(back.builtin, false);
});

test("wording: 'too big' says free memory vs total, so '~2 GB needed, 2 GB device' no longer reads as a contradiction; built-ins have Bengali notes", () => {
  const t = assessFit({ ramGb: 2 }, 2);
  assert.equal(t.level, "toobig");
  assert.match(t.text, /needs ~2 GB of free memory, your device has 2 GB in total/);
  assert.match(assessFit({ ramGb: 2 }, 2, true).text, /ফাঁকা মেমরি লাগবে ~2 GB, ডিভাইসে মোট 2 GB/);
  for (const m of builtinModels()) assert.ok(m.noteBn && m.noteBn.length > 10, `${m.id} has a Bengali note`);
});
