/* v2.21 阶段 5 第二刀：小视口（≤1024px）侧栏抽屉化
 *
 * 这刀最容易出的两个错，测试就盯着这两条：
 *   1. 窄屏下侧栏还占着一列 —— 手机上画布只剩 70px，等于没有 3D。
 *   2. 跨断点留下脏状态 —— 从 390 加宽到 1440 之后，右半边空着或者遮罩还在。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import puppeteer from './edge_launch.mjs';
import { MOTION } from './src/ui/motion.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? '  → ' + extra : ''}`); }
};
const read = (p) => fs.readFileSync(path.join(HERE, p), 'utf8');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* 取某个 @media 块的正文：从 header 后第一个 { 开始按花括号配对，避免被嵌套规则骗到。
   style.css 里有多个 max-width:1024px 的块（老的那个只藏文件条），用 marker 挑出抽屉那个。 */
function mediaBlock(css, header, marker = '') {
  let at = -1;
  for (;;) {
    at = css.indexOf(header, at + 1);
    if (at < 0) return '';
    const from = css.indexOf('{', at);
    if (from < 0) return '';
    let depth = 0;
    for (let i = from; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') { depth--; if (depth === 0) {
        const body = css.slice(from + 1, i);
        if (!marker || body.includes(marker)) return body;
        break;
      } }
    }
  }
}

console.log('\n[1] 静态：宽度阈值只写一次，且窄屏是抽屉不是一列');
{
  const css = read('style.css');
  const main = read('src/main.js');
  const html = read('index.html');
  const block = mediaBlock(css, '@media (max-width: 1024px)', 'position: fixed');
  ok('style.css 里有 max-width:1024px 的块', block.length > 200);
  ok('#app 在窄屏是单列（不再让出 360px）', /#app[^{]*\{[^}]*grid-template-columns:\s*(minmax\(0,\s*1fr\)|1fr)/.test(block));
  ok('收起状态也是单列（否则桌面那条 0 1fr 会把它压回去）',
    /#app\.panel-collapsed[^{]*\{[^}]*grid-template-columns:\s*(minmax\(0,\s*1fr\)|1fr)/.test(block));
  ok('#panel 在窄屏改成 position:fixed',
    /#panel\s*\{[^}]*position:\s*fixed/.test(block));
  ok('抽屉宽度有上限（手机上不能吃掉整屏）', /min\(360px,\s*86vw\)/.test(block));
  ok('收起 = 滑出屏幕', /#app\.panel-collapsed #panel\s*\{[^}]*translateX\(-100%\)/.test(block));
  ok('滑出后 visibility:hidden（滑走的按钮不能留在 Tab 序列里）',
    /#app\.panel-collapsed #panel\s*\{[^}]*visibility:\s*hidden/.test(block));
  ok('visibility 延迟到滑完才生效（否则动画变「瞬间消失」）',
    /visibility\s*0s\s*linear\s*220ms/.test(block));
  ok('子元素改成 inherit（不然被桌面那条 * 规则立即藏掉）',
    /#app\.panel-collapsed #panel \*\s*\{[^}]*visibility:\s*inherit/.test(block));
  ok('遮罩只在窄屏出现', /\.panel-backdrop\s*\{[^}]*display:\s*block/.test(block));
  ok('遮罩默认点不到、面板打开后才可点',
    /#app:not\(\.panel-collapsed\) \.panel-backdrop\s*\{[^}]*pointer-events:\s*auto/.test(block));

  ok('index.html 有 #panelBackdrop', /id="panelBackdrop"[^>]*class="panel-backdrop"/.test(html));
  ok('main.js 接了遮罩点击', /\$\('#panelBackdrop'\)\?\.addEventListener\('click'/.test(main));
  ok('main.js 的 Esc 分支里关抽屉', /isNarrow\(\)\s*&&\s*!state\.panelCollapsed/.test(main));
  ok('关抽屉时把焦点还给开关（键盘用户不能掉进空气）', /focus\(\{\s*preventScroll:\s*true\s*\}\)/.test(main));
  ok('「没存过偏好才默认收起」只在一个函数里判定', /function startsCollapsed\(\)/.test(main) &&
    (main.match(/function startsCollapsed/g) || []).length === 1);
  /* 阈值只该在 mqNarrow 里写一次 —— 散在别处迟早两边不一致（注释里的「≤1024 px」不算） */
  const hits = (main.match(/max-width:\s*1024px/g) || []).length;
  ok('main.js 里 max-width:1024px 只出现一次', hits === 1, `实际 ${hits} 次`);
}

console.log('\n[2] 静态：抽屉时长与动效契约同源');
{
  const css = read('style.css');
  const block = mediaBlock(css, '@media (max-width: 1024px)', 'position: fixed');
  ok(`抽屉 220ms = MOTION.drawer(${MOTION.drawer})`,
    block.includes(`transform ${MOTION.drawer}ms`));
  ok(`遮罩 200ms = MOTION.backdrop(${MOTION.backdrop})`,
    block.includes(`opacity ${MOTION.backdrop}ms`));
  ok('抽屉这一档落在计划书的 180–240ms 区间',
    MOTION.drawer >= 180 && MOTION.drawer <= 240);
}

/* ---------------------------------------------------------------- 浏览器段 */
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
const URL0 = `http://127.0.0.1:${server.address().port}/`;

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'C:/Windows/Temp/dowel-e2e-' + process.pid,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1000,800'],
  defaultViewport: { width: 900, height: 700 },
});
const page = await browser.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message.slice(0, 200)));
page.on('console', (m) => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 200)); });
const ev = (fn, ...a) => page.evaluate(fn, ...a);
const rect = () => ev(() => {
  const r = document.querySelector('#panel').getBoundingClientRect();
  return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) };
});

console.log('\n[3] 浏览器 900×700：第一次进来，画布优先');
await page.goto(URL0, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await ev(() => localStorage.clear());
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await sleep(500);
{
  ok('没存过偏好 + 窄屏 → 默认收起', await ev(() => window.__dowel.panelCollapsed === true));
  const r = await rect();
  ok('★ 面板整个在视口外（right ≤ 0）', r.right <= 0, JSON.stringify(r));
  ok('★ 画布拿到整幅宽度（900，不是 580）',
    Math.abs(await ev(() => document.querySelector('#c').getBoundingClientRect().width) - 900) <= 1);
  ok('窄屏无横向滚动', await ev(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  ok('遮罩此时点不到', await ev(() => getComputedStyle(document.querySelector('#panelBackdrop')).pointerEvents === 'none'));
  ok('按钮 aria-expanded=false', await ev(() => document.querySelector('#btnPanelToggle').getAttribute('aria-expanded') === 'false'));
  ok('收起时文案是「展开面板」',
    await ev(() => document.querySelector('#btnPanelToggle').getAttribute('aria-label') === '展开面板'));
}

console.log('\n[4] 打开 → 遮罩 → Esc → 焦点');
{
  await ev(() => document.querySelector('#btnPanelToggle').click());
  await sleep(360);
  const r = await rect();
  ok('★ 面板滑进视口，宽 360', r.left >= -1 && Math.abs(r.width - 360) <= 1, JSON.stringify(r));
  ok('遮罩变可点、不透明 1',
    await ev(() => {
      const s = getComputedStyle(document.querySelector('#panelBackdrop'));
      return s.pointerEvents === 'auto' && s.opacity === '1';
    }));
  ok('aria-expanded=true', await ev(() => document.querySelector('#btnPanelToggle').getAttribute('aria-expanded') === 'true'));

  /* 面板打开时点一下侧栏里的东西，不该把它关掉 */
  await ev(() => document.querySelector('.step-card[data-for="1"]').click());
  await sleep(120);
  ok('点面板内部不会关掉面板', await ev(() => window.__dowel.panelCollapsed === false));

  await ev(() => document.querySelector('#panelBackdrop').click());
  await sleep(360);
  ok('★ 点遮罩关闭', await ev(() => window.__dowel.panelCollapsed === true));
  ok('★ 关闭后焦点回到开关', await ev(() => document.activeElement && document.activeElement.id === 'btnPanelToggle'));

  await ev(() => document.querySelector('#btnPanelToggle').click());
  await sleep(360);
  await page.keyboard.press('Escape');
  await sleep(200);
  ok('Esc 也能关', await ev(() => window.__dowel.panelCollapsed === true));
}

console.log('\n[5] 窄屏点了步骤 → 面板自动打开（否则换了步什么也看不见）');
{
  await ev(() => document.querySelector('#stepper .step[data-step="1"]').click());
  await sleep(360);
  ok('★ 点第 1 步后抽屉打开', await ev(() => window.__dowel.panelCollapsed === false));
  const r = await rect();
  ok('抽屉真的在屏幕里', r.left >= -1, JSON.stringify(r));
}

console.log('\n[6] 手机竖屏 390×844');
{
  await page.setViewport({ width: 390, height: 844 });
  await sleep(300);
  /* [5] 已经把抽屉打开了，这里确保是开的（这条测的是「打开时长什么样」） */
  if (await ev(() => window.__dowel.panelCollapsed === true)) await ev(() => window.__dowel.togglePanel());
  await sleep(360);
  const r = await rect();
  const want = Math.round(390 * 0.86);
  ok(`★ 面板宽 = 86vw ≈ ${want}（不占满整屏，露出后面的画布）`, Math.abs(r.width - want) <= 2, JSON.stringify(r));
  ok('390 宽无横向滚动', await ev(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  const cw = await ev(() => document.querySelector('#c').getBoundingClientRect().width);
  ok('画布宽 = 390（不再被侧栏吃掉）', Math.abs(cw - 390) <= 1, `实际 ${cw}`);
}

console.log('\n[7] 跨断点：加宽到 1440 不能留脏状态');
{
  await page.setViewport({ width: 1440, height: 900 });
  await sleep(400);
  const r = await rect();
  ok('★ 面板回到流里，宽 360（不是还浮着）', Math.abs(r.width - 360) <= 1 && r.left === 0, JSON.stringify(r));
  ok('★ 遮罩在宽屏不显示',
    await ev(() => getComputedStyle(document.querySelector('#panelBackdrop')).display === 'none'));
  ok('宽屏无横向滚动', await ev(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  const lbl = await ev(() => ({
    label: document.querySelector('#btnPanelToggle').getAttribute('aria-label'),
    st: window.__dowel.panelCollapsed,
    panelW: Math.round(document.querySelector('#panel').getBoundingClientRect().width),
  }));
  ok('打开时文案是「收起面板」', lbl.label === '收起面板', JSON.stringify(lbl));

  /* 缩回窄屏：状态是「打开」，抽屉应该还开着（不能变回一列） */
  await page.setViewport({ width: 900, height: 700 });
  await sleep(400);
  const r2 = await rect();
  ok('★ 缩回 900 → 抽屉还开着（状态没被断点重置）', r2.left >= -1 && r2.right <= 900, JSON.stringify(r2));
  ok('缩回后画布仍是整幅 900',
    Math.abs(await ev(() => document.querySelector('#c').getBoundingClientRect().width) - 900) <= 1);
}

console.log('\n[8] 无 JS 报错');
ok('全程无 JS 报错', errs.length === 0, errs.join(' | '));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
await browser.close();
server.close();
process.exit(fail ? 1 : 0);
