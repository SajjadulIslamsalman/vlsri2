/**
 * Live-price fan-out for the website's WebSocket, built so that one open tab costs a few KB per minute instead of
 * roughly 10 MB per hour (the old server pushed every crypto tick of every asset to every client, up to 12 messages a second).
 *
 * The three rules that save the bandwidth:
 *  1. A client only receives the assets it asked for: {"type":"SUB","assets":["XAUUSD"]}. A client that never asks
 *     (an old app build) is treated as "wants everything" after a short grace period, exactly as before.
 *  2. Per asset, at most one message per `minIntervalMs`, and it always carries the NEWEST price (updates in between are merged).
 *  3. Nothing is sent when nothing changed, except a heartbeat every `heartbeatMs`, so the page's freshness badge stays right
 *     (the page calls a tick it has not heard about for 90 s "stale").
 *
 * Pure: clients are tiny objects and time is injected, so everything is tested in Node without sockets.
 */
import type { AssetSymbol } from "../types.ts";
import type { TickMessage } from "./priceBook.ts";
import { isAssetSymbol } from "./assets.ts";

export interface HubClient {
  send(data: string): void;
  isOpen(): boolean;
}

export interface TickHubDeps {
  /** the asset's current price message (what the price book would push), or null before the first quote */
  getTick(asset: AssetSymbol): TickMessage | null;
  assets: readonly AssetSymbol[];
  now(): number;
  /** at most one message per asset per this many ms (default 1000) */
  minIntervalMs?: number;
  /** an unchanged tick is repeated after this long, so clients never think the feed died (default 15000) */
  heartbeatMs?: number;
}

export interface HubStats {
  clients: number;
  messages: number;
  bytes: number;
}

/** most assets one client may ask for in one SUB message */
export const MAX_SUBSCRIPTIONS = 12;

type Mode = "pending" | "subs" | "all";
interface ClientState {
  mode: Mode;
  subs: Set<AssetSymbol>;
}

/** The body of a SUB message -> the valid, de-duplicated asset list (anything else is ignored, never trusted). */
export function parseSubscription(raw: unknown): AssetSymbol[] {
  if (!Array.isArray(raw)) return [];
  const out: AssetSymbol[] = [];
  for (const x of raw) {
    const a = typeof x === "string" ? x.trim().toUpperCase() : "";
    if (isAssetSymbol(a) && !out.includes(a)) out.push(a);
    if (out.length >= MAX_SUBSCRIPTIONS) break;
  }
  return out;
}

/** Everything that can differ between two ticks of the same asset. Equal signature = the client would learn nothing new. */
const signature = (t: TickMessage) => `${t.price}|${t.bid}|${t.ask}|${t.status}|${t.fetchedAt}|${t.ts}|${t.source}|${t.symbol}|${t.proxy}`;

export function createTickHub(deps: TickHubDeps) {
  const minIntervalMs = deps.minIntervalMs ?? 1000;
  const heartbeatMs = deps.heartbeatMs ?? 15_000;
  const clients = new Map<HubClient, ClientState>();
  const lastSig = new Map<AssetSymbol, string>();
  const lastAt = new Map<AssetSymbol, number>();
  const dirty = new Set<AssetSymbol>();
  let messages = 0;
  let bytes = 0;

  const wants = (s: ClientState, asset: AssetSymbol) => s.mode === "all" || (s.mode === "subs" && s.subs.has(asset));

  function deliver(client: HubClient, msg: string): void {
    if (!client.isOpen()) return;
    try {
      client.send(msg);
      messages++;
      bytes += msg.length;
    } catch {
      /* a client that dropped mid-send must never stop the others */
    }
  }

  function anyoneWants(asset: AssetSymbol): boolean {
    for (const s of clients.values()) if (wants(s, asset)) return true;
    return false;
  }

  /** Sends the asset's current tick to everyone who wants it. Returns true when something was sent. */
  function emit(asset: AssetSymbol, force: boolean): boolean {
    if (!anyoneWants(asset)) return false;
    const tick = deps.getTick(asset);
    if (!tick) return false;
    const now = deps.now();
    const sig = signature(tick);
    if (!force && sig === lastSig.get(asset)) return false;
    const msg = JSON.stringify(tick);
    for (const [c, s] of clients) if (wants(s, asset)) deliver(c, msg);
    lastSig.set(asset, sig);
    lastAt.set(asset, now);
    return true;
  }

  function snapshot(client: HubClient, assets: Iterable<AssetSymbol>): void {
    for (const a of assets) {
      const tick = deps.getTick(a);
      if (tick) deliver(client, JSON.stringify(tick));
    }
  }

  function subscribeAll(client: HubClient): void {
    const s = clients.get(client);
    if (!s) return;
    s.mode = "all";
    s.subs = new Set();
    snapshot(client, deps.assets);
  }

  return {
    /** A new connection. It receives nothing until it subscribes (or the grace period turns it into a legacy client). */
    add(client: HubClient): void {
      clients.set(client, { mode: "pending", subs: new Set() });
    },

    remove(client: HubClient): void {
      clients.delete(client);
    },

    /** The client says which assets it shows. Replaces any earlier choice; the current price of each is sent right away. */
    subscribe(client: HubClient, rawAssets: unknown): AssetSymbol[] {
      const s = clients.get(client);
      if (!s) return [];
      const assets = parseSubscription(rawAssets);
      s.mode = "subs";
      s.subs = new Set(assets);
      snapshot(client, assets);
      return assets;
    },

    /** Legacy behaviour: every asset, as the old server did. */
    subscribeAll,

    /** Called once after the grace period: a client that never sent SUB is an old build and gets everything. */
    legacyIfPending(client: HubClient): boolean {
      const s = clients.get(client);
      if (!s || s.mode !== "pending") return false;
      subscribeAll(client);
      return true;
    },

    /** A new quote arrived for `asset`. Sent now if the asset has been quiet for a while, otherwise merged into the next flush. */
    markDirty(asset: AssetSymbol): void {
      if (!anyoneWants(asset)) return;
      const since = deps.now() - (lastAt.get(asset) ?? -Infinity);
      if (since >= minIntervalMs) {
        dirty.delete(asset);
        emit(asset, false);
      } else {
        dirty.add(asset);
      }
    },

    /** Call about once per `minIntervalMs`: sends merged updates and the heartbeats. */
    flush(): void {
      const now = deps.now();
      for (const a of [...dirty]) {
        if (now - (lastAt.get(a) ?? -Infinity) >= minIntervalMs) {
          dirty.delete(a);
          emit(a, false);
        }
      }
      for (const a of deps.assets) {
        if (now - (lastAt.get(a) ?? -Infinity) >= heartbeatMs) emit(a, true);
      }
    },

    clientCount: () => clients.size,

    /** Totals since the last reset: what was actually sent, for the log line that shows the bandwidth. */
    stats(reset = false): HubStats {
      const out = { clients: clients.size, messages, bytes };
      if (reset) { messages = 0; bytes = 0; }
      return out;
    },
  };
}

export type TickHub = ReturnType<typeof createTickHub>;
