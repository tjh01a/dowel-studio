import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { initManifold, analyzeContact, generate } from './src/geom.js';

await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/dowel/out_final/';
function load(f) {
  const buf = fs.readFileSync(base + f);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new STLLoader().parse(ab);
}
const meshA = new THREE.Mesh(load('part_11_holes.stl'));
const meshB = new THREE.Mesh(load('part_2_holes.stl'));
const t0 = Date.now();
const info = analyzeContact(meshA, meshB);
console.log('contact', info && info.count, 'rms', info && info.rms.toFixed(3), 'area', info && info.area.toFixed(1), 'ms', Date.now()-t0);
const t1 = Date.now();
const res = generate(meshA, meshB, info, { type:'dowel', style:'prism', shape:'circle', depth:4, size:2.2, depthTol:0.1, sizeTol:0.2, count:2, centered:false });
console.log('generate', res.count, 'ms', Date.now()-t1);
console.log('A verts', res.geoA.attributes.position.count, 'B verts', res.geoB.attributes.position.count, 'dowels', res.dowelGeos.length);
