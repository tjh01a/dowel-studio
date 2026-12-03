import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { initManifold, analyzeContact, expandSolid, placePegs } from './src/geom.js';
import Module from 'manifold-3d';
const wasm = await Module(); wasm.setup();
const { Manifold, Mesh } = wasm;
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)); }
function toMan(geo){ const pos=geo.attributes.position.array; const tri=new Uint32Array(geo.index?geo.index.array:Array.from({length:pos.length/3},(_,i)=>i)); const m=new Mesh({numProp:3,vertProperties:new Float32Array(pos),triVerts:tri}); m.merge(); return new Manifold(m); }
const A0=new THREE.Mesh(load('part_11.stl')), B0=new THREE.Mesh(load('part_2.stl'));
const info=analyzeContact(A0,B0);
let t=Date.now(); const picked=placePegs(A0,B0,info,2,4,1); console.log('placePegs', Date.now()-t, 'ms', picked.length);
t=Date.now(); const A=toMan(A0.geometry), B=toMan(B0.geometry); console.log('toMan', Date.now()-t);
t=Date.now(); const e=expandSolid(A,0.15); console.log('expand after placePegs', Date.now()-t, 'ms', e.numTri());
t=Date.now(); const B2=B.subtract(e); console.log('subtract', Date.now()-t, 'ms', B2.numTri());
