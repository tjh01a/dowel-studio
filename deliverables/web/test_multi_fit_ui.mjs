/* v2.6 界面回归：高级选项里的「一起让位」多件勾选
   验证：控件存在 → 开关展开 → 只列 A/B 之外的零件 → 勾选/全选/清空 → 汇总文字 → 不改老功能
   运行：node test_multi_fit_ui.mjs（自起静态服务 + 无头 Edge） */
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
const ev = (fn, ...a) => page.evaluate(fn, ...a);

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });

console.log('\n== U1 控件结构 ==');
{
  const r = await ev(() => ({
    toggle: !!document.querySelector('#multiFit'),
    box: !!document.querySelector('#multiFitBox'),
    list: !!document.querySelector('#multiFitList'),
    all: !!document.querySelector('#btnMultiAll'),
    none: !!document.querySelector('#btnMultiNone'),
    sum: !!document.querySelector('#multiFitSum'),
    hiddenFirst: document.querySelector('#multiFitBox').classList.contains('hidden'),
  }));
  check('开关存在', r.toggle);
  check('列表 / 全选 / 清空 / 汇总齐全', r.list && r.all && r.none && r.sum);
  check('默认收起', r.hiddenFirst);
}

console.log('\n== U2 导入 3 个零件后列出来 ==');
await ev(() => { const cb = document.querySelector('#multiFit'); cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); });
const input = await page.$('#fileInput');
await input.uploadFile('testdata/part_11.stl', 'testdata/part_2.stl', 'testdata/part_13.stl');
await page.waitForFunction(() => window.__dowel.state.parts.length >= 3, { timeout: 180000 });
{
  const r = await ev(() => {
    const d = window.__dowel;
    d.selectByName('part_11', false);
    d.selectByName('part_2', true);
    return { parts: d.state.parts.length, a: d.state.a && d.state.a.name, b: d.state.b && d.state.b.name };
  });
  check('3 个零件导入', r.parts === 3, String(r.parts));
  check('A/B 已选上', r.a === 'part_11' && r.b === 'part_2', `${r.a} / ${r.b}`);
  await new Promise(r2 => setTimeout(r2, 200));
  const list = await ev(() => ({
    rows: [...document.querySelectorAll('#multiFitList .multi-row')].map(x => x.textContent.replace(/\s+/g, ' ').trim()),
    hint: document.querySelector('#multiFitHint').textContent,
    empty: !!document.querySelector('#multiFitList .multi-empty'),
  }));
  check('列表只有第三件（A/B 不出现）', list.rows.length === 1, list.rows.join(' | '));
  check('第三件是 part_13', list.rows[0] && list.rows[0].includes('part_13'), list.rows[0] || '');
  check('提示里写明给谁让位', /让位/.test(list.hint) && /part_2/.test(list.hint), list.hint.trim().slice(0, 40));
  check('不是空态', !list.empty);
}

console.log('\n== U3 勾选 / 汇总 / 全选 / 清空 ==');
{
  const r1 = await ev(() => {
    const d = window.__dowel;
    const names = d.multiFit(['part_13']);
    return { names, st: d.multiFitState, sum: document.querySelector('#multiFitSum').textContent };
  });
  check('multiFit() 勾上 part_13', r1.names.length === 1 && r1.names[0] === 'part_13', r1.names.join(','));
  check('钩子状态同步', r1.st.on === true && r1.st.names.length === 1);
  check('汇总文字「已勾 1 件」', /已勾 1 件/.test(r1.sum), r1.sum);
  check('汇总带面数', /件 · .*面/.test(r1.sum), r1.sum);
  const rowOn = await ev(() => document.querySelector('#multiFitList .multi-row').classList.contains('on'));
  check('勾选行高亮', rowOn);

  const r2 = await ev(() => {
    document.querySelector('#btnMultiAll').click();
    return window.__dowel.multiFitState;
  });
  check('全选后仍只有 1 件（只有一件可选）', r2.names.length === 1, r2.names.join(','));
  const r3 = await ev(() => {
    document.querySelector('#btnMultiNone').click();
    return window.__dowel.multiFitState;
  });
  check('清空后 0 件', r3.names.length === 0, r3.names.join(','));
  const sum0 = await ev(() => document.querySelector('#multiFitSum').textContent);
  check('汇总回到「已勾 0 件」', /已勾 0 件/.test(sum0), sum0);
}

console.log('\n== U3b 鼠标划过列表 → 对应零件高亮 ==');
{
  /* 先记下悬停前这件的外观，移开后要一模一样 */
  const before = await ev(() => {
    const p = window.__dowel.state.parts.find(x => x.name === 'part_13');
    const m = p.material;
    return { vc: m.vertexColors, transparent: m.transparent, opacity: m.opacity, color: m.color.getHex(), emissive: m.emissive.getHex() };
  });
  const rowName = await ev(() => {
    const row = document.querySelector('#multiFitList .multi-row');
    if (!row) return '';
    row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    const st = window.__dowel.spotState;
    return st ? st.name : '';
  });
  check('划到第一行时该零件亮起', rowName === 'part_13', rowName);
  const st = await ev(() => window.__dowel.spotState);
  check('高亮色是琥珀且实心', st && st.color === 0xf5a623 && st.transparent === false && st.opacity === 1,
    st ? `#${st.color.toString(16)} op=${st.opacity}` : 'null');
  await ev(() => document.querySelector('#multiFitList').dispatchEvent(new MouseEvent('mouseleave')));
  check('移出列表后高亮收起', (await ev(() => window.__dowel.spotState)) === null);
  const after = await ev(() => {
    const p = window.__dowel.state.parts.find(x => x.name === 'part_13');
    const m = p.material;
    return { vc: m.vertexColors, transparent: m.transparent, opacity: m.opacity, color: m.color.getHex(), emissive: m.emissive.getHex() };
  });
  check('移开后材质完全还原', JSON.stringify(before) === JSON.stringify(after),
    `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
}

console.log('\n== U4 关掉开关不影响别的参数 ==');
{
  const r = await ev(() => {
    const cb = document.querySelector('#multiFit');
    cb.checked = false;
    cb.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      hidden: document.querySelector('#multiFitBox').classList.contains('hidden'),
      clearFit: document.querySelector('#clearFit').checked,
      carve: document.querySelector('#carveSide').value,
    };
  });
  check('关掉后列表收起', r.hidden);
  check('消除互嵌开关不受影响', r.clearFit === true);
  check('谁被削不受影响', r.carve === 'B', r.carve);
}

check('全程无 JS 报错', errs.length === 0, errs.slice(0, 2).join(' | '));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
await browser.close();
server.close();
if (fail) { console.log(fails.map(f => ' - ' + f).join('\n')); process.exit(1); }

