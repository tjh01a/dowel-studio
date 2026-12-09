/* 基准截图与容差比对（v2.27 阶段 7 第二刀）
 *
 * 为什么不用「断言 DOM id 在不在」：id 一直在，按钮却可能被侧栏挤到画布外、
 * 幽灵销钉可能没画出来、徽章可能又退回纯色 —— 这些只有看画面才知道。
 *
 * 做法：三个确定性场景 → 截图 → 和 docs/baseline/ 里的基准逐像素比。
 *   node visual_check.mjs            比对（退出码 1 = 有场景超差）
 *   node visual_check.mjs --update   用当前画面重写基准（只在有意改界面时用）
 *
 * 像素比对放在浏览器里做（canvas 2D 读两图算差值），Node 侧不需要 PNG 解码依赖。
 * 基准是**跟机器/驱动绑定**的：换显卡、换 Edge 大版本后要重跑 --update，这一点写在 baseline/README.md。
 */
import puppeteer from './edge_launch.mjs';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(HERE, 'dist');
const BASE = path.join(HERE, 'docs', 'baseline');
const SHOTS = path.join(HERE, 'docs', 'shots');
const UPDATE = process.argv.includes('--update');

/* 容差：同一台机器上重复跑一般 0 差异；留一点给抗锯齿与字体微调。
   mean = 全图平均通道差（0–255）；pct10 = 单通道差 >10 的像素占比（%）。 */
const TOL = { mean: 1.2, pct10: 2.0 };

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const f = path.join(DIST, u === '/' ? 'index.html' : u);
  if (!f.startsWith(DIST) || !fs.existsSync(f)) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;

fs.mkdirSync(BASE, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: 'new',
  userDataDir: 'C:/Windows/Temp/dowel-visual-' + process.pid,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--window-size=1440,1000'],
  defaultViewport: { width: 1440, height: 1000 },
});
const page = await browser.newPage();
await page.setCacheEnabled(false);
const errs = [];
page.on('pageerror', e => errs.push(e.message.slice(0, 200)));
const ev = (fn, ...a) => page.evaluate(fn, ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (n, c, x = '') => {
  if (c) { pass++; console.log('  ok  ' + n + (x ? '  (' + x + ')' : '')); }
  else { fail++; console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); }
};

/* 在页面里比两张图：返回 {w,h,mean,pct10,max} */
async function compare(dataA, dataB) {
  return ev(async ([a, b]) => {
    const load = (src) => new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('图片解码失败'));
      im.src = src;
    });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    if (ia.width !== ib.width || ia.height !== ib.height) {
      return { w: ia.width, h: ia.height, w2: ib.width, h2: ib.height, sizeMismatch: true };
    }
    const c = document.createElement('canvas');
    c.width = ia.width; c.height = ia.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(ia, 0, 0);
    const da = g.getImageData(0, 0, c.width, c.height).data;
    g.clearRect(0, 0, c.width, c.height);
    g.drawImage(ib, 0, 0);
    const db = g.getImageData(0, 0, c.width, c.height).data;
    let sum = 0, over = 0, max = 0;
    const n = da.length / 4;
    for (let i = 0; i < da.length; i += 4) {
      let m = 0;
      for (let k = 0; k < 3; k++) {
        const d = Math.abs(da[i + k] - db[i + k]);
        sum += d;
        if (d > m) m = d;
      }
      if (m > 10) over++;
      if (m > max) max = m;
    }
    return { w: ia.width, h: ia.height, mean: +(sum / (n * 3)).toFixed(3), pct10: +(over / n * 100).toFixed(2), max };
  }, [dataA, dataB]);
}

async function compareOrSave(name, buf) {
  const cur = 'data:image/png;base64,' + buf.toString('base64');
  const basePath = path.join(BASE, name + '.png');
  if (UPDATE || !fs.existsSync(basePath)) {
    fs.writeFileSync(basePath, buf);
    console.log(`  base ${name}.png  ${UPDATE ? '已更新' : '首次生成'}`);
    pass++;
    return;
  }
  const base = 'data:image/png;base64,' + fs.readFileSync(basePath).toString('base64');
  const r = await compare(base, cur);
  if (r.sizeMismatch) {
    check(`${name} 尺寸一致`, false, `${r.w}x${r.h} vs ${r.w2}x${r.h2}`);
    return;
  }
  const ok = r.mean <= TOL.mean && r.pct10 <= TOL.pct10;
  check(`${name} 在容差内`, ok,
    `mean ${r.mean} (≤${TOL.mean}) · >10 的像素 ${r.pct10}% (≤${TOL.pct10}%) · max ${r.max}`);
  if (!ok) {
    fs.writeFileSync(path.join(SHOTS, `visual_fail_${name}_current.png`), buf);
    console.log(`  → 当前画面已存 docs/shots/visual_fail_${name}_current.png（基准 docs/baseline/${name}.png）`);
  }
}

/* ---------------- 场景 ---------------- */
console.log(`\n基准截图比对（${UPDATE ? '更新基准' : '比对'}）· 视口 1440×1000 · Edge 无头\n`);
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__dowel, { timeout: 60000 });
await (await page.$('#fileInput')).uploadFile('testdata/colored_pair.3mf');
await page.waitForFunction(() => window.__dowel.state.parts.length === 2, { timeout: 120000 });
await sleep(900);
const names = await ev(() => window.__dowel.state.parts.map(p => p.name));
await ev(([a, b]) => { window.__dowel.selectByName(a, false); window.__dowel.selectByName(b, true); }, names);
await page.waitForFunction(() => !!window.__dowel.state.info, { timeout: 120000 });
await ev(() => {
  const el = document.querySelector('#autoCount'); el.value = '2'; el.dispatchEvent(new Event('change', { bubbles: true }));
  window.__dowel.unlockStep(4); window.__dowel.setStep(3);
});
await page.waitForFunction(() => /自动方案/.test(document.querySelector('#autoPreviewNote').textContent), { timeout: 60000, polling: 200 });
await sleep(1200);

/* ① 画布：两根幽灵销钉 + A/B 贴片（这是「界面说 2 根，画面真的是 2 根」的证据） */
const canvasEl = await page.$('#c');
await compareOrSave('v3_step3_two_pins', await canvasEl.screenshot({ type: 'png' }));

/* ② 关节清单卡 */
await ev(() => { const b = document.querySelector('#btnGenerate'); b.disabled = false; b.click(); });
await page.waitForFunction(() => window.__dowel.state.history.length === 1, { timeout: 180000, polling: 300 });
await sleep(1400);
const cardEl = await page.$('#jointCard');
await compareOrSave('v3_joint_card', await cardEl.screenshot({ type: 'png' }));

/* ③ 导出抽屉：导出前汇总 */
await ev(() => document.querySelector('#btnExportTop').click());
await sleep(700);
const drawerEl = await page.$('#exportDrawer');
await compareOrSave('v3_drawer_summary', await drawerEl.screenshot({ type: 'png' }));

check('全程无 JS 报错', errs.length === 0, errs.slice(0, 2).join(' | '));

console.log(`\n${fail ? 'FAIL' : 'PASS'}  ${pass} 通过 / ${fail} 失败` +
  (UPDATE ? '（基准已更新，请把 docs/baseline 一起提交）' : ''));
await browser.close();
server.close();
process.exit(fail ? 1 : 0);
