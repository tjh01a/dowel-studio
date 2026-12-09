/* 统一测试入口（v2.27 阶段 7：分级 + 日志 + 环境指纹）
 *
 * 用法：
 *   node run_all_tests.mjs              # 快测：只跑 unit-geom / unit-format（约 45 s）
 *   node run_all_tests.mjs --ui         # 加界面契约 + 真实路径（要 Edge，约 5 分钟）
 *   node run_all_tests.mjs --all        # 同 --ui（语义化别名，发布前用这个）
 *   node run_all_tests.mjs --large      # 只跑大模型/性能（默认不跑，单独触发）
 *   node run_all_tests.mjs --only geom,trust
 *   node run_all_tests.mjs --list       # 只打印分类表
 *
 * 输出：每个文件的类别、耗时、通过/失败、日志路径；结尾给环境指纹（Edge 版本 + 夹具哈希）。
 * 任一文件失败退出码 1。日志落在 test-logs/<时间戳>/，只保留最近 20 次。
 */
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { categoryOf, CATEGORY_TEXT, CATEGORIES } from './test_categories.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const onlyIdx = args.indexOf('--only');
const only = onlyIdx >= 0 && args[onlyIdx + 1]
  ? args[onlyIdx + 1].split(',').map(s => s.trim()).filter(Boolean) : null;

const MODE = has('--large') ? 'large'
  : has('--ui') || has('--all') ? 'full'
  : has('--fast') ? 'fast'
  : has('--list') ? 'list'
  : 'fast';

/* ---------------- 文件清单与分类 ---------------- */
const allFiles = fs.readdirSync(HERE)
  .filter(f => /^test_.*\.mjs$/.test(f) && f !== 'test_categories.mjs')   // 分类表不是测试
  .map(f => f.replace(/\.mjs$/, ''))
  .sort();

const SKIP_ALWAYS = new Set(['test_audit_e2e']);   // 需要外部已开 9333，只有 --with-audit 才跑
const withAudit = has('--with-audit');

/* 浏览器测试：源码里 import edge_launch 的自动认（手写名单漏过，v2.20 踩过） */
const BROWSER = new Set(allFiles.filter(n => /from\s+'\.\/edge_launch\.mjs'/.test(
  fs.readFileSync(path.join(HERE, n + '.mjs'), 'utf8'))));

if (MODE === 'list') {
  console.log('文件'.padEnd(34) + '类别');
  for (const n of allFiles) {
    const { category, known } = categoryOf(n);
    console.log(n.padEnd(34) + `${CATEGORY_TEXT[category]}（${category}）` + (known ? '' : '  ⚠ 未登记'));
  }
  const counts = {};
  for (const n of allFiles) { const c = categoryOf(n).category; counts[c] = (counts[c] || 0) + 1; }
  console.log('\n' + CATEGORIES.filter(c => counts[c]).map(c => `${CATEGORY_TEXT[c]} ${counts[c]}`).join(' · '));
  process.exit(0);
}

function pickFiles() {
  return allFiles
    .filter(n => (MODE === 'large'
      ? categoryOf(n).category === 'large' && (withAudit || !SKIP_ALWAYS.has(n))
      : categoryOf(n).category !== 'large'))
    .filter(n => (MODE === 'full' ? true : !BROWSER.has(n)))
    .filter(n => only
      ? (only.includes(n.replace(/^test_/, '').replace(/_/g, '-')) || only.includes(n)) : true);
}

/* ---------------- 环境指纹 ---------------- */
function edgeVersion() {
  const candidates = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ];
  for (const exe of candidates) {
    if (!fs.existsSync(exe)) continue;
    try {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `(Get-Item -LiteralPath '${exe}').VersionInfo.ProductVersion`],
      { encoding: 'utf8', timeout: 15000 }).trim();
      if (out) return out;
    } catch (e) { /* 读不到就继续 */ }
  }
  return 'unknown';
}

/* 夹具哈希：大文件（>4 MB）只取首尾各 64 KB + 大小，小文件整份；
   目的不是防篡改，是让「同一台机器上两次跑的结论」能对得上号。 */
function fixtureFingerprint() {
  const dir = path.join(HERE, 'testdata');
  if (!fs.existsSync(dir)) return { list: [], hash: 'none' };
  const files = fs.readdirSync(dir).filter(f => fs.statSync(path.join(dir, f)).isFile()).sort();
  const list = [];
  const h = crypto.createHash('sha1');
  for (const f of files) {
    const p = path.join(dir, f);
    const size = fs.statSync(p).size;
    let sample;
    if (size <= 4 * 1024 * 1024) sample = fs.readFileSync(p);
    else {
      const fd = fs.openSync(p, 'r');
      const head = Buffer.alloc(64 * 1024);
      const tail = Buffer.alloc(64 * 1024);
      fs.readSync(fd, head, 0, head.length, 0);
      fs.readSync(fd, tail, 0, tail.length, Math.max(0, size - tail.length));
      fs.closeSync(fd);
      sample = Buffer.concat([head, tail, Buffer.from(String(size))]);
    }
    const fh = crypto.createHash('sha1').update(sample).digest('hex').slice(0, 8);
    list.push({ name: f, size, hash: fh, sampled: size > 4 * 1024 * 1024 });
    h.update(`${f}:${size}:${fh};`);
  }
  return { list, hash: h.digest('hex').slice(0, 12) };
}

/* ---------------- 日志 ---------------- */
const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
const RUN_DIR = path.join(HERE, 'test-logs', stamp);
fs.mkdirSync(RUN_DIR, { recursive: true });
/* 只保留最近 20 次自己的日志 */
try {
  const runs = fs.readdirSync(path.join(HERE, 'test-logs'))
    .filter(d => fs.statSync(path.join(HERE, 'test-logs', d)).isDirectory()).sort();
  for (const d of runs.slice(0, Math.max(0, runs.length - 20))) {
    fs.rmSync(path.join(HERE, 'test-logs', d), { recursive: true, force: true });
  }
} catch (e) { /* 日志目录清理失败不影响测试 */ }

function runOne(name) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const LIMIT = Number(process.env.DOWEL_TEST_TIMEOUT_S || 600) * 1000;
    const p = spawn(process.execPath, [path.join(HERE, `${name}.mjs`)], { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { p.kill('SIGKILL'); } catch (e) {} }, LIMIT);
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { out += d; });
    p.on('close', (code) => {
      clearTimeout(timer);
      let okLines = (out.match(/^\s+ok\s/gm) || []).length;
      let failLines = (out.match(/^\s+FAIL\s/gm) || []).length;
      if (!okLines && !failLines) {
        const m = out.match(/通过\s*(\d+)\s*\/\s*失败\s*(\d+)/);
        if (m) { okLines = +m[1]; failLines = +m[2]; }
      }
      const skipped = /^SKIP\b/m.test(out);
      const tail = out.trim().split('\n').slice(-1)[0] || '';
      const log = path.join(RUN_DIR, name + '.log');
      try { fs.writeFileSync(log, out); } catch (e) { /* 写日志失败不改变结论 */ }
      resolve({ name, code: timedOut ? 'timeout' : code, ms: Date.now() - t0,
        okLines, failLines, skipped, tail, out, log,
        category: categoryOf(name).category });
    });
  });
}

/* ---------------- 跑 ---------------- */
const files = pickFiles();
if (!files.length) { console.log('没有匹配的测试文件（试试 --list）'); process.exit(1); }

const edge = files.some(n => BROWSER.has(n)) ? edgeVersion() : '本次不需要（纯逻辑）';
const fx = fixtureFingerprint();
const modeText = MODE === 'large' ? '大模型/性能' : MODE === 'full' ? '快测 + 界面 + 真实路径' : '快测（纯逻辑）';
console.log(`测试运行 ${stamp} ｜ 模式：${modeText} ｜ 日志：test-logs/${stamp}/`);
console.log(`Edge ${edge} ｜ 夹具 ${fx.list.length} 个 / 指纹 ${fx.hash}` +
  (fx.list.some(f => f.sampled) ? '（>4 MB 的夹具取首尾 64 KB 采样）' : '') + '\n');

const results = [];
for (const f of files) {
  const r = await runOne(f);
  results.push(r);
  const mark = r.skipped ? '–' : r.code === 0 && !r.failLines ? '✓' : '✗';
  const note = r.skipped ? '跳过（夹具缺失）'
    : r.code === 'timeout' ? `超时 ${process.env.DOWEL_TEST_TIMEOUT_S || 600}s`
    : r.tail.slice(0, 50);
  console.log(`${mark} ${f.padEnd(30)} [${r.category.padEnd(11)}] ${String((r.ms / 1000).toFixed(1)).padStart(6)}s  ` +
    `ok ${String(r.okLines).padStart(4)}  fail ${String(r.failLines).padStart(2)}   ${note}`);
}

const bad = results.filter(r => !r.skipped && (r.code !== 0 || r.failLines > 0));
const skipped = results.filter(r => r.skipped);
const totalOk = results.reduce((s, r) => s + r.okLines, 0);
const totalMs = results.reduce((s, r) => s + r.ms, 0);
const counts = {};
for (const r of results) counts[r.category] = (counts[r.category] || 0) + 1;
const catText = CATEGORIES.filter(c => counts[c]).map(c => `${c} ${counts[c]}`).join(' / ');

const summary = [
  `时间：${stamp}`,
  `模式：${modeText}`,
  `Edge：${edge}`,
  `夹具指纹：${fx.hash}`,
  ...fx.list.map(f => `  ${f.name}  ${f.size} B  ${f.hash}${f.sampled ? '（采样）' : ''}`),
  '',
  ...results.map(r => `${r.skipped ? 'SKIP' : r.code === 0 && !r.failLines ? 'PASS' : 'FAIL'}  [${r.category}]  ${r.name}  ${(r.ms / 1000).toFixed(1)}s  ok ${r.okLines} fail ${r.failLines}`),
].join('\n');
try { fs.writeFileSync(path.join(RUN_DIR, '_summary.txt'), summary); } catch (e) {}

console.log(`\n合计：${files.length} 个文件（${catText}）· 断言 ${totalOk} 条 · 耗时 ${(totalMs / 1000).toFixed(1)}s · ` +
  `${bad.length ? `失败 ${bad.length} 个` : '全部通过'}` +
  (skipped.length ? ` · 跳过 ${skipped.length} 个（${skipped.map(s => s.name).join(', ')}）` : ''));
console.log(`环境指纹：Edge ${edge} · 夹具 ${fx.hash} · 日志 test-logs/${stamp}/`);

if (bad.length) {
  console.log('\n失败文件：' + bad.map(b => b.name).join(', '));
  for (const b of bad) {
    console.log(`\n--- ${b.name}（日志 ${path.relative(HERE, b.log)}）末尾 20 行 ---`);
    console.log(b.out.trim().split('\n').slice(-20).join('\n'));
  }
  process.exit(1);
}
