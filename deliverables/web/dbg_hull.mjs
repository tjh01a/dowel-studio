import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { initManifold, analyzeContact } from './src/geom.js';
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base='C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
const load=f=>{const b=fs.readFileSync(base+f);return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength));};
for (const [a,b] of [['part_14','part_13'],['part_11','part_2'],['part_2','part_14']]) {
  const info=analyzeContact(new THREE.Mesh(load(a+'.stl')), new THREE.Mesh(load(b+'.stl')));
  const us=info.hull.map(p=>p[0]), vs=info.hull.map(p=>p[1]);
  console.log(`${a}↔${b} 面积 ${info.area.toFixed(1)}  hull 范围 u[${Math.min(...us).toFixed(1)}, ${Math.max(...us).toFixed(1)}] v[${Math.min(...vs).toFixed(1)}, ${Math.max(...vs).toFixed(1)}]`);
}
