import fs from 'fs';
import * as THREE from 'three';
import { parse3MF } from './src/threemf.js';
import { initManifold, analyzeContact } from './src/geom.js';
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const buf = fs.readFileSync('C:/Users/10104/Desktop/多色吸血魔兽.3mf');
const res = await parse3MF(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), () => {});
const ps = res.parts.map(p => {
  const g = p.geometry; g.computeBoundingBox();
  return { name: p.name, geo: g, c: g.boundingBox.getCenter(new THREE.Vector3()), tris: g.index.count / 3 };
});
// 按包围盒中心距离排序，取前 25 对逐个测接触
const cands = [];
for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
  cands.push({ i, j, d: ps[i].c.distanceTo(ps[j].c) });
}
cands.sort((a, b) => a.d - b.d);
let found = [];
for (const c of cands.slice(0, 25)) {
  const A = new THREE.Mesh(ps[c.i].geo), B = new THREE.Mesh(ps[c.j].geo);
  const info = analyzeContact(A, B);
  if (info) {
    console.log(`${ps[c.i].name}(${ps[c.i].tris}) ↔ ${ps[c.j].name}(${ps[c.j].tris})  接触点 ${info.count} 面积 ${info.area.toFixed(1)}`);
    found.push({ a: ps[c.i].name, b: ps[c.j].name, area: info.area, tris: ps[c.i].tris + ps[c.j].tris });
  }
}
found.sort((a, b) => b.area - a.area);
console.log('最佳:', found.slice(0, 3));
