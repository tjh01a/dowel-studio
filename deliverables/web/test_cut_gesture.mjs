/* v2.18 阶段 4 第三刀：切割模块（手势几何 + 采纳阈值）的回归
 *
 * 这些函数原来都埋在 main.js 的圈选/画圈/截面修正里，中间隔着相机与 DOM。
 * 现在单独测：手画一圈怎么变成圆、笔迹怎么抽稀、什么情况下才采纳截面修正、
 * 什么情况下自动加大切刀范围。
 */
import * as THREE from 'three';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { minEnclosingCircle, thinStrokes, verticalNormal, pickSign } from './src/cutting/gesture.js';
import {
  acceptSectionRadius, acceptRefinedRadius, adoptSectionNormal, suggestGrowRadius,
} from './src/cutting/decide.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? '  → ' + extra : ''}`); }
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

console.log('\n[1] 手画一圈 → 最小覆盖圆');
{
  const one = minEnclosingCircle([{ x: 12, y: -7 }]);
  ok('一个点 → 半径 0、圆心就是它', near(one.x, 12, 1e-9) && near(one.y, -7, 1e-9) && near(one.r, 0, 1e-9));

  const circ = [];
  for (let k = 0; k < 32; k++) {
    const a = k / 32 * Math.PI * 2;
    circ.push({ x: Math.cos(a) * 40, y: Math.sin(a) * 40 });
  }
  const c = minEnclosingCircle(circ);
  ok('半径 40 的圆 → 圆心回到 0（±0.5）', near(c.x, 0, 0.5) && near(c.y, 0, 0.5), `${c.x.toFixed(2)},${c.y.toFixed(2)}`);
  ok('半径 40 的圆 → 半径 40（±0.6）', near(c.r, 40, 0.6), c.r.toFixed(2));

  const shifted = circ.map(p => ({ x: p.x + 1000, y: p.y - 500 }));
  const s = minEnclosingCircle(shifted);
  ok('大坐标偏移（1000,-500）仍然收敛', near(s.x, 1000, 1.0) && near(s.y, -500, 1.0) && near(s.r, 40, 1.0),
    `${s.x.toFixed(1)},${s.y.toFixed(1)} r=${s.r.toFixed(1)}`);

  const line = [];
  for (let x = 0; x <= 100; x += 5) line.push({ x, y: 0 });
  const l = minEnclosingCircle(line);
  ok('共线点 → 圆心在中点、半径是一半点长', near(l.x, 50, 1.2) && near(l.r, 50, 1.2), `x=${l.x.toFixed(1)} r=${l.r.toFixed(1)}`);

  // 手抖的离群点：不应该把范围撑得离谱（最小覆盖圆的性质）
  const jitter = circ.concat([{ x: 52, y: 0 }]);
  const j = minEnclosingCircle(jitter);
  ok('一个离群点只让半径涨到 52（不是翻倍）', j.r >= 40 && j.r <= 53, j.r.toFixed(1));
}

console.log('\n[2] 笔迹抽稀：首尾必留、总量封顶、不改入参');
{
  const mk = (n, off = 0) => ({ pts: Array.from({ length: n }, (_, i) => ({ sx: off + i, sy: 0 })) });
  const few = [mk(10), mk(10)];
  const r1 = thinStrokes(few, 60);
  ok('没超上限 → 原样（但是新数组）',
    r1[0].pts.length === 10 && r1[1].pts.length === 10 && r1[0].pts !== few[0].pts);

  const many = [mk(100, 0), mk(100, 1000)];
  const r2 = thinStrokes(many, 60);
  const total = r2.reduce((n, s) => n + s.pts.length, 0);
  ok('200 点抽到 60 点（±1）', Math.abs(total - 60) <= 1, String(total));
  ok('第一笔首点保留', r2[0].pts[0].sx === 0);
  ok('最后一笔末点保留', r2[1].pts[r2[1].pts.length - 1].sx === 1099);
  ok('顺序不变（全局索引单调）', (() => {
    let last = -1;
    for (const st of r2) for (const q of st.pts) { const g = q.sx; if (g <= last) return false; last = g; }
    return true;
  })());
  ok('入参没被改（原笔迹仍是 100 + 100）',
    many[0].pts.length === 100 && many[1].pts.length === 100);

  ok('上限小于 2 时按 2 处理，不崩', (() => {
    const r = thinStrokes(many, 1);
    return r.reduce((n, s) => n + s.pts.length, 0) === 2;
  })());
}

console.log('\n[3] 切面法线：竖直法线与方向选择');
{
  const cam = new THREE.Vector3(0, -1, 0);                 // 相机朝 +Y 看
  const n = verticalNormal(cam);
  ok('相机水平看 → 法线水平（z≈0）且单位长', near(n.z, 0, 1e-9) && near(n.length(), 1, 1e-9));
  ok('法线与视线垂直', near(n.dot(cam), 0, 1e-9));

  const top = verticalNormal(new THREE.Vector3(0, 0, -1));  // 相机正俯视 → 退化
  ok('相机正俯视（与 Z 平行）→ 回落 +X', top.x === 1 && top.y === 0 && top.z === 0);

  const v = new THREE.Vector3(0, 1, 0);
  const away = pickSign(v, cam);
  ok('法线选背对观察者的那一侧（dot ≤ 0）', away.dot(cam) <= 0, away.dot(cam).toFixed(3));
  ok('pickSign 不改入参', v.y === 1);
  const up = new THREE.Vector3(0, 0, 1);
  ok('已背对视线时保持不变', pickSign(up, new THREE.Vector3(0, 0, -1)).z === 1);
}

console.log('\n[4] 截面修正采纳阈值（魔法数字的出处）');
{
  ok('截面半径 0.8（< 1 mm）拒绝：太细了', !acceptSectionRadius(0.8, 10));
  ok('截面半径 1.0 采纳（下限）', acceptSectionRadius(1.0, 10));
  ok('截面半径 8 倍边界内采纳', acceptSectionRadius(80, 10));
  ok('截面半径 8 倍外拒绝（框进了躯干）', !acceptSectionRadius(85, 10));
  ok('基准很小时仍有 14 mm 的上限', acceptSectionRadius(14, 1) && !acceptSectionRadius(15, 1));
  ok('半径非数 → 拒绝，不算采纳', !acceptSectionRadius(NaN, 10) && !acceptSectionRadius(5, 0));

  ok('精修半径 1.35 倍边界内采纳', acceptRefinedRadius(13.5, 10, 8));
  ok('精修半径超 1.35 倍拒绝', !acceptRefinedRadius(13.6, 10, 8));
  ok('精修半径小于 0.8 倍圈半径拒绝（切面没切进肉）', !acceptRefinedRadius(6.3, 10, 8));
  ok('精修半径正好 0.8 倍圈半径采纳', acceptRefinedRadius(6.4, 10, 8));

  ok('截面法线与当前同向 → 采纳',
    adoptSectionNormal(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0)));
  ok('反向 → 不采纳（扳过去会把切刀翻面）',
    !adoptSectionNormal(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 1, 0)));
  ok('没有截面法线 → 不采纳', !adoptSectionNormal(null, new THREE.Vector3(0, 1, 0)));
}

console.log('\n[5] 自动加大切刀范围');
{
  const base = { ringRadius: 10, currentRadius: 6 };
  const pvOpen = { ok: true, separated: false };
  ok('没切断 + 截面更大 → 建议值 = 截面最远点 ×1.15',
    suggestGrowRadius({ ...base, preview: pvOpen, check: { sectionBigger: true, maxR2: 8 } }) === 8 * 1.15);
  ok('被「圈半径 2.2 倍」封顶',
    suggestGrowRadius({ ...base, preview: pvOpen, check: { sectionBigger: true, maxR2: 40 } }) === 22);
  ok('切开了 → 不动', suggestGrowRadius({ ...base, preview: { ok: true, separated: true }, check: { sectionBigger: true, maxR2: 40 } }) === null);
  ok('截面不比圆盘大 → 不动', suggestGrowRadius({ ...base, preview: pvOpen, check: { sectionBigger: false, maxR2: 40 } }) === null);
  ok('预览失败 → 不动', suggestGrowRadius({ ...base, preview: { ok: false }, check: { sectionBigger: true, maxR2: 40 } }) === null);
  ok('建议值只大 5% 以内 → 不动（防抖）',
    suggestGrowRadius({ ...base, currentRadius: 6, preview: pvOpen, check: { sectionBigger: true, maxR2: 5.4 } }) === null);
  ok('建议值刚过大 5% → 动',
    suggestGrowRadius({ ...base, currentRadius: 6, preview: pvOpen, check: { sectionBigger: true, maxR2: 7 } }) !== null);
  ok('没圈半径 → 不动（不拿 0 去封顶）',
    suggestGrowRadius({ preview: pvOpen, check: { sectionBigger: true, maxR2: 8 }, ringRadius: 0, currentRadius: 6 }) === null);
}

console.log('\n[6] 模块纯净 + main.js 确实搬走了');
{
  const read = (p) => fs.readFileSync(path.join(HERE, p), 'utf8');
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  for (const f of ['src/cutting/gesture.js', 'src/cutting/decide.js']) {
    const code = strip(read(f));
    ok(`${f} 不碰 DOM / state`, !/\$\(|\bdocument\b|\bwindow\b/.test(code) && !/\bstate\./.test(code));
  }
  const main = read('src/main.js');
  ok('main.js 不再自己定义 minEnclosingCircle', !/function minEnclosingCircle/.test(main));
  ok('main.js 不再自己定义 verticalNormal / pickSign',
    !/function verticalNormal/.test(main) && !/function pickSign/.test(main));
  ok('main.js 的 ringThin 只剩一层包装（调 thinStrokes）',
    /function ringThin\(\)[\s\S]{0,220}thinStrokes\(ring\.strokes/.test(main));
  ok('main.js 里不再有裸的 8 倍 / 1.35 倍 / 2.2 倍阈值',
    !/radius \* 8, 14/.test(main) && !/radius \* 1\.35/.test(main) && !/ringRadius \* 2\.2/.test(main));
  ok('main.js 用上了四个采纳/加大函数',
    ['acceptSectionRadius', 'acceptRefinedRadius', 'adoptSectionNormal', 'suggestGrowRadius']
      .every(f => new RegExp(f + '\\(').test(main)));
  ok('死代码 perpOf 已删除（main.js 与 gesture.js 都没有）',
    !/perpOf/.test(main) && !/perpOf/.test(read('src/cutting/gesture.js')));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
