/**
 * Writes the closed candles the Kronos job needs into JSON files, using the app's OWN market-data code: the same sources,
 * the same fallbacks and the same "closed candles only" rule as the app. This lets the forecast job run with NO server:
 *
 *   node --experimental-strip-types tools/kronos/export-candles.ts --assets XAUUSD,BTCUSD --tfs 1h,4h --out candles
 *
 * Plain Node 22+ runs the TypeScript directly (no `npm install`): everything imported here is dependency-free.
 * Each file (candles/<ASSET>_<TF>.json) has exactly the JSON the server's GET /api/ohlc returns.
 * Used by .github/workflows/kronos-forecast.yml; read by tools/kronos/publish.py --candles-dir.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createLocalApp } from "../../src/data/localApp.ts";
import { webTransport } from "../../src/server/net.ts";

export interface ExportDeps {
  /** answers GET /api/ohlc?... like the app does (createLocalApp(...).handle) */
  handle: (url: string) => Promise<{ status: number; body: unknown }>;
  writeFile: (file: string, text: string) => void;
  mkdir: (dir: string) => void;
  log: (m: string) => void;
}

/** Only plain names reach a file path or a URL: no slashes, dots or spaces. */
const NAME = /^[A-Za-z0-9]{1,12}$/;

export async function exportCandles(deps: ExportDeps, o: { assets: string[]; tfs: string[]; limit: number; out: string }): Promise<{ written: number; total: number }> {
  deps.mkdir(o.out);
  let written = 0;
  let total = 0;
  for (const asset of o.assets) {
    for (const tf of o.tfs) {
      total++;
      if (!NAME.test(asset) || !NAME.test(tf)) {
        deps.log(`  ${asset} ${tf}: SKIPPED (not a plain name)`);
        continue;
      }
      try {
        const r = await deps.handle(`/api/ohlc?asset=${asset}&tf=${tf}&limit=${o.limit}`);
        const body = r.body as { candles?: unknown[]; source?: unknown; error?: unknown } | null;
        if (r.status === 200 && Array.isArray(body?.candles) && body!.candles!.length > 0) {
          deps.writeFile(path.join(o.out, `${asset}_${tf}.json`), JSON.stringify(body));
          deps.log(`  ${asset} ${tf}: ${body!.candles!.length} candles${body!.source ? ` (${String(body!.source)})` : ""}`);
          written++;
        } else {
          deps.log(`  ${asset} ${tf}: SKIPPED (HTTP ${r.status}: ${String(body?.error ?? "no candles").slice(0, 150)})`);
        }
      } catch (e) {
        deps.log(`  ${asset} ${tf}: SKIPPED (${e instanceof Error ? e.message : String(e)})`);
      }
    }
  }
  return { written, total };
}

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main(): Promise<number> {
  const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
  const app = createLocalApp({ transport: webTransport, log: (m) => console.log(m) });
  const { written, total } = await exportCandles(
    { handle: (u) => app.handle(u), writeFile: (f, t) => fs.writeFileSync(f, t), mkdir: (d) => fs.mkdirSync(d, { recursive: true }), log: (m) => console.log(m) },
    { assets: list(arg("assets", "XAUUSD,BTCUSD,EURUSD")), tfs: list(arg("tfs", "1h,4h")), limit: Number(arg("limit", "408")) || 408, out: arg("out", "candles") },
  );
  console.log(`${written} of ${total} candle files written`);
  return written > 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
}
