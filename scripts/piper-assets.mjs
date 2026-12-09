// Đóng gói các file chạy giọng đọc Piper trên máy vào /piper/ (dev: phục vụ thẳng từ node_modules; build: chép vào dist/piper/):
//   - piper_phonemize.wasm/.data: espeak-ng (phiên âm văn bản -> mã âm vị của Piper), mọi ngôn ngữ
// (lõi WebAssembly của onnxruntime-web do Vite tự đóng gói cùng worker)
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const FILES = {
  'piper_phonemize.wasm': 'node_modules/@diffusionstudio/piper-wasm/build/piper_phonemize.wasm',
  'piper_phonemize.data': 'node_modules/@diffusionstudio/piper-wasm/build/piper_phonemize.data',
};
const TYPES = { wasm: 'application/wasm', data: 'application/octet-stream', mjs: 'text/javascript' };

export function piperAssets() {
  return {
    name: 'gb-piper-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/piper\/([^?#]+)/.exec(req.url || '');
        const src = m && FILES[m[1]];
        if (!src || !existsSync(src)) return next();
        res.setHeader('Content-Type', TYPES[m[1].split('.').pop()] || 'application/octet-stream');
        res.end(readFileSync(src));
      });
    },
    generateBundle() {
      for (const [name, src] of Object.entries(FILES)) this.emitFile({ type: 'asset', fileName: join('piper', name).replace(/\\/g, '/'), source: readFileSync(src) });
    },
  };
}
