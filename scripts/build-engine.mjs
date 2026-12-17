/**
 * Dựng bộ chạy script cho code Android (QuickJS, như vBook): src/engine/entry.ts + các SiteAdapter trong src/core/web/,
 * thay mạng / chờ / WebView / chuỗi giao diện bằng bản trong src/engine/ (gọi hàm của code Android).
 * Ra: android/app/src/main/assets/engine.js (một file, không import, ES2020 cho QuickJS).
 *   node scripts/build-engine.mjs [--out <file>]
 */
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => path.join(root, 'src', p);
const outArg = process.argv.indexOf('--out');
const out = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : path.join(root, 'android/app/src/main/assets/engine.js');

/** file gốc -> bản thay trong bộ chạy script */
const SWAP = new Map(
  [
    ['core/http.ts', 'engine/http.ts'],
    ['core/platform.ts', 'engine/platform.ts'],
    ['core/web/webpage.ts', 'engine/webpage.ts'],
    ['core/web/gbk.ts', 'engine/gbk.ts'],
    ['i18n/index.ts', 'engine/i18n.ts'],
  ].map(([a, b]) => [path.normalize(src(a)).toLowerCase(), src(b)]),
);

const swap = {
  name: 'swap',
  setup(b) {
    b.onResolve({ filter: /^\.\.?\// }, (args) => {
      const base = path.resolve(args.resolveDir, args.path);
      for (const cand of [base, base + '.ts', path.join(base, 'index.ts')]) {
        const hit = SWAP.get(path.normalize(cand).toLowerCase());
        if (hit) return { path: hit };
      }
      return undefined;
    });
    // adapter không được kéo Capacitor / giao diện vào bộ chạy script
    b.onResolve({ filter: /^@capacitor\/|^preact|^@preact\// }, (args) => ({
      errors: [{ text: `engine: không được import ${args.path} (từ ${path.relative(root, args.importer)})` }],
    }));
  },
};

const r = await build({
  entryPoints: [src('engine/entry.ts')],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['import', 'default'],
  minify: true,
  legalComments: 'eof',
  plugins: [swap],
  outfile: out,
  metafile: true,
  logLevel: 'warning',
});
const size = fs.statSync(out).size;
console.log(`engine.js ${(size / 1024).toFixed(0)} KB -> ${path.relative(root, out)}`);
if (process.argv.includes('--meta')) {
  const inputs = Object.entries(r.metafile.inputs).sort((a, b) => b[1].bytes - a[1].bytes);
  for (const [f, i] of inputs.slice(0, 25)) console.log(String(i.bytes).padStart(8), f);
}
