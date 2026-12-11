import type { Direction, EngineOptions, TradePlan, Zone } from "./types.ts";

export function roundTo(x: number, decimals: number): number {
  return Number(x.toFixed(Math.max(0, Math.min(10, Math.floor(decimals)))));
}

/** Pick a sensible number of price decimals from the price magnitude (gold 2, JPY pairs 3, FX 5, ...). */
export function decimalsForPrice(price: number): number {
  const p = Math.abs(price);
  if (!(p > 0)) return 2;
  if (p >= 1000) return 2;
  if (p >= 100) return 3;
  if (p >= 10) return 4;
  return 5;
}


export interface PlanInput {
  direction: Direction;
  /** last closed price */
  price: number;
  atr: number;
  /** candidate entry zones of the plan's direction (BULL zones for a long, BEAR zones for a short) */
  zones: Zone[];
  /** number of analysed candles (to describe zone age) */
  barCount: number;
  opts: EngineOptions;
  /**
   * Prices of OPPOSING structure (unbroken swing highs for a long / swing lows for a short, near edges of opposing zones),
   * in any order. They decide where the targets go and whether the setup has room to run. Omit = plain R multiples only.
   */
  levels?: number[];
}

export interface PlanResult {
  plan: TradePlan | null;
  /** the zone the plan was built on */
  zone: Zone | null;
  /** why no plan was produced (only when plan is null) */
  reason: string | null;
}

export interface TargetPick {
  /** price distance from the entry (always > 0) */
  dist: number;
  /** distance in R (dist / risk) */
  r: number;
  source: "LEVEL" | "R";
  /** the structure level a LEVEL target sits in front of */
  level?: number;
}

export interface TargetsResult {
  targets: [TargetPick, TargetPick, TargetPick];
  /** the nearest opposing level when it is closer than opts.blockedRoomR (the setup has no room) */
  blocked: { level: number; r: number } | null;
  notes: string[];
}

/**
 * Place the three take-profits.
 *
 *  - Each target goes just in FRONT of the next opposing structure level that is far enough away (targetBufferAtr before it),
 *    so it can actually fill. TP1 must offer at least max(rr[0], minTp1R) R, TP2 at least rr[1], TP3 at least rr[2], and
 *    every target at least half an R beyond the one before it.
 *  - Levels beyond maxTargetAtr are ignored. With no level in reach a target is a plain R multiple (the minimum for that slot).
 *  - An opposing level closer than blockedRoomR to the entry means the trade has no room: `blocked` is set and the caller
 *    rejects the setup instead of showing a target that price will never reach.
 *  - A level that lies BETWEEN the entry and TP1 (closer than blockedRoomR is blocked, but 1.0-1.5R is allowed) is reported in `notes`.
 */
export function pickTargets(a: { entry: number; risk: number; atr: number; long: boolean; levels: number[]; opts: EngineOptions }): TargetsResult {
  const { entry, risk, atr, long, opts } = a;
  const sign = long ? 1 : -1;
  const dists = a.levels
    .filter((l) => Number.isFinite(l))
    .map((l) => ({ level: l, d: (l - entry) * sign }))
    .filter((x) => x.d > 0)
    .sort((x, y) => x.d - y.d);
  const notes: string[] = [];
  let blocked: TargetsResult["blocked"] = null;
  if (dists.length > 0 && dists[0].d / risk < opts.blockedRoomR) {
    blocked = { level: dists[0].level, r: dists[0].d / risk };
  }
  const maxDist = opts.maxTargetAtr * atr;
  const buf = opts.targetBufferAtr * atr;
  const reachable = dists.filter((x) => x.d <= maxDist);
  const minR = [Math.max(opts.rr[0], opts.minTp1R), opts.rr[1], opts.rr[2]];

  const picks: TargetPick[] = [];
  let prevDist = 0;
  let prevR = 0;
  for (let k = 0; k < 3; k++) {
    const need = Math.max(minR[k], k === 0 ? 0 : prevR + 0.5);
    const hit = reachable.find((x) => x.d - buf > prevDist && (x.d - buf) / risk >= need);
    const dist = hit ? hit.d - buf : need * risk;
    const r = dist / risk;
    picks.push({ dist, r, source: hit ? "LEVEL" : "R", level: hit?.level });
    prevDist = dist;
    prevR = r;
  }
  const first = dists.find((x) => x.d / risk >= opts.blockedRoomR);
  if (first && picks[0].dist > first.d) {
    notes.push(`An opposing level ${first.level} sits ${(first.d / risk).toFixed(2)}R from entry, before TP1 (${picks[0].r.toFixed(2)}R): price may stall there`);
  }
  return { targets: picks as [TargetPick, TargetPick, TargetPick], blocked, notes };
}

function kindLabel(z: Zone): string {
  if (z.kind === "OB") return z.direction === "BULL" ? "bullish order block" : "bearish order block";
  if (z.kind === "FVG") return z.direction === "BULL" ? "bullish fair value gap" : "bearish fair value gap";
  return z.direction === "BULL" ? "support zone" : "resistance zone";
}

/**
 * Build entry / stop / three targets from the nearest usable zone.
 *
 *  entry  : price inside the zone -> MARKET at the last close; zone still ahead -> LIMIT at its midpoint
 *  stop   : beyond the zone's structural `anchor` by slBufferAtr x ATR, but never closer than minRiskAtr x ATR
 *  targets: in front of the next opposing structure levels (see pickTargets), at least minTp1R / rr[1] / rr[2] R away;
 *           plain R multiples when no level is in reach (risk measured on the ROUNDED entry/stop so the R multiples are exact)
 *
 * A candidate is rejected when it is further than maxEntryDistAtr from price, needs a stop wider than
 * maxRiskAtr, has an opposing level closer than blockedRoomR (no room to run), or rounding collapses the
 * entry / stop / target ordering. The first surviving candidate (nearest first, order block > FVG > SR on ties)
 * wins. No candidate -> plan null with an explicit reason.
 */
export function buildPlan(inp: PlanInput): PlanResult {
  const { direction, price, atr, opts } = inp;
  const long = direction === "BULL";
  const dec = opts.decimals;
  if (!(atr > 0) || !(price > 0)) return { plan: null, zone: null, reason: "ATR or price unavailable" };

  type Cand = { z: Zone; entry: number; orderType: "MARKET" | "LIMIT"; dist: number };
  const cands: Cand[] = [];
  for (const z of inp.zones) {
    if (z.broken || z.direction !== direction) continue;
    if (long) {
      if (!(z.bottom < price)) continue;
      if (price <= z.top) cands.push({ z, entry: price, orderType: "MARKET", dist: 0 });
      else cands.push({ z, entry: (z.top + z.bottom) / 2, orderType: "LIMIT", dist: price - (z.top + z.bottom) / 2 });
    } else {
      if (!(z.top > price)) continue;
      if (price >= z.bottom) cands.push({ z, entry: price, orderType: "MARKET", dist: 0 });
      else cands.push({ z, entry: (z.top + z.bottom) / 2, orderType: "LIMIT", dist: (z.top + z.bottom) / 2 - price });
    }
  }
  if (cands.length === 0) {
    return {
      plan: null,
      zone: null,
      reason: `No unbroken ${long ? "demand" : "supply"} zone ${long ? "below" : "above"} price to build an entry on`,
    };
  }
  // Best zone first, not nearest first. A tiny gap right under price used to beat a real order block a little further away,
  // which turned "an entry zone exists" into "enter near the current price". Distance only breaks ties between equal quality.
  const quality = (z: Zone): number => {
    const base = z.kind === "OB" ? 3 : z.kind === "FVG" ? 2 : 1;
    const held = z.kind === "SR" ? Math.min(2, Math.max(0, (z.touches ?? 2) - 2)) * 0.5 : 0;
    return base + held + (z.touchedIndex === undefined ? 1 : 0);
  };
  cands.sort((a, b) => quality(b.z) - quality(a.z) || a.dist - b.dist || b.z.originIndex - a.z.originIndex);

  let reason: string | null = null;
  const note = (r: string) => {
    if (reason === null) reason = r;
  };

  for (const cd of cands) {
    const distAtr = cd.dist / atr;
    if (distAtr > opts.maxEntryDistAtr) {
      note(
        `Nearest ${kindLabel(cd.z)} is ${distAtr.toFixed(2)} ATR away (limit ${opts.maxEntryDistAtr}): wait for price to approach it`,
      );
      continue;
    }
    const entry = roundTo(cd.entry, dec);
    const buf = opts.slBufferAtr * atr;
    const minRisk = opts.minRiskAtr * atr;
    const slStruct = long ? cd.z.anchor - buf : cd.z.anchor + buf;
    const slMin = long ? entry - minRisk : entry + minRisk;
    const sl = roundTo(long ? Math.min(slStruct, slMin) : Math.max(slStruct, slMin), dec);
    const risk = roundTo(Math.abs(entry - sl), dec);
    if (!(risk > 0) || (long ? !(sl < entry) : !(sl > entry))) {
      note("Stop-loss and entry collapse to the same price at this precision");
      continue;
    }
    const riskAtr = risk / atr;
    if (riskAtr > opts.maxRiskAtr) {
      note(
        `Stop for the nearest ${kindLabel(cd.z)} would be ${riskAtr.toFixed(2)} ATR wide (limit ${opts.maxRiskAtr}): risk too large`,
      );
      continue;
    }
    const picked = pickTargets({ entry, risk, atr, long, levels: inp.levels ?? [], opts });
    if (picked.blocked) {
      note(
        `Nearest opposing level ${roundTo(picked.blocked.level, dec)} is only ${picked.blocked.r.toFixed(2)}R from the entry (need ${opts.blockedRoomR}R of room): no room to run`,
      );
      continue;
    }
    const tps = picked.targets.map((t) => roundTo(long ? entry + t.dist : entry - t.dist, dec)) as [number, number, number];
    const ordered = long
      ? sl < entry && entry < tps[0] && tps[0] < tps[1] && tps[1] < tps[2]
      : sl > entry && entry > tps[0] && tps[0] > tps[1] && tps[1] > tps[2];
    if (!ordered) {
      note("Stop / entry / targets are not strictly ordered at this price precision");
      continue;
    }
    const rr = tps.map((tp) => roundTo(Math.abs(tp - entry) / risk, 2)) as [number, number, number];
    const age = inp.barCount - 1 - cd.z.originIndex;
    const tested = cd.z.touchedIndex !== undefined ? "already retested" : "untested";
    const where = `${roundTo(cd.z.bottom, dec)}-${roundTo(cd.z.top, dec)}`;
    const basis =
      cd.orderType === "MARKET"
        ? `Price is inside the ${kindLabel(cd.z)} ${where} (formed ${age} bars ago, ${tested})`
        : `Limit at the midpoint of the ${kindLabel(cd.z)} ${where} (formed ${age} bars ago, ${tested})`;
    const anchor = roundTo(cd.z.anchor, dec);
    const invalidation = `A candle close ${long ? "below" : "above"} ${anchor} invalidates the idea`;
    const plan: TradePlan = {
      direction,
      orderType: cd.orderType,
      entry,
      stopLoss: sl,
      takeProfits: tps,
      rr,
      risk,
      riskAtr: roundTo(riskAtr, 2),
      basis,
      invalidation,
      tpSources: picked.targets.map((t) => t.source) as ["LEVEL" | "R", "LEVEL" | "R", "LEVEL" | "R"],
      ...(picked.notes.length > 0 ? { notes: picked.notes } : {}),
    };
    return { plan, zone: cd.z, reason: null };
  }
  return { plan: null, zone: null, reason: reason ?? "No usable entry zone" };
}
