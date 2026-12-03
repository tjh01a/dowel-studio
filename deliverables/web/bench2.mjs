import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import Module from 'manifold-3d';
const wasm = await Module(); wasm.setup();
const { Manifold, Mesh } = wasm;
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)); }
function toMan(geo){ const pos=geo.attributes.position.array; const tri=new Uint32Array(geo.index?geo.index.array:Array.from({length:pos.length/3},(_,i)=>i)); const m=new Mesh({numProp:3,vertProperties:new Float32Array(pos),triVerts:tri}); m.merge(); return new Manifold(m); }
const DIRS=[]; for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++){if(!x&&!y&&!z)continue;const l=Math.hypot(x,y,z);DIRS.push([x/l,y/l,z/l]);}
const seq=(A,c)=>{let acc=null;for(const [x,y,z] of DIRS){const cp=A.translate([x*c,y*c,z*c]);if(!acc)acc=cp;else{const n=acc.add(cp);acc.delete();cp.delete();acc=n;}}return acc;};
const gA=load('part_11.stl'), gB=load('part_2.stl');

let t=Date.now(); let A=toMan(gA), B=toMan(gB); let e=seq(A,0.15); console.log('no-intersect expand', Date.now()-t,'ms', e.numTri()); e.delete(); A.delete(); B.delete();

t=Date.now(); A=toMan(gA); B=toMan(gB); const i=A.intersect(B); const v=i.volume(); i.delete();
const t2=Date.now(); e=seq(A,0.15); console.log('after intersect: intersect+vol', t2-t,'ms  expand', Date.now()-t2,'ms', e.numTri()); e.delete(); A.delete(); B.delete();

t=Date.now(); A=toMan(gA); B=toMan(gB); const v2=B.volume(); const t3=Date.now();
e=seq(A,0.15); console.log('after volume(): vol', t3-t,'ms  expand', Date.now()-t3,'ms', e.numTri()); e.delete(); A.delete(); B.delete();
