/* 生成大模型测试件（SphereGeometry 600×600 ≈ 72 万面），用于验证自动预览降级 */
import * as THREE from 'three';
import fs from 'fs';

const geo = new THREE.SphereGeometry(50, 600, 600);
const pos = geo.attributes.position.array, idx = geo.index.array;
const nTri = idx.length / 3;
const buf = Buffer.alloc(84 + nTri * 50);
buf.write('DowelStudio big-perf', 0, 'ascii');
buf.writeUInt32LE(nTri, 80);
const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
const n = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
for (let i = 0; i < nTri; i++) {
  a.fromArray(pos, idx[i * 3] * 3);
  b.fromArray(pos, idx[i * 3 + 1] * 3);
  c.fromArray(pos, idx[i * 3 + 2] * 3);
  n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a)).normalize();
  const o = 84 + i * 50;
  buf.writeFloatLE(n.x, o); buf.writeFloatLE(n.y, o + 4); buf.writeFloatLE(n.z, o + 8);
  buf.writeFloatLE(a.x, o + 12); buf.writeFloatLE(a.y, o + 16); buf.writeFloatLE(a.z, o + 20);
  buf.writeFloatLE(b.x, o + 24); buf.writeFloatLE(b.y, o + 28); buf.writeFloatLE(b.z, o + 32);
  buf.writeFloatLE(c.x, o + 36); buf.writeFloatLE(c.y, o + 40); buf.writeFloatLE(c.z, o + 44);
  buf.writeUInt16LE(0, o + 48);
}
fs.writeFileSync('testdata/big_perf.stl', buf);
console.log('wrote testdata/big_perf.stl', nTri, 'tris,', (buf.length / 1048576).toFixed(1), 'MB');
