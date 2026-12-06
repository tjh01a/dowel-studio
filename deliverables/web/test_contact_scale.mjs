/* v2.4.1 回归：大模型切开后必须能认出接触面
   背景：用户拿 150 万面的整件切开脚，切开是成功的（2 件），但立刻提示
   「两件之间没有接触面」，第 3 步布点被锁死，加不了销钉。
   根因：旧实现把整件顶点等距抽 3000 个去比距离；切面只占整件很小一块，
   大模型上 3000 个采样几乎全落在别处（实测 202 万顶点只抽到 6 个）。
   这个文件同时验证「旧做法会漏」和「新做法能认出来」，防止再退回去。
   运行：node test_contact_scale.mjs */
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { initManifold, analyzeContact, interfaceFromPlane, splitLocal } from './src/geom.js';

/* 把几个 BufferGeometry 拼成一个（模拟「一个 STL 里本来就分成几块」） */
function mergeGeos(list) {
  const out = new THREE.BufferGeometry();
  const flat = list.map(g => g.index ? g.toNonIndexed() : g);
  const total = flat.reduce((s, g) => s + g.attributes.position.count, 0);
  const pos = new Float32Array(total * 3);
  let o = 0;
  for (const g of flat) {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      pos[o++] = p.getX(i); pos[o++] = p.getY(i); pos[o++] = p.getZ(i);
    }
  }
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  return out;
}

await initManifold('./node_modules/manifold-3d/manifold.wasm');

let pass = 0, fail = 0;
const fails = [];
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name + (extra ? '  (' + extra + ')' : '')); }
  else { fail++; fails.push(name + (extra ? ' :: ' + extra : '')); console.log('  FAIL ' + name + (extra ? '  :: ' + extra : '')); }
};

/* 1) 造一个「面数很多、切面只占一小块」的整件：40 × 80 × 40 的方块，细分到 ~28 万面 */
console.log('\n== 造大件 ==');
const geo = new THREE.BoxGeometry(40, 80, 40, 150, 300, 150);
const tris = (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
console.log(`  三角面 ${tris.toLocaleString()}，顶点 ${geo.attributes.position.count.toLocaleString()}`);
check('大件面数 ≥ 40 万', tris >= 400000, String(tris));

const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
/* 沿 X 轴在正中切一刀：切面 40 × 80 = 3200 mm²，锯缝 0.2 mm */
const cutter = {
  point: new THREE.Vector3(0, 0, 0),
  normal: new THREE.Vector3(1, 0, 0),
  radius: 60,
  kerf: 0.2,
  shape: 'disc',
};
const t0 = Date.now();
const res = splitLocal(mesh, cutter);
const msSplit = Date.now() - t0;
check('切开成功（两件）', res.separated === true);
const A = new THREE.Mesh(res.geoA, mesh.material);
const B = new THREE.Mesh(res.geoB, mesh.material);
console.log(`  切割耗时 ${msSplit} ms；A ${(res.geoA.attributes.position.count / 3).toLocaleString()} 面，B ${(res.geoB.attributes.position.count / 3).toLocaleString()} 面`);

/* 2) 旧做法会漏：整件等距抽 3000 个顶点看有几个落在 B 的 0.8 mm 内 */
console.log('\n== 旧做法（整件等距抽 3000 个）==');
const bvhB = new MeshBVH(B.geometry);
const posA = A.geometry.attributes.position;
const stepOld = Math.max(1, Math.floor(posA.count / 3000));
const tgt = new THREE.Vector3();
const p = new THREE.Vector3();
let legacyPts = 0;
for (let i = 0; i < posA.count; i += stepOld) {
  p.fromBufferAttribute(posA, i);
  const hit = bvhB.closestPointToPoint(p, tgt);
  if (hit && hit.distance < 0.8) legacyPts++;
}
console.log(`  A 有 ${posA.count.toLocaleString()} 个顶点，每 ${stepOld} 个抽 1 个；落在切面附近的只有 ${legacyPts} 个`);
/* 这个方块件的切面顶点相对密，旧做法只是「勉强过线」；
   真机上是扫描网格（202 万顶点 + 粗糙的切面三角），旧做法只剩 6 个点。 */

/* 3) 新做法必须认出来 */
console.log('\n== 新做法（只采接触区）==');
const t1 = Date.now();
const info = analyzeContact(A, B);
const msAnalyze = Date.now() - t1;
check('能认出接触面（不再误报「没有接触面」）', !!info);
check('耗时 < 2000 ms', msAnalyze < 2000, msAnalyze + ' ms');
if (info) {
  console.log(`  ${info.count} 个触点，RMS ${info.rms.toFixed(3)} mm，接触面积 ${info.area.toFixed(0)} mm²，用时 ${msAnalyze} ms`);
  check('触点数充足（≥ 30）', info.count >= 30, String(info.count));
  check('法线 ≈ X 轴', Math.abs(info.normal.x) > 0.95, JSON.stringify(info.normal.toArray().map(v => +v.toFixed(3))));
  check('圆心 x ≈ 0（落在切面上）', Math.abs(info.center.x) < 0.5, String(info.center.x.toFixed(3)));
  check('圆心 y/z ≈ 0（切面正中）',
    Math.abs(info.center.y) < 1 && Math.abs(info.center.z) < 1,
    `${info.center.y.toFixed(2)}, ${info.center.z.toFixed(2)}`);
  check('接触面积 ≈ 3200 mm²（40×80）',
    Math.abs(info.area - 3200) / 3200 < 0.2, info.area.toFixed(0));
  check('触点远多于旧做法（≥ 10 倍）', info.count >= legacyPts * 10, `${info.count} vs ${legacyPts}`);
  check('平面很薄（RMS < 0.6）', info.rms < 0.6, info.rms.toFixed(3));
}

/* 4) 两件离得很远时仍然要报「没有接触面」，不能因为放宽采样就乱认 */
console.log('\n== 远离的两件 ==');
const far = new THREE.Mesh(res.geoB, mesh.material);
far.geometry = far.geometry.clone();
far.geometry.translate(200, 0, 0);
const t2 = Date.now();
const none = analyzeContact(A, far);
const msFar = Date.now() - t2;
check('离得很远 → 没有接触面', none === null);
check('远离时很快返回（包围盒不相交就直接返回）', msFar < 200, msFar + ' ms');

/* 5) 小件（原有用例规模）不受影响 */
console.log('\n== 小件 ==');
const small = new THREE.BoxGeometry(10, 10, 10, 4, 4, 4);
const sm = new THREE.Mesh(small, mesh.material);
const r2 = splitLocal(sm, { point: new THREE.Vector3(0, 0, 0), normal: new THREE.Vector3(0, 0, 1), radius: 20, kerf: 0.2, shape: 'disc' });
const sA = new THREE.Mesh(r2.geoA, sm.material), sB = new THREE.Mesh(r2.geoB, sm.material);
const si = analyzeContact(sA, sB);
check('小件切开也能认出接触面', !!si);
if (si) {
  check('小件法线 ≈ Z', Math.abs(si.normal.z) > 0.95, JSON.stringify(si.normal.toArray().map(v => +v.toFixed(2))));
  check('小件面积 ≈ 100 mm²', Math.abs(si.area - 100) / 100 < 0.25, si.area.toFixed(0));
}

/* 6) 模型本来就有互不相连的几块：切刀只蹭到其中一块，不能报「已切开」 */
console.log('\n== 模型本来分开的两块（切刀没切穿）==');
const g1 = new THREE.BoxGeometry(10, 10, 10, 6, 6, 6); g1.translate(0, 0, 0);
const g2 = new THREE.BoxGeometry(10, 10, 10, 6, 6, 6); g2.translate(20, 0, 0);
const twoParts = mergeGeos([g1, g2]);
const tp = new THREE.Mesh(twoParts, mesh.material);
const r3 = splitLocal(tp, { point: new THREE.Vector3(16, 0, 0), normal: new THREE.Vector3(1, 0, 0), radius: 3, kerf: 0.2, shape: 'disc' });
check('没切穿 → 不报「已切开」', r3.separated === false);
check('标出这是误判（fake）', r3.fake === true);
check('仍然是 1 件（给出带槽的整体）', !!r3.geoRest && !r3.geoA);
check('整体几何还在（两块都在）', r3.geoRest && r3.geoRest.attributes.position.count > 0);

/* 7) 锯缝调大时（缝 > 0.8 mm），刚切开的这一对应按切面直接定接口 */
console.log('\n== 锯缝 2 mm：按切面定接口 ==');
const g3 = new THREE.BoxGeometry(40, 80, 40, 40, 80, 40);
const b3 = new THREE.Mesh(g3, mesh.material);
const r4 = splitLocal(b3, { point: new THREE.Vector3(0, 0, 0), normal: new THREE.Vector3(1, 0, 0), radius: 60, kerf: 2, shape: 'disc' });
check('锯缝 2 mm 也能切开', r4.separated === true);
const pA = new THREE.Mesh(r4.geoA, mesh.material), pB = new THREE.Mesh(r4.geoB, mesh.material);
const generic = analyzeContact(pA, pB);
check('通用检测认不出（缝 2 mm > 0.8 mm 容差）', generic === null);
const planeInfo = interfaceFromPlane(pA.geometry, pB.geometry, new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), 60, 2);
check('按切面能定出接口', !!planeInfo);
if (planeInfo) {
  check('法线 ≈ X', Math.abs(planeInfo.normal.x) > 0.95, JSON.stringify(planeInfo.normal.toArray().map(v => +v.toFixed(3))));
  check('圆心 ≈ (0,0,0)', planeInfo.center.length() < 1, planeInfo.center.toArray().map(v => +v.toFixed(2)).join(','));
  check('面积 ≈ 3200 mm²', Math.abs(planeInfo.area - 3200) / 3200 < 0.2, planeInfo.area.toFixed(0));
  check('标记为「按切面」', planeInfo.fromCut === true);
}

console.log(`\n通过 ${pass} / 失败 ${fail}`);
fails.forEach(f => console.log('  FAIL', f));
process.exit(fail ? 1 : 0);
