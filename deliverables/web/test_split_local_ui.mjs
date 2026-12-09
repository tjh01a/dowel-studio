/* v1.3 局部切刀切割 —— 端到端（自启动静态服务 + headless Edge）
   运行：node test_split_local_ui.mjs */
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

console.log('\n== U1 载入模型并进入整件切割 ==');
await (await page.$('#fileInput')).uploadFile('testdata/part_11.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 1, { timeout: 120000 });
await sleep(500);
await ev(() => { window.__dowel.unlockStep(2); window.__dowel.setStep(2); window.__dowel.enterSplit(window.__dowel.state.parts[0]); });
await sleep(400);
const s1 = await ev(() => window.__dowel.splitInfo);
check('U1 进入切割', !!s1, JSON.stringify(s1));
check('U1 默认局部模式', s1.mode === 'local', s1.mode);
check('U1 默认半径远小于包围盒对角线', s1.radius < s1.diag * 0.35, `${s1.radius} / ${s1.diag}`);
check('U1 默认锯缝 0.2', Math.abs(s1.kerf - 0.2) < 1e-6, String(s1.kerf));
check('U1 默认圆盘', s1.shape === 'disc', s1.shape);

console.log('\n== U1b 进切割不摆切刀；圈选时自动收起 ==');
check('U1b 进入时切刀未显示', s1.shown === false, String(s1.shown));
check('U1b 提示还没摆刀', /切刀还没摆出来/.test(await ev(() => document.querySelector('#splitInfo').textContent)));
await ev(() => window.__dowel.confirmSplit());
await sleep(400);
check('U1b 未定切面时确认切割无效', await ev(() => window.__dowel.splitUndoDepth === 0));
await ev(() => document.querySelector('#btnPickCustom').click());
await sleep(400);
check('U1b 点「手动摆切刀」后显示', (await ev(() => window.__dowel.splitInfo)).shown === true);
await ev(() => window.__dowel.startLasso());
await sleep(250);
check('U1b 圈选时切刀收起', (await ev(() => window.__dowel.splitInfo)).shown === false);
await ev(() => window.__dowel.cancelLasso());
await sleep(250);
check('U1b 取消圈选后切刀回来', (await ev(() => window.__dowel.splitInfo)).shown === true);
check('U1b 切刀显示时状态行有位置', /位置/.test(await ev(() => document.querySelector('#splitInfo').textContent)));

console.log('\n== U2 圈选：自动判断朝向 ==');
// 在画布中心附近画一个圈（模型应该就在那儿）
const box = await ev(() => {
  const r = document.querySelector('#c').getBoundingClientRect();
  return { w: r.width, h: r.height, left: r.left, top: r.top };
});
const cx = box.w / 2, cy = box.h / 2, R = 60;
const poly = [];
for (let i = 0; i <= 40; i++) {
  const a = i / 40 * Math.PI * 2;
  poly.push([cx + Math.cos(a) * R, cy + Math.sin(a) * R]);
}
await ev((p) => window.__dowel.lassoSelect(p), poly);
await sleep(300);
await ev(() => window.__dowel.runSplitPreviewNow());
await sleep(200);
const s2 = await ev(() => ({ info: window.__dowel.splitInfo, lasso: window.__dowel.lassoInfo, pv: window.__dowel.splitPreviewInfo }));
check('U2 圈选生成了切刀', !!s2.info && s2.info.radius > 0, JSON.stringify(s2.info));
check('U2 记录了圈选朝向', !!s2.lasso && !!s2.lasso.mode, JSON.stringify(s2.lasso));
check('U2 采样点数足够', s2.lasso && s2.lasso.samples >= 8, String(s2.lasso && s2.lasso.samples));
check('U2 圈选后是局部模式', s2.info.mode === 'local', s2.info.mode);
console.log('     圈选结果：', JSON.stringify(s2.lasso));

console.log('\n== U3 预览：能看出切没切断 ==');
check('U3 预览已生成', !!s2.pv && s2.pv.ok === true, JSON.stringify(s2.pv && s2.pv.error));
check('U3 有琥珀色锯缝网格', s2.pv.meshes >= 1, String(s2.pv.meshes));
check('U3 有切面交线', s2.pv.outlineSegs > 0, String(s2.pv.outlineSegs));
check('U3 状态行有内容', s2.pv.status.length > 0, s2.pv.status);
check('U3 锯缝体积 > 0', s2.pv.kerfVolume > 0, String(s2.pv.kerfVolume));

console.log('\n== U4 调小半径 → 提示「没有切断」 ==');
const fitR = s2.info.radius;
await ev((r) => window.__dowel.setCutter({ radius: r }), Math.max(0.8, fitR * 0.15));
await ev(() => window.__dowel.runSplitPreviewNow());
await sleep(200);
const s4 = await ev(() => window.__dowel.splitPreviewInfo);
check('U4 预览有效', s4.ok === true, String(s4.error));
check('U4 未分离', s4.separated === false, JSON.stringify(s4.stats));
check('U4 出现「没有切断」', /没有切断/.test(s4.status), s4.status);
check('U4 状态行为 warn', /warn/.test(s4.statusClass), s4.statusClass);
check('U4 三个按钮的盒子可见', s4.slotBoxVisible === true);

console.log('\n== U5 「加大范围」直到切断 ==');
let grew = 0;
for (let i = 0; i < 12; i++) {
  const pv = await ev(() => window.__dowel.splitPreviewInfo);
  if (pv.separated) break;
  await ev(() => document.querySelector('#btnSplitGrow').click());
  await ev(() => window.__dowel.runSplitPreviewNow());
  await sleep(120);
  grew++;
}
const s5 = await ev(() => window.__dowel.splitPreviewInfo);
check('U5 加大后切断', s5.separated === true, `试了 ${grew} 次：` + s5.status);
check('U5 状态行为 good', /good/.test(s5.statusClass), s5.statusClass);
check('U5 两侧都有体积', s5.volA > 0 && s5.volB > 0, `${s5.volA} / ${s5.volB}`);
check('U5 提示盒子已隐藏', s5.slotBoxVisible === false);

console.log('\n== U6 「贴合当前部位」 ==');
// 先把切刀摆成真正穿过身体的姿态（中心在包围盒中心，法线朝相机），再把半径调得很小
await ev(() => {
  const d = window.__dowel;
  const g = d.state.parts[0].geometry;
  g.computeBoundingBox();
  const c = g.boundingBox.getCenter(g.boundingBox.min.clone());
  const cd = d.cameraDir;
  d.setCutter({ point: [c.x, c.y, c.z], normal: [-cd[0], -cd[1], -cd[2]], radius: 3 });
});
await ev(() => window.__dowel.runSplitPreviewNow());
await sleep(200);
const s6a = await ev(() => window.__dowel.splitPreviewInfo);
check('U6 前提：半径 3 时切不断', s6a.ok && s6a.separated === false, s6a.status);
await ev(() => document.querySelector('#btnSplitFit').click());
await sleep(400);   // 贴合按钮现在带 loading，是异步触发的
await ev(() => window.__dowel.runSplitPreviewNow());
await sleep(200);
const s6 = await ev(() => ({ info: window.__dowel.splitInfo, pv: window.__dowel.splitPreviewInfo }));
check('U6 贴合后切断', s6.pv.separated === true, s6.pv.status);
check('U6 半径被放大', s6.info.radius > 3, String(s6.info.radius));
check('U6 半径仍远小于整件', s6.info.radius < s6.info.diag * 0.7, `${s6.info.radius} / ${s6.info.diag}`);
console.log('\n== U7 「覆盖整件」= v1.2.1 行为 ==');
await ev(() => document.querySelector('#btnSplitWhole').click());
await ev(() => window.__dowel.runSplitPreviewNow());
await sleep(300);
const s7 = await ev(() => ({ info: window.__dowel.splitInfo, pv: window.__dowel.splitPreviewInfo }));
check('U7 半径 = 对角线', Math.abs(s7.info.radius - s7.info.diag) < 0.5, `${s7.info.radius} / ${s7.info.diag}`);
check('U7 模式标记为 whole', s7.info.mode === 'whole', s7.info.mode);
check('U7 切断', s7.pv.separated === true, s7.pv.status);

console.log('\n== U8 确认切割 → 零件 +1 ==');
const before = await ev(() => window.__dowel.state.parts.length);
await ev(() => window.__dowel.confirmSplit());
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
await sleep(900);
const s8 = await ev(() => ({
  n: window.__dowel.state.parts.length,
  names: window.__dowel.state.parts.map(p => p.name),
  a: window.__dowel.state.a && window.__dowel.state.a.name,
  b: window.__dowel.state.b && window.__dowel.state.b.name,
  step: window.__dowel.stepInfo.step,
  undo: window.__dowel.splitUndoDepth,
  info: !!window.__dowel.state.info,
}));
check('U8 零件数 +1', s8.n === before + 1, `${before} -> ${s8.n}`);
check('U8 命名 _A / _B', /_A$/.test(s8.names[0]) && /_B$/.test(s8.names[1]), s8.names.join(','));
check('U8 A/B 已选中', !!s8.a && !!s8.b, `${s8.a} / ${s8.b}`);
check('U8 回到第 2 步', s8.step === 2, String(s8.step));
check('U8 撤销栈 +1', s8.undo === 1, String(s8.undo));

console.log('\n== U9 撤销切割 ==');
await ev(() => window.__dowel.undoSplit());
await sleep(600);
const s9 = await ev(() => ({
  n: window.__dowel.state.parts.length,
  names: window.__dowel.state.parts.map(p => p.name),
  undo: window.__dowel.splitUndoDepth,
}));
check('U9 零件数恢复', s9.n === before, `${s9.n} vs ${before}`);
check('U9 名字恢复', s9.names.length === 1 && !/_A$|_B$/.test(s9.names[0]), s9.names.join(','));
check('U9 撤销栈清空', s9.undo === 0, String(s9.undo));

console.log('\n== U10 只开一道槽（保留为开槽） ==');
await ev(() => { window.__dowel.unlockStep(2); window.__dowel.setStep(2); window.__dowel.enterSplit(window.__dowel.state.parts[0]); });
await sleep(300);
await ev((p) => window.__dowel.lassoSelect(p), poly);
await sleep(250);
await ev(() => window.__dowel.runSplitPreviewNow());
await sleep(200);
const slotR = await ev(() => window.__dowel.splitInfo.radius);
await ev((r) => window.__dowel.setCutter({ radius: r }), Math.max(0.8, slotR * 0.15));
await ev(() => window.__dowel.runSplitPreviewNow());
await sleep(200);
const slotPv = await ev(() => window.__dowel.splitPreviewInfo);
check('U10 前提：确实没切断', slotPv.ok && slotPv.separated === false, slotPv.status);
const v0 = await ev(() => {
  const g = window.__dowel.state.parts[0].geometry;
  const p = g.attributes.position.array, idx = g.index.array;
  let v = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
  }
  return Math.abs(v);
});
await ev(() => document.querySelector('#btnSplitSlot').click());
await page.waitForFunction(() => window.__dowel.state.parts.length === 1 && window.__dowel.splitUndoDepth === 1, { timeout: 120000 });
await sleep(500);
const s10 = await ev(() => {
  const g = window.__dowel.state.parts[0].geometry;
  const p = g.attributes.position.array, idx = g.index.array;
  let v = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
  }
  return { n: window.__dowel.state.parts.length, vol: Math.abs(v), name: window.__dowel.state.parts[0].name };
});
check('U10 零件数不变', s10.n === 1, String(s10.n));
check('U10 体积减少（确实开了槽）', s10.vol < v0 - 0.01, `${v0.toFixed(2)} -> ${s10.vol.toFixed(2)}`);
check('U10 名字不变', !/_A$|_B$/.test(s10.name), s10.name);

console.log('\n== U11 朝向下拉 + 形状切换 ==');
await ev(() => { window.__dowel.unlockStep(2); window.__dowel.setStep(2); window.__dowel.enterSplit(window.__dowel.state.parts[0]); });
await sleep(300);
await page.select('#splitOrient', 'vertical');
await ev((p) => window.__dowel.lassoSelect(p), poly);
await sleep(250);
const s11 = await ev(() => ({ info: window.__dowel.splitInfo, lasso: window.__dowel.lassoInfo }));
check('U11 竖直朝向生效', s11.lasso && s11.lasso.mode === 'vertical', JSON.stringify(s11.lasso));
const nz = Math.abs(s11.info.normal[2]);
check('U11 竖直切面法线水平（z 分量小）', nz < 0.05, JSON.stringify(s11.info.normal));
await ev(() => { const c = document.querySelector("#splitSquare"); c.checked = true; c.dispatchEvent(new Event("change", { bubbles: true })); });
await sleep(150);
check('U11 切刀形状可切方片', (await ev(() => window.__dowel.splitInfo)).shape === 'square');

console.log('\n== U12 圈选取消不改变切刀 ==');
const geomOf = () => ev(() => { const { shown, ...rest } = window.__dowel.splitInfo; return JSON.stringify(rest); });
const beforeCancel = await geomOf();
await ev(() => window.__dowel.startLasso());
await sleep(150);
check('U12 圈选中切刀收起', (await ev(() => window.__dowel.splitInfo)).shown === false);
await ev(() => window.__dowel.cancelLasso && window.__dowel.cancelLasso());
await sleep(150);
const afterCancel = await geomOf();
check('U12 取消后切刀不变', beforeCancel === afterCancel, beforeCancel + ' vs ' + afterCancel);
check('U12 取消后切刀重新显示', (await ev(() => window.__dowel.splitInfo)).shown === true);

console.log('\n== U13 离开切割模式会清干净 ==');
await ev(() => window.__dowel.exitSplit());
await sleep(300);
const s13 = await ev(() => ({
  info: window.__dowel.splitInfo,
  pv: window.__dowel.splitPreviewInfo,
  meshes: window.__dowel.state.splitPreviewMeshes.length,
}));
check('U13 切刀已收起', s13.info === null);
check('U13 预览已清空', s13.pv === null && s13.meshes === 0, JSON.stringify(s13));

check('全程无 JS 报错', errs.length === 0, errs.slice(0, 3).join(' | '));

console.log(`\n通过 ${pass} / 失败 ${fail}`);
fails.forEach(f => console.log('  FAIL', f));
if (errs.length) console.log('ERRORS:', errs.slice(0, 6));
await browser.close();
server.close();
process.exit(fail ? 1 : 0);

