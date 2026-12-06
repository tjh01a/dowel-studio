/* v2.4.2 回归：画圈定切面后，必须按「真实截面」把圆心与半径修正回来
   背景：用户拿 150 万面的整件切手臂，画完圈面板显示「半径 8.1 mm、偏 23 mm」，
   点确认后切出来歪歪扭扭（等于在表面刮一刀）。
   根因：画圈只能碰到朝向相机的那半圈，按笔迹求圆会偏心 + 半径偏小；
   大模型上又跳过了截面修正（Manifold 求交太慢），于是错的半径被直接用上。
   这个文件验证新的「BVH 求交 + 挑那一圈截面」能把圆心/半径救回来，并且够快。
   运行：node test_section_refine.mjs */
import * as THREE from 'three';
import { refineCutterFromSection, planeSegments, sectionContours } from './src/geom.js';

let pass = 0, fail = 0;
const fails = [];
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name + (extra ? '  (' + extra + ')' : '')); }
  else { fail++; fails.push(name + (extra ? ' :: ' + extra : '')); console.log('  FAIL ' + name + (extra ? '  :: ' + extra : '')); }
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const f1 = (v) => +v.toFixed(2);

/* 把几个 BufferGeometry 拼成一个（模拟「一个 STL 里同时有手臂和躯干」） */
function mergeGeos(list) {
  const out = new THREE.BufferGeometry();
  const flat = list.map(g => g.index ? g.toNonIndexed() : g);
  const total = flat.reduce((s, g) => s + g.attributes.position.count, 0);
  const pos = new Float32Array(total * 3);
  let o = 0;
  for (const g of flat) {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { pos[o++] = p.getX(i); pos[o++] = p.getY(i); pos[o++] = p.getZ(i); }
  }
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return out;
}

console.log('\n== 1) 一根手臂（圆柱 r=15，高 80），按错误的圆再去修 ==');
const arm = new THREE.CylinderGeometry(15, 15, 80, 96, 1);   // 轴 = Y
const armMesh = new THREE.Mesh(arm, new THREE.MeshStandardMaterial());
const triArm = (arm.index ? arm.index.count : arm.attributes.position.count) / 3;
console.log(`  手臂三角面 ${triArm.toLocaleString()}`);
check('手臂面数 ≥ 300', triArm >= 300, String(triArm));

/* 用户实际遇到的情形：圆心偏到一边、半径只有真实的一半 */
const bad = {
  point: new THREE.Vector3(9, 5, -22),                        // 偏出 22 mm、还高 5 mm
  normal: new THREE.Vector3(0, 1, 0),                         // 沿手臂轴线（方向是对的）
  radius: 8.1,
  kerf: 0.2,
};
const t0 = Date.now();
const ref = refineCutterFromSection(armMesh, bad, { anchor: bad.point.clone() });
const ms1 = Date.now() - t0;
console.log(`  修正结果 ${ref ? JSON.stringify({
  radius: f1(ref.radius), sectionR: f1(ref.sectionR), offset: f1(ref.offset),
  contours: ref.contours, closed: ref.closed,
}) : 'null'}  耗时 ${ms1} ms`);
check('能算出截面', !!ref);
check('半径救回到 15 附近（含余量）', !!ref && ref.radius >= 15 && ref.radius <= 18, ref && String(f1(ref.radius)));
check('圆心拉回到轴线 (x≈0, z≈0)', !!ref && near(ref.point.x, 0, 0.8) && near(ref.point.z, 0, 0.8),
  ref && `${f1(ref.point.x)}, ${f1(ref.point.z)}`);
check('沿轴线的位置不变（y 仍是 5）', !!ref && near(ref.point.y, 5, 0.2), ref && String(f1(ref.point.y)));
check('截面是一整圈（闭合）', !!ref && ref.closed === true);
check('截面只有 1 圈', !!ref && ref.contours === 1, ref && String(ref.contours));
check('偏移量能报出来', !!ref && near(ref.offset, Math.hypot(9, 22), 0.6), ref && String(f1(ref.offset)));
check('单次修正 < 100 ms', ms1 < 100, ms1 + ' ms');

console.log('\n== 2) 同一个 STL 里还有躯干：只挑「我画的那一圈」 ==');
const torso = new THREE.BoxGeometry(40, 70, 26, 30, 40, 20);
torso.translate(-58, 0, 0);                                  // 躯干在左侧 43 mm 外（离手臂表面 58-15=43? 中心距 58，半宽 20 → 表面 38）
const bodyGeo = mergeGeos([arm, torso]);
const bodyMesh = new THREE.Mesh(bodyGeo, new THREE.MeshStandardMaterial());
const ref2 = refineCutterFromSection(bodyMesh, bad, { anchor: new THREE.Vector3(0, 5, -15) });   // 笔迹在手臂正面
console.log(`  结果 ${ref2 ? JSON.stringify({ radius: f1(ref2.radius), contours: ref2.contours, x: f1(ref2.point.x) }) : 'null'}`);
check('有躯干时也挑中手臂', !!ref2 && near(ref2.point.x, 0, 1.0), ref2 && String(f1(ref2.point.x)));
check('半径仍是手臂的，没把躯干算进来', !!ref2 && ref2.radius <= 18, ref2 && String(f1(ref2.radius)));
check('报出「这一刀同时切到了 2 处」', !!ref2 && ref2.contours >= 2, ref2 && String(ref2.contours));

console.log('\n== 3) 切面跑到模型外面：不要瞎算 ==');
const away = {
  point: new THREE.Vector3(200, 0, 0),
  normal: new THREE.Vector3(0, 1, 0),
  radius: 10, kerf: 0.2,
};
const t1 = Date.now();
const ref3 = refineCutterFromSection(armMesh, away, {});
const ms3 = Date.now() - t1;
check('模型外返回 null', ref3 === null);
check('模型外很快返回（< 60 ms）', ms3 < 60, ms3 + ' ms');

console.log('\n== 4) 面数很大时也够快（150 万面的圆筒） ==');
const bigCyl = new THREE.CylinderGeometry(15, 15, 80, 1500, 500);   // ~150 万面
const bigMesh = new THREE.Mesh(bigCyl, new THREE.MeshStandardMaterial());
const triBig = (bigCyl.index ? bigCyl.index.count : bigCyl.attributes.position.count) / 3;
const t2 = Date.now();
const ref4 = refineCutterFromSection(bigMesh, bad, {});
const ms4 = Date.now() - t2;
console.log(`  三角面 ${triBig.toLocaleString()}  修正耗时 ${ms4} ms  → ${ref4 ? f1(ref4.radius) + ' mm' : 'null'}`);
check('150 万面也有结果', !!ref4);
check('半径仍然正确', !!ref4 && ref4.radius >= 15 && ref4.radius <= 18, ref4 && String(f1(ref4.radius)));
check('150 万面单次修正 < 800 ms（含建 BVH）', ms4 < 800, ms4 + ' ms');
const t3 = Date.now();
const ref5 = refineCutterFromSection(bigMesh, bad, {});   // 第二次：BVH 已缓存
const ms5 = Date.now() - t3;
console.log(`  第二次（BVH 已缓存）${ms5} ms`);
check('复用 BVH 后 < 120 ms', ms5 < 120, ms5 + ' ms');

console.log('\n== 6) 斜着切的：截面是个椭圆，切面要能自己扳正 ==');
const tilt = new THREE.Vector3(0, Math.cos(Math.PI / 4), Math.sin(Math.PI / 4)).normalize();   // 与轴线成 45°
const skew = { point: new THREE.Vector3(0, 0, 0), normal: tilt, radius: 15, kerf: 0.2 };
const ref6 = refineCutterFromSection(armMesh, skew, { anchor: new THREE.Vector3(0, 0, -15) });
const dotY = ref6 ? Math.abs(ref6.normal.clone().normalize().dot(new THREE.Vector3(0, 1, 0))) : 0;
console.log(`  原始夹角 45° → 扳正后与轴线夹角 ${(Math.acos(Math.min(1, dotY)) * 180 / Math.PI).toFixed(1)}°，半径 ${ref6 ? f1(ref6.radius) : '-'} mm，长宽比 ${ref6 ? ref6.aspect : '-'}`);
check('能把切面扳正（夹角 < 25°）', !!ref6 && Math.acos(Math.min(1, dotY)) * 180 / Math.PI < 25, ref6 && String((Math.acos(Math.min(1, dotY)) * 180 / Math.PI).toFixed(1)) + '°');
check('扳正后半径回到 15 附近（不是 45° 斜口的 21 mm）', !!ref6 && ref6.radius <= 18, ref6 && String(f1(ref6.radius)));
check('扳正后截面更圆（长宽比 < 1.25）', !!ref6 && ref6.aspect < 1.25, ref6 && String(ref6.aspect));

console.log('\n== 5) 交线分组的基础断言 ==');const segs = planeSegments(armMesh, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0), 40);
const groups = sectionContours(segs, 1e-3);
console.log(`  切面线段 ${segs.length / 6} 条，分成 ${groups.length} 圈，最大半径 ${groups[0] ? f1(groups[0].maxR) : '-'}`);
check('切面交线不为空', segs.length > 0);
check('分成 1 圈', groups.length === 1);
check('那一圈的半径 ≈ 15', groups[0] && near(groups[0].maxR, 15, 0.4), groups[0] && String(f1(groups[0].maxR)));
check('那一圈闭合', !!groups[0] && groups[0].closed === true);

console.log(`\n通过 ${pass} / 失败 ${fail}`);
if (fail) { console.log('失败项：'); fails.forEach(f => console.log('  - ' + f)); process.exit(1); }
