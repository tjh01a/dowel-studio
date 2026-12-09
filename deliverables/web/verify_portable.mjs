/* 便携包启动校验（v2.27 阶段 7）
 *
 * 验的是「用户拿到 zip 之后能不能打开」，不是「我们的 dist 能不能跑」：
 *   解压 → 用包里的 serve.py 起服务 → 用无头 Edge 打开 → 读到真实版本号 → 画布能出图。
 * 用法：node verify_portable.mjs [zip路径]   不给就取 release/ 里版本号最大的 portable.zip
 */
import puppeteer from './edge_launch.mjs';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const RELEASE = path.join(ROOT, 'release');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function pickZip(arg) {
  if (arg) return path.resolve(arg);
  const zips = fs.readdirSync(RELEASE).filter(f => /_portable\.zip$/.test(f))
    .map(f => ({ f, v: (f.match(/v(\d+\.\d+\.\d+)/) || [])[1] || '0' }))
    .sort((a, b) => a.v.localeCompare(b.v, undefined, { numeric: true }));
  if (!zips.length) throw new Error('release/ 里没有 portable.zip');
  return path.join(RELEASE, zips[zips.length - 1].f);
}

const zip = pickZip(process.argv[2]);
const tmp = path.join(os.tmpdir(), `dowel-portable-${process.pid}`);
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  `Add-Type -AssemblyName System.IO.Compression.FileSystem; ` +
  `[System.IO.Compression.ZipFile]::ExtractToDirectory('${zip}', '${tmp}', [System.Text.Encoding]::UTF8)`],
{ stdio: 'inherit' });

const dirs = fs.readdirSync(tmp).filter(d => fs.statSync(path.join(tmp, d)).isDirectory());
const appDir = dirs.length === 1 ? path.join(tmp, dirs[0]) : tmp;
const hasDist = fs.existsSync(path.join(appDir, 'dist', 'bundle.js'));
const hasServe = fs.existsSync(path.join(appDir, 'serve.py'));
let pass = 0, fail = 0;
const check = (n, c, x = '') => {
  if (c) { pass++; console.log('  ok  ' + n + (x ? '  (' + x + ')' : '')); }
  else { fail++; console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); }
};

console.log(`\n便携包校验：${path.basename(zip)}\n解压到 ${appDir}\n`);
check('解压后是单层目录', dirs.length === 1, dirs.join(','));
check('带 dist/bundle.js', hasDist);
check('带 serve.py 与启动脚本', hasServe &&
  fs.readdirSync(appDir).some(f => f.endsWith('.bat')));
check('带使用说明', fs.readdirSync(appDir).some(f => /README|RELEASE_NOTES/.test(f)));

const port = await freePort();
const py = spawn('python', ['serve.py'], {
  cwd: appDir,
  env: { ...process.env, PORT: String(port), DOWEL_NO_OPEN: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let served = false;
const t0 = Date.now();
/* 用 http.get 而不是 fetch 探活：fetch 不读 body 就丢弃会在 undici 里触发
   `assert(!this.paused)` 把整个进程带走（本机 Node 24 实测）。 */
const probe = (url) => new Promise((resolve) => {
  const req = http.get(url, (r) => { r.resume(); resolve(r.statusCode === 200); });
  req.on('error', () => resolve(false));
  req.setTimeout(1500, () => { req.destroy(); resolve(false); });
});
while (Date.now() - t0 < 20000) {
  if (await probe(`http://127.0.0.1:${port}/`)) { served = true; break; }
  await sleep(200);
}
check('包里的 serve.py 能起服务', served, `端口 ${port}`);
if (!served) console.log('（serve.py 输出：' + String(py.stdout.read() || '').slice(-300) + '）');

if (served) {
  const browser = await puppeteer.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: 'new',
    userDataDir: 'C:/Windows/Temp/dowel-portable-check-' + process.pid,
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1280,900'],
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message.slice(0, 160)));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
  const info = await page.evaluate(() => ({
    version: window.__dowel.version,
    hasCanvas: !!document.querySelector('#c'),
    title: document.title,
    parts: window.__dowel.state.parts.length,
  }));
  check('页面加载出应用（__dowel 在）', !!info.version, `v${info.version}`);
  check('版本号由构建注入（不是 dev）', /^\d+\.\d+\.\d+$/.test(info.version) && info.version !== 'dev', info.version);
  check('画布存在', info.hasCanvas);
  check('标题是销钉工坊', /销钉/.test(info.title), info.title);
  check('启动时没有已加载的模型（干净状态）', info.parts === 0, String(info.parts));
  check('无 JS 报错', errs.length === 0, errs.slice(0, 2).join(' | '));
  await browser.close();
}

try { py.kill('SIGKILL'); } catch (e) { /* 已退出 */ }
await sleep(300);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${fail ? 'FAIL' : 'PASS'}  ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
