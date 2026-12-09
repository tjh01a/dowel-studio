/* v2.2 专项回归：自动销钉预览、颜色减颜色文案、切削红蓝、完成态按钮
   运行：node test_v22.mjs */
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

console.log('\n== D1 自动模式销钉预览 ==');
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await sleep(500);
await (await page.$('#fileInput')).uploadFile('testdata/part_11.stl', 'testdata/part_2.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
await sleep(600);
await ev(() => {
  const d = window.__dowel;
  d.selectByName('part_11');
  d.selectByName('part_2', true);
});
await page.waitForFunction(() => window.__dowel.state.info, { timeout: 60000 });
await sleep(400);
await ev(() => window.__dowel.setStep(3));
await page.waitForFunction(() => window.__dowel.autoPreview.visible, { timeout: 60000 });

const ap = await ev(() => window.__dowel.autoPreview);
check('自动预览可见', ap.visible === true);
check('自动销钉是金色', ap.color === '#f2c14e', ap.color);
check('自动销钉有长度', ap.scale[2] > 1, JSON.stringify(ap.scale));
check('自动位置说明与修整后的锚点一致', await ev(() => {
  const d = window.__dowel, atCenter = d.state.autoPlan.p.distanceTo(d.state.info.center) < 0.01;
  return atCenter ? /接触面中心/.test(d.autoPreview.note) : /离中心/.test(d.autoPreview.note);
}), ap.note.slice(0, 40));

console.log('\n== D1b 鼠标扫过画布不应吹掉自动预览 ==');
await ev(() => {
  const c = document.querySelector('canvas');
  for (let i = 0; i < 6; i++) {
    c.dispatchEvent(new PointerEvent('pointermove', {
      clientX: 700 + i * 30, clientY: 400 + i * 20, bubbles: true, pointerId: 1, pointerType: 'mouse',
    }));
  }
});
await sleep(250);
const ap2 = await ev(() => window.__dowel.autoPreview);
check('扫过画布后自动预览仍可见', ap2.visible === true, `visible=${ap2.visible}`);
check('扫过画布后销钉还在原位', JSON.stringify(ap2.pos) === JSON.stringify(ap.pos), JSON.stringify(ap2.pos));
check('扫过画布后提示没被清', ap2.note === ap.note, ap2.note.slice(0, 40));

console.log('\n== D2 颜色减颜色文案 ==');
check('选项 B 是「蓝色减去红色」', await ev(() => document.querySelector('#carveSide option[value="B"]').textContent.includes('蓝色减去红色')));
check('选项 A 是「红色减去蓝色」', await ev(() => document.querySelector('#carveSide option[value="A"]').textContent.includes('红色减去蓝色')));
check('页面不再出现「刻 A / 刻 B」', await ev(() => !/刻\s*[AB]/.test(document.querySelector('#panelScroll').innerText)));
check('说明写明谁削谁', await ev(() => /红色件被蓝色削/.test(document.querySelector('#paramNote').textContent)));

console.log('\n== D3 切削预览按执行方上色 ==');
/* v2.27.1：第 3 步默认改成「按需打通」了，这一组断言测的是贴形预览的颜色语义，
   所以先显式点回「贴形」，否则测的就不是同一件事。默认值本身由 test_default_clearance 守。 */
await ev(() => {
  const btn = document.querySelector('#carveModeGroup button[data-carve="shape"]');
  if (btn) btn.click();
});
await sleep(1500);
check('切到贴形后按钮状态跟着变', await ev(() => window.__dowel.state.carveMode === 'shape'));
await page.waitForFunction(() => /蓝色减去红色/.test(document.querySelector('#cutLegend').textContent));
const cutB = await ev(() => {
  const m = window.__dowel.state.cutPreviewMeshes[0];
  return m ? { color: m.material.color.getHex(), n: window.__dowel.state.cutPreviewMeshes.length } : null;
});
check('默认「蓝色减去红色」预览是蓝色', cutB && cutB.color === 0x3B82F6, cutB ? hex(cutB.color) : 'null');
check('切削预览有网格', cutB && cutB.n >= 1, cutB ? String(cutB.n) : 'null');
check('图例写「蓝色减去红色」', await ev(() => /蓝色减去红色/.test(document.querySelector('#cutLegend').textContent)), await ev(() => document.querySelector('#cutLegend').textContent));

await ev(() => {
  const s = document.querySelector('#carveSide');
  s.value = 'A';
  s.dispatchEvent(new Event('change', { bubbles: true }));
});
await page.waitForFunction(() => /红色减去蓝色/.test(document.querySelector('#cutLegend').textContent));
const cutA = await ev(() => {
  const m = window.__dowel.state.cutPreviewMeshes[0];
  return m ? m.material.color.getHex() : null;
});
check('切到「红色减去蓝色」预览变红', cutA === 0xE5484D, cutA ? hex(cutA) : 'null');
check('图例写「红色减去蓝色」', await ev(() => /红色减去蓝色/.test(document.querySelector('#cutLegend').textContent)));

/* v2.27.1：默认的按需打通那条路，预览颜色必须和图例「谁被削」一致
   （原来写成反色：被削的是 B 却画成红，看着像削错了件） */
console.log('\n== D3b 按需打通：预览颜色 = 被削那一方 ==');
await ev(() => {
  const s = document.querySelector('#carveSide');
  s.value = 'B';
  s.dispatchEvent(new Event('change', { bubbles: true }));
  document.querySelector('#carveModeGroup button[data-carve="wall"]')?.click();
});
await page.waitForFunction(() => window.__dowel.state.cutPreviewMeshes.length && /间隙/.test(document.querySelector('#cutLegend').textContent), { timeout: 60000 });
const wallCut = await ev(() => {
  const m = window.__dowel.state.cutPreviewMeshes[0];
  return {
    mode: window.__dowel.state.carveMode,
    color: m ? m.material.color.getHex() : null,
    legend: document.querySelector('#cutLegend').textContent.replace(/\s+/g, ' ').trim(),
  };
});
check('默认（按需打通）预览是蓝色：被削的是 B', wallCut.color === 0x3B82F6,
  (wallCut.color ? hex(wallCut.color) : 'null') + ' / ' + wallCut.legend.slice(0, 40));
check('图例说明削的是 B 件', /B\s*件被削|蓝色/.test(wallCut.legend), wallCut.legend.slice(0, 50));

console.log('\n== D4 生成完成态按钮 ==');
await page.click('#btnStep4');
await sleep(500);
await page.evaluate(() => document.querySelector('#btnGenerate').click());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000 });
await sleep(700);

check('生成后显示双按钮', await ev(() => !document.querySelector('#genDoneActions').classList.contains('hidden')));
check('生成后隐藏「一键加销钉」', await ev(() => document.querySelector('#btnGenerate').classList.contains('hidden')));
check('双按钮是「上一步 / 导出」', await ev(() => {
  const t = document.querySelector('#genDoneActions').innerText;
  return /上一步/.test(t) && /导出/.test(t);
}));

await page.click('#btnBackStep3');
await sleep(900);
check('上一步后历史清空', await ev(() => window.__dowel.state.history.length === 0));
check('上一步后回到第 3 步', await ev(() => window.__dowel.stepInfo.step === 3), JSON.stringify(await ev(() => window.__dowel.stepInfo)));
check('上一步后恢复「一键加销钉」', await ev(() => !document.querySelector('#btnGenerate').classList.contains('hidden')));
check('上一步后隐藏双按钮', await ev(() => document.querySelector('#genDoneActions').classList.contains('hidden')));
check('上一步后提示怎么换关节', await ev(() => /换关节/.test(document.querySelector('#toast').textContent)));

await page.evaluate(() => document.querySelector('#btnGenerate').click());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000 });
await sleep(700);
await page.evaluate(() => document.querySelector('#btnExportNow').click());
await sleep(600);
check('导出按钮打开抽屉', await ev(() => document.querySelector('#exportDrawer').classList.contains('open')));
check('抽屉显示导出卡片', await ev(() => !document.querySelector('#exportCard').classList.contains('hidden')));

console.log('\n== D5 手动布点撤销后点位保留 ==');
await ev(() => document.querySelector('#btnDrawerClose').click());
await sleep(400);
await ev(() => document.querySelector('#btnBackStep3').click());
await sleep(800);
await ev(() => window.__dowel.setPlaceMode('manual'));
await sleep(300);
await ev(() => { window.__dowel.addManualAtUV(0, 0); window.__dowel.addManualAtUV(3, 2); });
await sleep(500);
const nPeg = await ev(() => window.__dowel.state.manual.length);
check('手动放了至少一根', nPeg >= 1, `n=${nPeg}`);
await ev(() => document.querySelector('#btnStep4').click());
await page.waitForFunction(() => window.__dowel.state.step === 4, { timeout: 30000 });
await ev(() => document.querySelector('#btnGenerate').click());
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000 });
await sleep(700);
await ev(() => document.querySelector('#btnBackStep3').click());
await sleep(1000);
check('手动撤销后回到手动模式', await ev(() => window.__dowel.state.placeMode === 'manual'));
check('手动撤销后点位还在', await ev((n) => window.__dowel.state.manual.length === n, nPeg), `now=${await ev(() => window.__dowel.state.manual.length)}`);
check('手动撤销后标记还在', await ev((n) => window.__dowel.state.markers.length === n, nPeg));
check('手动撤销后提示写了根数', await ev(() => /根还在/.test(document.querySelector('#toast').textContent)));

check('全程无 JS 报错', errs.length === 0, errs[0]);

console.log(`\n通过 ${pass} / 失败 ${fail}`);
if (fail) { console.log(fails.map(f => '  FAIL ' + f).join('\n')); process.exitCode = 1; }
await browser.close();
server.close();

