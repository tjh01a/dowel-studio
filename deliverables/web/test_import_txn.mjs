/* v2.13 导入事务与诊断：拖进坏文件不许弄丢现有模型，而且必须说清为什么。
   用法：node test_import_txn.mjs */
import puppeteer from './edge_launch.mjs';
import http from 'http';
import fs from 'fs';
import os from 'os';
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
  headless: 'new',
  userDataDir: 'C:/Windows/Temp/dowel-e2e-' + process.pid,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1440,900'],
  defaultViewport: { width: 1440, height: 900 },
});
const page = await browser.newPage();
page.on('pageerror', e => console.log('PAGEERROR', e.message.slice(0, 200)));
const ev = (fn, ...a) => page.evaluate(fn, ...a);
let pass = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { pass++; console.log('  ok  ' + n + (x ? '  (' + x + ')' : '')); } else { fail++; console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const toast = () => ev(() => document.querySelector('#toast').textContent.trim());
const fileInfo = () => ev(() => document.querySelector('#fileInfo').textContent.trim());
const partCount = () => ev(() => window.__dowel.state.parts.length);

/* 临时坏夹具（不进仓库） */
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dowel-txn-'));
const PLY = path.join(TMP, 'x.ply');
const GLTF = path.join(TMP, 'x.gltf');
const BROKEN = path.join(TMP, 'broken.stl');
const EMPTY_OBJ = path.join(TMP, 'empty.obj');
fs.writeFileSync(PLY, 'ply\nformat ascii 1.0\n');
fs.writeFileSync(GLTF, JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }], buffers: [{ uri: 'x.bin', byteLength: 12 }] }));
const bad = Buffer.alloc(200); bad.writeUInt32LE(9999, 80); fs.writeFileSync(BROKEN, bad);
fs.writeFileSync(EMPTY_OBJ, '# nothing here\n');

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });

console.log('\n[1] 正常导入');
await (await page.$('#fileInput')).uploadFile('testdata/part_11.stl', 'testdata/part_2.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000, polling: 200 });
check('两件导入成功', (await partCount()) === 2);
check('没有跳过提示', /2 件/.test(await fileInfo()), await fileInfo());

console.log('\n[2] 建一个关节，再拖坏文件');
await ev(() => { const d = window.__dowel; d.selectByName('part_11', false); d.selectByName('part_2', true); });
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000, polling: 200 });
const infoBefore = await ev(() => window.__dowel.state.info.count);
check('关节已建立', infoBefore > 0, `${infoBefore} 触点`);

for (const [label, file, want] of [
  ['不支持的后缀 .ply', PLY, '不支持的格式'],
  ['外置 bin 的 .gltf', GLTF, '.glb'],
  ['截断的 .stl', BROKEN, '解析失败'],
  ['空 .obj', EMPTY_OBJ, '没有可用的网格'],
]) {
  await (await page.$('#fileInput')).uploadFile(file);
  await sleep(700);
  const t = await toast();
  check(`${label} → 提示含「${want}」`, t.includes(want), t.slice(0, 70));
  check(`${label} → 原模型还在`, (await partCount()) === 2, `${await partCount()} 件`);
  check(`${label} → 关节没丢`, (await ev(() => window.__dowel.state.info && window.__dowel.state.info.count)) === infoBefore);
}

console.log('\n[3] 好坏混合：好的照常载入，坏的单独说明');
await (await page.$('#fileInput')).uploadFile('testdata/part_11.stl', 'testdata/part_2.stl', 'testdata/part_13.stl', PLY);
await page.waitForFunction(() => window.__dowel.state.parts.length === 3, { timeout: 120000, polling: 200 });
check('3 个好文件都进来了', (await partCount()) === 3);
const fi = await fileInfo();
check('文件信息里写了跳过几个', /跳过 1 个/.test(fi), fi);
const tip = await ev(() => document.querySelector('#fileInfo').title || '');
check('鼠标悬停能看到原因', /不支持的格式/.test(tip), tip.slice(0, 50));

console.log('\n[4] 重复导入不留旧引用（看 WebGL 里真正驻留的几何数量）');
const mem = () => ev(() => ({
  parts: window.__dowel.state.parts.length,
  geo: window.__dowel.renderer.info.memory.geometries,
  tex: window.__dowel.renderer.info.memory.textures,
  history: window.__dowel.state.history.length,
  split: window.__dowel.state.splitHistory.length,
}));
const m0 = await mem();
let grew = 0;
for (let i = 0; i < 3; i++) {
  await (await page.$('#fileInput')).uploadFile('testdata/part_11.stl', 'testdata/part_2.stl');
  await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000, polling: 200 });
  await sleep(400);
  const m = await mem();
  if (m.geo > m0.geo + 4) grew++;
  console.log(`      第 ${i + 1} 次重载：几何 ${m.geo}（起点 ${m0.geo}）`);
}
const mEnd = await mem();
check('零件数每次都是新的 2 件', mEnd.parts === 2, `${m0.parts} → ${mEnd.parts}`);
check('历史已清空', mEnd.history === 0 && mEnd.split === 0, `history=${mEnd.history} split=${mEnd.split}`);
check('重载 3 次几何数量不累积', grew === 0, `${m0.geo} → ${mEnd.geo}`);

fs.rmSync(TMP, { recursive: true, force: true });
await browser.close();
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
