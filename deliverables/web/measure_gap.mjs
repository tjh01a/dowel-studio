import fs from 'fs';
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { parse3MF } from './src/threemf.js';
const buf = fs.readFileSync('C:/Users/10104/Desktop/多色吸血魔兽.3mf');
const res = await parse3MF(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), () => {});
const ps = res.parts.map(p => { const g = p.geometry; g.computeBoundingBox(); return { name: p.name, geo: g, c: g.boundingBox.getCenter(new THREE.Vector3()) }; });
const cands = [];
for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) cands.push({ i, j, d: ps[i].c.distanceTo(ps[j].c) });
cands.sort((a, b) => a.d - b.d);
console.log('最近 6 对的包围盒中心距离与实际表面最小距离：');
for (const c of cands.slice(0, 6)) {
  const A = ps[c.i].geo, B = ps[c.j].geo;
  const bvhB = new MeshBVH(B);
  const pos = A.attributes.position; const t = new THREE.Vector3();
  let min = Infinity;
  const step = Math.max(1, Math.floor(pos.count / 4000));
  for (let i = 0; i < pos.count; i += step) {
    const p = new THREE.Vector3().fromBufferAttribute(pos, i);
    const h = bvhB.closestPointToPoint(p, t);
    if (h && h.distance < min) min = h.distance;
  }
  console.log(`  ${ps[c.i].name} ↔ ${ps[c.j].name}: 中心距 ${c.d.toFixed(1)}  表面最近 ${min.toFixed(2)} mm`);
}
