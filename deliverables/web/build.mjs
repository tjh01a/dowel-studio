import * as esbuild from 'esbuild';
import fs from 'fs';
fs.mkdirSync('dist', { recursive: true });
await esbuild.build({
  entryPoints: ['src/main.js'],
  bundle: true,
  format: 'esm',
  outfile: 'dist/bundle.js',
  target: ['chrome100'],
  minify: false,
  legalComments: 'none',
  logLevel: 'info',
  external: ['node:module', 'node:fs', 'node:path', 'node:url'],
});
fs.copyFileSync('node_modules/manifold-3d/manifold.wasm', 'dist/manifold.wasm');
fs.copyFileSync('index.html', 'dist/index.html');
fs.copyFileSync('style.css', 'dist/style.css');
console.log('build done');
