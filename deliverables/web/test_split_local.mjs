/* v1.3 局部切刀切割 —— 几何断言（纯 Node，不碰 UI）
   运行：node test_split_local.mjs */
import * as THREE from 'three';
import Module from 'manifold-3d';
import {
  initManifold, splitSolid, splitLocal, previewSplit, cutOutline,
  cutterSolid, fallbackRest, geoToManifold, shapeAxes, fitCutterToPoints, refineCutterBySection, KERF_MIN,
} from './src/geom.js';

await initManifold('./node_modules/manifold-3d/manifold.wasm');

/* 测试侧独立的 manifold 实例，用来造任意实体 */
const W = await Module({ locateFile: () => './node_modules/manifold-3d/manifold.wasm' });
W.setup();

let pass = 0, fail = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ok  ' + name); }
  else { fail++; fails.push(name + (extra ? ' :: ' + extra : '')); console.log('  FAIL ' + name + (extra ? '  :: ' + extra : '')); }
}
const near = (a, b, rel = 0.005, abs = 0) => Math.abs(a - b) <= Math.max(abs, Math.abs(b) * rel);

function manToGeo(man) {
  const m = man.getMesh();
  const stride = m.numProp;
  const n = m.vertProperties.length / stride;
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    pos[i * 3] = m.vertProperties[i * stride];
    pos[i * 3 + 1] = m.vertProperties[i * stride + 1];
    pos[i * 3 + 2] = m.vertProperties[i * stride + 2];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(m.triVerts), 1));
  geo.computeVertexNormals();
  return geo;
}
function geoToMan(geo) {
  const pos = geo.attributes.position.array;
  const triVerts = geo.index
    ? new Uint32Array(geo.index.array)
    : Uint32Array.from({ length: pos.length / 3 }, (_, i) => i);
  const mesh = new W.Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts });
  mesh.merge();
  return new W.Manifold(mesh);
}
function vol(geo) {
  const p = geo.attributes.position.array;
  const idx = geo.index ? geo.index.array : Array.from({ length: p.length / 3 }, (_, i) => i);
  let v = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
        - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
        + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
  }
  return Math.abs(v);
}
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const mk = (man) => { const g = manToGeo(man); man.delete(); return new THREE.Mesh(g); };

/* ---- 造件 ---- */
function cyl(r, h, axis, center, seg = 64) {
  const c = W.Manifold.cylinder(h, r, r, seg, true);
  const q = new THREE.Quaternion().setFromUnitVectors(V3(0, 0, 1), axis.clone().normalize());
  const out = c.transform(new THREE.Matrix4().compose(center, q, V3(1, 1, 1)).elements);
  c.delete();
  return out;
}
function box(sx, sy, sz, center) {
  const c = W.Manifold.cube([sx, sy, sz], true);
  const out = c.translate([center.x, center.y, center.z]);
  c.delete();
  return out;
}
const KERF = 0.2;

console.log('\n== L1 圆柱居中切，R 覆盖截面 → 分成 2 件 ==');
{
  const body = mk(cyl(5, 100, V3(0, 1, 0), V3(0, 0, 0)));
  const v0 = vol(body.geometry);
  const cutter = { point: V3(0, 0, 0), normal: V3(0, 1, 0), radius: 8, kerf: KERF };
  const r = splitLocal(body, cutter);
  check('L1 separated', r.separated === true);
  check('L1 实体块=2', r.stats.solidCount === 2, String(r.stats.solidCount));
  check('L1 无空腔', r.stats.cavityCount === 0, String(r.stats.cavityCount));
  check('L1 groupMode=side', r.stats.groupMode === 'side', r.stats.groupMode);
  check('L1 未走回退', r.stats.fallback === false);
  const expect = Math.PI * 25 * 100 - Math.PI * 25 * KERF;
  check('L1 体积守恒', near(r.volA + r.volB, expect, 0.005), `${r.volA + r.volB} vs ${expect}`);
  check('L1 kerf 体积', near(r.kerfVolume, Math.PI * 25 * KERF, 0.02), String(r.kerfVolume));
  check('L1 两半相近', near(r.volA, r.volB, 0.02), `${r.volA} / ${r.volB}`);
  check('L1 几何体积与报告一致', near(vol(r.geoA), r.volA, 0.01) && near(vol(r.geoB), r.volB, 0.01));
  check('L1 原模型体积', near(v0, Math.PI * 25 * 100, 0.005), String(v0));
}

console.log('\n== L2 切刀半径小于截面 → 只开一道槽 ==');
{
  const body = mk(cyl(5, 100, V3(0, 1, 0), V3(0, 0, 0)));
  const cutter = { point: V3(0, 0, 0), normal: V3(0, 1, 0), radius: 3, kerf: KERF };
  const r = splitLocal(body, cutter);
  check('L2 separated=false', r.separated === false);
  check('L2 实体块只有 1 个', r.stats.solidCount === 1, String(r.stats.solidCount));
  check('L2 多出的 1 个是内部空腔壳', r.stats.cavityCount === 1, String(r.stats.cavityCount));
  check('L2 有 geoRest', !!r.geoRest);
  const expect = Math.PI * 25 * 100 - Math.PI * 9 * KERF;
  check('L2 体积（空腔要算进去）', near(vol(r.geoRest), expect, 0.005), `${vol(r.geoRest)} vs ${expect}`);
}

console.log('\n== L3 T 形件：只切手臂，躯干不动 ==');
{
  const torso = cyl(10, 60, V3(0, 1, 0), V3(0, 0, 0));
  const arm = cyl(5, 40, V3(1, 0, 0), V3(28, 10, 0));   // x 8..48
  const T = torso.add(arm);
  const vT = T.volume();
  const body = mk(T);
  torso.delete(); arm.delete();
  // 切刀在手臂中段 x=28，垂直于手臂轴向，半径 8（手臂半径 5），碰不到躯干（躯干表面在 x=10）
  const cutter = { point: V3(28, 10, 0), normal: V3(1, 0, 0), radius: 8, kerf: KERF };
  const r = splitLocal(body, cutter);
  check('L3 separated', r.separated === true);
  check('L3 compCount=2', r.stats.compCount === 2, String(r.stats.compCount));
  check('L3 kerf 只等于手臂截面', near(r.kerfVolume, Math.PI * 25 * KERF, 0.02), String(r.kerfVolume));
  check('L3 体积守恒', near(r.volA + r.volB + r.kerfVolume, vT, 0.005), `${r.volA + r.volB + r.kerfVolume} vs ${vT}`);
  const vTorso = Math.PI * 100 * 60;
  const vArmRoot = Math.PI * 25 * (28 - 0.1 - 8);   // 手臂从 x=8 到切缝下沿
  const big = Math.max(r.volA, r.volB);
  check('L3 主体 = 躯干 + 手臂根（躯干没被切）', near(big, vTorso + vArmRoot, 0.01), `${big} vs ${vTorso + vArmRoot}`);
  const small = Math.min(r.volA, r.volB);
  check('L3 分离体 = 手臂末段', near(small, Math.PI * 25 * (48 - 28 - 0.1), 0.02), String(small));
}

console.log('\n== L4 半径覆盖整件 → 与 v1.2.1 splitSolid 等价 ==');
{
  const body = mk(box(20, 100, 20, V3(0, 0, 0)));
  const cutter = { point: V3(0, 0, 0), normal: V3(0, 1, 0), radius: 400, kerf: KERF };
  const a = splitLocal(body, cutter);
  const b = splitSolid(body, V3(0, 1, 0), V3(0, 0, 0), KERF);
  check('L4 separated', a.separated === true);
  check('L4 volA 与 splitSolid 一致', near(a.volA, b.volA, 0.005), `${a.volA} vs ${b.volA}`);
  check('L4 volB 与 splitSolid 一致', near(a.volB, b.volB, 0.005), `${a.volB} vs ${b.volB}`);
}

console.log('\n== L5 切刀完全在模型外 ==');
{
  const body = mk(cyl(5, 100, V3(0, 1, 0), V3(0, 0, 0)));
  let msg = '';
  try {
    splitLocal(body, { point: V3(500, 0, 0), normal: V3(0, 1, 0), radius: 8, kerf: KERF });
  } catch (e) { msg = e.message; }
  check('L5 抛「切刀没有碰到模型」', /切刀没有碰到模型/.test(msg), msg);
  const pv = previewSplit(body, { point: V3(500, 0, 0), normal: V3(0, 1, 0), radius: 8, kerf: KERF });
  check('L5 previewSplit 不抛，返回 error', pv.ok === false && /切刀没有碰到模型/.test(pv.error || ''), String(pv.error));
}

console.log('\n== L6 U 形件被切刀横穿 → 3 块按侧归组 ==');
{
  const bottom = box(60, 10, 20, V3(0, -25, 0));
  const l = box(10, 50, 20, V3(-25, 5, 0));
  const rgt = box(10, 50, 20, V3(25, 5, 0));
  const U = bottom.add(l).add(rgt);
  const vU = U.volume();
  const body = mk(U);
  bottom.delete(); l.delete(); rgt.delete();
  const cutter = { point: V3(0, 5, 0), normal: V3(0, 1, 0), radius: 45, kerf: KERF };
  const r = splitLocal(body, cutter);
  check('L6 separated', r.separated === true);
  check('L6 compCount=3', r.stats.compCount === 3, String(r.stats.compCount));
  check('L6 groupMode=side', r.stats.groupMode === 'side', r.stats.groupMode);
  check('L6 体积守恒', near(r.volA + r.volB + r.kerfVolume, vU, 0.005), `${r.volA + r.volB + r.kerfVolume} vs ${vU}`);
  const pv = previewSplit(body, cutter);
  const up = pv.comps.filter(c => c.side > 0);
  check('L6 上侧 2 块（两条臂尖）', up.length === 2, JSON.stringify(pv.comps.map(c => [c.side, +c.volume.toFixed(1)])));
}

console.log('\n== L7 碎屑并入主体 ==');
{
  const big = box(40, 40, 40, V3(0, 0, 0));
  const bump = box(1, 1, 1, V3(0, 20.5, 0));   // 坐在顶面上
  const S = big.add(bump);
  const body = mk(S);
  big.delete(); bump.delete();
  const cutter = { point: V3(0, 20, 0), normal: V3(0, 1, 0), radius: 3, kerf: KERF };
  const pv = previewSplit(body, cutter);
  check('L7 compCount=2', pv.stats.compCount === 2, String(pv.stats.compCount));
  check('L7 碎屑数=1', pv.stats.debris === 1, String(pv.stats.debris));
  check('L7 碎屑并回主体 → 未分离', pv.separated === false);
  const r = splitLocal(body, cutter);
  check('L7 splitLocal 同样未分离', r.separated === false && !!r.geoRest);
}

console.log('\n== L8 kerf=0 按 KERF_MIN 处理 ==');
{
  const body = mk(cyl(5, 100, V3(0, 1, 0), V3(0, 0, 0)));
  const r = splitLocal(body, { point: V3(0, 0, 0), normal: V3(0, 1, 0), radius: 8, kerf: 0 });
  check('L8 不抛异常', r.separated === true);
  check('L8 kerf 按 0.05', near(r.kerfVolume, Math.PI * 25 * KERF_MIN, 0.05), String(r.kerfVolume));
}

console.log('\n== L9/L10 带颜色与掩码的模型局部切割 ==');
{
  const body = mk(cyl(5, 100, V3(0, 1, 0), V3(0, 0, 0)));
  const geo = body.geometry;
  const tri = geo.index.count / 3;
  const col = new Float32Array(tri * 9);
  const mask = new Uint32Array(tri);
  const table = ['', '1', '2C', '2C1B'];
  for (let i = 0; i < tri; i++) {
    const id = i % 3 === 0 ? 3 : (i % 3 === 1 ? 2 : 1);
    mask[i] = id;
    const c = id === 3 ? [1, 0, 0] : (id === 2 ? [0, 1, 0] : [0, 0, 1]);
    for (let k = 0; k < 3; k++) { col[i * 9 + k * 3] = c[0]; col[i * 9 + k * 3 + 1] = c[1]; col[i * 9 + k * 3 + 2] = c[2]; }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.userData.faceMaskId = mask;
  geo.userData.maskTable = table.slice();
  geo.userData.baseExtruder = 2;

  const r = splitLocal(body, { point: V3(0, 0, 0), normal: V3(0, 1, 0), radius: 8, kerf: KERF });
  check('L9 分离成功', r.separated === true);
  for (const [tag, g] of [['A', r.geoA], ['B', r.geoB]]) {
    check(`L9 ${tag} 带 color 属性`, !!g.attributes.color);
    check(`L9 ${tag} 带 faceMaskId`, !!(g.userData && g.userData.faceMaskId));
    check(`L9 ${tag} 保留 baseExtruder`, g.userData.baseExtruder === 2, String(g.userData.baseExtruder));
    const t = g.userData.maskTable || [];
    check(`L9 ${tag} 掩码表包含原表全部项`, table.every(s => t.includes(s)), JSON.stringify(t));
    const extra = t.filter(s => !table.includes(s));
    check(`L10 ${tag} 新增掩码都是扁平单字符`, extra.every(s => s.length <= 1), JSON.stringify(extra));
    const ids = g.userData.faceMaskId;
    let painted = 0;
    for (let i = 0; i < ids.length; i++) if (t[ids[i]]) painted++;
    check(`L9 ${tag} 仍有涂色面`, painted > 0, String(painted));
  }
}

console.log('\n== L11 回退构造与主路径语义等价 ==');
{
  const body = mk(box(20, 100, 20, V3(0, 0, 0)));
  const n = V3(0, 1, 0), point = V3(0, 0, 0), R = 8, half = KERF / 2;
  const man = geoToManifold(body.geometry);
  const cut = cutterSolid(point, n, R, half, 'disc');
  const main = man.subtract(cut);
  const fb = fallbackRest(man, point, n, R, half, 'disc');
  check('L11 主路径 status 正常', String(main.status()) === 'NoError', String(main.status()));
  check('L11 回退 status 正常', String(fb.status()) === 'NoError', String(fb.status()));
  check('L11 体积一致', near(main.volume(), fb.volume(), 0.005), `${main.volume()} vs ${fb.volume()}`);
  const c1 = main.decompose().length, c2 = fb.decompose().length;
  check('L11 连通块数一致', c1 === c2, `${c1} vs ${c2}`);
  main.decompose().forEach(m => m.delete());
  fb.decompose().forEach(m => m.delete());
  main.delete(); fb.delete(); cut.delete(); man.delete();
}

console.log('\n== L12 大模型性能与内存 ==');
{
  const sphere = new THREE.SphereGeometry(50, 320, 320);
  const body = new THREE.Mesh(sphere);
  const tri = sphere.index.count / 3;
  const cutter = { point: V3(0, 0, 0), normal: V3(0, 1, 0), radius: 80, kerf: KERF };
  const m0 = process.memoryUsage().rss;
  let t0 = Date.now();
  const pv = previewSplit(body, cutter);
  const tPrev = Date.now() - t0;
  t0 = Date.now();
  const r = splitLocal(body, cutter);
  const tSplit = Date.now() - t0;
  check('L12 面数够大（>10 万）', tri > 100000, String(tri));
  check('L12 previewSplit 成功', pv.ok === true, pv.error || '');
  check('L12 previewSplit 判定分离', pv.separated === true);
  check('L12 splitLocal 分离', r.separated === true);
  check('L12 previewSplit < 8 s', tPrev < 8000, tPrev + ' ms');
  check('L12 splitLocal < 12 s', tSplit < 12000, tSplit + ' ms');
  const m1 = process.memoryUsage().rss;
  check('L12 内存增长 < 400 MB', (m1 - m0) / 1048576 < 400, ((m1 - m0) / 1048576).toFixed(0) + ' MB');
  console.log(`     面数 ${tri}，预览 ${tPrev} ms，切割 ${tSplit} ms，RSS 增长 ${((m1 - m0) / 1048576).toFixed(0)} MB`);
}

console.log('\n== L13 归组规则②：未被切刀触及的壳体跟随主体 ==');
{
  const bigS = W.Manifold.sphere(20, 48);
  const vBig = bigS.volume();
  const smallS = W.Manifold.sphere(5, 32).translate([80, 0, 0]);
  const both = bigS.add(smallS);
  const body = mk(both);
  bigS.delete(); smallS.delete();
  // 切刀只切小球，且不碰大球
  const cutter = { point: V3(80, 0, 0), normal: V3(0, 1, 0), radius: 8, kerf: KERF };
  const pv = previewSplit(body, cutter);
  check('L13 compCount=3', pv.stats.solidCount === 3, String(pv.stats.solidCount));
  const mainComp = pv.comps.find(c => c.isMain);
  check('L13 主体是未触及的大球', mainComp && mainComp.touched === false, JSON.stringify(mainComp));
  check('L13 groupMode=side', pv.groupMode === 'side', pv.groupMode);
  check('L13 主体所在组体积 > 大球体积（未触及的壳留在主体侧）',
    Math.max(pv.volA, pv.volB) > vBig, `${Math.max(pv.volA, pv.volB)} vs ${vBig}`);
  check('L13 分离', pv.separated === true);
}

console.log('\n== L14 连续两刀 ==');
{
  const body = mk(cyl(5, 100, V3(0, 1, 0), V3(0, 0, 0)));
  const v0 = vol(body.geometry);
  const r1 = splitLocal(body, { point: V3(0, 0, 0), normal: V3(0, 1, 0), radius: 8, kerf: KERF });
  check('L14 第一刀分离', r1.separated === true);
  const top = new THREE.Mesh(r1.volA > r1.volB ? r1.geoA : r1.geoB);
  const v1 = vol(top.geometry);
  const r2 = splitLocal(top, { point: V3(0, 25, 0), normal: V3(0, 1, 0), radius: 8, kerf: KERF });
  check('L14 第二刀分离', r2.separated === true);
  check('L14 第二刀体积守恒', near(r2.volA + r2.volB + r2.kerfVolume, v1, 0.005), `${r2.volA + r2.volB + r2.kerfVolume} vs ${v1}`);
  check('L14 两刀总量守恒', near(r1.volA + r1.volB + r1.kerfVolume, v0, 0.005));
}

console.log('\n== L15 切面交线 ==');
{
  const body = mk(cyl(5, 100, V3(0, 1, 0), V3(0, 0, 0)));
  const cutter = { point: V3(0, 0, 0), normal: V3(0, 1, 0), radius: 8, kerf: KERF };
  const segs = cutOutline(body, cutter);
  check('L15 有交线', segs.length >= 6 * 24, String(segs.length / 6) + ' 段');
  let maxR = 0, maxOff = 0;
  for (let i = 0; i < segs.length; i += 3) {
    maxR = Math.max(maxR, Math.hypot(segs[i] - cutter.point.x, segs[i + 2] - cutter.point.z));
    maxOff = Math.max(maxOff, Math.abs(segs[i + 1] - cutter.point.y));
  }
  check('L15 交线都在半径 R 内', maxR <= cutter.radius + 1e-3, String(maxR));
  check('L15 交线都在切面上', maxOff < 1e-3, String(maxOff));
  check('L15 交线半径 ≈ 圆柱半径 5', near(maxR, 5, 0.02), String(maxR));
  const none = cutOutline(body, { point: V3(0, 500, 0), normal: V3(0, 1, 0), radius: 8, kerf: KERF });
  check('L15 平面不穿过模型时为空', none.length === 0, String(none.length));
}

console.log('\n== L16 圈选定面辅助：shapeAxes / fitCutterToPoints ==');
{
  const pts = [];
  for (let i = 0; i < 60; i++) {
    const t = (i / 59 - 0.5) * 40;         // 沿 X 拉长
    pts.push(V3(t, Math.sin(i) * 1.2, Math.cos(i * 1.7) * 1.2));
  }
  const ax = shapeAxes(pts);
  check('L16 主轴 ≈ X', Math.abs(ax.axes[0].x) > 0.98, ax.axes[0].toArray().map(v => v.toFixed(2)).join(','));
  check('L16 细长比 > 1.5', ax.elong > 1.5, ax.elong.toFixed(2));
  const flatPts = [];
  for (let i = 0; i < 60; i++) flatPts.push(V3(Math.cos(i) * 20, Math.sin(i) * 20, (i % 3) * 0.05));
  const fx = shapeAxes(flatPts);
  check('L16 扁平比 > 2', fx.flat > 2, fx.flat.toFixed(2));
  check('L16 薄轴 ≈ Z', Math.abs(fx.axes[2].z) > 0.98, fx.axes[2].toArray().map(v => v.toFixed(2)).join(','));

  const fit = fitCutterToPoints(pts, V3(1, 0, 0), V3(3, 0, 0));
  check('L16 半径覆盖整段截面', fit.radius >= 1.2 + 1, String(fit.radius));
  check('L16 沿法线位置 = anchor 坐标', near(fit.point.x, 3, 1e-6), String(fit.point.x));
  const ball = [];
  for (let i = 0; i < 80; i++) {
    const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    ball.push(V3(s * Math.cos(a) * 10, s * Math.sin(a) * 10, u * 10));
  }
  const bx = shapeAxes(ball);
  check('L16 球形 → 不判细长也不判扁平', bx.elong < 1.5 && bx.flat < 2, `${bx.elong.toFixed(2)} / ${bx.flat.toFixed(2)}`);
}

console.log('\n== L17 回归：v1.2.1 splitSolid 仍可用 ==');
{
  const body = mk(box(20, 100, 20, V3(0, 0, 0)));
  const b = splitSolid(body, V3(0, 1, 0), V3(0, 0, 0), KERF);
  check('L17 splitSolid 正常', b.volA > 1 && b.volB > 1 && near(b.volA + b.volB, 20 * 20 * 100 - 20 * 20 * KERF, 0.005));
}

console.log('\n== L18 refineCutterBySection：修正被采样带偏的圆心 ==');
{
  // 手臂：沿 X 的圆柱，半径 5，轴线在 y=0 z=10
  const torso = cyl(10, 60, V3(0, 0, 1), V3(0, 0, 0));
  const arm = cyl(5, 40, V3(1, 0, 0), V3(28, 0, 10));
  const T = torso.add(arm);
  const body = mk(T);
  torso.delete(); arm.delete();

  // 模拟「采样只落在朝向相机的半边」：圆心被带偏 3.3 mm，半径偏小
  const biased = { point: V3(38.8, -0.5, 13.3), normal: V3(1, 0, 0), radius: 7.5, kerf: KERF, shape: 'disc' };
  const pvBad = previewSplit(body, biased);
  check('L18 前提：带偏的切刀切不断', pvBad.ok && pvBad.separated === false, pvBad.status);

  const fixed = refineCutterBySection(body, biased);
  check('L18 修正后有结果', !!fixed);
  check('L18 圆心被拉回手臂轴线（y≈0）', Math.abs(fixed.point.y) < 0.3, String(fixed.point.y));
  check('L18 圆心被拉回手臂轴线（z≈10）', Math.abs(fixed.point.z - 10) < 0.3, String(fixed.point.z));
  check('L18 半径略大于手臂半径 5', fixed.radius > 5 && fixed.radius < 7.5, String(fixed.radius));
  const pvGood = previewSplit(body, fixed);
  check('L18 修正后能切断', pvGood.separated === true, pvGood.status);
  const vTorso = Math.PI * 100 * 60;
  check('L18 躯干体积未变', Math.max(pvGood.volA, pvGood.volB) > vTorso * 0.98,
    `${Math.max(pvGood.volA, pvGood.volB)} vs ${vTorso}`);
  check('L18 分离体是手臂末段', near(Math.min(pvGood.volA, pvGood.volB), Math.PI * 25 * (48 - 38.8 - 0.1), 0.05),
    String(Math.min(pvGood.volA, pvGood.volB)));

  // 切面不穿过模型时返回 null
  const none = refineCutterBySection(body, { point: V3(500, 0, 0), normal: V3(1, 0, 0), radius: 5, kerf: KERF, shape: 'disc' });
  check('L18 切面不穿过模型时返回 null', none === null, JSON.stringify(none));
}

console.log(`\n通过 ${pass} / 失败 ${fail}`);
fails.forEach(f => console.log('  FAIL', f));
process.exit(fail ? 1 : 0);
