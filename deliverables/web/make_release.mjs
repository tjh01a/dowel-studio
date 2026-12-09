/* 打发布包（v2.27 阶段 7 第三刀）
 *
 * 产出两个 zip：
 *   release/DowelStudio_v<ver>_portable.zip   解压即用：dist + serve.py + 启动 bat + 说明
 *   release/DowelStudio_v<ver>_source.zip     源码：src + 测试 + 构建脚本 + docs/tech
 *
 * 两个都带 UTF-8 文件名标志（中文 bat 名解压不乱码），并写 release/SHA256SUMS.txt。
 * 只打包，不提交、不推送、不建 tag —— 发布动作是人的决定。
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const RELEASE = path.join(ROOT, 'release');
const STAGE = path.join(HERE, '.release_stage');
const pkg = JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8'));
const VER = pkg.version;

console.log(`打包 v${VER}…`);
execFileSync(process.execPath, [path.join(HERE, 'build.mjs')], { cwd: HERE, stdio: 'inherit' });

function reset(dir) { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); }
/* 不用 fs.cpSync：在本机 Node 24（Windows）上对 dist 目录做递归复制会直接让进程
   以 0xC0000409 崩掉（无异常、无输出），换成自己递归逐文件复制，稳定。 */
function cpTree(src, dst) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src)) cpTree(path.join(src, name), path.join(dst, name));
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}
function copyInto(src, dstDir) {
  if (!fs.existsSync(src)) return;
  cpTree(src, path.join(dstDir, path.basename(src)));
}
function zipDir(srcDir, zipPath) {
  const ps = `Add-Type -AssemblyName System.IO.Compression.FileSystem; ` +
    `if (Test-Path -LiteralPath '${zipPath}') { Remove-Item -LiteralPath '${zipPath}' -Force }; ` +
    `[System.IO.Compression.ZipFile]::CreateFromDirectory('${srcDir}', '${zipPath}', ` +
    `[System.IO.Compression.CompressionLevel]::Optimal, $true, [System.Text.Encoding]::UTF8)`;
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'inherit' });
}
function sha256(p) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(p, 'r');
  const buf = Buffer.alloc(1024 * 1024);
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  fs.closeSync(fd);
  return h.digest('hex');
}

fs.mkdirSync(RELEASE, { recursive: true });
reset(STAGE);

/* ---------- 便携包 ---------- */
const pName = `DowelStudio_v${VER}`;
const pDir = path.join(STAGE, pName);
fs.mkdirSync(pDir, { recursive: true });
copyInto(path.join(HERE, 'dist'), pDir);
copyInto(path.join(HERE, 'serve.py'), pDir);
copyInto(path.join(HERE, '启动网页工具.bat'), pDir);
copyInto(path.join(HERE, 'README_网页版.md'), pDir);
const notes = path.join(HERE, 'docs', `RELEASE_NOTES_v${VER}.md`);
if (fs.existsSync(notes)) fs.copyFileSync(notes, path.join(pDir, 'RELEASE_NOTES.md'));
const portable = path.join(RELEASE, `${pName}_portable.zip`);
zipDir(pDir, portable);

/* ---------- 源码包 ---------- */
const sDir = path.join(STAGE, `${pName}_source`, pName);
fs.mkdirSync(sDir, { recursive: true });
for (const item of ['src', 'index.html', 'style.css', 'build.mjs', 'package.json', 'serve.py', '启动网页工具.bat', 'README_网页版.md', 'run_all_tests.mjs', 'test_categories.mjs', 'visual_check.mjs', 'preflight.mjs', 'make_release.mjs', 'verify_portable.mjs', 'smoke_release.mjs', 'edge_launch.mjs']) {
  copyInto(path.join(HERE, item), sDir);
}
for (const f of fs.readdirSync(HERE).filter(f => /^test_.*\.mjs$/.test(f))) {
  fs.copyFileSync(path.join(HERE, f), path.join(sDir, f));
}
fs.mkdirSync(path.join(sDir, 'docs'), { recursive: true });
for (const it of ['tech', 'baseline', `RELEASE_NOTES_v${VER}.md`]) {
  const p = path.join(HERE, 'docs', it);
  if (fs.existsSync(p)) copyInto(p, path.join(sDir, 'docs'));
}
fs.writeFileSync(path.join(sDir, 'README_源码.md'),
  `# 销钉工坊源码 v${VER}\n\n` +
  '```\nnpm install\nnpm run build        # 产出 dist/\nnpm run test:fast    # 纯逻辑快测（约 45 s）\nnpm run test:all     # 含浏览器全量（约 5 分钟）\nnpm run release      # 重新打发布包\n```\n\n' +
  '测试需要本机有 Edge；`testdata/` 里的模型没有打进包里（体积），需要时把模型放回 `testdata/` 再跑。\n' +
  '基准截图在 `docs/baseline/`，换机器后先 `npm run test:visual:update`。\n');
const source = path.join(RELEASE, `${pName}_source.zip`);
zipDir(path.join(STAGE, `${pName}_source`), source);

/* ---------- 校验和 ---------- */
const sizes = [
  [portable, 'portable'],
  [source, 'source'],
].map(([p, kind]) => ({ file: path.basename(p), kind, size: fs.statSync(p).size, sha: sha256(p) }));

let sums = '';
const sumsPath = path.join(RELEASE, 'SHA256SUMS.txt');
if (fs.existsSync(sumsPath)) sums = fs.readFileSync(sumsPath, 'utf8');
const keep = sums.split('\n').filter(l => l && !l.includes(`v${VER}`));
const lines = sizes.map(s => `${s.sha}  ${s.file}`);
fs.writeFileSync(sumsPath, [...keep, ...lines].join('\n') + '\n');

fs.rmSync(STAGE, { recursive: true, force: true });

for (const s of sizes) {
  console.log(`  ${s.kind.padEnd(9)} ${s.file}  ${(s.size / 1024).toFixed(0)} KB  sha256 ${s.sha.slice(0, 16)}…`);
}
console.log(`发布包已生成于 release/ · SHA256SUMS.txt 已更新（未提交、未推送、未建 tag）`);
