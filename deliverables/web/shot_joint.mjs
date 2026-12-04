/* 圈选「切关节」场景的截图验证：T 形件，只圈手臂，确认只切手臂、且是横切 */
import puppeteer from 'puppeteer-core';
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
fs.mkdirSync('shots', { recursive: true });

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
await page.setCacheEnabled(false);
const errs = [];
page.on('pageerror', e => errs.push('PAGEERROR ' + e.message.slice(0, 200)));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ev = (fn, ...a) => page.evaluate(fn, ...a);

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await (await page.$('#fileInput')).uploadFile('testdata/joint_T.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 1, { timeout: 120000 });
await sleep(800);

await ev(() => { window.__dowel.unlockStep(2); window.__dowel.setStep(2); window.__dowel.enterSplit(window.__dowel.state.parts[0]); });
await sleep(600);
await page.screenshot({ path: 'shots/v13_1_enter.png' });

// 找到手臂在屏幕上的位置：手臂中点 (28, 0, 10)
const armScr = await ev(() => {
  const d = window.__dowel;
  const V = d.camera.position.constructor;
  const p = new V(28, 0, 10).project(d.camera);
  const r = document.querySelector('#c').getBoundingClientRect();
  return { x: (p.x * 0.5 + 0.5) * r.width, y: (-p.y * 0.5 + 0.5) * r.height };
});
console.log('手臂中点屏幕坐标', JSON.stringify(armScr));

const R = 46;
const poly = [];
for (let i = 0; i <= 40; i++) {
  const a = i / 40 * Math.PI * 2;
  poly.push([armScr.x + Math.cos(a) * R, armScr.y + Math.sin(a) * R]);
}
await ev((p) => window.__dowel.lassoSelect(p), poly);
await sleep(400);
await ev(() => window.__dowel.runSplitPreviewNow());
await sleep(400);
const info = await ev(() => ({ s: window.__dowel.splitInfo, l: window.__dowel.lassoInfo, p: window.__dowel.splitPreviewInfo }));
console.log('圈选结果', JSON.stringify(info.l));
console.log('切刀', JSON.stringify(info.s));
console.log('预览', JSON.stringify({ ok: info.p.ok, sep: info.p.separated, volA: info.p.volA, volB: info.p.volB, status: info.p.status }));
await page.screenshot({ path: 'shots/v13_2_lasso.png' });

// 期望：横切手臂（法线 ≈ ±X），只切手臂
const nx = Math.abs(info.s.normal[0]);
console.log(nx > 0.9 ? '✅ 切面法线 ≈ X（横切手臂）' : '❌ 切面法线不是 X：' + JSON.stringify(info.s.normal));

const vTorso = Math.PI * 100 * 60;
const big = Math.max(info.p.volA || 0, info.p.volB || 0);
console.log(big > vTorso * 0.98 ? '✅ 躯干体积未变（只切了手臂）' : '❌ 躯干被切了：' + big + ' vs ' + vTorso);

await ev(() => window.__dowel.confirmSplit());
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
await sleep(1200);
await page.screenshot({ path: 'shots/v13_3_cut.png' });
const after = await ev(() => ({
  names: window.__dowel.state.parts.map(p => p.name),
  a: window.__dowel.state.a && window.__dowel.state.a.name,
  b: window.__dowel.state.b && window.__dowel.state.b.name,
  step: window.__dowel.stepInfo.step,
  info: !!window.__dowel.state.info,
}));
console.log('切后', JSON.stringify(after));
if (errs.length) console.log('ERRORS', errs);

await browser.close();
server.close();
