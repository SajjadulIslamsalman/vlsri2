/**
 * The three on-device models the user can choose from. All three are open-licence (Apache-2.0) LiteRT-LM builds from
 * the litert-community organisation on Hugging Face, so they download without a login or token (Gemma 3 files are
 * licence-gated and cannot be fetched anonymously).
 *
 * Sizes are the published file sizes, rounded. RAM figures are guidance for choosing, not a guarantee.
 */
export type TierId = "light" | "balanced" | "best";

export interface Tier {
  /** "light" | "balanced" | "best" for the built-in three, "hub:<repo>" for a model picked in the Model Hub */
  id: string;
  label: string;
  model: string;
  /** Hugging Face repo that holds the .litertlm file */
  repo: string;
  /** preferred file name inside the repo; if it is missing the first .litertlm file is used */
  fileHint: string;
  approxMB: number;
  /** phone RAM (GB) this tier is comfortable on */
  minRamGb: number;
  /** context window handed to the runtime */
  ctx: number;
  /** answers well in Bengali? (the small models are English-first) */
  multilingual: boolean;
  /** Qwen3 "thinks" out loud unless told not to */
  noThink: boolean;
  /** one line shown under the name */
  note: string;
  /** Model Hub entries only: who published it (shown as "By: ...") */
  author?: string;
}

export const TIERS: Tier[] = [
  {
    id: "light", label: "Light", model: "SmolLM2 360M", repo: "litert-community/SmolLM2-360M-Instruct",
    fileHint: "SmolLM2-360M-Instruct.litertlm", approxMB: 356, minRamGb: 2, ctx: 2048, multilingual: false, noThink: false,
    note: "Smallest download. Short, simple explanations in English. For weak or low-memory phones.",
  },
  {
    id: "balanced", label: "Balanced", model: "Qwen3 0.6B", repo: "litert-community/Qwen3-0.6B",
    fileHint: "Qwen3-0.6B.litertlm", approxMB: 586, minRamGb: 3, ctx: 4096, multilingual: false, noThink: true,
    note: "Good speed and quality for most phones (3 GB RAM or more).",
  },
  {
    id: "best", label: "Best", model: "Gemma 4 E2B", repo: "litert-community/gemma-4-E2B-it-litert-lm",
    fileHint: "gemma-4-E2B-it.litertlm", approxMB: 2583, minRamGb: 6, ctx: 4096, multilingual: true, noThink: false,
    note: "Smartest and understands Bengali. Large download; needs a phone with 6 GB RAM or more.",
  },
];

export const tierById = (id: string | null | undefined): Tier => TIERS.find((t) => t.id === id) ?? TIERS[1];

/**
 * Which tier to pre-select. `navigator.deviceMemory` is rounded down to a power of two and capped at 8, so
 * 8 means "8 GB or more", 4 means "4 to 7 GB". null = unknown: the middle tier is the safe default.
 */
export function recommendTier(ramGb: number | null): TierId {
  if (ramGb == null || !Number.isFinite(ramGb)) return "balanced";
  if (ramGb >= 8) return "best";
  if (ramGb >= 3) return "balanced";
  return "light";
}

export function fmtMB(mb: number): string {
  return mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}
