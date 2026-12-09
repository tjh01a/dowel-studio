/* v2.5.1 回归：导出文件名 = 导入的原名 + 「+销钉版」
   用户要求：导入 吸血魔兽.fbx → 导出 吸血魔兽+销钉版.fbx（不是 dowel_result.fbx）。
   运行：node test_export_name.mjs（自起静态服务 + 无头 Edge） */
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
  if (c) { pass++; console.log('  ok  ' + n + (x ? '  (' + x + ')' : '')); }
  else { fail++; fails.push(n + (x ? ' :: ' + x : '')); console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ev = (fn, ...a) => page.evaluate(fn, ...a);
/* 导出按钮默认是 disabled，测试里先放开再点，只记录 download 名字 */
const clickExport = (sel) => ev((s) => { const b = document.querySelector(s); b.disabled = false; b.click(); }, sel);

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });

console.log('\n== N1 工具函数：去扩展名 + 拼「+销钉版」==');
const stem = (n) => ev((x) => window.__dowel.exportStem(x), n);
check('N1 普通文件名', (await stem('part_11.stl')) === 'part_11+销钉版', await stem('part_11.stl'));
check('N1 中文名 + fbx', (await stem('吸血魔兽.fbx')) === '吸血魔兽+销钉版', await stem('吸血魔兽.fbx'));
check('N1 只去最后一个扩展名', (await stem('a.b.3mf')) === 'a.b+销钉版', await stem('a.b.3mf'));
check('N1 空名兜底', (await stem('')) === 'model+销钉版', await stem(''));
check('N1 非法字符换成下划线', (await stem('a/b:c*.stl')) === 'b_c_+销钉版', await stem('a/b:c*.stl'));

console.log('\n== N2 真实导入 part_11.stl → 三种导出都带原名 ==');
await (await page.$('#fileInput')).uploadFile('testdata/part_11.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 1, { timeout: 120000 });
await sleep(400);
check('N2 记住了导入的文件名', (await ev(() => window.__dowel.state.srcName)) === 'part_11.stl',
  await ev(() => window.__dowel.state.srcName));

/* 拦下 a.click()，只记 download 名字，不真下载 */
await ev(() => {
  window.__dl = [];
  HTMLAnchorElement.prototype.click = function () { window.__dl.push(this.download); };
});

await clickExport('#btnExportFbx');
await page.waitForFunction(() => window.__dl.length >= 1, { timeout: 120000 });
await sleep(200);
check('N2 FBX 名字', (await ev(() => window.__dl[0])) === 'part_11+销钉版.fbx', await ev(() => window.__dl[0]));

await clickExport('#btnExport3mf');
await page.waitForFunction(() => window.__dl.length >= 2, { timeout: 180000 });
await sleep(200);
check('N2 3MF 名字', (await ev(() => window.__dl[1])) === 'part_11+销钉版.3mf', await ev(() => window.__dl[1]));

await clickExport('#btnExport');
await page.waitForFunction(() => window.__dl.length >= 3, { timeout: 180000 });
await sleep(200);
check('N2 ZIP 名字', (await ev(() => window.__dl[2])) === 'part_11+销钉版.zip', await ev(() => window.__dl[2]));

check('N2 不再出现旧的 dowel_result', await ev(() => !window.__dl.some((n) => n.indexOf('dowel_result') === 0)),
  JSON.stringify(await ev(() => window.__dl)));

console.log('\n== N3 换一个中文名的模型再导一次 ==');
await ev(() => { window.__dowel.state.srcName = '吸血魔兽.fbx'; window.__dl = []; });
await clickExport('#btnExportFbx');
await page.waitForFunction(() => window.__dl.length >= 1, { timeout: 120000 });
await sleep(200);
check('N3 吸血魔兽 → 吸血魔兽+销钉版.fbx', (await ev(() => window.__dl[0])) === '吸血魔兽+销钉版.fbx', await ev(() => window.__dl[0]));

check('全程无 JS 报错', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log(`\n通过 ${pass} / 失败 ${fail}`);
fails.forEach(f => console.log('  FAIL', f));
await browser.close();
server.close();
process.exit(fail ? 1 : 0);

