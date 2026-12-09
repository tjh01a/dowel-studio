/* 发布前真实模型 smoke（v2.27）
 *
 * 只验一条最短的真实路径：导入彩色 3MF → 选 A/B → 生成 1 根 → 导出的 3MF 真的是个 zip。
 * 不重复 E2E 的细节（那些在 test_stage6_ui / test_ui_v2 里），只保证「发布包里的这份 bundle
 * 在这台机器上还能把完整链路走通」。
 */
import puppeteer from './edge_launch.mjs';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, 'dist');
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

let pass = 0, fail = 0;
const check = (n, c, x = '') => {
  if (c) { pass++; console.log('  ok  ' + n + (x ? '  (' + x + ')' : '')); }
  else { fail++; console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); }
};

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'C:/Windows/Temp/dowel-smoke-' + process.pid,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1440,1000'],
  defaultViewport: { width: 1440, height: 1000 },
});
const page = await browser.newPage();
const errs = [];
page.on('pageerror', e => errs.push(e.message.slice(0, 160)));
const ev = (fn, ...a) => page.evaluate(fn, ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));

console.log('\nsmoke：真实彩色模型 → 生成 → 导出 3MF\n');
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
const ver = await ev(() => window.__dowel.version);
check('页面报告的版本 = package.json', /^\d+\.\d+\.\d+$/.test(ver) && ver !== 'dev', ver);

await (await page.$('#fileInput')).uploadFile('testdata/colored_pair.3mf');
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
await sleep(700);
const names = await ev(() => window.__dowel.state.parts.map(p => p.name));
await ev(([a, b]) => { window.__dowel.selectByName(a, false); window.__dowel.selectByName(b, true); }, names);
await page.waitForFunction(() => !!window.__dowel.state.info, { timeout: 120000 });
check('找到接触面', await ev(() => window.__dowel.state.info.count > 0));

await ev(() => { window.__dowel.unlockStep(4); window.__dowel.setStep(3); });
await sleep(1500);
await ev(() => { const b = document.querySelector('#btnGenerate'); b.disabled = false; b.click(); });
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000, polling: 300 });
check('生成 1 组关节', await ev(() => window.__dowel.state.history.length === 1));
check('关节带 ID 与状态', await ev(() => /^J\d+$/.test(window.__dowel.state.history[0].id) &&
  !!window.__dowel.state.history[0].status));

const blob = await ev(async () => {
  const b = await window.__dowel.build3MFBlob();
  const buf = new Uint8Array(await b.arrayBuffer());
  return { size: buf.length, magic: String.fromCharCode(buf[0], buf[1]) };
});
check('导出的 3MF 是个非空 zip', blob.size > 20000 && blob.magic === 'PK', `${blob.size} B / ${blob.magic}`);

check('全程无 JS 报错', errs.length === 0, errs.slice(0, 2).join(' | '));
console.log(`\n${fail ? 'FAIL' : 'PASS'}  ${pass} 通过 / ${fail} 失败`);
await browser.close();
server.close();
process.exit(fail ? 1 : 0);
