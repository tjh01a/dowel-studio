import assert from 'node:assert/strict';
import * as T from 'three';
import { generate, geoToManifold, initManifold, carveStraightWall, assemblyCheck, previewCarve } from './src/geom.js';
import { GeometryScope } from './src/boolean/resources.js';

const { Manifold } = await initManifold('./node_modules/manifold-3d/manifold.wasm');
const scope = new GeometryScope();
const own = x => scope.own(x);
const z = new T.Vector3(0, 0, 1);
const n = new T.Vector3(1, 2, 3).normalize();
const q = new T.Quaternion().setFromUnitVectors(z, n);
const p = new T.Vector3(6, -15, 27);
const part = offset => ({ geometry: own(new T.BoxGeometry(20, 20, 12).translate(0, 0, offset)
  .applyQuaternion(q).translate(p.x, p.y, p.z)) });
const A = part(-6), B = part(6);
const info = { center: p, normal: n, u: new T.Vector3(1, 0, 0).applyQuaternion(q),
  v: new T.Vector3(0, 1, 0).applyQuaternion(q), hull: [], pts: [] };
const base = { size: 3, depth: 4, sizeTol: 0.2, depthTol: 0.1, count: 1, positions: [p], axes: [n] };
const solid = geo => own(geoToManifold(geo));
const overlap = (a, b) => own(a.intersect(b)).volume();
function adopt(result) {
  for (const g of [result.geoA, result.geoB, ...result.dowelGeos]) own(g);
  return result;
}
function fromSolid(man) {
  const mesh = man.getMesh();
  const geo = own(new T.BufferGeometry());
  geo.setAttribute('position', new T.BufferAttribute(new Float32Array(mesh.vertProperties), 3));
  geo.setIndex(new T.BufferAttribute(new Uint32Array(mesh.triVerts), 1));
  return { geometry: geo };
}
try {
  for (const type of ['plug', 'dowel']) for (const shape of ['triangle', 'square', 'hex', 'circle']) {
    for (const style of ['prism', 'frustum']) {
      const result = adopt(generate(A, B, info, { ...base, shape, style, type }));
      const a = solid(result.geoA), b = solid(result.geoB);
      assert.ok(overlap(a, b) < 0.0001);
      assert.equal(result.verify.overlapAfter, 0);
      if (type === 'plug') {
        assert.equal(result.dowelGeos.length, 0);
        assert.ok(b.volume() > 4800);
        const components = b.decompose().map(own);
        assert.equal(components.length, 1);
      } else {
        const peg = solid(result.dowelGeos[0]);
        assert.ok(overlap(peg, a) < 0.0001);
        assert.ok(overlap(peg, b) < 0.0001);
      }
      console.log('  ok  斜接口装配', type, shape, style);
    }
  }
  const plane = { ...base, type: 'plug', style: 'prism', shape: 'triangle', clearance: 1, cutMode: 'plane', cutSize: 30 };
  const one = adopt(generate(A, B, info, plane));
  const two = adopt(generate(A, B, info, { ...plane, positions: [p, p], axes: [n, n] }));
  assert.equal(two.count, 1);
  assert.match(two.rejected[0], /重叠/);
  assert.ok(Math.abs(two.stats[0].aB - 1) < 1e-4);
  assert.ok(Math.abs(solid(two.geoA).volume() - solid(one.geoA).volume()) < 1e-6);
  const preview = previewCarve(A, B, info, plane);
  preview.items.forEach(item => own(item.geo));
  assert.ok(Math.abs(preview.volume - 400) < 0.01);
  console.log('  ok  1 mm 切面间隙、重复销位回滚及切削预览体积');

  const tilted = n.clone().addScaledVector(info.u, 0.45).normalize();
  const path = adopt(generate(A, B, info, { ...base, type: 'plug', shape: 'triangle', style: 'prism',
    clearInterference: true, carveMode: 'wall', carveSide: 'B', axes: [tilted] }));
  assert.equal(path.verify.overlapAfter, 0);
  assert.equal(path.verify.pinTravel.blocked, 1);
  assert.equal(path.assemble.status, 'blocked');
  assert.ok(path.verify.pinTravel.reach < 1);
  console.log('  ok  在位零重叠的斜插销沿装配方向移动仍会卡孔');

  const tube = own(own(Manifold.cylinder(6, 5, 5, 64, true)).subtract(own(Manifold.cylinder(8, 3, 3, 64, true))));
  const host = own(Manifold.cube([18, 18, 4], true));
  const face = { normal: z, center: new T.Vector3(), hull: [] };
  const carved = carveStraightWall(host, fromSolid(tube), face, { carveSide: 'A', clearance: 0.2 });
  own(carved.man); own(carved.removedMan);
  const core = own(Manifold.cube([2, 2, 2], true));
  assert.ok(Math.abs(overlap(carved.man, core) - 8) < 1e-6);
  assert.ok(carved.removed > 10);
  console.log('  ok  环形插件打通后保留孔中的定位柱');

  const first = own(Manifold.cube([10, 10, 4], true));
  const far = own(first.translate([0, 0, 8]));
  const result = assemblyCheck(fromSolid(own(first.add(far))), fromSolid(core), z);
  assert.equal(result.status, 'blocked');
  assert.ok(result.inside && result.blocked);
  console.log('  ok  起点在实体内时仍能查出前方第二道挡壁');
} finally { scope.close(); }
