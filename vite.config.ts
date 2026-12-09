import { defineConfig, loadEnv } from 'vite';
import preact from '@preact/preset-vite';
// @ts-ignore: script JS thuần, chỉ chạy khi dev
import { gbDevProxy } from './scripts/dev-proxy.mjs';
// @ts-ignore: script JS thuần
import { piperAssets } from './scripts/piper-assets.mjs';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'GB_DEV_');
  return {
    plugins: [preact(), gbDevProxy(env), piperAssets()],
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
