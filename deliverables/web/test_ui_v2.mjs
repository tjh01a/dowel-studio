/* v2.0 UI/UX 回归（自启动静态服务 + headless Edge）
   覆盖：设计系统 token、顶栏步骤、吸底操作区、A/B 槽、按需渲染、抽屉、
   快捷键面板、高级区记忆、响应式。运行：node test_ui_v2.mjs */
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

console.log('\n== V1 首屏与设计系统 ==');
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await sleep(600);

check('页面标题正确', (await page.title()).includes('销钉工坊'));
check('body 是浅色底', await ev(() => getComputedStyle(document.body).backgroundColor) === 'rgb(244, 245, 247)');
check('主色 token 是墨色', await ev(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()) === '#111827');
check('卡片是白底', await ev(() => getComputedStyle(document.querySelector('.card')).backgroundColor) === 'rgb(255, 255, 255)');
check('主按钮是墨色底', await ev(() => getComputedStyle(document.querySelector('#btnPick')).backgroundColor) === 'rgb(17, 24, 39)');
check('浮层没有 backdrop-filter', await ev(() => getComputedStyle(document.querySelector('#hud .hud-step')).backdropFilter === 'none'));
check('正文不小于 13px', await ev(() => parseFloat(getComputedStyle(document.body).fontSize) >= 13));
check('首屏欢迎卡可见', await ev(() => !document.querySelector('#welcomeCard').classList.contains('hidden')));
check('首屏导入卡可见', await ev(() => !document.querySelector('#dropCard').classList.contains('hidden')));
check('首屏流程卡可见', await ev(() => !document.querySelector('#tipsCard').classList.contains('hidden')));
check('首屏模型摘要隐藏', await ev(() => document.querySelector('#modelSummary').classList.contains('hidden')));

console.log('\n== V2 顶栏与布局 ==');
check('顶栏 4 个步骤', await ev(() => document.querySelectorAll('#stepper .step').length) === 4);
check('第 1 步高亮', await ev(() => document.querySelector('#stepper .step[data-step="1"]').classList.contains('on')));
check('导出按钮初始禁用', await ev(() => document.querySelector('#btnExportTop').disabled));
check('撤销按钮初始禁用', await ev(() => document.querySelector('#btnUndo').disabled));
check('快捷键按钮存在', await ev(() => !!document.querySelector('#btnKeys')));
check('侧栏是纵向 flex', await ev(() => {
  const s = getComputedStyle(document.querySelector('#panel'));
  return s.display === 'flex' && s.flexDirection === 'column';
}));
check('滚动容器可滚动', await ev(() => {
  const el = document.querySelector('#panelScroll');
  return getComputedStyle(el).overflowY === 'auto';
}));
check('吸底操作区可见', await ev(() => document.querySelector('#panelFoot').getBoundingClientRect().height > 20));
check('主按钮在第 1 步不显示', await ev(() => document.querySelector('#panelFoot .foot-group[data-foot="step2"]').classList.contains('hidden')));
check('DOM id 无重复', await ev(() => {
  const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
  return new Set(ids).size === ids.length;
}));
check('视口工具按钮有 tooltip', await ev(() => {
  const b = document.querySelector('#btnExplode');
  const c = getComputedStyle(b, '::after').content;
  return c && c !== 'none' && c.length > 2;
}));
check('页面没有横向滚动', await ev(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

console.log('\n== V3 导入与零件列表 ==');
await (await page.$('#fileInput')).uploadFile('testdata/part_11.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length === 1, { timeout: 120000 });
await sleep(900);
check('导入后欢迎卡隐藏', await ev(() => document.querySelector('#welcomeCard').classList.contains('hidden')));
check('导入后流程卡隐藏', await ev(() => document.querySelector('#tipsCard').classList.contains('hidden')));
check('导入后显示模型摘要', await ev(() => !document.querySelector('#modelSummary').classList.contains('hidden')));
check('导入后显示视图工具', await ev(() => !document.querySelector('#viewTools').classList.contains('hidden')));
check('导入后到第 2 步', await ev(() => window.__dowel.state.step) === 2);
check('文件条含文件名', (await ev(() => document.querySelector('#fileInfo').textContent)).includes('part_11'));
check('零件列表一行', await ev(() => document.querySelectorAll('#partList .part-row').length) === 1);
check('未选零件时序号是 1', await ev(() => document.querySelector('#partList .part-row .part-tag').textContent.trim()) === '1');

console.log('\n== V4 A/B 选择槽 ==');
await ev(() => document.querySelector('#partList .part-row').click());
await sleep(700);
check('A 槽已填充', await ev(() => document.querySelector('#slotA').classList.contains('filled')));
check('A 槽显示零件名', (await ev(() => document.querySelector('#slotA .slot-name').textContent)).includes('part_11'));
check('A 槽清空按钮出现', await ev(() => !document.querySelector('#btnClearA').classList.contains('hidden')));
check('接口提示要求 Shift 选 B', (await ev(() => document.querySelector('#interfaceInfo').textContent)).includes('Shift'));
check('未选 B 时下一步禁用', await ev(() => document.querySelector('#btnStep3').disabled));
check('选 A 后底部主按钮可见', await ev(() => document.querySelector('#btnStep3').getBoundingClientRect().height > 20));
await ev(() => document.querySelector('#btnClearA').click());
await sleep(500);
check('清除 A 后槽位复位', await ev(() => !document.querySelector('#slotA').classList.contains('filled')));

console.log('\n== V5 按需渲染 ==');
await sleep(900);
const f0 = await ev(() => window.__dowel.frames);
await sleep(1300);
const f1 = await ev(() => window.__dowel.frames);
check('静止 1.3s 几乎不渲染', f1 - f0 <= 3, `frames +${f1 - f0}`);
await ev(() => window.__dowel.invalidate());
await sleep(350);
const f2 = await ev(() => window.__dowel.frames);
check('置脏后恢复渲染', f2 > f1, `+${f2 - f1}`);

console.log('\n== V6 快捷键与浮层 ==');
await ev(() => document.querySelector('#btnKeys').click());
await sleep(300);
check('快捷键面板打开', await ev(() => !document.querySelector('#keysPanel').classList.contains('hidden')));
await page.keyboard.press('Escape');
await sleep(300);
check('Esc 关闭快捷键面板', await ev(() => document.querySelector('#keysPanel').classList.contains('hidden')));
await ev(() => document.activeElement && document.activeElement.blur());
await page.keyboard.press('2');
await sleep(500);
check('数字键 2 回到选关节', await ev(() => window.__dowel.state.step) === 2);
await page.keyboard.press('3');
await sleep(300);
check('数字键 3 未解锁不跳转', await ev(() => window.__dowel.state.step) === 2);
await ev(() => document.activeElement && document.activeElement.blur());
await page.keyboard.down('Shift');
await page.keyboard.press('/');
await page.keyboard.up('Shift');
await sleep(300);
check('? 打开快捷键面板', await ev(() => !document.querySelector('#keysPanel').classList.contains('hidden')));
await ev(() => document.querySelector('#btnKeysOk').click());

console.log('\n== V7 高级区与偏好 ==');
check('高级区默认折叠', await ev(() => document.querySelector('#advBox').open === false));
await ev(() => document.querySelector('#advBox summary').click());
await sleep(300);
check('高级区可展开', await ev(() => document.querySelector('#advBox').open === true));
check('展开状态写入偏好', JSON.parse(await ev(() => localStorage.getItem('dowel.ui.prefs'))).advOpen === true);
await ev(() => document.querySelector('#shapeGroup button[data-shape="square"]').click());
await sleep(300);
check('形状分段同步原生 select', await ev(() => document.querySelector('#shape').value) === 'square');
check('形状分段高亮正确', await ev(() => document.querySelector('#shapeGroup button[data-shape="square"]').classList.contains('on')));
await ev(() => {
  const s = document.querySelector('#exportScope');
  s.value = 'changed';
  s.dispatchEvent(new Event('change', { bubbles: true }));
});
await sleep(200);
check('导出范围写入偏好', JSON.parse(await ev(() => localStorage.getItem('dowel.ui.prefs'))).exportScope === 'changed');

console.log('\n== V8 导出抽屉与响应式 ==');
await ev(() => document.querySelector('#btnExportTop').click());
await sleep(400);
check('无结果时不打开抽屉', await ev(() => !document.querySelector('#exportDrawer').classList.contains('open')));
await page.setViewport({ width: 1280, height: 800 });
await sleep(600);
check('1280 宽无横向滚动', await ev(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
check('1280 宽侧栏 360px', await ev(() => Math.round(document.querySelector('#panel').getBoundingClientRect().width)) === 360);
await page.setViewport({ width: 1100, height: 760 });
await sleep(500);
check('1100 宽步骤只显示数字', await ev(() => getComputedStyle(document.querySelector('#stepper .step[data-step="3"] span')).display === 'none'));
await page.setViewport({ width: 900, height: 700 });
await sleep(500);
check('900 宽无横向滚动', await ev(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
check('900 宽隐藏文件条', await ev(() => getComputedStyle(document.querySelector('#fileInfo')).display === 'none'));

check('全程无 JS 报错', errs.length === 0, errs[0] || '');

console.log(`\n通过 ${pass} / 失败 ${fail}`);
if (fail) { console.log('\n失败项：'); fails.forEach((f) => console.log(' - ' + f)); }
await browser.close();
server.close();
process.exit(fail ? 1 : 0);

