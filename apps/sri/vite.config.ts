import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { velaUiSource } from '../../scripts/vela-ui-source.mjs';

/**
 * SRI Terminal front-end. Vela is imported STRAIGHT from the repository source (the same way
 * Vela's own playground does), so the app and the library never drift apart and there is no
 * library build step in the dev loop. To consume the published package instead, delete the
 * `@luxalgo/vela` aliases below and `npm i @luxalgo/vela`.
 */
const vela = resolve(__dirname, '../../src');
export default defineConfig({
    plugins: [velaUiSource()],
    resolve: {
        alias: [
            { find: /^@luxalgo\/vela\/providers\/(.+)$/, replacement: `${vela}/data/providers/$1/index.ts` },
            { find: /^@luxalgo\/vela\/locales\/(.+)$/, replacement: `${vela}/locales/$1.ts` },
            { find: /^@luxalgo\/vela\/ui$/, replacement: `${vela}/ui/index.ts` },
            { find: /^@luxalgo\/vela\/(workspace|widget)$/, replacement: `${vela}/$1/index.ts` },
            { find: /^@luxalgo\/vela\/plugin$/, replacement: `${vela}/plugin.ts` },
            { find: /^@luxalgo\/vela$/, replacement: `${vela}/index.ts` },
        ],
    },
    // the on-device sentiment worker imports @huggingface/transformers lazily (code-split)
    worker: { format: 'es' },
    server: { hmr: process.env.DISABLE_HMR !== 'true' },
    build: { chunkSizeWarningLimit: 2500 },
});
