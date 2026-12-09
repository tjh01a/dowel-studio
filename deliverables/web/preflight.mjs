/* 发布预检（v2.27 阶段 7 第三刀）
 *
 * 一条命令把「发布前该做的」按顺序做一遍，任何一步失败就停：
 *   ① 构建（版本号注入）              ② 快测（纯逻辑）
 *   ③ 全量（含浏览器，--fast 可跳过） ④ 干净副本构建一致性（同一份源码 → 同一个 bundle 哈希）
 *   ⑤ 真实模型 smoke（导入→生成→导出 3MF）
 *   ⑥ 打便携包 + 源码包              ⑦ 便携包解压启动校验
 *   ⑧ 写报告 docs/release_check_v<ver>.md（含 Edge 版本、夹具指纹、包哈希）
 *
 * 用法：
 *   node preflight.mjs            完整预检（约 8 分钟）
 *   node preflight.mjs --fast     只做构建 + 快测 + 干净副本 + 打包校验（约 3 分钟）
 *   node preflight.mjs --no-release  复用已有包，不重打包
 *
 * 注意：只在本地产出发布物，不 git commit / push / tag —— 那是人的决定。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8'));
const VER = pkg.version;
const FAST = process.argv.includes('--fast');
const NO_RELEASE = process.argv.includes('--no-release');

const t0 = Date.now();
const steps = [];
let fastLine = '';
let fullLine = '';
let portableLine = '';
function step(name, fn) {
  const s = Date.now();
  process.stdout.write(`\n▶ ${name}\n`);
  const out = fn();
  steps.push({ name, ms: Date.now() - s, ok: out !== false, note: typeof out === 'string' ? out : '' });
  if (out === false) { report(); process.exit(1); }
}

function sha256(p) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(p));
  return h.digest('hex');
}

function runNode(script, args = [], cwd = HERE) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

/* ① 构建 */
step('构建（版本注入）', () => {
  const r = runNode('build.mjs');
  if (r.code !== 0) { console.log(r.out); return false; }
  const line = r.out.trim().split('\n').pop();
  console.log(line);
  const bundle = path.join(HERE, 'dist', 'bundle.js');
  if (!fs.existsSync(bundle)) return false;
  return `bundle ${(fs.statSync(bundle).size / 1024 / 1024).toFixed(2)} MB · sha256 ${sha256(bundle).slice(0, 12)}`;
});

/* ② 快测 */
step('快测（unit-geom + unit-format）', () => {
  const r = runNode('run_all_tests.mjs', ['--fast']);
  fastLine = (r.out.match(/^合计：.*$/m) || [''])[0];
  console.log(fastLine);
  const fp = (r.out.match(/环境指纹：.*$/m) || [''])[0];
  if (fp) console.log(fp);
  return r.code === 0 ? fastLine : false;
});

/* ③ 全量 */
if (!FAST) {
  step('全量（含浏览器）', () => {
    const r = runNode('run_all_tests.mjs', ['--all']);
    fullLine = (r.out.match(/^合计：.*$/m) || [''])[0];
    console.log(fullLine);
    const fp = (r.out.match(/环境指纹：.*$/m) || [''])[0];
    if (fp) console.log(fp);
    return r.code === 0 ? fullLine : false;
  });
}

/* ④ 干净副本构建一致性：只复制源码与构建脚本，node_modules 用目录联接指回去 */
step('干净副本构建一致性', () => {
  const dir = path.join(HERE, '.tmp_clean_build');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  /* 不用 fs.cpSync（本机 Node 24 递归复制会 0xC0000409 崩进程），逐文件复制 */
  const cpTree = (src, dst) => {
    const st = fs.statSync(src);
    if (st.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true });
      for (const name of fs.readdirSync(src)) cpTree(path.join(src, name), path.join(dst, name));
    } else {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  };
  for (const it of ['src', 'index.html', 'style.css', 'build.mjs', 'package.json']) {
    cpTree(path.join(HERE, it), path.join(dir, it));
  }
  fs.symlinkSync(path.join(HERE, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  const r = runNode('build.mjs', [], dir);
  const a = path.join(HERE, 'dist', 'bundle.js');
  const b = path.join(dir, 'dist', 'bundle.js');
  /* esbuild 会把依赖的相对路径写进产物里的注释与模块键名。干净副本的 node_modules 是
     目录联接，esbuild 解析 realpath 后写的是 ../node_modules/...，与主目录的
     node_modules/... 差一层。这不是代码差异，规范化后再比。 */
  const norm = (p) => fs.readFileSync(p, 'utf8').replaceAll('../node_modules/', 'node_modules/');
  const same = r.code === 0 && fs.existsSync(b) && sha256(a) === sha256(b);
  const sameNorm = !same && r.code === 0 && fs.existsSync(b) &&
    crypto.createHash('sha256').update(norm(a)).digest('hex') ===
    crypto.createHash('sha256').update(norm(b)).digest('hex');
  if (!same && !sameNorm) { console.log(r.out.slice(-800)); }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(same ? '同一份源码 → 同一个 bundle 哈希（逐字节可复现）'
    : sameNorm ? '同一份源码 → 规范化依赖路径后 bundle 完全一致（仅 esbuild 路径注释不同）'
      : '两次构建的 bundle 不一致');
  return same ? '逐字节可复现'
    : sameNorm ? '依赖路径规范化后一致' : false;
});

/* ⑤ 真实模型 smoke */
step('真实模型 smoke（导入→生成→导出 3MF）', () => {
  const r = runNode('smoke_release.mjs');
  const line = (r.out.match(/^\s*(ok|FAIL).*$/gm) || []).join('\n');
  console.log(line);
  return r.code === 0 ? (line.match(/PASS.*/) || ['通过'])[0] : false;
});

/* ⑥ 打包 */
if (!NO_RELEASE) {
  step('打发布包（便携 + 源码）', () => {
    const r = runNode('make_release.mjs');
    console.log(r.out.trim());
    return r.code === 0 ? (r.out.match(/发布包已生成.*/) || ['已打包'])[0] : false;
  });
}

/* ⑦ 便携包校验 */
step('便携包解压启动校验', () => {
  const r = runNode('verify_portable.mjs');
  console.log((r.out.match(/^\s*(ok|FAIL).*$/gm) || []).join('\n'));
  portableLine = (r.out.match(/^(PASS|FAIL).*$/m) || [''])[0];
  return r.code === 0 ? portableLine : false;
});

/* ⑧ 报告 */
function report() {
  const zip = path.join(ROOT, 'release', `DowelStudio_v${VER}_portable.zip`);
  const src = path.join(ROOT, 'release', `DowelStudio_v${VER}_source.zip`);
  const bundle = path.join(HERE, 'dist', 'bundle.js');
  const total = ((Date.now() - t0) / 1000).toFixed(1);
  const lines = [
    `# 发布预检报告 v${VER}`,
    '',
    `> 生成时间：${new Date().toISOString().replace('T', ' ').slice(0, 19)} ｜ 模式：${FAST ? '快速（跳过全量）' : '完整'} ｜ 总耗时 ${total} s`,
    '> 本报告由 `node preflight.mjs` 生成；只代表本机结果，不替代 CI。',
    '',
    '## 结果',
    '',
    '| 步骤 | 结果 | 耗时 | 说明 |',
    '|---|---|---|---|',
    ...steps.map(s => `| ${s.name} | ${s.ok ? '✅ 通过' : '❌ 失败'} | ${(s.ms / 1000).toFixed(1)} s | ${String(s.note).replace(/\|/g, '/').slice(0, 120)} |`),
    '',
    '## 关键数字',
    '',
    `- 快测：${fastLine || '（未跑）'}`,
    `- 全量：${FAST ? '（本次跳过，发布前必须补跑 `npm run test:all`）' : (fullLine || '（未跑）')}`,
    `- bundle：${fs.existsSync(bundle) ? `${(fs.statSync(bundle).size / 1024 / 1024).toFixed(2)} MB · sha256 ${sha256(bundle)}` : '缺失'}`,
    fs.existsSync(zip) ? `- 便携包：${(fs.statSync(zip).size / 1024).toFixed(0)} KB · sha256 ${sha256(zip)}` : '- 便携包：缺失',
    fs.existsSync(src) ? `- 源码包：${(fs.statSync(src).size / 1024).toFixed(0)} KB · sha256 ${sha256(src)}` : '- 源码包：缺失',
    `- 便携包启动：${portableLine || '（未跑）'}`,
    '',
    '## 还没做的（发布时才做）',
    '',
    '- [ ] `git add -A && git commit`（本轮只改本地，未提交）',
    '- [ ] `git tag v' + VER + '` 并推送',
    '- [ ] GitHub Release 上传两个 zip 与 `release/SHA256SUMS.txt`',
    '- [ ] 官网/README 下载链接指向新包（当前仍指 v2.5.0）',
    '',
    '## 回滚',
    '',
    '1. 下载物留在 release 目录，旧版 zip 不删；出问题时把 README 下载链接指回上一版即可。',
    '2. 若已打 tag：`git tag -d v' + VER + '` + `git push origin :refs/tags/v' + VER + '`，并删除对应 Release。',
    '3. 构建产物可随时用同一份源码 `npm run build` 重建（预检已验证两次构建哈希一致）。',
    '',
  ];
  const out = path.join(HERE, 'docs', `release_check_v${VER}.md`);
  fs.writeFileSync(out, lines.join('\n'));
  console.log(`\n报告：${path.relative(HERE, out)}`);
  console.log(`总耗时 ${total} s · ${steps.every(s => s.ok) ? '全部通过' : '有失败项'}`);
}

report();
