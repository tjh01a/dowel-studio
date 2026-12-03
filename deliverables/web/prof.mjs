import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { MeshBVH } from 'three-mesh-bvh';
import { initManifold, analyzeContact, expandSolid, planPeg } from './src/geom.js';
import Module from 'manifold-3d';
const wasm = await Module(); wasm.setup();
const { Manifold, Mesh } = wasm;
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)); }
function toMan(geo){ const pos=geo.attributes.position.array; const tri=new Uint32Array(geo.index?geo.index.array:Array.from({length:pos.length/3},(_,i)=>i)); const m=new Mesh({numProp:3,vertProperties:new Float32Array(pos),triVerts:tri}); m.merge(); return new Manifold(m); }
const A0=new THREE.Mesh(load('part_11.stl')), B0=new THREE.Mesh(load('part_2.stl'));
const info=analyzeContact(A0,B0);
let t=Date.now(); const A=toMan(A0.geometry), B=toMan(B0.geometry); console.log('toMan', Date.now()-t);
t=Date.now(); const inter=A.intersect(B); console.log('intersect', Date.now()-t, inter.volume().toFixed(1)); inter.delete();
t=Date.now(); const tool=expandSolid(A,0.15); console.log('expand', Date.now()-t, tool.numTri());
t=Date.now(); const B2=B.subtract(tool); console.log('subtract', Date.now()-t, B2.numTri());
t=Date.now(); const m=B2.getMesh(); console.log('getMesh', Date.now()-t, m.triVerts.length/3);
t=Date.now();
const pos=new Float32Array(m.triVerts.length*3);
const stride=m.numProp;
for(let i=0;i<m.triVerts.length;i++){const s=m.triVerts[i]*stride;pos[i*3]=m.vertProperties[s];pos[i*3+1]=m.vertProperties[s+1];pos[i*3+2]=m.vertProperties[s+2];}
const geo=new THREE.BufferGeometry(); geo.setAttribute('position',new THREE.BufferAttribute(pos,3)); geo.setIndex(new THREE.BufferAttribute(new Uint32Array(m.triVerts),1));
console.log('toGeometry', Date.now()-t);
t=Date.now(); geo.computeVertexNormals(); console.log('normals', Date.now()-t);
t=Date.now(); const bvh=new MeshBVH(geo); console.log('bvh', Date.now()-t);
t=Date.now(); const plan=planPeg(new MeshBVH(A0.geometry), bvh, info.center.clone(), info.normal, {size:2,sizeTol:0.2,depth:4,depthTol:0.1}); console.log('planPeg', Date.now()-t, plan.ok);
