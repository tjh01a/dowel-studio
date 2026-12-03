import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { initManifold, analyzeContact, generate } from './src/geom.js';
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)); }
const A = new THREE.Mesh(load('part_11.stl')), B = new THREE.Mesh(load('part_2.stl'));
const info = analyzeContact(A,B);
for (const [count, size] of [[2,2.0],[3,2.0],[2,3.0]]) {
  try {
    const res = generate(A,B,info,{type:'dowel',style:'prism',shape:'circle',depth:4,depthTol:0.1,size,sizeTol:0.2,count});
    console.log(`auto count=${count} size=${size} -> ${res.count} 根`, JSON.stringify(res.stats.map(s=>({hA:s.holeA,hB:s.holeB,len:s.pegLen}))));
  } catch(e) { console.log(`auto count=${count} size=${size} -> FAIL`, e.message); }
}
