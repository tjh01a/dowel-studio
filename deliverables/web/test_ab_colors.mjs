/* v2.1 A/B 颜色语义回归（自启动静态服务 + headless Edge）
   验证：A 红 / B 蓝、彩色模型选中时关闭顶点色、取消选择恢复原色、
   切割面板红蓝文案、切刀琥珀、生成后保持。运行：node test_ab_colors.mjs */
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
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'C:/Windows/Temp/dowel-e2e-' + process.pid,   // 用户自己的 Edge 开着时，不加这个新实例会被接管然后退出
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1600,1000'],
  defaultViewport: { width: 1440, height: 900 },
});
const page = await browser.newPage();
await page.setCacheEnabled(false);
await page.evaluateOnNewDocument(() => { try { localStorage.clear(); } catch (e) {} });
const errs = [];
page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message.slice(0, 200)));
page.on('console', (m) => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 200)); });

let pass = 0, fail = 0; const fails = [];
const check = (n, c, x = '') => {
  if (c) { pass++; console.log('  ok  ' + n); }
  else { fail++; fails.push(n + (x ? ' :: ' + x : '')); console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ev = (fn, ...a) => page.evaluate(fn, ...a);
const hex = (n) => '#' + n.toString(16).padStart(6, '0');

console.log('\n== C1 设计 token 与文案 ==');
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await sleep(500);

check('--sem-a 是红', await ev(() => getComputedStyle(document.documentElement).getPropertyValue('--sem-a').trim()) === '#e5484d');
check('--sem-b 是蓝', await ev(() => getComputedStyle(document.documentElement).getPropertyValue('--sem-b').trim()) === '#3b82f6');
check('--sem-cut 是琥珀', await ev(() => getComputedStyle(document.documentElement).getPropertyValue('--sem-cut').trim()) === '#f5a623');
check('切割面板有红蓝图例', await ev(() => {
  const el = document.querySelector('.ab-legend');
  if (!el) return false;
  const a = el.querySelector('.cdot.a'), b = el.querySelector('.cdot.b');
  return !!a && !!b && getComputedStyle(a).backgroundColor === 'rgb(229, 72, 77)' &&
    getComputedStyle(b).backgroundColor === 'rgb(59, 130, 246)';
}));
check('选项是「蓝色减去红色」', await ev(() => [...document.querySelectorAll('#carveSide option')].some(o => o.value === 'B' && /蓝色减去红色/.test(o.textContent))));
check('选项是「红色减去蓝色」', await ev(() => [...document.querySelectorAll('#carveSide option')].some(o => o.value === 'A' && /红色减去蓝色/.test(o.textContent))));
check('切刀是琥珀色', await ev(() => window.__dowel.splitDisc.material.color.getHex()) === 0xF5A623, hex(await ev(() => window.__dowel.splitDisc.material.color.getHex())));
check('暴露颜色常量', await ev(() => {
  const c = window.__dowel.COLORS;
  return c && c.a === 0xE5484D && c.b === 0x3B82F6 && c.cut === 0xF5A623;
}));

console.log('\n== C2 彩色 3MF：选中纯红/纯蓝，取消恢复原色 ==');
await (await page.$('#fileInput')).uploadFile('testdata/colored_pair.3mf');
await page.waitForFunction(() => window.__dowel.state.parts.length >= 2, { timeout: 120000 });
await sleep(600);

const before = await ev(() => {
  const parts = window.__dowel.state.parts;
  return parts.map(p => ({
    vc: p.material.vertexColors,
    color: p.material.color.getHex(),
    hasColor: !!p.geometry.attributes.color,
  }));
});
check('彩色件带顶点色属性', before.every(p => p.hasColor));
check('未选时材质使用顶点色', before.every(p => p.vc === true));
check('未选时底色是白（不污染顶点色）', before.every(p => p.color === 0xffffff));

const aSel = await ev(() => {
  const d = window.__dowel;
  d.selectByName(d.state.parts[0].name);
  const p = d.state.a;
  return { name: p.name, color: p.material.color.getHex(), vc: p.material.vertexColors, em: p.material.emissive.getHex() };
});
check('选中 A 关掉顶点色', aSel.vc === false);
check('选中 A 是纯红', aSel.color === 0xE5484D, hex(aSel.color));
check('选中 A 有暗红自发光', aSel.em === 0x3A0A0C, hex(aSel.em));

const bSel = await ev(() => {
  const d = window.__dowel;
  d.selectByName(d.state.parts[1].name, true);
  const p = d.state.b;
  return { color: p.material.color.getHex(), vc: p.material.vertexColors, em: p.material.emissive.getHex() };
});
check('选中 B 关掉顶点色', bSel.vc === false);
check('选中 B 是纯蓝', bSel.color === 0x3B82F6, hex(bSel.color));
check('选中 B 有暗蓝自发光', bSel.em === 0x0A1F3A, hex(bSel.em));

await ev(() => document.querySelector('#btnClearA').click());
await sleep(300);
const restored = await ev(() => window.__dowel.state.parts.map(p => ({
  vc: p.material.vertexColors, color: p.material.color.getHex(),
})));
check('取消选择恢复顶点色', restored.every(p => p.vc === true));
check('取消选择底色回白', restored.every(p => p.color === 0xffffff));
check('取消选择清空 A/B', await ev(() => !window.__dowel.state.a && !window.__dowel.state.b));

console.log('\n== C3 无色 STL：选中红/蓝，取消回灰 ==');
await (await page.$('#fileInput')).uploadFile('testdata/part_11.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 1, { timeout: 120000 });
await sleep(500);

const grayBefore = await ev(() => {
  const p = window.__dowel.state.parts[0];
  return { vc: p.material.vertexColors, color: p.material.color.getHex(), hasColor: !!p.geometry.attributes.color };
});
check('无色件没有顶点色属性', grayBefore.hasColor === false);
check('无色件未选是基础灰', grayBefore.color === 0x9AA4B2, hex(grayBefore.color));

const grayA = await ev(() => {
  const d = window.__dowel;
  d.selectByName(d.state.parts[0].name);
  return { color: d.state.a.material.color.getHex(), vc: d.state.a.material.vertexColors };
});
check('无色件选中 A 是红', grayA.color === 0xE5484D, hex(grayA.color));
check('无色件选中 A 不用顶点色', grayA.vc === false);

await ev(() => document.querySelector('#btnClearA').click());
await sleep(250);
check('无色件取消选择回灰', await ev(() => window.__dowel.state.parts[0].material.color.getHex()) === 0x9AA4B2);

console.log('\n== C4 生成后保持 A 红 B 蓝 ==');
await (await page.$('#fileInput')).uploadFile('testdata/part_11.stl', 'testdata/part_2.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
await sleep(500);
await ev(() => {
  const d = window.__dowel;
  d.selectByName('part_11');
  if (d.state.a?.name !== 'part_11') d.selectByName('part_11');
  d.selectByName('part_2', true);
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await sleep(400);
await page.click('#btnStep3'); await sleep(300);
await page.click('#btnStep4'); await sleep(300);
await ev(() => window.__dowel.generate());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000 });
await sleep(600);

const gen = await ev(() => ({
  aColor: window.__dowel.state.a.material.color.getHex(),
  bColor: window.__dowel.state.b.material.color.getHex(),
  aVc: window.__dowel.state.a.material.vertexColors,
  bVc: window.__dowel.state.b.material.vertexColors,
  dowels: window.__dowel.state.dowels.length,
}));
check('生成后 A 仍红', gen.aColor === 0xE5484D, hex(gen.aColor));
check('生成后 B 仍蓝', gen.bColor === 0x3B82F6, hex(gen.bColor));
check('生成后 A/B 仍不使用顶点色', gen.aVc === false && gen.bVc === false);
check('生成后销钉仍在', gen.dowels >= 1, String(gen.dowels));

console.log('\n== C5 撤销后颜色状态 ==');
await page.click('#btnUndo'); await sleep(500);
const undo = await ev(() => ({
  aColor: window.__dowel.state.a.material.color.getHex(),
  bColor: window.__dowel.state.b.material.color.getHex(),
  hist: window.__dowel.state.history.length,
}));
check('撤销后 A 仍红', undo.aColor === 0xE5484D, hex(undo.aColor));
check('撤销后 B 仍蓝', undo.bColor === 0x3B82F6, hex(undo.bColor));
check('撤销后历史清空', undo.hist === 0);

check('全程无 JS 报错', errs.length === 0, errs[0]);

console.log(`\n通过 ${pass} / 失败 ${fail}`);
if (fail) { console.log(fails.map(f => '  FAIL ' + f).join('\n')); process.exitCode = 1; }
await browser.close();
server.close();

