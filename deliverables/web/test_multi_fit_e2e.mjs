/* v2.6 真实模型验收：手臂当刀，身体 + 翅膀一起被手臂让位
   （对应截图里的 A part_14 身体 / B part_2 手臂；12/6 实测穿进手臂的件：
     part_3 999 / part_4 119 / part_11 94 / part_8 23 mm³）
   用法：node test_multi_fit_e2e.mjs [模型路径]
   流程：载入 → 选 A/B → 勾这 4 件 → 生成 → 复核互嵌 → 截图 */
import puppeteer from './edge_launch.mjs';   // v2.12：Edge 156 启动器会自己先退出，改用 connect 方案
import http from 'http';
import fs from 'fs';
import path from 'path';

const MODEL = process.argv[2] || 'C:/Users/10104/Downloads/hZm-Vyft11gS4Csri1dbK.fbx';
/* v2.12：这条 e2e 要那个「15 件 / 253 万面」的真实模型，它不在仓库里。
   夹具不在了就明确说「跳过」，不要 uploadFile 一个不存在的路径然后干等 10 分钟超时——
   那种红叉会让人以为是代码坏了。有模型时照旧跑全流程：
     node test_multi_fit_e2e.mjs D:\path\to\model.fbx */
if (!fs.existsSync(MODEL)) {
  console.log(`SKIP  夹具缺失：${MODEL}`);
  console.log('  这条要 15 件真实模型（253 万面）才测得动，仓库里没有。把模型路径作为参数传进来即可重跑。');
  console.log('跳过（不算通过，也不算失败）');
  process.exit(0);
}
const EXTRAS = ['part_3', 'part_4', 'part_11', 'part_8'];
const BEFORE = { part_3: 998.95, part_4: 119.46, part_11: 93.53, part_8: 22.65 };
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
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 300)));
page.on('console', m => { const t = m.text(); if (/Error|error|失败|切不出/.test(t)) console.log('[console]', t.slice(0, 300)); });
const ev = (fn, ...a) => page.evaluate(fn, ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { pass++; console.log('  ok  ' + n + (x ? '  (' + x + ')' : '')); } else { fail++; console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); } };

const t0 = Date.now();
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await (await page.$('#fileInput')).uploadFile(MODEL);
await page.waitForFunction(() => window.__dowel.state.parts.length > 2, { timeout: 600000, polling: 1000 });
await sleep(1200);
console.log(`模型载入 ${((Date.now() - t0) / 1000).toFixed(1)} s，共 ${await ev(() => window.__dowel.state.parts.length)} 件`);

const A = 'part_14', B = 'part_2';
await ev((a, b) => { const d = window.__dowel; d.selectByName(a, false); d.selectByName(b, true); }, A, B);
await page.waitForFunction(() => window.__dowel.state.info || /没有接触面/.test(document.querySelector('#selectionHud').textContent), { timeout: 120000, polling: 300 });
const sel = await ev(() => ({ info: !!window.__dowel.state.info, hud: document.querySelector('#selectionHud').textContent.replace(/\s+/g, ' ').trim() }));
console.log('接口：', sel.hud);
check('A part_14 / B part_2 找到接触面', sel.info, sel.hud.slice(0, 60));

/* 身体被手臂削（carveSide=A），勾上穿进手臂的 4 件一起让位 */
await ev(() => {
  const d = window.__dowel;
  const cs = document.querySelector('#carveSide');
  cs.value = 'A'; cs.dispatchEvent(new Event('change', { bubbles: true }));
  d.unlockStep(4); d.setStep(3);
});
await sleep(300);
const picked = await ev((names) => {
  const got = window.__dowel.multiFit(names);
  return { got, hint: window.__dowel.multiFitState.hint, sum: document.querySelector('#multiFitSum').textContent };
}, EXTRAS);
console.log('勾上：', picked.got.join(', '), '｜', picked.sum);
check('列表勾上了 4 件', picked.got.length === EXTRAS.length, picked.got.join(','));
check('提示写明给 A part_14（被手臂削的那件）让位', /A part_14/.test(picked.hint), picked.hint.slice(0, 40));
await sleep(400);
/* 截图 1：展开高级选项，露出「一起让位」的勾选列表 */
await ev(() => {
  const box = document.querySelector('#advBox');
  if (box) box.open = true;
  const el = document.querySelector('#multiFitBox');
  if (el) el.scrollIntoView({ block: 'center' });
});
await sleep(600);
await page.screenshot({ path: 'docs/shots/v26_multi_fit.png' });

console.log('开始生成…');
const t1 = Date.now();
await ev(() => { const b = document.querySelector('#btnGenerate'); b.disabled = false; b.click(); });
let okGen = true;
try {
  await page.waitForFunction(() => !!window.__dowel.lastFit
    || (document.querySelector('#toast').className.indexOf('err') >= 0 && document.querySelector('#toast').textContent.length > 0),
    { timeout: 240000, polling: 500 });
} catch (e) { okGen = false; }
const gen = await ev(() => ({
  fit: window.__dowel.lastFit, busy: window.__dowel.state.busy,
  toast: document.querySelector('#toast').textContent.replace(/\s+/g, ' ').trim(),
  hud: document.querySelector('#selectionHud').textContent.replace(/\s+/g, ' ').trim(),
}));
console.log(`生成 ${((Date.now() - t1) / 1000).toFixed(1)} s｜busy=${gen.busy}｜提示=${gen.toast}`);
if (!gen.fit || !gen.fit.extras.length) {
  check('生成成功', false, gen.toast || gen.hud.slice(0, 80));
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  await browser.close(); server.close(); process.exit(1);
}
console.log('结果：', JSON.stringify(gen.fit));
check('生成成功且有销钉', gen.fit.count >= 1, String(gen.fit.count));
const done = gen.fit.extras.filter(e => e.removed > 0.01);
check('4 件都被削掉体积', done.length === EXTRAS.length, gen.fit.extras.map(e => `${e.name}:${e.removed.toFixed(1)}${e.error ? '(' + e.error + ')' : ''}`).join(' '));
const sumBefore = Object.values(BEFORE).reduce((a, b) => a + b, 0);
check('削掉总量与原来的互嵌相当', Math.abs(gen.fit.extrasCarved - sumBefore) / sumBefore < 0.25,
  `${sumBefore.toFixed(1)} → ${gen.fit.extrasCarved.toFixed(1)}`);
check('HUD 写明另有 4 件一起让位', /另有 4 件一起让位/.test(gen.hud), gen.hud.slice(-32));
const card = await ev(() => { const el = document.querySelector('#resultCard'); return el && !el.classList.contains('hidden') ? el.textContent.replace(/\s+/g, ' ').trim() : ''; });
check('结果卡片有让位说明', /一起让位/.test(card), card.slice(0, 100));

/* 复核：抽两件量互嵌应归零 */
const ov = await ev((names, b) => names.map(x => ({ name: x, v: window.__dowel.overlapOf(x, b) })), ['part_11', 'part_4'], B);
for (const o of ov) console.log(`  生成后 ${o.name} 穿进 ${B} ${o.v.toFixed(3)} mm³`);
check('翅膀与手臂不再相交', ov.every(o => o.v < 0.5), ov.map(o => `${o.name}:${o.v.toFixed(2)}`).join(' '));

/* 截图 2：全模型视角，看翅膀已经被手臂削出缺口 */
await ev(() => { window.__dowel.setIsolate(false); window.__dowel.orbitTo(20, 14, 330); });
await sleep(1200);
await page.screenshot({ path: 'docs/shots/v26_multi_done.png' });
console.log('截图：docs/shots/v26_multi_fit.png / v26_multi_done.png');

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
await browser.close();
server.close();
process.exit(fail ? 1 : 0);

