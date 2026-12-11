/**
 * The logic behind the Model Hub screen: which models exist, how well each one fits THIS phone, how the tabs sort them, and how
 * the live Hugging Face search is read. Everything here is pure (the network is injected), so it is tested in Node.
 *
 * Honesty rules: sizes and counts come from the Hugging Face API, never invented; RAM figures are estimates and are labelled
 * "est."; a model is only offered for download when its repo really lists a .litertlm file (the only format the on-device
 * engine can run).
 */
import { TIERS, fmtMB, type Tier } from "./tiers.ts";

export type HubSort = "recommended" | "newest" | "popular" | "trending";

export interface HubModel {
  /** built-in tier id ("light" | "balanced" | "best") or "hub:<repo>" */
  id: string;
  name: string;
  author: string;
  repo: string;
  fileHint: string;
  sizeMB: number;
  /** estimated RAM the model needs while it runs, in GB */
  ramGb: number;
  task: string;
  downloads: number | null;
  /** ISO date of creation / last update, null when the API did not say */
  date: string | null;
  likes: number | null;
  multilingual: boolean;
  noThink: boolean;
  ctx: number;
  note: string;
  /** Bengali version of `note` (the three built-in models only) */
  noteBn?: string;
  builtin: boolean;
}

export type FitLevel = "great" | "ok" | "slow" | "toobig" | "unknown";
export interface Fit {
  level: FitLevel;
  needGb: number;
  text: string;
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/** A model file needs roughly 1.3x its size in RAM (weights + KV cache + runtime) plus half a GB of fixed overhead. */
export function estimateRamGb(sizeMB: number): number {
  if (!Number.isFinite(sizeMB) || sizeMB <= 0) return 1;
  return Math.max(0.5, round1((sizeMB * 1.3) / 1000 + 0.5));
}

/** "~1 GB" / "~1.5 GB" style label for the RAM estimate: it is a guess, so it is rounded to half a GB below 4 GB. */
export function fmtRam(gb: number): string {
  const v = gb < 4 ? Math.max(0.5, Math.round(gb * 2) / 2) : round1(gb);
  return `~${Number.isInteger(v) ? v : v.toFixed(1)} GB`;
}

/**
 * How well does a model fit a phone with `deviceGb` of RAM? Android keeps roughly 40% of the memory for itself and the apps
 * you have open, so a model gets about 60% of it. `navigator.deviceMemory` is rounded DOWN to a power of two and capped at 8
 * (4 means "4 to 7 GB"), so the verdict is deliberately cautious.
 */
export function assessFit(m: Pick<HubModel, "ramGb">, deviceGb: number | null, bn = false): Fit {
  const need = m.ramGb;
  const L = (en: string, b: string) => (bn ? b : en);
  if (deviceGb == null || !Number.isFinite(deviceGb) || deviceGb <= 0) {
    return {
      level: "unknown",
      needGb: need,
      text: L(`Could not read this phone's memory. The model needs ${fmtRam(need)}.`, `ফোনের মেমরি পড়া যায়নি। মডেলটির ${fmtRam(need)} লাগবে।`),
    };
  }
  const usable = deviceGb * 0.6;
  if (need <= usable * 0.6) return { level: "great", needGb: need, text: L("Runs well on your phone", "আপনার ফোনে ভালো চলবে") };
  if (need <= usable) return { level: "ok", needGb: need, text: L("Should run fine on your phone", "আপনার ফোনে ঠিকঠাক চলার কথা") };
  if (need <= usable * 1.5) {
    return {
      level: "slow",
      needGb: need,
      text: L(`May run slowly — your device has ${deviceGb} GB, model needs ${fmtRam(need)}`, `ধীর চলতে পারে — আপনার ডিভাইসে ${deviceGb} GB, মডেলের লাগবে ${fmtRam(need)}`),
    };
  }
  return {
    level: "toobig",
    needGb: need,
    text: L(`Too big for this phone — it needs ${fmtRam(need)} of free memory, your device has ${deviceGb} GB in total`, `এই ফোনের জন্য বড় — ফাঁকা মেমরি লাগবে ${fmtRam(need)}, ডিভাইসে মোট ${deviceGb} GB`),
  };
}

/** "great" and "ok" both mean "fits": inside that group the bigger (smarter) model should come first, so they share a rank. */
const FIT_RANK: Record<FitLevel, number> = { great: 0, ok: 0, unknown: 1, slow: 2, toobig: 3 };
export const fitRank = (l: FitLevel): number => FIT_RANK[l];

const NOTE_BN: Record<string, string> = {
  light: "সবচেয়ে ছোট ডাউনলোড। ইংরেজিতে ছোট, সহজ ব্যাখ্যা। দুর্বল বা কম মেমরির ফোনের জন্য।",
  balanced: "বেশিরভাগ ফোনের জন্য ভালো গতি ও মান (3 GB RAM বা বেশি)।",
  best: "সবচেয়ে বুদ্ধিমান, বাংলাও বোঝে। বড় ডাউনলোড; 6 GB RAM বা বেশির ফোন লাগবে।",
};

/** The three models that ship with the app (tested, open licence, no login needed). */
export function builtinModels(): HubModel[] {
  return TIERS.map((t) => ({
    id: t.id,
    name: `${t.model}`,
    author: t.repo.split("/")[0],
    repo: t.repo,
    fileHint: t.fileHint,
    sizeMB: t.approxMB,
    ramGb: estimateRamGb(t.approxMB),
    task: "TEXT GENERATION",
    downloads: null,
    date: null,
    likes: null,
    multilingual: t.multilingual,
    noThink: t.noThink,
    ctx: t.ctx,
    note: t.note,
    noteBn: NOTE_BN[t.id],
    builtin: true,
  }));
}

/** What the engine stores for a hub model (built-ins are selected by their own id and need no copy). */
export function toTier(m: HubModel): Tier {
  return {
    id: m.builtin ? m.id : `hub:${m.repo}`,
    label: m.builtin ? (TIERS.find((t) => t.id === m.id)?.label ?? "Hub") : "Hub",
    model: m.name,
    repo: m.repo,
    fileHint: m.fileHint,
    approxMB: m.sizeMB,
    minRamGb: Math.max(1, Math.ceil(m.ramGb)),
    ctx: m.ctx,
    multilingual: m.multilingual,
    noThink: m.noThink,
    note: m.note,
    author: m.author,
  };
}

export const hubId = (m: HubModel): string => (m.builtin ? m.id : `hub:${m.repo}`);

/** A saved hub model (as the engine stores it) back to a card. Details the engine does not keep (downloads, date) are unknown. */
export function fromTier(t: Tier): HubModel {
  return {
    id: t.id,
    name: t.model,
    author: t.author ?? t.repo.split("/")[0],
    repo: t.repo,
    fileHint: t.fileHint,
    sizeMB: t.approxMB,
    ramGb: estimateRamGb(t.approxMB),
    task: "TEXT GENERATION",
    downloads: null,
    date: null,
    likes: null,
    multilingual: t.multilingual,
    noThink: t.noThink,
    ctx: t.ctx,
    note: t.note,
    builtin: false,
  };
}

const ts = (iso: string | null): number => {
  const v = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(v) ? v : 0;
};

/** Tab ordering. "recommended" = best fit for THIS phone first, then the bigger (smarter) model among equals. */
export function sortModels(list: HubModel[], sort: HubSort, deviceGb: number | null): HubModel[] {
  const arr = [...list];
  const fit = (m: HubModel) => FIT_RANK[assessFit(m, deviceGb).level];
  switch (sort) {
    case "newest":
      return arr.sort((a, b) => ts(b.date) - ts(a.date) || fit(a) - fit(b));
    case "popular":
      return arr.sort((a, b) => (b.downloads ?? -1) - (a.downloads ?? -1) || fit(a) - fit(b));
    case "trending":
      // no private trending feed here: recent AND liked AND downloaded, in that order of weight
      return arr.sort((a, b) => trendScore(b) - trendScore(a) || fit(a) - fit(b));
    default:
      return arr.sort((a, b) => fit(a) - fit(b) || Number(b.builtin) - Number(a.builtin) || b.sizeMB - a.sizeMB);
  }
}

function trendScore(m: HubModel): number {
  const ageDays = m.date ? Math.max(1, (Date.now() - ts(m.date)) / 86_400_000) : 3650;
  return ((m.likes ?? 0) * 5 + (m.downloads ?? 0)) / Math.sqrt(ageDays);
}

export function filterModels(list: HubModel[], query: string): HubModel[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  const words = q.split(/\s+/);
  return list.filter((m) => {
    const hay = `${m.name} ${m.author} ${m.repo} ${m.task}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export function taskLabel(tag: string | null | undefined): string {
  const t = String(tag ?? "").trim();
  return t ? t.replace(/[-_]/g, " ").toUpperCase() : "TEXT GENERATION";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function fmtDate(iso: string | null): string {
  const t = ts(iso);
  if (!t) return "";
  const d = new Date(t);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function fmtCount(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "";
  return Math.round(n).toLocaleString("en-US");
}

/** "1.5 GB" chip text for what is installed right now; "" when nothing is. */
export const fmtChip = (mb: number): string => (mb > 0 ? fmtMB(mb) : "");

// ───────────── Hugging Face, read defensively ─────────────

export interface HubCandidate {
  id: string;
  downloads: number | null;
  likes: number | null;
  createdAt: string | null;
  task: string;
  gated: boolean;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const REPO_RE = /^[\w.-]{1,96}\/[\w.-]{1,128}$/;

/** GET /api/models?... -> candidates. Anything malformed is skipped; a non-array gives []. */
export function parseHubList(json: unknown): HubCandidate[] {
  if (!Array.isArray(json)) return [];
  const out: HubCandidate[] = [];
  for (const it of json) {
    const id = String((it as any)?.id ?? (it as any)?.modelId ?? "");
    if (!REPO_RE.test(id) || (it as any)?.private === true) continue;
    out.push({
      id,
      downloads: num((it as any).downloads),
      likes: num((it as any).likes),
      createdAt: typeof (it as any).createdAt === "string" ? (it as any).createdAt : typeof (it as any).lastModified === "string" ? (it as any).lastModified : null,
      task: taskLabel((it as any).pipeline_tag),
      gated: !!(it as any).gated,
    });
  }
  return out;
}

/** GET /api/models/<repo>?blobs=true -> the .litertlm file to download and its size, or null when there is none. */
export function parseHubDetail(json: unknown): { file: string; sizeMB: number; updated: string | null } | null {
  const sib = (json as any)?.siblings;
  if (!Array.isArray(sib)) return null;
  const files = sib
    .map((s: any) => ({ name: String(s?.rfilename ?? ""), size: num(s?.size) ?? num(s?.lfs?.size) }))
    .filter((f) => /^[\w.\-+]{1,160}\.litertlm$/i.test(f.name));
  if (files.length === 0) return null;
  // several quantisations in one repo: take the smallest one that is clearly a model (not a stub)
  const sized = files.filter((f) => f.size != null && f.size > 20e6).sort((a, b) => (a.size as number) - (b.size as number));
  const pick = sized[0] ?? files[0];
  return {
    file: pick.name,
    sizeMB: pick.size != null ? Math.round(pick.size / 1e6) : 0,
    updated: typeof (json as any)?.lastModified === "string" ? (json as any).lastModified : null,
  };
}

/** One verified repo -> one card. Shared by the live search and "add by repo name". */
function buildHubModel(c: HubCandidate, d: { file: string; sizeMB: number; updated: string | null }): HubModel {
  const [owner, name] = c.id.split("/");
  return {
    id: `hub:${c.id}`,
    name: name.replace(/[-_]+/g, " ").trim(),
    author: owner,
    repo: c.id,
    fileHint: d.file,
    sizeMB: d.sizeMB,
    ramGb: estimateRamGb(d.sizeMB),
    task: c.task,
    downloads: c.downloads,
    date: c.createdAt ?? d.updated,
    likes: c.likes,
    multilingual: /gemma|qwen|llama|phi|aya|mistral/i.test(name) && d.sizeMB > 1500,
    noThink: /qwen3/i.test(name),
    ctx: d.sizeMB > 1500 ? 4096 : 2048,
    note: "From Hugging Face.",
    builtin: false,
  };
}

/** "owner/model" or any huggingface.co link to a repo -> "owner/model"; null when it is neither. */
export function parseRepoInput(input: string): string | null {
  const t = String(input ?? "")
    .trim()
    .replace(/^https?:\/\/(www\.)?huggingface\.co\//i, "")
    .replace(/[?#].*$/, "")
    .replace(/\/(tree|blob|resolve)\/.*$/, "")
    .replace(/\/+$/, "");
  return REPO_RE.test(t) ? t : null;
}

/** Check ONE repo the user typed: public, and with a .litertlm file. Never throws. */
export async function verifyRepo(
  fetchJson: (url: string, opts?: { timeoutMs?: number }) => Promise<any>,
  input: string,
): Promise<{ model?: HubModel; error?: string }> {
  const repo = parseRepoInput(input);
  if (!repo) return { error: "Type it as owner/model, for example litert-community/Qwen3-0.6B" };
  let json: any;
  try {
    json = await fetchJson(`https://huggingface.co/api/models/${repo}?blobs=true`, { timeoutMs: 15_000 });
  } catch (e) {
    return { error: /40[134]|unauthori|forbidden|not found/i.test(String((e as any)?.message ?? e)) ? "Model not found, or it is private." : "Could not reach Hugging Face. Check the internet and try again." };
  }
  if (json?.gated) return { error: "This model is gated: it needs a Hugging Face login, so it cannot be downloaded automatically." };
  const d = parseHubDetail(json);
  if (!d || d.sizeMB <= 0) return { error: "No .litertlm file in this repo. The on-device engine can only run .litertlm models." };
  return {
    model: buildHubModel(
      { id: repo, downloads: num(json?.downloads), likes: num(json?.likes), createdAt: typeof json?.createdAt === "string" ? json.createdAt : null, task: taskLabel(json?.pipeline_tag), gated: false },
      d,
    ),
  };
}

const SORT_PARAM: Record<Exclude<HubSort, "recommended">, string> = { newest: "createdAt", popular: "downloads", trending: "trendingScore" };

export interface SearchOptions {
  query?: string;
  sort?: HubSort;
  limit?: number;
  author?: string;
  /** how many repos are checked for a .litertlm file at the same time */
  concurrency?: number;
  signal?: { cancelled: boolean };
}

/**
 * Live search of the litert-community organisation. Returns only models that (a) are not gated (they download without a
 * login) and (b) really contain a .litertlm file; a repo that cannot be verified is left out rather than guessed.
 * Never throws: on a network problem it returns `{ models: [], error }` and the caller keeps showing the built-in models.
 */
export async function searchHub(
  fetchJson: (url: string, opts?: { timeoutMs?: number }) => Promise<any>,
  o: SearchOptions = {},
): Promise<{ models: HubModel[]; error?: string }> {
  const sort: HubSort = o.sort ?? "popular";
  const author = (o.author ?? "litert-community").replace(/[^\w.-]/g, "");
  const limit = Math.max(1, Math.min(40, o.limit ?? 24));
  const qs = [`author=${encodeURIComponent(author)}`, `sort=${SORT_PARAM[sort === "recommended" ? "popular" : sort]}`, "direction=-1", `limit=${limit}`];
  if (o.query && o.query.trim()) qs.push(`search=${encodeURIComponent(o.query.trim().slice(0, 60))}`);
  let list: HubCandidate[];
  try {
    list = parseHubList(await fetchJson(`https://huggingface.co/api/models?${qs.join("&")}`, { timeoutMs: 15_000 }));
  } catch (e) {
    return { models: [], error: String((e as any)?.message ?? e ?? "network").slice(0, 120) };
  }
  list = list.filter((c) => !c.gated).slice(0, limit);

  const models: HubModel[] = [];
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const c = list[next++];
      if (o.signal?.cancelled) return;
      try {
        const d = parseHubDetail(await fetchJson(`https://huggingface.co/api/models/${c.id}?blobs=true`, { timeoutMs: 15_000 }));
        if (!d || d.sizeMB <= 0) continue;
        models.push(buildHubModel(c, d));
      } catch {
        /* this repo could not be verified: it is simply not offered */
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(8, o.concurrency ?? 4)) }, worker));
  const builtinRepos = new Set(TIERS.map((t) => t.repo));
  return { models: models.filter((m) => !builtinRepos.has(m.repo)) };
}

// ───────────── bookmarks ─────────────

const BOOKMARK_KEY = "sri_hub_bookmarks";
export interface KV {
  get(k: string): string | null;
  set(k: string, v: string): void;
}

export function loadBookmarks(storage: KV): string[] {
  try {
    const v = JSON.parse(storage.get(BOOKMARK_KEY) || "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 200) : [];
  } catch {
    return [];
  }
}

export function toggleBookmark(storage: KV, id: string): string[] {
  const cur = loadBookmarks(storage);
  const next = cur.includes(id) ? cur.filter((x) => x !== id) : [id, ...cur].slice(0, 200);
  try {
    storage.set(BOOKMARK_KEY, JSON.stringify(next));
  } catch {
    /* private mode: the star just does not stick */
  }
  return next;
}
