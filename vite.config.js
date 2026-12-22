import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

function copyManifoldWasm() {
  return {
    name: 'copy-manifold-wasm',
    buildStart() {
      const src = path.resolve('node_modules/manifold-3d/manifold.wasm');
      const pub = path.resolve('public');
      if (fs.existsSync(src)) {
        fs.mkdirSync(pub, { recursive: true });
        fs.copyFileSync(src, path.join(pub, 'manifold.wasm'));
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [copyManifoldWasm()],
  optimizeDeps: {
    exclude: ['manifold-3d'],
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 0,
  },
});
