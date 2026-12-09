/* 大模型性能验收：进入切割不卡、自动预览降级、手动预览仍可用 */
import puppeteer from './edge_launch.mjs';   // v2.12：Edge 156 启动器会自己先退出，改用 connect 方案
import http from 'http';
import fs from 'fs';
import path from 'path';

const DIST = path.resolve('dist');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const f = path.join(DIST, u === '/' ? 'index.html' : u);
  if (!f.startsWith(DIST) || !fs.existsSync(f)) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'C:/Windows/Temp/dowel-e2e-' + process.pid,   // 用户自己的 Edge 开着时，不加这个新实例会被接管然后退出
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
await page.setCacheEnabled(false);
const errs = [];
page.on('pageerror', e => errs.push('PAGEERROR ' + e.message.slice(0, 200)));
let pass = 0, fail = 0; const fails = [];
const check = (n, c, x = '') => {
  if (c) { pass++; console.log('  ok  ' + n); }
  else { fail++; fails.push(n + (x ? ' :: ' + x : '')); console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ev = (fn, ...a) => page.evaluate(fn, ...a);

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });

console.log('\n== 载入 72 万面模型 ==');
let t0 = Date.now();
await (await page.$('#fileInput')).uploadFile('testdata/big_perf.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 1, { timeout: 180000 });
await sleep(500);
const tri = await ev(() => window.__dowel.state.parts[0].geometry.index.count / 3);
check('面数 > 60 万（触发降级阈值）', tri > 600000, String(tri));
console.log('   载入耗时', Date.now() - t0, 'ms，面数', tri);

console.log('\n== 进入切割：不应被布尔预览卡住 ==');
t0 = Date.now();
await ev(() => { window.__dowel.unlockStep(2); window.__dowel.setStep(2); window.__dowel.enterSplit(window.__dowel.state.parts[0]); });
await page.waitForFunction(() => !!window.__dowel.splitInfo, { timeout: 60000 });
const enterMs = Date.now() - t0;
check('进入切割 < 3 s', enterMs < 3000, enterMs + ' ms');
console.log('   进入耗时', enterMs, 'ms');

await sleep(600);
check('进入切割不摆切刀', (await ev(() => window.__dowel.splitInfo)).shown === false);
await ev(() => document.querySelector('#btnPickCustom').click());
await sleep(900);
const p1 = await ev(() => window.__dowel.splitPreviewInfo);
check('自动预览被跳过', !!p1 && p1.skipped === true, JSON.stringify(p1));
check('状态行说明已降级', /自动预览已关闭/.test(p1.status), p1.status);
check('手动计算按钮出现', await ev(() => !document.querySelector('#btnSplitPreview').classList.contains('hidden')));

console.log('\n== 拖动手柄/滑块：不应触发重计算 ==');
t0 = Date.now();
for (let i = 0; i < 12; i++) {
  await ev((v) => window.__dowel.moveSplitAlongNormal(v), 0.5);
}
const dragMs = Date.now() - t0;
check('12 次移动 < 2 s', dragMs < 2000, dragMs + ' ms');
check('预览仍处于跳过态', (await ev(() => window.__dowel.splitPreviewInfo)).skipped === true);
console.log('   12 次移动耗时', dragMs, 'ms');

console.log('\n== 手动计算预览：可用且有加载提示 ==');
await ev(() => window.__dowel.setCutter({ radius: 60 }));   // 球半径 50，切刀要盖住整个截面
t0 = Date.now();
await ev(() => document.querySelector('#btnSplitPreview').click());
await page.waitForFunction(() => !window.__dowel.state.busy, { timeout: 120000 });
const manualMs = Date.now() - t0;
const p2 = await ev(() => window.__dowel.splitPreviewInfo);
check('手动预览成功', p2.ok === true && p2.skipped !== true, JSON.stringify(p2.error || p2.status));
check('手动预览判定切断', p2.separated === true, p2.status);
check('手动预览有体积读数', p2.volA > 0 && p2.volB > 0, `${p2.volA} / ${p2.volB}`);
console.log('   手动预览耗时', manualMs, 'ms');

console.log('\n== 第二次手动预览：应命中 Manifold 缓存 ==');
t0 = Date.now();
await ev(() => document.querySelector('#btnSplitPreview').click());
await page.waitForFunction(() => !window.__dowel.state.busy, { timeout: 120000 });
const cachedMs = Date.now() - t0;
check('缓存后更快', cachedMs < manualMs, `${manualMs} -> ${cachedMs} ms`);
console.log('   缓存后耗时', cachedMs, 'ms');

check('全程无 JS 报错', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log(`\n通过 ${pass} / 失败 ${fail}`);
fails.forEach(f => console.log('  FAIL', f));
if (errs.length) console.log('ERRORS', errs.slice(0, 5));
await browser.close();
server.close();
process.exit(fail ? 1 : 0);

