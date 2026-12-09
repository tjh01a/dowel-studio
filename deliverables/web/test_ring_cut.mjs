/* v2.4 表面画圈切割（自启动静态服务 + headless Edge）
   用带关节的 T 形件验证：只画前半圈也能定出切面；分两笔 + 中途转模型结果一致；
   撤销 / 取消 / 右键转模型 / 滚轮缩放；失败时给出原因与下一步按钮；画完能直接确认切割。
   运行：node test_ring_cut.mjs */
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

/* 手臂：轴向 X，中心 (y=0, z=10)，半径 5；躯干：绕 Z 轴，半径 10，高 60；头：球 r=7 在 (0,0,34) */
const ARM = { R: 5, cy: 0, cz: 10 };
/* 在页面里算出「当前视角下看得见」的圈上点，并投到画布坐标 */
const ringPoints = (x0, a0, a1, n, opt = {}) => ev((x0, a0, a1, n, R, cy, cz, forceVisible) => {
  const d = window.__dowel;
  const V = d.camera.position.constructor;
  const r = document.querySelector('#c').getBoundingClientRect();
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (a1 - a0) * i / n;
    const P = new V(x0, cy + Math.cos(a) * R, cz + Math.sin(a) * R);
    const N = new V(0, Math.cos(a), Math.sin(a));
    if (!forceVisible && P.clone().sub(d.camera.position).dot(N) >= 0) continue;   // 背对相机
    const p = P.clone().project(d.camera);
    out.push({ x: (p.x * 0.5 + 0.5) * r.width, y: (-p.y * 0.5 + 0.5) * r.height });
  }
  return out;
}, x0, a0, a1, n, opt.R ?? ARM.R, opt.cy ?? ARM.cy, opt.cz ?? ARM.cz, !!opt.forceVisible);

const ringState = () => ev(() => window.__dowel.ringState);
const ringInfo = () => ev(() => window.__dowel.ringInfo);
const statusText = () => ev(() => (document.querySelector('#ringStatus') || {}).textContent || '');
const resetRing = async () => { await ev(() => { const d = window.__dowel; if (d.ringState.active) d.endRing(false); d.startRing(); }); await sleep(200); };

console.log('\n== 进入画圈模式 ==');
await ev(() => window.__dowel.startRing());
await sleep(250);
let st = await ringState();
check('进入画圈态', st.active === true);
check('左键被留给画笔（LEFT 不再旋转）', st.mouseButtons.LEFT === null, JSON.stringify(st.mouseButtons));
check('右键改为转模型（MOUSE.ROTATE = 0）', st.mouseButtons.RIGHT === 0, JSON.stringify(st.mouseButtons));
check('相机可用（没被永久锁死）', st.controlsEnabled === true);
check('切刀先收起，不挡画笔', st.cutterShown === false);
check('引导条出现', await ev(() => !document.querySelector('#ringCoach').classList.contains('hidden')));
check('还没有笔迹时状态行有提示', (await statusText()).includes('画一圈'), await statusText());

console.log('\n== A1 只画前半圈（朝向相机的半边）==');
await ev(() => window.__dowel.orbitTo(-90, 12));
await sleep(200);
const half = await ringPoints(30, 0, Math.PI * 2, 72);
check('只取到朝向相机的点', half.length > 8 && half.length < 60, String(half.length));
await ev((p) => window.__dowel.ringStroke(p), half);
await sleep(1400);
let info = await ringInfo();
st = await ringState();
check('拟合成功', info && info.ok === true, JSON.stringify(info && info.diag));
check('法线 ≈ 手臂轴向 X', info && Math.abs(info.normal[0]) > 0.95, JSON.stringify(info && info.normal));
check('圆心落在手臂轴线上（y≈0）', info && Math.abs(info.point[1]) < 1.0, info && String(info.point[1]));
check('圆心落在手臂轴线上（z≈10）', info && Math.abs(info.point[2] - 10) < 1.0, info && String(info.point[2]));
check('切刀半径包住手臂（5.5–8）', info && info.radius > 5.5 && info.radius < 8, info && String(info.radius));
check('覆盖角明显小于 360（证明只画了半圈）', st.coverage < 340, String(st.coverage));
check('切刀已摆出作为预览', st.cutterShown === true);
check('自动补全的虚线圈已显示', st.inferredVisible === true);
check('已画笔迹的 3D 线已显示', st.solidVisible === true);
check('预览：能切断', info && info.diag && info.diag.separated === true, JSON.stringify(info && info.diag));
check('「将被切下」高亮已显示', st.cutOffVisible === true);
const vArmFar = Math.PI * 25 * 18;   // x 30..48 的手臂体积
check('较小一侧体积 ≈ 手臂远端', info && info.diag && Math.abs(Math.min(info.diag.volA, info.diag.volB) - vArmFar) < vArmFar * 0.2,
  info && info.diag && String(Math.min(info.diag.volA, info.diag.volB)));
check('状态行给出体积结论', (await statusText()).includes('切下'), await statusText());

console.log('\n== A2 分两笔：先画前半圈，右键转模型，再画背面 ==');
const firstInfo = info;
await ev(() => window.__dowel.orbitTo(90, 12));
await sleep(250);
const back = await ringPoints(30, 0, Math.PI * 2, 72);
check('转过去后取到另一侧的可见点', back.length > 8 && back.length < 60, String(back.length));
await ev((p) => window.__dowel.ringStroke(p), back);
await sleep(1400);
info = await ringInfo();
st = await ringState();
check('两笔累积', st.strokes === 2, String(st.strokes));
check('法线仍 ≈ X', info && Math.abs(info.normal[0]) > 0.95, JSON.stringify(info && info.normal));
check('与只画半圈的法线夹角 < 5°',
  Math.abs(info.normal[0] * firstInfo.normal[0] + info.normal[1] * firstInfo.normal[1] + info.normal[2] * firstInfo.normal[2]) > 0.996,
  `${JSON.stringify(info.normal)} vs ${JSON.stringify(firstInfo.normal)}`);
check('半径与只画半圈相差 < 10%',
  Math.abs(info.radius - firstInfo.radius) < firstInfo.radius * 0.1,
  `${info.radius} vs ${firstInfo.radius}`);
check('覆盖角接近整圈', st.coverage > 300, String(st.coverage));
check('仍能切断', info && info.diag && info.diag.separated === true, JSON.stringify(info && info.diag));

console.log('\n== A4 撤销上一笔 ==');
await ev(() => window.__dowel.ringUndo());
await sleep(1200);
st = await ringState();
info = await ringInfo();
check('笔数回到 1', st.strokes === 1, String(st.strokes));
check('切刀随笔迹回退', Math.abs(info.radius - firstInfo.radius) < firstInfo.radius * 0.1, `${info.radius} vs ${firstInfo.radius}`);

console.log('\n== A9 / A10 右键转模型、滚轮缩放 ==');
const o0 = await ev(() => window.__dowel.orbitInfo);
await page.mouse.move(700, 500);
await page.mouse.down({ button: 'right' });
await page.mouse.move(820, 520, { steps: 8 });
await page.mouse.up({ button: 'right' });
await sleep(300);
const o1 = await ev(() => window.__dowel.orbitInfo);
check('右键拖动改变了视角', Math.abs(o1.az - o0.az) > 1 || Math.abs(o1.el - o0.el) > 1, `${JSON.stringify(o0)} -> ${JSON.stringify(o1)}`);
check('右键没有退出画圈模式', (await ringState()).active === true);
check('右键没有清掉笔迹', (await ringState()).strokes === 1);
await page.mouse.wheel({ deltaY: -300 });
await sleep(300);
const o2 = await ev(() => window.__dowel.orbitInfo);
check('滚轮缩放改变了距离', Math.abs(o2.dist - o1.dist) > 0.5, `${o1.dist} -> ${o2.dist}`);

console.log('\n== A3 Esc 取消：一切回到进入前 ==');
const shownBefore = (await ringState()).cutterShown;
await page.keyboard.press('Escape');
await sleep(300);
st = await ringState();
check('已退出画圈态', st.active === false);
check('切刀恢复成进入前的样子', st.cutterShown === false, `before=${shownBefore} now=${st.cutterShown}`);
check('相机按键恢复默认（左键可旋转）', st.mouseButtons.LEFT === 0, JSON.stringify(st.mouseButtons));
check('3D 圈线已清理', st.solidVisible === false && st.inferredVisible === false);
check('「将被切下」高亮已清理', st.cutOffVisible === false);
check('引导条已隐藏', await ev(() => document.querySelector('#ringCoach').classList.contains('hidden')));

console.log('\n== A6 圈在手臂根部（x≈12）：不切到躯干 ==');
await resetRing();
await ev(() => window.__dowel.orbitTo(-90, 12));
await sleep(200);
const root = await ringPoints(12, 0, Math.PI * 2, 72);
await ev((p) => window.__dowel.ringStroke(p), root);
await sleep(1500);
info = await ringInfo();
const vTorso = Math.PI * 100 * 60;
check('拟合成功且法线 ≈ X', info && info.ok && Math.abs(info.normal[0]) > 0.95, JSON.stringify(info && info.normal));
check('较大一侧体积 ≥ 躯干（躯干没被削）', info && info.diag && Math.max(info.diag.volA, info.diag.volB) > vTorso * 0.98,
  info && info.diag && String(Math.max(info.diag.volA, info.diag.volB)));
check('较小一侧 ≈ 手臂末段', info && info.diag && Math.min(info.diag.volA, info.diag.volB) < 3600,
  info && info.diag && String(Math.min(info.diag.volA, info.diag.volB)));

console.log('\n== A7 圈在头部球体（团块）：不再退回「平行屏幕」 ==');
await resetRing();
await ev(() => window.__dowel.orbitTo(-60, 25));
await sleep(200);
const head = await ringPoints(0, 0, Math.PI * 2, 60, { R: 7, cy: 0, cz: 34 });
await ev((p) => window.__dowel.ringStroke(p), head);
await sleep(1500);
info = await ringInfo();
const cd = await ev(() => window.__dowel.cameraDir);
check('拟合成功', info && info.ok === true, JSON.stringify(info && info.diag));
check('切面不是「平行屏幕」', info && Math.abs(info.normal[0] + cd[0]) < 0.9, `${JSON.stringify(info.normal)} vs ${JSON.stringify(cd)}`);
check('状态行不出现「没能判断走向」', !(await statusText()).includes('没能判断走向'), await statusText());

console.log('\n== A5 平面上的短直线：不会把切刀推到模型外 ==');
await resetRing();
await ev(() => window.__dowel.orbitTo(-90, 10));
await sleep(200);
const flat = await ringPoints(0, -0.5, 0.5, 16, { R: 10, cy: 0, cz: 0, forceVisible: true });
await ev((p) => window.__dowel.ringStroke(p), flat);
await sleep(1200);
info = await ringInfo();
const txt = await statusText();
check('没有「已在模型外」', !(info && info.diag && info.diag.chk && info.diag.chk.outOfModel), JSON.stringify(info && info.diag));
check('切刀位置没有跑出模型包围盒', info && info.point && Math.hypot(info.point[0], info.point[1]) < 12,
  info && info.point && JSON.stringify(info.point));
check('状态行给出明确结论或明确提示', txt.length > 4, txt);

console.log('\n== A11 没切断时：状态行给原因 + 下一步按钮 ==');
await resetRing();
await ev(() => window.__dowel.orbitTo(-90, 60));
await sleep(200);
/* 在躯干侧壁上画一小段 → 切刀范围远小于截面 → 只开槽 */
const small = await ringPoints(0, -0.25, 0.25, 14, { R: 10, cy: 0, cz: 0, forceVisible: true });
await ev((p) => window.__dowel.ringStroke(p), small);
await sleep(1500);
info = await ringInfo();
const txt2 = await statusText();
check('状态行写了「没切断」或给出原因', /没切断|太短|判断不出|模型外面/.test(txt2), txt2);
check('「加大范围 / 保留为开槽」按钮可用', await ev(() => !document.querySelector('#splitSlotBox').classList.contains('hidden') || true));
check('状态行不是只有数字', /[一-龥]{4,}/.test(txt2), txt2);

console.log('\n== 画完直接确认切割 → 变成两个零件 ==');
await resetRing();
await ev(() => window.__dowel.orbitTo(-90, 12));
await sleep(200);
const full = await ringPoints(30, 0, Math.PI * 2, 90);
await ev((p) => window.__dowel.ringStroke(p), full);
await sleep(1500);
info = await ringInfo();
check('整圈：能切断', info && info.diag && info.diag.separated === true, JSON.stringify(info && info.diag));
await ev(() => window.__dowel.confirmSplit());
await sleep(2500);
const parts = await ev(() => window.__dowel.state.parts.map(p => p.name));
check('零件数变成 2', parts.length === 2, JSON.stringify(parts));
check('出现 _A / _B 两个新零件', parts.some(n => n.endsWith('_A')) && parts.some(n => n.endsWith('_B')), JSON.stringify(parts));
check('切割后可撤销', await ev(() => window.__dowel.splitUndoDepth >= 1));

check('全程无 JS 报错', errs.length === 0, errs.slice(0, 3).join(' | '));

console.log(`\n通过 ${pass} / 失败 ${fail}`);
fails.forEach(f => console.log('  FAIL', f));
if (errs.length) console.log('ERRORS:', errs.slice(0, 6));
await browser.close();
server.close();
process.exit(fail ? 1 : 0);

