import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { initManifold, analyzeContact, generate } from './src/geom.js';
globalThis.__PROF = true;
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)); }
const A=new THREE.Mesh(load('part_11.stl')), B=new THREE.Mesh(load('part_2.stl'));
const info=analyzeContact(A,B);
const t=Date.now();
const res=generate(A,B,info,{type:'dowel',style:'prism',shape:'hex',depth:4,depthTol:0.1,size:2.0,sizeTol:0.2,count:1,clearInterference:true,clearance:0.15,carveSide:'B'});
console.log('total', Date.now()-t, 'pegs', res.count);
