import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { initManifold, analyzeContact, generate } from './src/geom.js';
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)); }
for (const [a,b] of [['part_11','part_2'],['part_2','part_14'],['part_14','part_13']]) {
  const A=new THREE.Mesh(load(a+'.stl')), B=new THREE.Mesh(load(b+'.stl'));
  const info=analyzeContact(A,B);
  for (const clear of [false,true]) {
    const res=generate(A,B,info,{type:'dowel',style:'prism',shape:'hex',depth:4,depthTol:0.1,size:2,sizeTol:0.2,count:1,clearInterference:clear,clearance:0.2,carveSide:'B'});
    const s=res.stats[0];
    console.log(`${a}↔${b} clear=${clear}: 孔A ${s.holeA} 孔B ${s.holeB} 销长 ${s.pegLen} 间隙 ${s.gap}`);
  }
}
