import { defineConfig, loadEnv } from 'vite';
import preact from '@preact/preset-vite';
// @ts-ignore: script JS thuần, chỉ chạy khi dev
import { gbDevProxy } from './scripts/dev-proxy.mjs';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'GB_DEV_');
  return {
    plugins: [
      preact(),
      gbDevProxy(env),
      // onnxruntime-web .wasm (~15 MB) không đóng trong app: worker nạp bằng wasmBinary (tải cùng model HachimiMT, mt.worker.ts)
      {
        name: 'gb-drop-ort-wasm',
        apply: 'build',
        generateBundle(_o: unknown, bundle: Record<string, unknown>) {
          for (const k of Object.keys(bundle)) if (/ort-wasm[^/]*\.wasm$/.test(k)) delete bundle[k];
        },
      },
    ],
    base: './',
    build: {
      outDir: 'dist',
      target: 'es2022',
      sourcemap: false,
      chunkSizeWarningLimit: 1500,
    },
    worker: { format: 'es' },
    server: { port: 5173, host: true },
  };
});
