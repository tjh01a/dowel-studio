import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { initManifold, analyzeContact, generate, measureOverlap } from './src/geom.js';
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)); }
const pairs = [['part_11','part_2'], ['part_2','part_14'], ['part_14','part_13']];
for (const [a,b] of pairs) {
  const A = new THREE.Mesh(load(a+'.stl')), B = new THREE.Mesh(load(b+'.stl'));
  const info = analyzeContact(A,B);
  const ov = measureOverlap(A,B);
  console.log(`${a}↔${b} 接触 ${info.count} 点  互嵌 ${ov.toFixed(1)} mm3`);
  for (const clearInterference of [false, true]) {
    try {
      const t0 = Date.now();
      const res = generate(A,B,info,{type:'dowel',style:'prism',shape:'hex',depth:4,depthTol:0.1,size:2.0,sizeTol:0.2,count:1,clearInterference,clearance:0.15,carveSide:'B'});
      const dt = Date.now()-t0;
      console.log(`   clear=${clearInterference}: ${res.count} 根  互嵌前 ${res.overlapBefore}  挖掉 ${res.carved}  耗时 ${dt}ms  A tris ${res.geoA.index.count/3}  B tris ${res.geoB.index.count/3}`);
    } catch(e) { console.log(`   clear=${clearInterference}: FAIL ${e.message}`); }
  }
}
