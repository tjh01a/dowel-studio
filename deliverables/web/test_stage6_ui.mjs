/* v2.26 阶段 6 收口：真实浏览器里把「多关节 + 清单 + 多位置 + 会话」走一遍
 *
 * 纯逻辑测试测不到的东西全在这里：
 *   - 清单卡是不是真的出现在侧栏（而不是写了个空容器）
 *   - 自动 2 根时预览给的是 2 根，生成出来的也是 2 根（不能各说一个数）
 *   - 禁用之后销钉藏起来、导出汇总里少一根
 *   - 重新导入同一个模型，关节能不能挂回清单（且标成待重算）
 */
import puppeteer from './edge_launch.mjs';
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
  userDataDir: 'C:/Windows/Temp/dowel-e2e-' + process.pid,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1440,1000'],
  defaultViewport: { width: 1440, height: 1000 },
});
const page = await browser.newPage();
await page.setCacheEnabled(false);
const errs = [];
page.on('pageerror', e => errs.push(e.message.slice(0, 200)));
const ev = (fn, ...a) => page.evaluate(fn, ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { pass++; console.log('  ok  ' + n + (x ? '  (' + x + ')' : '')); } else { fail++; console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); } };

async function loadModel() {
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
  await (await page.$('#fileInput')).uploadFile('testdata/colored_pair.3mf');
  await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
  await sleep(600);
}
await loadModel();
const names = await ev(() => window.__dowel.state.parts.map(p => p.name));
console.log('件名：' + names.join(' / '));

console.log('\n== S1 选 A/B → 自动 2 根 → 清单出现 J1 ==');
await ev(([a, b]) => { window.__dowel.selectByName(a, false); window.__dowel.selectByName(b, true); }, names);
await page.waitForFunction(() => !!window.__dowel.state.info, { timeout: 120000 });
await ev(() => {
  const el = document.querySelector('#autoCount'); el.value = '2'; el.dispatchEvent(new Event('change', { bubbles: true }));
  window.__dowel.unlockStep(4); window.__dowel.setStep(3);
});
await page.waitForFunction(() => /自动方案/.test(document.querySelector('#autoPreviewNote').textContent), { timeout: 60000, polling: 200 });
const note = await ev(() => document.querySelector('#autoPreviewNote').textContent.replace(/\s+/g, ' ').trim());
check('预览说的是自动方案', /自动方案/.test(note), note.slice(0, 70));
const planned = await ev(() => window.__dowel.state.autoPlans.length);
check('预览给了根数（1 或 2，放不下要说明）', planned >= 1, 'plans=' + planned + ' / ' + note.slice(0, 50));
check('要 2 根时至少不是「假装 2 根」：要么 2 根，要么说明只够几根',
  planned === 2 || /只够/.test(note), note.slice(0, 60));

await ev(() => { const b = document.querySelector('#btnGenerate'); b.disabled = false; b.click(); });
await page.waitForFunction(() => window.__dowel.state.history.length >= 1 ||
  document.querySelector('#toast').className.indexOf('err') >= 0, { timeout: 180000, polling: 300 });
check('生成成功', await ev(() => window.__dowel.state.history.length === 1),
  await ev(() => document.querySelector('#toast').textContent));
const h0 = await ev(() => {
  const h = window.__dowel.state.history[0];
  return { id: h.id, status: h.status, pegs: h.positions.length, issues: h.issues };
});
check('关节拿到稳定 ID（J1）', h0.id === 'J1', JSON.stringify(h0));
check('生成根数 = 预览根数（预览与结果同一套位置）', h0.pegs === planned, `plan=${planned} gen=${h0.pegs}`);
check('每个关节都带状态（不是只有几何）', ['ok', 'warn', 'blocked'].includes(h0.status), h0.status);

const card = await ev(() => {
  const c = document.querySelector('#jointCard');
  const rows = [...document.querySelectorAll('#jointList .joint-row')].map(r => r.textContent.replace(/\s+/g, ' ').trim());
  return { hidden: c.classList.contains('hidden'), summary: document.querySelector('#jointSummary').textContent, rows };
});
check('清单卡出现了', !card.hidden);
check('清单里有 J1 和件名', card.rows.length === 1 && /J1/.test(card.rows[0]), card.rows.join(' | ').slice(0, 90));
check('清单写了销钉数与状态', /根/.test(card.rows[0]) && /(就绪|待校验|装不进)/.test(card.rows[0]), card.rows[0].slice(0, 90));
check('汇总一句话', /个关节/.test(card.summary), card.summary);

const exported = await ev(() => window.__dowel.debugBuild3mf(true));
check('生成后的彩色 3MF 可解包，包含两件和每根独立销', exported.size > 0 &&
  exported.objects === 2 + h0.pegs && exported.counts.components === exported.objects &&
  exported.counts.paint > 0, JSON.stringify(exported.counts));

console.log('\n== S2 导出前汇总 ==');
await ev(() => document.querySelector('#btnExportTop').click());
await sleep(400);
const ds = await ev(() => {
  const el = document.querySelector('#drawerSummary');
  return { hidden: el.classList.contains('hidden'), text: el.textContent.replace(/\s+/g, ' ').trim() };
});
check('抽屉里有导出前汇总', !ds.hidden && /导出前/.test(ds.text), ds.text.slice(0, 80));
check('汇总说清关节数与销钉数', /个关节/.test(ds.text) && /根销钉/.test(ds.text), ds.text.slice(0, 80));
await ev(() => document.querySelector('#btnDrawerClose').click());

console.log('\n== S3 禁用一组：不进导出 ==');
await ev(() => document.querySelector('#jointList .joint-row button[data-act="toggle"]').click());
await sleep(300);
const dis = await ev(() => ({
  off: window.__dowel.state.history[0].disabled,
  vis: window.__dowel.state.dowels.every(d => d.visible === false),
  count: document.querySelector('#historyCount').textContent,
}));
check('禁用标记写进关节', dis.off === true);
check('销钉在视口里藏起来了', dis.vis === true);
check('清单计数写「禁用 1」', /禁用 1/.test(dis.count), dis.count);

console.log('\n== S4 保存会话 → 重载 → 关节挂回来（待重算）==');
await ev(() => document.querySelector('#btnJointSave').click());
await sleep(300);
const saved = await ev(() => {
  const t = localStorage.getItem('dowel.session.v1');
  if (!t) return null;
  const s = JSON.parse(t);
  return { v: s.version, n: s.joints.length, a: s.joints[0].aName, pegs: s.joints[0].pegs, hasGeo: 'a' in s.joints[0] };
});
check('会话存进本机（带版本号）', !!saved && saved.v === 1 && saved.n === 1, JSON.stringify(saved));
check('会话只存参数不存几何', !!saved && saved.hasGeo === false);

await loadModel();
const st = await ev(() => ({
  stale: window.__dowel.state.staleJoints.length,
  rows: [...document.querySelectorAll('#jointList .joint-row')].map(r => r.textContent.replace(/\s+/g, ' ').trim()),
  badge: document.querySelector('#jointList .j-badge') ? document.querySelector('#jointList .j-badge').textContent : '',
  cardHidden: document.querySelector('#jointCard').classList.contains('hidden'),
}));
check('重新导入同一模型后关节挂回清单', !st.cardHidden && st.rows.length >= 1, st.rows.join(' | ').slice(0, 90));
check('恢复出来的标「待重算」（不冒充已算过）', /待重算/.test(st.badge), st.badge);
check('恢复的行有「重算」按钮', /重算/.test(st.rows[0] || ''), (st.rows[0] || '').slice(0, 90));

check('全程无 JS 报错', errs.length === 0, errs.slice(0, 2).join(' | '));

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
await browser.close();
server.close();
process.exit(fail ? 1 : 0);
