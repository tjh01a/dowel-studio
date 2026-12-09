/* v2.5 回归：整件切割改成「先选切法」的两条路
   用户诉求（5 张截图）：
   ① 进界面先给两个选项：自定义切刀 / 画圈切刀；
   ② 自定义切刀像建模软件那样 移动/旋转/缩放 摆切面，微调里能换形状（圆/正方形/六边形）；
   ③ 画圈切刀只留 1 画圈 → 2 用这一圈定切面 → 3 微调 → 4 确认切割，其余全部隐藏。
   运行：node test_split_flow.mjs（自起静态服务 + 无头 Edge） */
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
page.on('pageerror', e => errs.push('PAGEERROR ' + e.message.slice(0, 240)));
page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 240)); });

let pass = 0, fail = 0; const fails = [];
const check = (n, c, x = '') => {
  if (c) { pass++; console.log('  ok  ' + n + (x ? '  (' + x + ')' : '')); }
  else { fail++; fails.push(n + (x ? ' :: ' + x : '')); console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ev = (fn, ...a) => page.evaluate(fn, ...a);
const vis = (sel) => ev((s) => {
  const el = document.querySelector(s);
  if (!el) return null;
  return !el.classList.contains('hidden') && el.getBoundingClientRect().height > 0;
}, sel);
const click = (sel) => ev((s) => document.querySelector(s).click(), sel);

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await (await page.$('#fileInput')).uploadFile('testdata/part_11.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 1, { timeout: 120000 });
await sleep(500);

console.log('\n== V1 进来先给两个选项，其它全收起来 ==');
await ev(() => { window.__dowel.unlockStep(2); window.__dowel.setStep(2); window.__dowel.enterSplit(window.__dowel.state.parts[0]); });
await sleep(400);
check('V1 两张切法卡片都在', (await vis('#btnPickCustom')) === true && (await vis('#btnPickRing')) === true);
check('V1 自定义块还没出现', (await vis('#splitCustom')) === false);
check('V1 画圈块还没出现', (await vis('#splitRingBox')) === false);
check('V1 微调先不出现', (await vis('#splitFine')) === false);
check('V1 确认切割先不出现', (await vis('#splitActions')) === false);
check('V1 切刀没摆出来', (await ev(() => window.__dowel.splitInfo)).shown === false);
check('V1 流程状态为空', (await ev(() => window.__dowel.splitInfo)).flow === null);

console.log('\n== V2 选「自定义切刀」：建模式手柄 + 微调 ==');
await click('#btnPickCustom');
await sleep(400);
check('V2 卡片收起', (await vis('#splitPick')) === false);
check('V2 摆切刀块出现', (await vis('#splitCustom')) === true);
check('V2 三个手柄模式都在', await ev(() => document.querySelectorAll('#gizmoMode button').length === 3));
check('V2 有「缩放」', await ev(() => !!document.querySelector('#gizmoMode button[data-mode="scale"]')));
check('V2 切刀已摆出', (await ev(() => window.__dowel.splitInfo)).shown === true);
check('V2 微调出现', (await vis('#splitFine')) === true);
check('V2 结果块先不出现（还没动刀）', (await vis('#splitResult')) === false);
check('V2 确认切割出现', (await vis('#splitActions')) === true);
check('V2 流程标记 custom', (await ev(() => window.__dowel.splitInfo)).flow === 'custom');
check('V2 步骤号 1/2/3', await ev(() => ['#noGizmo', '#noFine', '#noOk'].map(s => document.querySelector(s).textContent).join('')) === '123');

console.log('\n== V3 缩放手柄：越拉刀越大，且两个轴一起变 ==');
const r0 = (await ev(() => window.__dowel.splitInfo)).radius;
const r1 = await ev(() => window.__dowel.dragScale(1.5));
const dbg1 = await ev(() => window.__dowel.cutShapeDebug);
check('V3 半径变大', r1 > r0 * 1.2, `${r0} -> ${r1}`);
check('V3 两轴同步（没被拉成椭圆）', Math.abs(dbg1.discScale[0] - dbg1.discScale[1]) < 0.02, JSON.stringify(dbg1.discScale));
check('V3 半径滑块跟着走', Math.abs(await ev(() => +document.querySelector('#splitRadius').value) - r1) < 0.6);
const r2 = await ev(() => window.__dowel.dragScale(0.5));
check('V3 往回拉能变小', r2 < r1 * 0.8, `${r1} -> ${r2}`);
check('V3 动过刀之后结果块出现', (await vis('#splitResult')) === true);

console.log('\n== V4 形状：圆 / 正方形 / 六边形 ==');
const shapeCase = {
  disc: { chip: 'disc', verts: 73, ring: 72 },
  square: { chip: 'square', verts: 5, ring: 4 },
  hex: { chip: 'hex', verts: 7, ring: 6 },
};
for (const [k, c] of Object.entries(shapeCase)) {
  await click(`#cutShape button[data-shape="${c.chip}"]`);
  await sleep(200);
  const d = await ev(() => window.__dowel.cutShapeDebug);
  check(`V4 ${k} 形状生效`, d.shape === k, d.shape);
  check(`V4 ${k} 切面片顶点数 ${c.verts}`, d.discVerts === c.verts, String(d.discVerts));
  check(`V4 ${k} 边环点数 ${c.ring}`, d.ringVerts === c.ring, String(d.ringVerts));
  check(`V4 ${k} 按钮高亮`, await ev((s) => document.querySelector(`#cutShape button[data-shape="${s}"]`).classList.contains('on'), c.chip));
}

console.log('\n== V5 换成「画圈切刀」：只留画圈该看的 ==');
await click('#btnBackPick');
await sleep(250);
check('V5 回到选择卡片', (await vis('#splitPick')) === true);
await click('#btnPickRing');
await sleep(300);
check('V5 画圈块出现', (await vis('#splitRingBox')) === true);
check('V5 自定义块收起', (await vis('#splitCustom')) === false);
check('V5 切刀收起（别挡画笔）', (await ev(() => window.__dowel.splitInfo)).shown === false);
check('V5 微调不出现', (await vis('#splitFine')) === false);
check('V5 确认切割不出现', (await vis('#splitActions')) === false);
check('V5 第二步还没出现', (await vis('#ringDoneBox')) === false);
check('V5 只剩「开始画圈」一个按钮', (await vis('#btnRing')) === true);
check('V5 步骤号 1/2/3/4', await ev(() => ['#noRing', '#noDone', '#noFine', '#noOk'].map(s => document.querySelector(s).textContent).join('')) === '1234');

console.log('\n== V6 开始画圈 → 正在画圈横幅 + 定切面 ==');
await click('#btnRing');
await sleep(300);
check('V6 进入画圈态', (await ev(() => window.__dowel.ringState)).active === true);
check('V6 横幅出现', (await vis('#ringBanner')) === true);
check('V6 开始画圈按钮收起', (await vis('#btnRing')) === false);
check('V6 还没画时定切面不可用', (await vis('#btnRingDone')) === false);
check('V6 画圈期间微调仍然藏住', (await vis('#splitFine')) === false);

const box = await ev(() => { const r = document.querySelector('#c').getBoundingClientRect(); return { w: r.width, h: r.height }; });
const poly = [];
for (let i = 0; i <= 40; i++) {
  const a = i / 40 * Math.PI * 2;
  poly.push({ x: box.w / 2 + Math.cos(a) * 62, y: box.h / 2 + Math.sin(a) * 62 });
}
await ev((p) => window.__dowel.ringStroke(p), poly);
await sleep(1400);
const ringInfo = await ev(() => window.__dowel.ringInfo);
check('V6 圈能拟合出切面', !!(ringInfo && ringInfo.ok), JSON.stringify(ringInfo && ringInfo.ok));
check('V6 定切面按钮出现', (await vis('#btnRingDone')) === true);
check('V6 横幅里报了笔数', /已画 1 笔/.test(await ev(() => document.querySelector('#ringBanner').textContent)));
check('V6 画圈期间仍不显示微调', (await vis('#splitFine')) === false);
check('V6 画圈期间仍不显示确认切割', (await vis('#splitActions')) === false);

console.log('\n== V7 用这一圈定切面 → 微调 / 结果 / 确认出现 ==');
await click('#btnRingDone');
await sleep(1600);
check('V7 退出画圈态', (await ev(() => window.__dowel.ringState)).active === false);
check('V7 横幅收起', (await vis('#ringBanner')) === false);
check('V7 第二步块收起', (await vis('#ringDoneBox')) === false);
check('V7 微调出现', (await vis('#splitFine')) === true);
check('V7 结果出现', (await vis('#splitResult')) === true);
check('V7 确认切割出现', (await vis('#splitActions')) === true);
check('V7 切刀摆出来了', (await ev(() => window.__dowel.splitInfo)).shown === true);
check('V7 状态行说切得开', /切成/.test(await ev(() => document.querySelector('#splitStatus').textContent)),
  await ev(() => document.querySelector('#splitStatus').textContent));

console.log('\n== V8 画圈这条路直接确认切割 ==');
await click('#btnSplitOk');
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
await sleep(900);
check('V8 零件 +1', (await ev(() => window.__dowel.state.parts.length)) === 2);
check('V8 撤销栈 +1', (await ev(() => window.__dowel.splitUndoDepth)) === 1);
await ev(() => window.__dowel.undoSplit());
await sleep(700);
check('V8 撤销回 1 件', (await ev(() => window.__dowel.state.parts.length)) === 1);

console.log('\n== V9 自定义切刀 + 六边形 + 一刀切到底 → 真切开 ==');
await ev(() => { window.__dowel.unlockStep(2); window.__dowel.setStep(2); window.__dowel.enterSplit(window.__dowel.state.parts[0]); });
await sleep(300);
await click('#btnPickCustom');
await sleep(300);
await click('#cutShape button[data-shape="hex"]');
await sleep(250);
await ev(() => { const c = document.querySelector('#chkWholeCut'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); });
await sleep(600);
const v9 = await ev(() => window.__dowel.splitInfo);
check('V9 一刀切到底把半径拉满', Math.abs(v9.radius - v9.diag) < 0.6, `${v9.radius} / ${v9.diag}`);
check('V9 形状仍是六边形', v9.shape === 'hex', v9.shape);
await ev(() => window.__dowel.runSplitPreviewNow());
await sleep(400);
check('V9 能切断', (await ev(() => window.__dowel.splitPreviewInfo)).separated === true);
await click('#btnSplitOk');
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
await sleep(700);
check('V9 六边形真的切成两件', (await ev(() => window.__dowel.state.parts.length)) === 2);
await ev(() => window.__dowel.undoSplit());
await sleep(700);

console.log('\n== V10 取消退出，面板收干净 ==');
await ev(() => { window.__dowel.unlockStep(2); window.__dowel.setStep(2); window.__dowel.enterSplit(window.__dowel.state.parts[0]); });
await sleep(300);
await click('#btnPickRing');
await sleep(200);
await click('#btnRing');
await sleep(250);
await click('#btnSplitCancel');
await sleep(300);
check('V10 退出时画圈已结束', (await ev(() => window.__dowel.ringState)).active === false);
check('V10 面板收起', (await ev(() => document.querySelector('#splitPanel').classList.contains('hidden'))) === true);
check('V10 切刀清空', (await ev(() => window.__dowel.splitInfo)) === null);

check('全程无 JS 报错', errs.length === 0, errs.slice(0, 3).join(' | '));

console.log(`\n通过 ${pass} / 失败 ${fail}`);
fails.forEach(f => console.log('  FAIL', f));
if (errs.length) console.log('ERRORS:', errs.slice(0, 6));
await browser.close();
server.close();
process.exit(fail ? 1 : 0);

