/* v2.6 多件一起让位（联合布尔）回归
   背景：用户给「身体 ↔ 手臂」做了布尔，但翅膀从肩窝穿过去，装配时被翅膀顶住。
   需求：「身体与翅膀一起减去手臂」——一个插头件，多个让位件。
   运行：node test_multi_fit.mjs */
import * as THREE from 'three';
import {
  initManifold, geoToManifold, generate, expandGeometryAlongNormals, dilateManifold, expandUniform,
} from './src/geom.js';

await initManifold('./node_modules/manifold-3d/manifold.wasm');

let pass = 0, fail = 0;
const fails = [];
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ok  ' + name + (extra ? '  (' + extra + ')' : '')); }
  else { fail++; fails.push(name + (extra ? ' :: ' + extra : '')); console.log('  FAIL ' + name + (extra ? '  :: ' + extra : '')); }
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const mat = () => new THREE.MeshBasicMaterial();

function volOfGeo(geometry) {
  const m = geoToManifold(geometry);
  const v = m.volume();
  m.delete();
  return v;
}

/* 场景（几何直接烘进顶点，不靠 mesh.position）：
   A = 身体 20³（−10..10）
   B = 手臂 6×6×30，x 7..13（插进 A 3 mm）
   C = 翅膀 4×40×4，x 10.5..14.5（只与 B 相交，与 A 不碰） */
function buildScene() {
  const geoA = new THREE.BoxGeometry(20, 20, 20);
  const geoB = new THREE.BoxGeometry(6, 6, 30); geoB.translate(12, 0, 0);
  const geoC = new THREE.BoxGeometry(4, 40, 4); geoC.translate(14.5, 0, 0);
  const A = new THREE.Mesh(geoA, mat()); A.name = 'body';
  const B = new THREE.Mesh(geoB, mat()); B.name = 'arm';
  const C = new THREE.Mesh(geoC, mat()); C.name = 'wing';
  return { A, B, C };
}

/* 接口信息：手写（两块体互相插入 3 mm，接触检测按「表面距离」摸不到，直接给平面接口） */
function makeInfo(x = 9) {
  return {
    count: 24,
    center: new THREE.Vector3(x, 0, 0),
    normal: new THREE.Vector3(1, 0, 0),
    u: new THREE.Vector3(0, 1, 0),
    v: new THREE.Vector3(0, 0, 1),
    rms: 0,
    area: 36,
    hull: [[-3, -3], [3, -3], [3, 3], [-3, 3]],
  };
}

const baseParams = {
  type: 'dowel', style: 'prism', shape: 'circle',
  depth: 4, depthTol: 0.1, size: 2, sizeTol: 0.2, count: 1, centered: false,
  clearInterference: true, clearance: 0.2, carveSide: 'A',
  cutMode: 'none', cutSize: 16, cutTiltU: 0, cutTiltV: 0, cutOffset: 0,
};

console.log('\n== 场景自检 ==');
{
  const { A, B, C } = buildScene();
  const vA = volOfGeo(A.geometry), vB = volOfGeo(B.geometry), vC = volOfGeo(C.geometry);
  check('A 体积 8000', near(vA, 8000, 1), vA.toFixed(1));
  check('B 体积 1080', near(vB, 1080, 1), vB.toFixed(1));
  check('C 体积 640', near(vC, 640, 1), vC.toFixed(1));
  const mA = geoToManifold(A.geometry), mB = geoToManifold(B.geometry), mC = geoToManifold(C.geometry);
  const interCB = mC.intersect(mB).volume();
  const interCA = mC.intersect(mA).volume();
  const interAB = mA.intersect(mB).volume();
  check('C 与 B 相交 ≈ 60 mm³', near(interCB, 60, 2), interCB.toFixed(2));
  check('C 与 A 不相交', interCA < 0.01, interCA.toFixed(3));
  check('A 与 B 互嵌 ≈ 120 mm³', near(interAB, 120, 2), interAB.toFixed(2));
  mA.delete(); mB.delete(); mC.delete();
}

console.log('\n== 工具件外扩：沿法线要真的外扩 c ==');
{
  const { B } = buildScene();
  const g = expandGeometryAlongNormals(B.geometry, 0.2);
  const bb = new THREE.Box3().setFromBufferAttribute(g.attributes.position);
  const dx = bb.max.x - bb.min.x, dy = bb.max.y - bb.min.y;
  check('X 方向 6 → 6.4', near(dx, 6.4, 0.03), dx.toFixed(3));
  check('Y 方向 6 → 6.4', near(dy, 6.4, 0.03), dy.toFixed(3));
  const v0 = volOfGeo(B.geometry), v1 = volOfGeo(g);
  check('外扩后体积变大', v1 > v0, `${v0.toFixed(1)} → ${v1.toFixed(1)}`);

  const m = geoToManifold(B.geometry);
  const dm = dilateManifold(m, 0.2);
  const bb2 = dm.boundingBox();
  check('dilateManifold 也外扩到 6.4', near(bb2.max[0] - bb2.min[0], 6.4, 0.05), (bb2.max[0] - bb2.min[0]).toFixed(3));
  dm.delete(); m.delete();

  const mm = geoToManifold(B.geometry);
  const sc = expandUniform(mm, 0.2);   // 兜底方案：只保证「变大」，不保证外层就是 c
  check('兜底缩放方案仍然变大', sc.volume() > mm.volume(), `${mm.volume().toFixed(0)} → ${sc.volume().toFixed(0)}`);
  sc.delete(); mm.delete();
  g.dispose();
}

console.log('\n== 不勾额外零件：行为与以前一致 ==');
let base = null;
{
  const { A, B } = buildScene();
  const res = generate(A, B, makeInfo(), { ...baseParams });
  base = { vA: volOfGeo(res.geoA), vB: volOfGeo(res.geoB) };
  check('生成成功', !!res.geoA && !!res.geoB);
  check('extraResults 为空', (res.extraResults || []).length === 0);
  check('extrasCarved = 0', res.extrasCarved === 0);
  check('A 被削掉一层（体积 < 8000 − 100）', base.vA < 7900, base.vA.toFixed(1));
}

console.log('\n== 勾上翅膀：翅膀一起被手臂削 ==');
{
  const { A, B, C } = buildScene();
  const vC0 = volOfGeo(C.geometry);
  const res = generate(A, B, makeInfo(), { ...baseParams, extras: [C] });
  check('生成成功', !!res.geoA && !!res.geoB);
  check('extraResults 1 条', res.extraResults.length === 1);
  const r = res.extraResults[0];
  check('结果带回零件引用', r.part === C);
  check('没有报错', !r.error, r.error || '');
  /* 期望削掉 C∩B = 60 mm³，外扩 0.2 后略多一点 */
  check('削掉体积 ≈ 60 mm³', r.removed > 55 && r.removed < 80, r.removed.toFixed(2));
  check('extrasCarved 与单项一致', near(res.extrasCarved, r.removed, 0.05), res.extrasCarved.toFixed(2));
  const vC1 = volOfGeo(r.geo);
  check('新几何体积 = 原体积 − 削掉', near(vC1, vC0 - r.removed, 0.5), `${vC1.toFixed(1)} vs ${(vC0 - r.removed).toFixed(1)}`);
  check('A 结果不受影响', near(volOfGeo(res.geoA), base.vA, 0.5), volOfGeo(res.geoA).toFixed(1));
  check('B 结果不受影响', near(volOfGeo(res.geoB), base.vB, 0.5), volOfGeo(res.geoB).toFixed(1));
}

console.log('\n== 勾了但没交集：跳过、不报错 ==');
{
  const { A, B, C } = buildScene();
  C.geometry.translate(50, 0, 0);      // 挪远，跟 B 不再相交
  const res = generate(A, B, makeInfo(), { ...baseParams, extras: [C] });
  const r = res.extraResults[0];
  check('仍返回一条结果', !!r);
  check('没有报错', !r.error, r.error || '');
  check('削掉体积 ≈ 0', r.removed < 0.01, r.removed.toFixed(4));
  check('extrasCarved ≈ 0', res.extrasCarved < 0.01);
  check('A/B 照常生成', !!res.geoA && !!res.geoB);
}

console.log('\n== 反向：carveSide=B（B 被削），额外零件被 A 削 ==');
{
  const { A, B, C } = buildScene();
  C.geometry.translate(-16, 0, 0);     // 挪到只和 A 相交（x −5.5..−1.5）
  const vC0 = volOfGeo(C.geometry);
  const res = generate(A, B, makeInfo(), { ...baseParams, carveSide: 'B', extras: [C] });
  const r = res.extraResults[0];
  check('削掉体积 > 1', r.removed > 1, r.removed.toFixed(2));
  check('C 体积减少', volOfGeo(r.geo) < vC0 - 1, volOfGeo(r.geo).toFixed(1));
}

console.log('\n== 彩色零件：让位后颜色还在 ==');
{
  const { A, B, C } = buildScene();
  const pos = C.geometry.attributes.position;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) { col[i * 3] = 0.6; col[i * 3 + 1] = 0.2; col[i * 3 + 2] = 0.9; }
  C.geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const res = generate(A, B, makeInfo(), { ...baseParams, extras: [C] });
  const r = res.extraResults[0];
  check('输出带 color 属性', !!r.geo.attributes.color);
  const c0 = r.geo.attributes.color;
  let ok = !!c0;
  if (c0) {
    for (let i = 0; i < c0.count && ok; i += Math.max(1, Math.floor(c0.count / 50))) {
      if (Math.abs(c0.getX(i) - 0.6) > 0.06 || Math.abs(c0.getZ(i) - 0.9) > 0.06) ok = false;
    }
  }
  check('颜色基本保持（0.6 / 0.2 / 0.9）', ok);
}

console.log('\n== 两个额外零件一起 ==');
{
  const { A, B, C } = buildScene();
  const g2 = new THREE.BoxGeometry(4, 6, 4); g2.translate(15, 0, 6);
  const C2 = new THREE.Mesh(g2, mat());
  C2.name = 'wing2';
  const res = generate(A, B, makeInfo(), { ...baseParams, extras: [C, C2] });
  check('两条结果', res.extraResults.length === 2);
  check('两件都被削', res.extraResults.every(r => r.removed > 1), res.extraResults.map(r => r.removed.toFixed(1)).join(' / '));
  const buried = new THREE.Mesh(new THREE.BoxGeometry(4, 6, 4).translate(13, 0, 6));
  const refused = generate(A, B, makeInfo(), { ...baseParams, extras: [buried] }).extraResults[0];
  check('完全埋入工具的零件保留原件并报告原因', !refused.geo && /削光/.test(refused.error));
  check('合计 = 两件之和', near(res.extrasCarved, res.extraResults.reduce((s, r) => s + r.removed, 0), 0.1));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) { console.log(fails.map(f => ' - ' + f).join('\n')); process.exit(1); }
