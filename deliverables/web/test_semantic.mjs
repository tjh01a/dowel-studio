/* v2.23 阶段 5 第四刀：状态不只靠颜色（A/B 语义徽章 + 选中件字母贴片）
 *
 * 这刀只有一个验收点：**把颜色拿掉，还能分清 A 和 B 吗**。
 * 所以测试分三层：
 *   1. 纯逻辑 —— 徽章里必须有字母、形状约定必须冻结、未知角色/状态必须抛错；
 *   2. 静态 —— DOM 里每个 A/B 标记都得带字母，CSS 里两角色形状不同，还要有 forced-colors 兜底；
 *   3. 浏览器 —— 真的选中 A/B 后，图例徽章有字、3D 里出现字母贴片、取消后贴片消失。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import puppeteer from './edge_launch.mjs';
import { ROLES, STATUS_ICONS, roleOf, badgeHtml, roleLabel, roleName, statusIcon, statusHtml } from './src/ui/semantic.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? '  → ' + extra : ''}`); }
};
const read = (p) => fs.readFileSync(path.join(HERE, p), 'utf8');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

console.log('\n[1] 纯逻辑：角色表与徽章');
{
  ok('三个角色都在：a / b / cut', ['a', 'b', 'cut'].every(k => ROLES[k]));
  ok('角色表是冻结的（不能运行时改字母）',
    Object.isFrozen(ROLES) && Object.isFrozen(ROLES.a));
  ok('A 的字母是 A、形状是圆', roleOf('a').letter === 'A' && roleOf('a').shape === 'circle');
  ok('B 的字母是 B、形状是圆角方', roleOf('b').letter === 'B' && roleOf('b').shape === 'square');
  ok('A / B 形状必须不同（否则又只能靠颜色分）', roleOf('a').shape !== roleOf('b').shape);
  ok('徽章 HTML 里带字母', badgeHtml('a') === '<i class="cdot a" aria-hidden="true">A</i>', badgeHtml('a'));
  ok('B 徽章带 B', /class="cdot b"[^>]*>B</.test(badgeHtml('b')));
  ok('切削徽章不是字母 A/B（别和件混了）',
    !/[AB]</.test(badgeHtml('cut')) && badgeHtml('cut').includes('✂'));
  ok('徽章是 aria-hidden（字母是视觉冗余，读屏念文字就够）', badgeHtml('a').includes('aria-hidden="true"'));
  ok('「A 件（红）」把字母和颜色名都说出来', roleLabel('a') === 'A 件（红）', roleLabel('a'));
  ok('「B 件（蓝）」', roleLabel('b') === 'B 件（蓝）', roleLabel('b'));
  ok('件名单独取', roleName('b') === 'B 件');

  let threw = 0;
  try { roleOf('x'); } catch { threw++; }
  try { badgeHtml('red'); } catch { threw++; }
  try { roleLabel(''); } catch { threw++; }
  ok('未知角色 / 乱传一律抛错（不许静默变成空徽章）', threw === 3, `抛了 ${threw} 次`);
}

console.log('\n[2] 纯逻辑：状态图标');
{
  ok('四种状态齐全', ['ok', 'warn', 'bad', 'unknown'].every(k => STATUS_ICONS[k]));
  ok('ok 是 ✔', statusIcon('ok') === '✔');
  ok('warn 是 ⚠', statusIcon('warn') === '⚠');
  ok('bad 是 ✕（不是 emoji 红叉，字体不好会变方块）', statusIcon('bad') === '✕');
  ok('statusHtml 是「图标 + 文字」，图标 aria-hidden',
    statusHtml('bad', '没切断') === '<i class="st bad" aria-hidden="true">✕</i>没切断', statusHtml('bad', '没切断'));
  let threw = false;
  try { statusIcon('nope'); } catch { threw = true; }
  ok('未知状态抛错', threw);
}

console.log('\n[3] 静态：DOM 里不许出现「只有颜色」的 A/B 标记');
{
  const html = read('index.html');
  const main = read('src/main.js');

  const legend = (html.match(/<div class="ab-legend">[\s\S]*?<\/div>/) || [''])[0];
  ok('切割面板图例里 A 和 B 都带字母',
    /class="cdot a"[^>]*>A</.test(legend) && /class="cdot b"[^>]*>B</.test(legend), legend.slice(0, 120));
  ok('图例写「A 件 · 红」而不是只写「红色件」', /A 件 · 红/.test(legend) && /B 件 · 蓝/.test(legend));

  const emptyBadge = main.match(/<i class="cdot [^"]*"><\/i>/g) || [];
  ok('main.js 里没有空徽章（<i class="cdot ..."></i> 会变成一个纯色点）', emptyBadge.length === 0,
    emptyBadge.join(' | '));

  const cdotHard = main.match(/<i class="cdot (a|b|cut)">/g) || [];
  ok('main.js 里的徽章一律走 badgeHtml（不许手写 cdot）', cdotHard.length === 0, cdotHard.join(' | '));
  ok('main.js 导入了 badgeHtml', /import \{[^}]*badgeHtml[^}]*\} from '\.\/ui\/semantic\.js'/.test(main));
  ok('选中件的状态条用徽章替代纯文字 A/B',
    /\$\{badgeHtml\('a'\)\}<b class="a">\$\{esc\(state\.a\.name\)\}<\/b>/.test(main));
  ok('选中件头顶贴片只在一处同步（syncSelTags）',
    (main.match(/function syncSelTags/g) || []).length === 1 && /syncSelTags\(\);/.test(main));
  ok('贴片跟着零件走（同一件不重建贴图）', /cur\.userData\.part === part/.test(main));
  ok('贴片释放时连贴图一起 dispose（换模型不漏显存）',
    /sp\.material\.map\.dispose\(\)/.test(main) && /sp\.material\.dispose\(\)/.test(main));
}

console.log('\n[4] 静态：CSS 形状约定与强制颜色兜底');
{
  const css = read('style.css');
  const at = css.indexOf('v2.23 语义徽章');
  const block = css.slice(at);
  ok('徽章有字母排版（不是空方块）', /place-items:\s*center/.test(block) && /font:\s*700 11px/.test(block));
  ok('A 是圆形', /\.cdot\.a[^{]*\{[^}]*border-radius:\s*50%/.test(block));
  ok('B 是圆角方（3px）', /\.cdot\.b[^{]*\{[^}]*border-radius:\s*3px/.test(block));
  ok('颜色仍走 token（不许写死十六进制）',
    /\.cdot\.a[^{]*\{[^}]*background:\s*var\(--sem-a\)/.test(block) &&
    !/\.cdot\.a[^{]*\{[^}]*#[0-9a-f]{6}/i.test(block));
  ok('有 forced-colors 兜底（系统强制色时靠描边）',
    /@media \(forced-colors: active\)/.test(css) && /forced-color-adjust:\s*none/.test(block));
  ok('状态图标有配色', /\.st\.ok/.test(block) && /\.st\.bad/.test(block));
}

/* ---------------------------------------------------------------- 浏览器 */
console.log('\n[5] 浏览器：选中 A/B 后，图例与 3D 都有字母');
{
  /* 必须服务 dist：index.html 引的是 bundle.js，源码目录里没有 */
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
    userDataDir: 'C:/Windows/Temp/dowel-e2e-' + process.pid,
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1000,800'],
    defaultViewport: { width: 1440, height: 900 },
  });
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR ' + e.message.slice(0, 200)));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 200)); });

  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__dowel, { timeout: 90000 });
  await sleep(500);

  const badges = await page.evaluate(() => [...document.querySelectorAll('.ab-legend .cdot')].map(el => ({
    letter: el.textContent.trim(),
    radius: getComputedStyle(el).borderRadius,
    bg: getComputedStyle(el).backgroundColor,
    w: getComputedStyle(el).width,
  })));
  ok('图例徽章真的写了字母', badges.length === 2 && badges[0].letter === 'A' && badges[1].letter === 'B',
    JSON.stringify(badges));
  ok('两个徽章背景不同（仍然是红/蓝）',
    badges[0].bg === 'rgb(229, 72, 77)' && badges[1].bg === 'rgb(59, 130, 246)', JSON.stringify(badges.map(b => b.bg)));
  ok('两个徽章形状不同（圆 vs 圆角方）', badges[0].radius !== badges[1].radius,
    badges.map(b => b.radius).join(' / '));
  ok('徽章不再是 9px 小点（要放得下字母）', badges.every(b => parseFloat(b.w) >= 14), JSON.stringify(badges.map(b => b.w)));

  /* 载入一对真实的可选零件 */
  await (await page.$('#fileInput')).uploadFile(path.join(HERE, 'testdata/colored_pair.3mf'));
  await page.waitForFunction(() => window.__dowel.state.parts.length >= 2, { timeout: 120000 });
  await sleep(600);

  const before = await page.evaluate(() => window.__dowel.selTags);
  ok('还没选的时候没有贴片', before.count === 0 && !before.a && !before.b, JSON.stringify(before));

  /* 用跟鼠标一样的路径选中：点画布中心点 A，Shift 点 B —— 这里直接调 pick 语义不稳，
     改为对零件调 selectA / selectB（与点击走同一函数） */
  const picked = await page.evaluate(() => {
    const d = window.__dowel;
    const ps = d.state.parts;
    d.selectByName(ps[0].name);
    return { a: d.state.a ? d.state.a.name : null, tags: d.selTags };
  });
  ok('选 A 之后立刻出现 A 贴片', picked.tags.a && picked.tags.a.letter === 'A', JSON.stringify(picked.tags));
  ok('A 贴片挂在选中的那件上', picked.tags.a.part === picked.a, `${picked.tags.a.part} vs ${picked.a}`);
  ok('此时还没有 B 贴片', !picked.tags.b);

  const both = await page.evaluate(() => {
    const d = window.__dowel;
    d.selectByName(d.state.parts[1].name, true);
    return { tags: d.selTags, n: d.state.parts.length };
  });
  ok('选 B 之后两个贴片都在', both.tags.count === 2 && both.tags.a.letter === 'A' && both.tags.b.letter === 'B',
    JSON.stringify(both.tags));
  ok('贴片在 3D 里可见', both.tags.a.visible !== false && both.tags.b.visible !== false);

  const cleared = await page.evaluate(() => {
    const d = window.__dowel;
    d.selectByName(d.state.a.name);   // 再点一次同一件 = 取消
    return d.selTags;
  });
  ok('取消选择后贴片一起消失（不许留在空中）', cleared.count === 0 && !cleared.a && !cleared.b, JSON.stringify(cleared));

  ok('全程无 JS 报错', errs.length === 0, errs.join(' | '));

  await browser.close();
  server.close();
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
