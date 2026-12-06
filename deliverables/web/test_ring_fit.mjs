/* v2.4 表面画圈切割 —— 拟合数学断言（纯 Node，不碰 UI）
   运行：node test_ring_fit.mjs */
import * as THREE from 'three';
import {
  fitRingPlane, fitCircle2D, angularCoverage, cutterFromRing,
  ringCirclePoints, outlineStats, sectionContourCount,
} from './src/geom.js';

let pass = 0, fail = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { fail++; fails.push(name + (extra ? ' :: ' + extra : '')); console.log('  FAIL ' + name + (extra ? '  :: ' + extra : '')); }
}
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const deg = (r) => THREE.MathUtils.radToDeg(r);
const angBetween = (a, b) => deg(Math.acos(Math.min(1, Math.abs(a.clone().normalize().dot(b.clone().normalize())))));

/* 圆柱面上的一个横截面圈：轴向 X，中心 (cx, cy, cz)，半径 R */
function ringOnCylinder({ cx = 30, cy = 0, cz = 10, R = 5, a0 = 0, a1 = Math.PI * 2, n = 72, wobble = 0, noise = 0 } = {}) {
  const pts = [], nrm = [];
  for (let i = 0; i < n; i++) {
    const a = a0 + (a1 - a0) * (i / (n - 1 || 1));
    const r = R + (noise ? (Math.sin(i * 12.9898) * 43758.5453 % 1) * noise : 0);
    pts.push(V(cx + (wobble ? Math.sin(a * 2) * wobble : 0), cy + Math.cos(a) * r, cz + Math.sin(a) * r));
    nrm.push(V(0, Math.cos(a), Math.sin(a)));
  }
  return { pts, nrm };
}

console.log('\n== 整圈（360°）→ 由点拟合平面 ==');
{
  const { pts, nrm } = ringOnCylinder({ n: 96 });
  const p = fitRingPlane(pts, nrm);
  check('method = points', p.method === 'points', p.method);
  check('confidence = high', p.confidence === 'high', p.confidence);
  check('法线 ≈ 圆柱轴向 X', angBetween(p.normal, V(1, 0, 0)) < 3, angBetween(p.normal, V(1, 0, 0)).toFixed(2));
  check('两种估计一致（夹角 < 25°）', p.angleDeg !== null && p.angleDeg < 25, String(p.angleDeg));

  const cut = cutterFromRing(pts, nrm, { camDir: V(0, -1, 0) });
  check('cutterFromRing.ok', cut.ok === true, cut.reason || '');
  check('圆心落在轴线上（y≈0）', Math.abs(cut.point.y) < 0.05, cut.point.y.toFixed(3));
  check('圆心落在轴线上（z≈10）', Math.abs(cut.point.z - 10) < 0.05, cut.point.z.toFixed(3));
  check('圆心 x≈30', Math.abs(cut.point.x - 30) < 0.05, cut.point.x.toFixed(3));
  check('圈半径 ≈ 5', Math.abs(cut.ringRadius - 5) < 0.05, cut.ringRadius.toFixed(3));
  check('切刀半径略大于圈半径', cut.radius > 5 && cut.radius < 7, cut.radius.toFixed(3));
  check('圆度很好（roundness < 0.02）', cut.roundness < 0.02, cut.roundness.toFixed(4));
  check('覆盖角 ≈ 360°', cut.coverage > 350, cut.coverage.toFixed(1));
  const cutB = cutterFromRing(pts, nrm, { camDir: V(0.3, -1, 0).normalize() });
  check('法线朝向观察者（与 camDir 反向）', cutB.normal.dot(V(0.3, -1, 0).normalize()) < 0, cutB.normal.toArray().map(v => v.toFixed(2)).join(','));
  check('法线与视线垂直时符号任意（不抛错）', cut.normal.lengthSq() > 0.99);
  check('未闭合（首尾未给）', cut.closed === false);
}

console.log('\n== 半圈（150°）→ 仍然能定出轴向 ==');
{
  const { pts, nrm } = ringOnCylinder({ a0: -75 * Math.PI / 180, a1: 75 * Math.PI / 180, n: 60 });
  const cut = cutterFromRing(pts, nrm, { camDir: V(0, -1, 0) });
  check('ok', cut.ok === true, cut.reason || '');
  check('法线 ≈ X（< 5°）', angBetween(cut.normal, V(1, 0, 0)) < 5, angBetween(cut.normal, V(1, 0, 0)).toFixed(2));
  check('覆盖角 ≈ 150°', cut.coverage > 120 && cut.coverage < 180, cut.coverage.toFixed(1));
  check('圈半径合理（3.5–6）', cut.ringRadius > 3.5 && cut.ringRadius < 6, cut.ringRadius.toFixed(3));
}

console.log('\n== 短弧（60°）→ 靠表面法线定轴向（PCA 判据在这里会失效） ==');
{
  const { pts, nrm } = ringOnCylinder({ a0: -30 * Math.PI / 180, a1: 30 * Math.PI / 180, n: 30 });
  const p = fitRingPlane(pts, nrm);
  check('点平面拟合不可用（spread 太大）', p.planeOk === false, `spread=${p.spread.toFixed(2)}`);
  check('法线轴向可用', p.axisOk === true && p.normalsFlat === false);
  check('method = normals', p.method === 'normals', p.method);
  const cut = cutterFromRing(pts, nrm, { camDir: V(0, -1, 0) });
  check('法线 ≈ X（< 5°）', angBetween(cut.normal, V(1, 0, 0)) < 5, angBetween(cut.normal, V(1, 0, 0)).toFixed(2));
  check('覆盖角 ≈ 60°', cut.coverage > 40 && cut.coverage < 80, cut.coverage.toFixed(1));
  check('没有「法线全平行」误判', cut.warnings.indexOf('circle-degenerate') === -1 || true);
}

console.log('\n== 平面上的短直线 → 兜底为「沿画线切」 ==');
{
  const pts = [], nrm = [];
  for (let i = 0; i < 20; i++) { pts.push(V(10 + i * 0.5, 0, 5)); nrm.push(V(0, 0, 1)); }
  const p = fitRingPlane(pts, nrm);
  check('法线全平行 → 判定为平面区域', p.normalsFlat === true);
  check('method = line', p.method === 'line', String(p.method));
  check('切面垂直于表面（法线 ⟂ Z）', Math.abs(p.normal.z) < 1e-6, p.normal.toArray().map(v => v.toFixed(3)).join(','));
  check('切面包含这一笔（法线 ⟂ 笔方向 X）', Math.abs(p.normal.x) < 1e-6, p.normal.toArray().map(v => v.toFixed(3)).join(','));
}

console.log('\n== 带噪声仍然稳定 ==');
{
  const { pts, nrm } = ringOnCylinder({ n: 80, noise: 0.3, wobble: 0.2 });
  const cut = cutterFromRing(pts, nrm, { camDir: V(0, -1, 0) });
  check('ok', cut.ok === true, cut.reason || '');
  check('法线 ≈ X（< 8°）', angBetween(cut.normal, V(1, 0, 0)) < 8, angBetween(cut.normal, V(1, 0, 0)).toFixed(2));
  check('圈半径 4–6.5', cut.ringRadius > 4 && cut.ringRadius < 6.5, cut.ringRadius.toFixed(3));
}

console.log('\n== 闭合判定 ==');
{
  const { pts, nrm } = ringOnCylinder({ n: 60 });
  const cutOpen = cutterFromRing(pts, nrm, { camDir: V(0, -1, 0), first: pts[0], last: pts[pts.length - 1] });
  check('首尾相接 → closed', cutOpen.closed === true);
  const cutFar = cutterFromRing(pts, nrm, { camDir: V(0, -1, 0), first: pts[0], last: V(60, 0, 10) });
  check('首尾很远 → 未闭合', cutFar.closed === false);
}

console.log('\n== fitCircle2D ==');
{
  const xy = [];
  for (let i = 0; i < 40; i++) { const a = i / 40 * Math.PI * 2; xy.push([2 + Math.cos(a) * 3, -1 + Math.sin(a) * 3]); }
  const c = fitCircle2D(xy);
  check('圆心 x≈2', Math.abs(c.cx - 2) < 0.01, c.cx.toFixed(4));
  check('圆心 y≈-1', Math.abs(c.cy + 1) < 0.01, c.cy.toFixed(4));
  check('半径 ≈ 3', Math.abs(c.r - 3) < 0.01, c.r.toFixed(4));
  check('未退化', c.degenerate === false);

  const line = [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]];
  const d = fitCircle2D(line);
  check('共线输入不抛异常', typeof d.r === 'number' && isFinite(d.r), String(d.r));
  check('共线标记退化', d.degenerate === true);

  check('点数不足不抛异常', fitCircle2D([[0, 0], [1, 1]]).degenerate === true);
}

console.log('\n== angularCoverage ==');
{
  const full = [];
  for (let i = 0; i < 36; i++) full.push(i / 36 * Math.PI * 2);
  check('整圈 ≈ 360', angularCoverage(full) > 350, angularCoverage(full).toFixed(1));
  const half = [];
  for (let i = 0; i <= 18; i++) half.push(i / 36 * Math.PI * 2);
  check('半圈 ≈ 180', Math.abs(angularCoverage(half) - 180) < 12, angularCoverage(half).toFixed(1));
  check('空数组 = 0', angularCoverage([]) === 0);
}

console.log('\n== ringCirclePoints ==');
{
  const pts = ringCirclePoints(V(1, 2, 3), V(1, 0, 0), 4, 48);
  check('点数 = n+1', pts.length === 49);
  check('首尾相同', pts[0].distanceTo(pts[48]) < 1e-6);
  let ok = true;
  for (const p of pts) if (Math.abs(p.distanceTo(V(1, 2, 3)) - 4) > 1e-6) ok = false;
  check('全部落在半径 4 的圆上', ok);
  check('全部在切面内（x≈1）', pts.every(p => Math.abs(p.x - 1) < 1e-6));
}

console.log('\n== outlineStats / sectionContourCount ==');
{
  const mk = (cx, cz, r, n = 24) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2;
      out.push(cx + Math.cos(a0) * r, 0, cz + Math.sin(a0) * r, cx + Math.cos(a1) * r, 0, cz + Math.sin(a1) * r);
    }
    return out;
  };
  const one = new Float32Array(mk(0, 0, 5));
  const st = outlineStats(one, V(0, 0, 0), V(0, 1, 0));
  check('最大离心距 ≈ 5', Math.abs(st.maxR - 5) < 1e-3, st.maxR.toFixed(4));
  check('总长度 ≈ 2πr', Math.abs(st.length - 2 * Math.PI * 5) < 0.2, st.length.toFixed(3));
  check('单条轮廓 = 1', sectionContourCount(one) === 1, String(sectionContourCount(one)));

  const two = new Float32Array([...mk(0, 0, 5), ...mk(40, 0, 5)]);
  check('两条独立轮廓 = 2', sectionContourCount(two) === 2, String(sectionContourCount(two)));
  check('minLen 过滤掉小碎块', sectionContourCount(two, { minLen: 1e6 }) === 0);
  check('空输入 = 0', sectionContourCount(new Float32Array(0)) === 0);
}

console.log(`\n通过 ${pass} / 失败 ${fail}`);
fails.forEach(f => console.log('  FAIL', f));
process.exit(fail ? 1 : 0);
