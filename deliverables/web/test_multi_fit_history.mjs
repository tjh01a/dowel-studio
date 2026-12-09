/* v2.6 历史/撤销回归：额外件被削 → 撤销能把它的几何还原
   用 testdata 里真实的三件：A part_14（身体）/ B part_2（手臂）/ extra part_11（穿进手臂的另一件）
   运行：node test_multi_fit_history.mjs */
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
page.on('pageerror', e => errs.push(e.message.slice(0, 200)));
const ev = (fn, ...a) => page.evaluate(fn, ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { pass++; console.log('  ok  ' + n + (x ? '  (' + x + ')' : '')); } else { fail++; console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); } };

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await (await page.$('#fileInput')).uploadFile('testdata/part_14.stl', 'testdata/part_2.stl', 'testdata/part_11.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 3, { timeout: 180000 });
await sleep(800);

console.log('\n== H1 选 A/B，勾上第三件 ==');
await ev(() => { const d = window.__dowel; d.selectByName('part_14', false); d.selectByName('part_2', true); });
await page.waitForFunction(() => window.__dowel.state.info || /没有接触面/.test(document.querySelector('#selectionHud').textContent), { timeout: 120000 });
check('找到接触面', await ev(() => !!window.__dowel.state.info), await ev(() => document.querySelector('#selectionHud').textContent.replace(/\s+/g, ' ').trim().slice(0, 50)));
const ovBefore = await ev(() => window.__dowel.overlapOf('part_11', 'part_2'));
check('第三件与手臂本来相交', ovBefore > 1, ovBefore.toFixed(2));

console.log('\n== H2 生成：第三件被削 ==');
await ev(() => {
  const d = window.__dowel;
  const cs = document.querySelector('#carveSide'); cs.value = 'A'; cs.dispatchEvent(new Event('change', { bubbles: true }));
  d.unlockStep(4); d.setStep(3); d.multiFit(['part_11']);
});
await sleep(300);
await ev(() => { const b = document.querySelector('#btnGenerate'); b.disabled = false; b.click(); });
await page.waitForFunction(() => !!window.__dowel.lastFit || document.querySelector('#toast').className.indexOf('err') >= 0, { timeout: 180000, polling: 300 });
const fit = await ev(() => window.__dowel.lastFit);
check('生成成功', !!fit && fit.count >= 1, fit ? JSON.stringify(fit.extras) : String(await ev(() => document.querySelector('#toast').textContent)));
check('第三件被削掉体积', !!fit && fit.extras.some(e => e.name === 'part_11' && e.removed > 1), fit ? fit.extras.map(e => e.name + ':' + e.removed.toFixed(1)).join(' ') : '');
const ovAfter = await ev(() => window.__dowel.overlapOf('part_11', 'part_2'));
check('生成后不相交', ovAfter < 0.5, ovAfter.toFixed(3));
const row = await ev(() => [...document.querySelectorAll('.history-row')].map(x => x.textContent.replace(/\s+/g, ' ').trim()));
check('历史行标了＋1 件让位', row.some(t => /＋1 件让位/.test(t)), row.join(' | ').slice(0, 80));

console.log('\n== H3 撤销：第三件几何要还原 ==');
await ev(() => { const b = document.querySelector('#btnUndo'); b.disabled = false; b.click(); });
await sleep(1500);
const ovBack = await ev(() => window.__dowel.overlapOf('part_11', 'part_2'));
check('撤销后恢复原状（又与手臂相交）', ovBack > 1, ovBack.toFixed(2));
check('销钉已移除', await ev(() => window.__dowel.state.dowels.length === 0));
check('历史已清空', await ev(() => window.__dowel.state.history.length === 0));

check('全程无 JS 报错', errs.length === 0, errs.slice(0, 2).join(' | '));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
await browser.close();
server.close();
process.exit(fail ? 1 : 0);

