/* 构建（v2.27：把 package.json 的版本号注入 bundle，界面与测试都能读到真实版本）
 *
 * 为什么要有 __APP_VERSION__：发布前要能确认「打开的这份 dist 到底是哪个版本」。
 * 只看文件名不算证据（zip 可以改个名字），页面里读到一个被 esbuild 写死的常量才算。
 */
import * as esbuild from 'esbuild';
import fs from 'fs';

fs.mkdirSync('dist', { recursive: true });
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
await esbuild.build({
  entryPoints: { bundle: 'src/main.js', 'joint-worker': 'src/boolean/worker.js' },
  bundle: true,
  format: 'esm',
  outdir: 'dist',
  target: ['chrome100'],
  minify: false,
  legalComments: 'none',
  logLevel: 'info',
  define: { __APP_VERSION__: JSON.stringify(pkg.version || '0.0.0') },
  external: ['node:module', 'node:fs', 'node:path', 'node:url'],
});
fs.copyFileSync('node_modules/manifold-3d/manifold.wasm', 'dist/manifold.wasm');
fs.copyFileSync('index.html', 'dist/index.html');
fs.copyFileSync('style.css', 'dist/style.css');
console.log(`build done · v${pkg.version}`);
