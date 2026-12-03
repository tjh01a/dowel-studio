import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { initManifold, analyzeContact, expandSolid } from './src/geom.js';
import Module from 'manifold-3d';
const wasm = await Module(); wasm.setup();
const { Manifold, Mesh } = wasm;
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)); }
function toMan(geo){ const pos=geo.attributes.position.array; const tri=new Uint32Array(geo.index?geo.index.array:Array.from({length:pos.length/3},(_,i)=>i)); const m=new Mesh({numProp:3,vertProperties:new Float32Array(pos),triVerts:tri}); m.merge(); return new Manifold(m); }
const A0=new THREE.Mesh(load('part_11.stl')), B0=new THREE.Mesh(load('part_2.stl'));

let t=Date.now(); let A=toMan(A0.geometry), B=toMan(B0.geometry); let e=expandSolid(A,0.15); console.log('fresh expand', Date.now()-t, 'ms', e.numTri()); e.delete();

t=Date.now(); const info=analyzeContact(A0,B0); console.log('analyze', Date.now()-t);
t=Date.now(); A=toMan(A0.geometry); B=toMan(B0.geometry); e=expandSolid(A,0.15); console.log('after analyze expand', Date.now()-t, 'ms', e.numTri()); e.delete();

// 模拟 generate：先 intersect 再 expand
t=Date.now(); A=toMan(A0.geometry); B=toMan(B0.geometry);
const i=A.intersect(B); i.volume(); i.delete();
const t1=Date.now();
e=expandSolid(A,0.15);
console.log('after intersect expand', Date.now()-t1, 'ms', e.numTri());
