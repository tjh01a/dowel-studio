/* v2.20 阶段 5 第一刀：动效契约（ui/motion.js）与侧栏收起
 *
 * 这段测的重点有两个：
 *   1. 动效是**装饰**，不是状态机 —— reduced-motion 下压根不该启动，
 *      而且启动/收尾都不许影响「卡片是否可见」。
 *   2. 侧栏收起之后画布必须重新 resize。画布只在 window.resize 时自适应，
 *      侧栏一收一展不改窗口尺寸，漏了这一行就会看到被拉伸的画面。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import puppeteer from './edge_launch.mjs';
import { MOTION, EASING, KINDS, prefersReducedMotion, enter } from './src/ui/motion.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? '  → ' + extra : ''}`); }
};
const read = (p) => fs.readFileSync(path.join(HERE, p), 'utf8');

/* 假元素：只实现 enter() 用到的那几个方法，类名存在一个 Set 里 */
function fakeEl() {
  const cls = new Set();
  const listeners = new Map();
  return {
    offsetWidth: 100,
    classList: {
      add: (c) => cls.add(c),
      remove: (c) => cls.delete(c),
      contains: (c) => cls.has(c),
    },
    addEventListener: (t, fn) => listeners.set(t, fn),
    removeEventListener: (t) => listeners.delete(t),
    fire: (t, ev) => { const fn = listeners.get(t); if (fn) fn(ev); },
    get classes() { return [...cls]; },
    get listening() { return listeners.has('animationend'); },
  };
}
const win = (reduce) => ({ matchMedia: () => ({ matches: reduce }) });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

console.log('\n[1] 时长表必须落在计划书 §5 的区间里');
{
  const inRange = (v, lo, hi) => v >= lo && v <= hi;
  ok('步骤卡进场 160–220 ms', inRange(MOTION.step, 160, 220), String(MOTION.step));
  ok('结果卡进场与步骤卡同档', inRange(MOTION.result, 160, 220), String(MOTION.result));
  ok('抽屉 180–240 ms', inRange(MOTION.drawer, 180, 240), String(MOTION.drawer));
  ok('遮罩 180–240 ms', inRange(MOTION.backdrop, 180, 240), String(MOTION.backdrop));
  ok('提示 160–220 ms', inRange(MOTION.toast, 160, 220), String(MOTION.toast));
  ok('选中态 100–160 ms', inRange(MOTION.select, 100, 160), String(MOTION.select));
  ok('时长表是冻结的（不许运行时被改）', Object.isFrozen(MOTION));
  ok('六个种类，名字与 CSS 类一一对应', KINDS.length === 6 &&
    KINDS.join(',') === 'step,result,drawer,backdrop,toast,select', KINDS.join(','));

  const css = read('style.css');
  const m = /--ease:\s*([^;]+);/.exec(css);
  ok('EASING 与 style.css 的 --ease 是同一个值', !!m && m[1].trim() === EASING,
    m ? `css=${m[1].trim()} js=${EASING}` : '找不到 --ease');
  const stepDur = /animation:\s*enterStep\s+(\d+)ms/.exec(css);
  ok('CSS 里 enterStep 的时长等于 MOTION.step', !!stepDur && +stepDur[1] === MOTION.step,
    stepDur ? stepDur[1] : '找不到 enterStep');
  ok('结果卡共用同一段关键帧（不多维护一套）', /\.enter-result\s*\{\s*animation:\s*enterStep/.test(css));
  ok('reduced-motion 下显式关掉这两个类',
    /prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]{0,400}\.enter-step,\s*\.enter-result\s*\{\s*animation:\s*none\s*!important/.test(css));
}

console.log('\n[2] prefersReducedMotion：四种输入都不许崩');
{
  ok('用户要求减少 → true', prefersReducedMotion(win(true)) === true);
  ok('没要求 → false', prefersReducedMotion(win(false)) === false);
  ok('没有 window（Node / 测试）→ false', prefersReducedMotion(null) === false);
  ok('window 没有 matchMedia → false', prefersReducedMotion({}) === false);
  ok('matchMedia 抛错 → false（不能把界面带崩）',
    prefersReducedMotion({ matchMedia() { throw new Error('nope'); } }) === false);
}

console.log('\n[3] enter()：动效只是装饰');
{
  const el = fakeEl();
  ok('reduced-motion → 不加类，返回 false', (() => {
    const e = fakeEl();
    const r = enter(e, 'step', { win: win(true) });
    return r === false && e.classes.length === 0 && e.listening === false;
  })());
  ok('正常模式 → 加 enter-step，返回 true', (() => {
    const e = fakeEl();
    const r = enter(e, 'step', { win: win(false) });
    return r === true && e.classList.contains('enter-step');
  })());
  ok('enter 不改变元素可见性（不碰 hidden / style）', (() => {
    const e = fakeEl();
    enter(e, 'step', { win: win(false) });
    return !e.classList.contains('hidden') && e.classes.length === 1;
  })());

  enter(el, 'result', { win: win(false) });
  ok('animationend（事件来自元素本身）→ 摘掉类并注销监听', (() => {
    el.fire('animationend', { target: el });
    return el.classes.length === 0 && el.listening === false;
  })());

  const el2 = fakeEl();
  enter(el2, 'step', { win: win(false) });
  el2.fire('animationend', { target: { child: true } });   // 子元素冒上来的
  ok('animationend 来自子元素 → 不动（否则会被子元素的动画提前收掉）',
    el2.classList.contains('enter-step'));

  ok('元素为 null → false，不炸', enter(null, 'step', { win: win(false) }) === false);
  ok('元素没有 classList → false', enter({}, 'step', { win: win(false) }) === false);
  ok('种类拼错 → 当场抛错', (() => {
    try { enter(fakeEl(), 'stepp', { win: win(false) }); return false; }
    catch (e) { return /未知动效/.test(e.message); }
  })());
  ok('animate:false → 强制不动，返回 false', (() => {
    const e = fakeEl();
    return enter(e, 'step', { win: win(false), animate: false }) === false && e.classes.length === 0;
  })());
  ok('同一元素连续两次 → 只有一个类（.remove → reflow → .add）', (() => {
    const e = fakeEl();
    enter(e, 'step', { win: win(false) });
    enter(e, 'step', { win: win(false) });
    return e.classes.length === 1;
  })());
  ok('onDone 在收尾时被调用一次', (() => {
    const e = fakeEl();
    let n = 0;
    enter(e, 'step', { win: win(false), onDone: () => { n++; } });
    e.fire('animationend', { target: e });
    e.fire('animationend', { target: e });   // 再来一次不该重复回调
    return n === 1;
  })());
}

console.log('\n[4] 超时兜底：animationend 掉了也要收尾');
{
  const e = fakeEl();
  enter(e, 'step', { win: win(false) });
  ok('刚启动时类还在', e.classList.contains('enter-step'));
  await sleep(MOTION.step + 140);
  ok('超时后类被摘掉、监听也注销（不会一直挂着）', e.classes.length === 0 && e.listening === false);
}

console.log('\n[5] 模块纯净 + main.js 真的接上了');
{
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const mod = strip(read('src/ui/motion.js'));
  ok('motion.js 不碰 DOM 全局 / state / three',
    !/\$\(|\bdocument\b|\bstate\./.test(mod) && !/\bTHREE\b/.test(mod));
  ok('motion.js 不 import 任何东西', !/^\s*import\s/m.test(mod));

  const main = read('src/main.js');
  ok('setStep 给新卡加进场', /enter\(document\.querySelector\([\s\S]{0,80}'step'\)/.test(main));
  ok('结果卡也走同一段进场', /enter\(card, 'result'\)/.test(main));
  ok('侧栏收起会手动 resize 画布', /function setPanelCollapsed[\s\S]{0,900}?\bresize\(\)[\s\S]{0,40}?resizeLasso\(\)/.test(main));
  ok('Ctrl+B 接线存在', /e\.key\.toLowerCase\(\) === 'b'/.test(main));
  ok('#app 的收起类与 CSS 对齐', /panel-collapsed/.test(main) && /#app\.panel-collapsed/.test(read('style.css')));

  const html = read('index.html');
  ok('顶栏有收起按钮，带 aria-controls / aria-expanded',
    /id="btnPanelToggle"[\s\S]{0,200}aria-controls="panel"[\s\S]{0,80}aria-expanded="true"/.test(html));
  ok('快捷键面板里写了 Ctrl+B', /<kbd>Ctrl<\/kbd> \+ <kbd>B<\/kbd>/.test(html));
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
const PORT = server.address().port;
const URL0 = `http://127.0.0.1:${PORT}/`;

const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'C:/Windows/Temp/dowel-e2e-' + process.pid,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1600,1000'],
  defaultViewport: { width: 1440, height: 900 },
});
const page = await browser.newPage();
await page.setCacheEnabled(false);
const errs = [];
page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message.slice(0, 200)));
page.on('console', (m) => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 200)); });
const ev = (fn, ...a) => page.evaluate(fn, ...a);

console.log('\n[6] 浏览器：步骤卡进场（普通模式）');
await page.goto(URL0, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await ev(() => localStorage.clear());
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
/* ★ 坑：Edge 156 的无头模式默认就报 prefers-reduced-motion: reduce（实测 reduce=true /
   no-preference=false）。不显式改成 no-preference，这一整段断言永远看到「没加类」，
   还会让人误以为在真实浏览器里也不动。 */
await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
await sleep(400);
ok('普通模式下媒体查询是 no-preference（无头默认 reduce，必须显式改）',
  await ev(() => matchMedia('(prefers-reduced-motion: reduce)').matches === false));

ok('点第 1 步 → 卡片立刻带上 enter-step（同步加类）', await ev(() => {
  document.querySelector('#stepper .step[data-step="1"]').click();
  const c = document.querySelector('.step-card[data-for="1"]');
  return c.classList.contains('enter-step') && !c.classList.contains('hidden');
}));
await sleep(MOTION.step + 160);
ok('180 ms 后类被摘掉，卡片还可见（动效不负责显隐）', await ev(() => {
  const c = document.querySelector('.step-card[data-for="1"]');
  return !c.classList.contains('enter-step') && c.getBoundingClientRect().height > 0;
}));

console.log('\n[7] 浏览器：reduced-motion 模式（同一个动作，一条路径）');
await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
ok('媒体查询生效（页面里读到的是 reduce）',
  await ev(() => matchMedia('(prefers-reduced-motion: reduce)').matches === true));
ok('★ 换步时不会出现 enter-step（压根不启动，不是把时长设 0）', await ev(() => {
  document.querySelector('#stepper .step[data-step="1"]').click();
  return !document.querySelector('.step-card[data-for="1"]').classList.contains('enter-step');
}));
ok('卡片照样可见、可点（动效没被当成状态机）', await ev(() => {
  const c = document.querySelector('.step-card[data-for="1"]');
  return !c.classList.contains('hidden') && c.getBoundingClientRect().height > 0;
}));
await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);

console.log('\n[8] 浏览器：侧栏收起 / 展开 / 记住');
{
  const before = await ev(() => ({
    panel: Math.round(document.querySelector('#panel').getBoundingClientRect().width),
    canvas: Math.round(document.querySelector('#c').getBoundingClientRect().width),
    buf: document.querySelector('#c').width,
  }));
  ok('默认展开：侧栏 360 px', before.panel === 360, String(before.panel));

  ok('点按钮 → panel-collapsed 生效、aria-expanded=false', await ev(() => {
    document.querySelector('#btnPanelToggle').click();
    const app = document.querySelector('#app');
    const b = document.querySelector('#btnPanelToggle');
    return app.classList.contains('panel-collapsed') && b.getAttribute('aria-expanded') === 'false';
  }));
  await sleep(120);
  const after = await ev(() => ({
    panel: Math.round(document.querySelector('#panel').getBoundingClientRect().width),
    canvas: Math.round(document.querySelector('#c').getBoundingClientRect().width),
    buf: document.querySelector('#c').width,
    scroll: document.documentElement.scrollWidth <= window.innerWidth + 1,
    state: window.__dowel.panelCollapsed,
  }));
  ok('★ 侧栏宽度归零', after.panel === 0, String(after.panel));
  ok('★ 画布拿回那 360 px', after.canvas >= before.canvas + 340, `${before.canvas} → ${after.canvas}`);
  ok('★ 画布缓冲区也跟着重建了（漏 resize 的话这里不变）', after.buf > before.buf, `${before.buf} → ${after.buf}`);
  ok('没有横向滚动', after.scroll === true);
  ok('状态同步到 __dowel', after.state === true);

  ok('写进偏好（localStorage）', await ev(() => {
    try { return JSON.parse(localStorage.getItem('dowel.ui.prefs')).panelCollapsed === true; } catch (e) { return false; }
  }));

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
  await sleep(500);
  ok('★ 刷新后仍是收起（记住上次的选择）', await ev(() =>
    document.querySelector('#app').classList.contains('panel-collapsed') &&
    Math.round(document.querySelector('#panel').getBoundingClientRect().width) === 0));

  ok('再点一次 → 展开，宽度回到 360', await ev(async () => {
    document.querySelector('#btnPanelToggle').click();
    return !document.querySelector('#app').classList.contains('panel-collapsed');
  }));
  await sleep(120);
  ok('展开后宽度 360、aria-expanded=true', await ev(() =>
    Math.round(document.querySelector('#panel').getBoundingClientRect().width) === 360 &&
    document.querySelector('#btnPanelToggle').getAttribute('aria-expanded') === 'true'));

  ok('Ctrl+B 能收起', await ev(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true }));
    return document.querySelector('#app').classList.contains('panel-collapsed');
  }));
  ok('Ctrl+B 再按一次能展开', await ev(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true }));
    return !document.querySelector('#app').classList.contains('panel-collapsed');
  }));
  ok('在输入框里按 Ctrl+B 不触发（沿用 typing 判断）', await ev(() => {
    /* 不用 focus()：这个输入框在折叠着的高级区里，display:none 的元素 focus 不了。
       dispatchEvent 会自己设 target 并冒泡到 window，正好测到 typing(e.target) 这条判断。 */
    const inp = document.querySelector('#size');
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true }));
    return !document.querySelector('#app').classList.contains('panel-collapsed');
  }));
}

ok('全程无 JS 报错', errs.length === 0, errs.slice(0, 2).join(' | '));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
await browser.close();
server.close();
process.exit(fail ? 1 : 0);
