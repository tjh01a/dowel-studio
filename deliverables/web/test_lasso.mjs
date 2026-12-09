/* v1.3 圈选定面语义（自启动静态服务 + headless Edge）
   用带关节的 T 形件验证：圈手臂 → 横切；圈躯干 → 平行屏幕；各朝向选项的法线是否符合预期。
   运行：node test_lasso.mjs */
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
page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 200)); });

let pass = 0, fail = 0; const fails = [];
const check = (n, c, x = '') => {
  if (c) { pass++; console.log('  ok  ' + n); }
  else { fail++; fails.push(n + (x ? ' :: ' + x : '')); console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ev = (fn, ...a) => page.evaluate(fn, ...a);

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await (await page.$('#fileInput')).uploadFile('testdata/joint_T.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 1, { timeout: 120000 });
await sleep(700);
await ev(() => { window.__dowel.unlockStep(2); window.__dowel.setStep(2); window.__dowel.enterSplit(window.__dowel.state.parts[0]); });
await sleep(500);

/* 把世界坐标点投到画布坐标 */
const scr = (x, y, z) => ev((x, y, z) => {
  const d = window.__dowel;
  const V = d.camera.position.constructor;
  const p = new V(x, y, z).project(d.camera);
  const r = document.querySelector('#c').getBoundingClientRect();
  return { x: (p.x * 0.5 + 0.5) * r.width, y: (-p.y * 0.5 + 0.5) * r.height };
}, x, y, z);
const circle = (c, R, n = 40) => {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = i / n * Math.PI * 2;
    out.push([c.x + Math.cos(a) * R, c.y + Math.sin(a) * R]);
  }
  return out;
};
const setOrient = async (v) => {
  await page.select('#splitOrient', v);
  await sleep(80);
};

console.log('\n== 圈手臂（细长）→ 自动判为横切肢体 ==');
const armC = await scr(28, 0, 10);
await setOrient('auto');
await ev((p) => window.__dowel.lassoSelect(p), circle(armC, 46));
await sleep(300);
let r = await ev(() => ({ s: window.__dowel.splitInfo, l: window.__dowel.lassoInfo }));
check('自动 → limb', r.l.mode === 'limb', JSON.stringify(r.l));
check('法线 ≈ 手臂轴向 X', Math.abs(r.s.normal[0]) > 0.9, JSON.stringify(r.s.normal));
check('细长比 ≥ 1.5', r.l.elong >= 1.5, String(r.l.elong));
check('圆心落在手臂轴线附近（y≈0）', Math.abs(r.s.point[1]) < 0.6, String(r.s.point[1]));
check('圆心落在手臂轴线附近（z≈10）', Math.abs(r.s.point[2] - 10) < 0.6, String(r.s.point[2]));
check('半径略大于手臂半径 5', r.s.radius > 5 && r.s.radius < 8, String(r.s.radius));
await ev(() => window.__dowel.runSplitPreviewNow());
await sleep(250);
r = await ev(() => window.__dowel.splitPreviewInfo);
check('能切断', r.separated === true, r.status);
const vTorso = Math.PI * 100 * 60;
check('躯干体积未变', Math.max(r.volA, r.volB) > vTorso * 0.98, `${Math.max(r.volA, r.volB)} vs ${vTorso}`);

console.log('\n== 圈头部（团块）→ 自动退回平行屏幕 ==');
const headC = await scr(0, 0, 34);
await setOrient('auto');
await ev((p) => window.__dowel.lassoSelect(p), circle(headC, 34));
await sleep(300);
r = await ev(() => ({ s: window.__dowel.splitInfo, l: window.__dowel.lassoInfo, cd: window.__dowel.cameraDir }));
check('自动 → screen', r.l.mode === 'screen', JSON.stringify(r.l));
check('法线 ≈ 视线反方向', Math.abs(r.s.normal[0] + r.cd[0]) < 0.05 && Math.abs(r.s.normal[1] + r.cd[1]) < 0.05 && Math.abs(r.s.normal[2] + r.cd[2]) < 0.05,
  `${JSON.stringify(r.s.normal)} vs ${JSON.stringify(r.cd)}`);
check('团块不判细长也不判扁平', r.l.elong < 1.5, `elong=${r.l.elong}`);

console.log('\n== 朝向选项：横切肢体 / 平行屏幕 / 竖直 / 水平 / 贴合该面 ==');
for (const [orient, label, test] of [
  ['limb', '横切肢体', n => Math.abs(n[0]) > 0.9],
  ['screen', '平行屏幕', n => Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) < 1e-3],
  ['vertical', '竖直', n => Math.abs(n[2]) < 0.05],
  ['horizontal', '水平', n => Math.abs(n[2]) > 0.999],
  ['face', '贴合该面', n => Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) < 1e-3],
]) {
  await setOrient(orient);
  await ev((p) => window.__dowel.lassoSelect(p), circle(armC, 46));
  await sleep(250);
  const o = await ev(() => ({ s: window.__dowel.splitInfo, l: window.__dowel.lassoInfo }));
  check(`${label}：记录的模式正确`, o.l.mode === orient, JSON.stringify(o.l));
  check(`${label}：法线符合预期`, test(o.s.normal), JSON.stringify(o.s.normal));
}

console.log('\n== 圈在空处 → 明确提示，不乱摆切刀 ==');
const geo = () => ev(() => {
  const s = window.__dowel.splitInfo;
  return JSON.stringify({ n: s.normal, p: s.point, r: s.radius });
});
const before = await geo();
await setOrient('auto');
await ev((p) => window.__dowel.lassoSelect(p), circle({ x: 40, y: 40 }, 30));
await sleep(300);
const after = await geo();
check('切刀没有被乱改', before === after, before + ' vs ' + after);

console.log('\n== 圈太小（点数不足）→ 静默忽略 ==');
await ev((p) => window.__dowel.lassoSelect(p), [[500, 500], [505, 500], [505, 505]]);
await sleep(200);
check('切刀不变', (await geo()) === after);

console.log('\n== Esc 取消圈选 ==');
await ev(() => window.__dowel.startLasso());
await sleep(150);
check('进入圈选态', (await ev(() => window.__dowel.lassoState)).active === true);
await page.keyboard.press('Escape');
await sleep(200);
check('Esc 后退出圈选态', (await ev(() => window.__dowel.lassoState)).active === false);

check('全程无 JS 报错', errs.length === 0, errs.slice(0, 3).join(' | '));

console.log(`\n通过 ${pass} / 失败 ${fail}`);
fails.forEach(f => console.log('  FAIL', f));
if (errs.length) console.log('ERRORS:', errs.slice(0, 6));
await browser.close();
server.close();
process.exit(fail ? 1 : 0);

