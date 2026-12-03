import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import Module from 'manifold-3d';
import { initManifold, analyzeContact, clearanceTool, generate } from './src/geom.js';
const wasm = await Module(); wasm.setup();
const { Manifold, Mesh } = wasm;
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)); }
function toMan(geo){ const pos=geo.attributes.position.array; const tri=new Uint32Array(geo.index?geo.index.array:Array.from({length:pos.length/3},(_,i)=>i)); const m=new Mesh({numProp:3,vertProperties:new Float32Array(pos),triVerts:tri}); m.merge(); return new Manifold(m); }
const A0=new THREE.Mesh(load('part_11.stl')), B0=new THREE.Mesh(load('part_2.stl'));
const info=analyzeContact(A0,B0);
const A=toMan(A0.geometry), B=toMan(B0.geometry);
let R=4; for (const [x,y] of info.hull) R=Math.max(R,Math.hypot(x,y));
console.log('接触面半径 R', R.toFixed(2), 'mm');
const c=0.15;
const tool=clearanceTool(A, info.normal, info.center, c, R);
const B2=B.subtract(tool);
console.log('B 体积', B.volume().toFixed(0), '→', B2.volume().toFixed(0));
console.log('修复后互嵌', A.intersect(B2).volume().toFixed(3), 'mm3');
for (const cc of [0.05, 0.10, 0.15]) {
  const t2=clearanceTool(A, info.normal, info.center, cc, R);
  const ov=A.intersect(t2).volume();
  const ovB=t2.intersect(B2).volume();
  console.log(`  工具外推 ${cc}: 与 A 相交 ${ov.toFixed(2)}（工具本身）, 与 B' 相交 ${ovB.toFixed(3)} mm3`);
  t2.delete();
}
