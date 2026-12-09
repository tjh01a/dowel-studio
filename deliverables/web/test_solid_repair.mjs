/* v2.7 实体修复（补洞）测试
   真实场景：kRIcxL7ZifjgjhLYv1Zur.fbx 这类拆件模型表面基本完整，
   但每个零件在接缝处漏了几个小洞 → 布尔运算直接 “Not manifold”，加销钉彻底用不了。
   这里验证：漏洞的壳能补成封闭实体、原本封闭的不受影响、实在补不了的给出中文原因。 */
import * as THREE from 'three';
import { initManifold, geoToManifold, repairShell, repairedOf, NotSolidError } from './src/geom.js';

await initManifold('./node_modules/manifold-3d/manifold.wasm');

let pass = 0, fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ok  ' + name + (extra ? ' · ' + extra : '')); }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' · ' + extra : '')); }
}
function near(a, b, tol) { return Math.abs(a - b) <= tol; }

/* 一个 10 mm 立方体，删掉顶面 → 开口的壳；体积应仍是 ~1000 */
function openBox(size = 10) {
  const g = new THREE.BoxGeometry(size, size, size, 3, 3, 3).toNonIndexed();
  const pos = g.attributes.position;
  const keep = [];
  const half = size / 2;
  for (let i = 0; i < pos.count; i += 3) {
    let top = true;
    for (let k = 0; k < 3; k++) {
      const y = pos.getY(i + k);
      if (y < half - 1e-4) { top = false; break; }
    }
    if (!top) keep.push(pos.getX(i), pos.getY(i), pos.getZ(i),
      pos.getX(i + 1), pos.getY(i + 1), pos.getZ(i + 1),
      pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(keep, 3));
  return out;
}

/* 一个开口的半球壳：更接近真实模型（曲面 + 一圈大洞） */
function openSphere(r = 8) {
  const g = new THREE.SphereGeometry(r, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.55).toNonIndexed();
  return g;
}

console.log('1) 封闭实体不受影响');
{
  const box = new THREE.BoxGeometry(10, 10, 10);
  const r = repairShell(box);
  ok('原本封闭的件不补洞', r.added === 0 && r.holes === 0, `added=${r.added} holes=${r.holes}`);
  const man = geoToManifold(box);
  ok('体积 1000', near(man.volume(), 1000, 1), man.volume().toFixed(2));
  man.delete();
}

console.log('2) 开口的壳能补成实体');
{
  const g = openBox(10);
  let threw = null;
  try { const m = geoToManifold(g); m.delete(); } catch (e) { threw = e; }
  ok('原样是「不封闭」，geoToManifold 会自动补洞后成功', threw === null, threw ? threw.message : '');
  const r = repairShell(g);
  ok('补洞数量 = 1（少了顶面）', r.holes === 1, `holes=${r.holes} addedTri=${r.added}`);
  ok('补的三角形正好封住那圈边（顶面 12 个边界点）', r.added === 12, 'addedTri=' + r.added);
  const man = geoToManifold(g);
  ok('补完后体积 ≈ 1000', near(man.volume(), 1000, 5), man.volume().toFixed(2));
  man.delete();
}

console.log('3) 曲面壳（半球）也能补');
{
  const g = openSphere(8);
  const r = repairShell(g);
  ok('半球补 1 个洞', r.holes === 1, `holes=${r.holes} addedTri=${r.added}`);
  const man = geoToManifold(g);
  ok('体积是正的、数量级合理', man.volume() > 100 && man.volume() < 3000, man.volume().toFixed(1));
  man.delete();
}

console.log('4) 修好的几何有缓存，不重复算');
{
  const g = openBox(10);
  const a = repairedOf(g), b = repairedOf(g);
  ok('同一份几何只补一次', a === b && a.geo === b.geo);
  ok('修好的几何自己不会再补', repairedOf(a.geo).added === 0);
}

console.log('5) 单片（没有厚度）的件给出中文原因（不是英文 Not manifold）');
{
  const g = new THREE.PlaneGeometry(10, 10, 2, 2);   // 单层片，补完也是零体积
  let err = null;
  try { geoToManifold(g); } catch (e) { err = e; }
  ok('抛 NotSolidError', !!err && err.name === 'NotSolidError', err ? err.name : '没抛');
  ok('带 notSolid 标记', !!err && err.notSolid === true);
  ok('提示是中文且能看懂', !!err && /厚度|封闭实体/.test(err.message) && !/Not manifold/.test(err.message), err ? err.message : '');
}

console.log('6) 退化三角形不影响边界识别');
{
  /* 两个共面三角形拼成的四边形（开口），补洞后仍是薄片，照样报不封闭，
     但补洞步骤本身不能崩 */
  const g = new THREE.PlaneGeometry(10, 10, 1, 1);
  const r = repairShell(g);
  ok('repairShell 不抛异常', typeof r.holes === 'number', `holes=${r.holes}`);
}

console.log(`\n通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
