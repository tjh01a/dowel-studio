/* 造一个带关节的 T 形件（躯干 + 手臂）并写成 STL，供 UI 测试与截图使用 */
import * as THREE from 'three';
import Module from 'manifold-3d';
import fs from 'fs';

const W = await Module({ locateFile: () => './node_modules/manifold-3d/manifold.wasm' });
W.setup();
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

function cyl(r, h, axis, center, seg = 48) {
  const c = W.Manifold.cylinder(h, r, r, seg, true);
  const q = new THREE.Quaternion().setFromUnitVectors(V3(0, 0, 1), axis.clone().normalize());
  const out = c.transform(new THREE.Matrix4().compose(center, q, V3(1, 1, 1)).elements);
  c.delete();
  return out;
}

const torso = cyl(10, 60, V3(0, 0, 1), V3(0, 0, 0));
const arm = cyl(5, 40, V3(1, 0, 0), V3(28, 0, 10));   // x 8..48，z=10
const head = W.Manifold.sphere(7, 32).translate([0, 0, 34]);
const T = torso.add(arm).add(head);
torso.delete(); arm.delete(); head.delete();

const m = T.getMesh();
const pos = m.vertProperties, tri = m.triVerts;
const nTri = tri.length / 3;
const buf = Buffer.alloc(84 + nTri * 50);
buf.write('DowelStudio joint_T', 0, 'ascii');
buf.writeUInt32LE(nTri, 80);
const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
const n = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
for (let i = 0; i < nTri; i++) {
  a.fromArray(pos, tri[i * 3] * 3);
  b.fromArray(pos, tri[i * 3 + 1] * 3);
  c.fromArray(pos, tri[i * 3 + 2] * 3);
  n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a)).normalize();
  const o = 84 + i * 50;
  buf.writeFloatLE(n.x, o); buf.writeFloatLE(n.y, o + 4); buf.writeFloatLE(n.z, o + 8);
  buf.writeFloatLE(a.x, o + 12); buf.writeFloatLE(a.y, o + 16); buf.writeFloatLE(a.z, o + 20);
  buf.writeFloatLE(b.x, o + 24); buf.writeFloatLE(b.y, o + 28); buf.writeFloatLE(b.z, o + 32);
  buf.writeFloatLE(c.x, o + 36); buf.writeFloatLE(c.y, o + 40); buf.writeFloatLE(c.z, o + 44);
  buf.writeUInt16LE(0, o + 48);
}
fs.writeFileSync('testdata/joint_T.stl', buf);
console.log('wrote testdata/joint_T.stl', nTri, 'tris, volume', T.volume().toFixed(1));
T.delete();
