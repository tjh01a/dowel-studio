import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { initManifold, splitSolid } from './src/geom.js';
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
const load = (f) => { const b = fs.readFileSync(base + f); return new STLLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const geo = load('part_11.stl');
geo.computeBoundingBox();
const bb = geo.boundingBox;
const center = bb.getCenter(new THREE.Vector3());
const size = bb.getSize(new THREE.Vector3());
console.log('bbox', bb.min.toArray().map(v=>+v.toFixed(1)), bb.max.toArray().map(v=>+v.toFixed(1)));
const mesh = new THREE.Mesh(geo);
for (const [axis, dir] of [['X', new THREE.Vector3(1,0,0)], ['Z', new THREE.Vector3(0,0,1)]]) {
  const t0 = Date.now();
  try {
    const r = splitSolid(mesh, dir, center, 0.2);
    console.log(`${axis} 方向切：A ${r.geoA.index.count/3} 面 vol ${r.volA.toFixed(0)} | B ${r.geoB.index.count/3} 面 vol ${r.volB.toFixed(0)}  ${Date.now()-t0}ms`);
    // 检查两块的平面位置
    const na = r.geoA.attributes.position.array, nb = r.geoB.attributes.position.array;
    let maxA = -Infinity, minB = Infinity;
    for (let i = 0; i < na.length; i += 3) maxA = Math.max(maxA, na[i]*dir.x + na[i+1]*dir.y + na[i+2]*dir.z);
    for (let i = 0; i < nb.length; i += 3) minB = Math.min(minB, nb[i]*dir.x + nb[i+1]*dir.y + nb[i+2]*dir.z);
    console.log(`   切面位置：A 最远 ${maxA.toFixed(2)}  B 最近 ${minB.toFixed(2)}  间隙 ${(minB-maxA).toFixed(2)} mm`);
  } catch (e) { console.log(`${axis} 失败`, e.message); }
}
