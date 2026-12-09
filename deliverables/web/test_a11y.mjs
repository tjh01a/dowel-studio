/* v2.22 阶段 5 第三刀：键盘焦点圈 + 读屏播报
 *
 * 这刀测的是「看不见的人能不能用」：
 *   1. 浮层盖上来以后，Tab 不许跑到被盖住的画布/侧栏里（眼睛看得见的地方，焦点得在同一个地方）；
 *   2. 关掉浮层，焦点要回到打开它的那个按钮（不然 Tab 从文档开头重来）；
 *   3. 提示要有一个「常驻在无障碍树里」的地方发声音 —— #toast 在 display:none 时不进树，写进去读屏不播。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import puppeteer from './edge_launch.mjs';
import { isVisible, focusables, trapFocus, FOCUSABLE_SELECTOR } from './src/ui/focus.js';
import { announce, LIVE_IDS } from './src/ui/live.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? '  → ' + extra : ''}`); }
};
const read = (p) => fs.readFileSync(path.join(HERE, p), 'utf8');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

console.log('\n[1] 静态：播报区、只读样式、接线');
{
  const html = read('index.html');
  const css = read('style.css');
  const main = read('src/main.js');
  const focusSrc = read('src/ui/focus.js');

  ok('#livePolite 常驻且 polite',
    /id="livePolite"[^>]*role="status"[^>]*aria-live="polite"/.test(html));
  ok('#liveAssertive 是 assertive（报错要插播）',
    /id="liveAssertive"[^>]*aria-live="assertive"/.test(html));
  ok('两个播报区都 aria-atomic（整句念，不念半句）',
    (html.match(/aria-atomic="true"/g) || []).length >= 2);
  ok('#toast 改成 aria-hidden（否则同一句话念两遍）',
    /id="toast"[^>]*aria-hidden="true"/.test(html) && !/id="toast"[^>]*aria-live=/.test(html));
  ok('.sr-only 存在', /\.sr-only\s*\{/.test(css));
  ok('.sr-only 不是 display:none / visibility:hidden（那样读屏也读不到）', (() => {
    const i = css.indexOf('.sr-only');
    const body = css.slice(i, css.indexOf('}', i));
    return !/display:\s*none/.test(body) && !/visibility:\s*hidden/.test(body) &&
      /position:\s*absolute/.test(body) && /clip-path/.test(body);
  })());
  ok('main.js 用了 trapFocus 与 announce', /import \{ trapFocus \}/.test(main) && /import \{ announce \}/.test(main));
  ok('toast 会播报，且 err 走 assertive', /announce\(msg,\s*\{\s*urgent:\s*type === 'err'\s*\}\)/.test(main));
  ok('换步骤会播报', /announce\(`第 \$\{n\} 步/.test(main));
  ok('三个浮层都接了焦点圈',
    (main.match(/trapFocus\(/g) || []).length >= 3);
  ok('focus.js 不 import 任何东西（纯模块，能在 Node 里单测）', !/^\s*import\s/m.test(focusSrc));
  ok('focus.js 不碰全局 document（只当兜底，可注入）', !/^\s*(const|let)\s+\w+\s*=\s*document\./m.test(focusSrc));

  /* 同一时刻只开一层浮层：三层各自开的时候都要把另外两层收掉，
     否则两个 keydown 监听互相抢 Tab、Esc 也不知道先关哪个。 */
  const fnBody = (src, name) => {
    const i = src.indexOf(`function ${name}(`);
    if (i < 0) return '';
    const j = src.indexOf('\n}', i);
    return src.slice(i, j + 2);
  };
  const od = fnBody(main, 'openDrawer'), ook = fnBody(main, 'openKeys'), spc = fnBody(main, 'setPanelCollapsed');
  ok('三层浮层互斥（开一层先收掉另两层）',
    /setPanelCollapsed\(true\)/.test(od) && /closeKeys\(\)/.test(od) &&
    /closeDrawer\(\)/.test(ook) && /setPanelCollapsed\(true\)/.test(ook) &&
    /closeDrawer\(\)/.test(spc) && /closeKeys\(\)/.test(spc),
    `openDrawer=${od.length} openKeys=${ook.length} setPanelCollapsed=${spc.length}`);
}

/* ---------------------------------------------------------------- 假对象 */
function fakeDoc() {
  const ls = [];
  const doc = {
    activeElement: null,
    addEventListener: (t, fn) => ls.push({ t, fn }),
    removeEventListener: (t, fn) => { const i = ls.findIndex(l => l.fn === fn); if (i >= 0) ls.splice(i, 1); },
    fire: (ev) => ls.slice().forEach(l => l.fn(ev)),
    get listenerCount() { return ls.length; },
  };
  return doc;
}
const fakeEl = (id, doc) => ({ id, focus() { doc.activeElement = this; } });
function fakeRoot(list) {
  return { querySelectorAll: () => list, contains: (el) => list.includes(el) };
}
const keyTab = (shift = false) => {
  const e = { key: 'Tab', shiftKey: shift, prevented: false, preventDefault() { this.prevented = true; } };
  return e;
};

console.log('\n[2] isVisible：五种输入都不许崩');
{
  ok('null → false', isVisible(null) === false);
  ok('hidden=true → false', isVisible({ hidden: true }) === false);
  ok('没有布局（rects 空）→ false',
    isVisible({ getClientRects: () => [] }) === false);
  ok('假对象（没有 getClientRects）→ true，逼测试去 mock 一整套 DOM 没意义',
    isVisible({}) === true);
  ok('visibility:hidden → false（抽屉收起时是 hidden 不是 none，布局还在）', (() => {
    const el = { getClientRects: () => [{}], ownerDocument: { defaultView: { getComputedStyle: () => ({ visibility: 'hidden', display: 'block' }) } } };
    return isVisible(el) === false;
  })());
  ok('display:none → false', (() => {
    const el = { getClientRects: () => [{}], ownerDocument: { defaultView: { getComputedStyle: () => ({ visibility: 'visible', display: 'none' }) } } };
    return isVisible(el) === false;
  })());
  ok('正常可见 → true（fixed 浮层里的按钮也算，因为不用 offsetParent 判断）', (() => {
    const el = { getClientRects: () => [{}], ownerDocument: { defaultView: { getComputedStyle: () => ({ visibility: 'visible', display: 'block' }) } } };
    return isVisible(el) === true;
  })());
}

console.log('\n[3] focusables：过滤 + 容错');
{
  const doc = fakeDoc();
  const a = fakeEl('a', doc), b = { hidden: true }, c = { id: 'c', getClientRects: () => [] };
  ok('过滤掉 hidden 与没布局的', focusables(fakeRoot([a, b, c])).length === 1);
  ok('顺序不变（按文档顺序）', focusables(fakeRoot([a]))[0] === a);
  ok('root 为 null → []', focusables(null).length === 0);
  ok('root 没有 querySelectorAll → []', focusables({}).length === 0);
  ok('选择器里排除了 disabled 与 tabindex=-1',
    /button:not\(\[disabled\]\)/.test(FOCUSABLE_SELECTOR) && /tabindex="-1"/.test(FOCUSABLE_SELECTOR));
}

console.log('\n[4] trapFocus：四个边界');
{
  const doc = fakeDoc();
  const a = fakeEl('a', doc), b = fakeEl('b', doc), c = fakeEl('c', doc);
  const list = [a, b, c];
  const root = fakeRoot(list);

  const release = trapFocus(root, { doc });
  ok('打开时把焦点挪进第一个可聚焦元素', doc.activeElement === a);
  ok('挂上了 keydown 监听', doc.listenerCount === 1);

  doc.activeElement = c;
  const e1 = keyTab(false);
  doc.fire(e1);
  ok('在最后一个按 Tab → 回到第一个（阻止默认，否则会跳去浏览器地址栏）', e1.prevented && doc.activeElement === a);

  const e2 = keyTab(true);
  doc.fire(e2);
  ok('在第一个按 Shift+Tab → 到最后一个', e2.prevented && doc.activeElement === c);

  doc.activeElement = b;
  const e3 = keyTab(false);
  doc.fire(e3);
  ok('在中间按 Tab → 不动（交给浏览器自己走）', !e3.prevented && doc.activeElement === b);

  /* 焦点跑到容器外（比如用户点了画布）再按 Tab，要拉回来 */
  const outside = fakeEl('outside', doc);
  doc.activeElement = outside;
  const e4 = keyTab(false);
  doc.fire(e4);
  ok('焦点在容器外按 Tab → 拉回第一个', e4.prevented && doc.activeElement === a);

  release();
  ok('release 摘掉监听', doc.listenerCount === 0);
  ok('release 不重复恢复焦点（第二次调用是空操作）', (() => {
    doc.activeElement = outside;
    release();
    return doc.activeElement === outside;
  })());
}
{
  /* 空容器：不许把人锁死 */
  const doc = fakeDoc();
  doc.activeElement = fakeEl('x', doc);
  trapFocus(fakeRoot([]), { doc });
  const e = keyTab(false);
  doc.fire(e);
  ok('容器里没有可聚焦元素 → 不拦 Tab（宁可放出去，也不锁死）', !e.prevented);
}
{
  const doc = fakeDoc();
  const prev = fakeEl('prev', doc);
  doc.activeElement = prev;
  const a = fakeEl('a', doc);
  const release = trapFocus(fakeRoot([a]), { doc });
  ok('moveFocus 默认会抢焦点', doc.activeElement === a);
  release();
  ok('release 默认把焦点还给打开前的元素', doc.activeElement === prev);
}
{
  const doc = fakeDoc();
  const prev = fakeEl('prev', doc);
  doc.activeElement = prev;
  const a = fakeEl('a', doc);
  trapFocus(fakeRoot([a]), { doc, moveFocus: false });
  ok('moveFocus:false 时不抢焦点（跨断点重算用）', doc.activeElement === prev);
}

console.log('\n[5] announce：一个声音');
{
  const mk = () => {
    const store = { polite: [], urgent: [] };
    const els = {
      [LIVE_IDS.polite]: { set textContent(v) { store.polite.push(v); }, get textContent() { return store.polite[store.polite.length - 1] || ''; } },
      [LIVE_IDS.urgent]: { set textContent(v) { store.urgent.push(v); }, get textContent() { return store.urgent[store.urgent.length - 1] || ''; } },
    };
    return { doc: { getElementById: (id) => els[id] || null }, store };
  };
  const t1 = mk();
  ok('普通提示写 polite 区', announce('已加 2 根销钉', { doc: t1.doc }) === true && t1.store.polite.at(-1) === '已加 2 根销钉');
  ok('urgent 写 assertive 区', announce('导入失败', { doc: t1.doc, urgent: true }) === true && t1.store.urgent.at(-1) === '导入失败');
  ok('同一句话连播两次：先清空再写（否则读屏认为没变、不播）', (() => {
    const t = mk();
    announce('一样的话', { doc: t.doc });
    const before = t.store.polite.length;
    announce('一样的话', { doc: t.doc });
    return t.store.polite.length === before + 2 && t.store.polite.at(-2) === '';
  })());
  ok('空文本 → false，不写', announce('   ', { doc: mk().doc }) === false);
  ok('文本为 null → false', announce(null, { doc: mk().doc }) === false);
  ok('没有播报区 → false，不崩', announce('x', { doc: { getElementById: () => null } }) === false);
  ok('没有 doc → false，不崩', announce('x', { doc: null }) === false);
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

/* 页面里自己算「可见可聚焦」的下标：不复用实现，避免自己测自己 */
const VISIBLE_FOCUS_SEL = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
const inPanel = () => ev(() => !!document.activeElement && document.querySelector('#panel').contains(document.activeElement));
const isProbe = (n) => ev((id) => document.activeElement && document.activeElement.id === id, n);

/* 往面板尾部塞三个探针按钮：面板在第 1 步只有一两个按钮，不足以验证「首尾回环」。
   它们是真的 DOM 按钮，trapFocus 每次按 Tab 都会重新算列表，所以能测到「列表是活的」。 */
const addProbes = () => ev(() => {
  const p = document.querySelector('#panel');
  for (let i = 0; i < 3; i++) {
    const b = document.createElement('button');
    b.id = 'probe' + i;
    b.textContent = 'P' + i;
    b.style.cssText = 'position:absolute;left:2px;top:2px;width:9px;height:9px;font-size:0;padding:0;border:0;background:#000;';
    p.appendChild(b);
  }
});
const dropProbes = () => ev(() => ['probe0', 'probe1', 'probe2'].forEach(id => document.getElementById(id)?.remove()));
/* 面板里第一个真正可聚焦的元素（不含探针） */
const focusPanelFirst = () => ev((sel) => {
  const list = [...document.querySelectorAll(sel)].filter((el) => {
    if (!el.getClientRects().length || el.id.startsWith('probe')) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && document.querySelector('#panel').contains(el);
  });
  if (list[0]) list[0].focus();
  return list.length;
}, VISIBLE_FOCUS_SEL);

console.log('\n[6] 浏览器 900：抽屉把 Tab 圈在面板里');
await page.goto(URL0, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await ev(() => localStorage.clear());
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await sleep(500);
{
  await ev(() => document.querySelector('#btnPanelToggle').click());
  await sleep(360);
  ok('★ 打开抽屉后焦点已经进了面板', await inPanel());

  let stayed = true;
  for (let i = 0; i < 22; i++) {
    await page.keyboard.press('Tab');
    if (!await inPanel()) { stayed = false; break; }
  }
  ok('★ 连按 22 次 Tab 始终没跑出面板', stayed);

  await addProbes();
  const n = await focusPanelFirst();
  /* 第 1 步面板里只有一个真按钮（选择文件），所以这里只要求 ≥1；
     下面那条「第一个按 Shift+Tab → 探针 2」才是真正验证回环的断言（列表里有 1 真 + 3 探针）。 */
  ok('面板里找到可聚焦元素', n >= 1, `n=${n}`);
  await page.keyboard.down('Shift');
  await page.keyboard.press('Tab');
  await page.keyboard.up('Shift');
  ok('★ 在面板第一个按 Shift+Tab → 回到面板最后一个（探针 2），不是跳去画布后面', await isProbe('probe2'));

  await ev(() => document.getElementById('probe2').focus());
  await page.keyboard.press('Tab');
  ok('★ 在面板最后一个按 Tab → 回到面板第一个', await ev(() => {
    const el = document.activeElement;
    return !!el && document.querySelector('#panel').contains(el) && !el.id.startsWith('probe');
  }));
  await dropProbes();

  await ev(() => document.querySelector('#panelBackdrop').click());
  await sleep(360);
  ok('★ 关掉抽屉后焦点回到开关按钮', await ev(() => document.activeElement.id === 'btnPanelToggle'));
}

console.log('\n[7] 浏览器：提示走播报区（toast 只负责看得见）');
{
  ok('页面里有 polite / assertive 两个播报区',
    await ev(() => !!document.querySelector('#livePolite') && !!document.querySelector('#liveAssertive')));
  ok('#toast 是 aria-hidden（不会同一句念两遍）',
    await ev(() => document.querySelector('#toast').getAttribute('aria-hidden') === 'true'));

  await ev(() => document.querySelector('#stepper .step[data-step="1"]').click());
  await sleep(120);
  const stepText = await ev(() => document.querySelector('#livePolite').textContent);
  ok('换步骤 → 播报「第 1 步 · 导入」', /^第 1 步 · 导入$/.test(stepText), stepText);

  /* 拖一个 .ply 进去 → 真走到导入失败那条路（比直接点被禁用的导出按钮真实） */
  await ev(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['x'], 'bad.ply', { type: 'application/octet-stream' }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await sleep(500);
  const urgent = await ev(() => document.querySelector('#liveAssertive').textContent);
  ok('导入报错 → assertive 区拿到那句错', /不支持的格式/.test(urgent), urgent);
}

console.log('\n[8] 浏览器 1440：快捷键面板也圈住，Esc 关掉还焦点');
{
  await page.setViewport({ width: 1440, height: 900 });
  await sleep(400);
  /* 用真鼠标点（会聚焦按钮）：这样「关掉后焦点回到打开它的按钮」才是真实的路径 ——
     程序化 .click() 不会给按钮焦点，测出来的是假问题。 */
  await page.click('#btnKeys');
  await sleep(200);
  ok('打开快捷键面板后焦点在面板内',
    await ev(() => document.querySelector('#keysPanel').contains(document.activeElement)));
  let inside = true;
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    if (!await ev(() => document.querySelector('#keysPanel').contains(document.activeElement))) { inside = false; break; }
  }
  ok('★ 连按 12 次 Tab 没跑出快捷键面板', inside);
  await page.keyboard.press('Escape');
  await sleep(150);
  ok('Esc 关闭且焦点回到「?」按钮',
    await ev(() => document.querySelector('#keysPanel').classList.contains('hidden') &&
      document.activeElement.id === 'btnKeys'));
}

console.log('\n[9] 无 JS 报错');
/* 拖 .ply 那条是「导入失败」的预期路径，它本来就会打一条 console.error —— 不算缺陷 */
const realErrs = errs.filter(e => !/不支持的格式/.test(e));
ok('全程无 JS 报错（导入失败那条预期日志除外）', realErrs.length === 0, realErrs.join(' | '));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
await browser.close();
server.close();
process.exit(fail ? 1 : 0);
