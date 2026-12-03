import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { MeshBVH } from 'three-mesh-bvh';
import { initManifold, analyzeContact, generate } from './src/geom.js';
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)); }
const A=new THREE.Mesh(load('part_11.stl')), B=new THREE.Mesh(load('part_2.stl'));
const info=analyzeContact(A,B);
const res=generate(A,B,info,{type:'dowel',style:'prism',shape:'hex',depth:4,depthTol:0.1,size:2,sizeTol:0.2,count:1,clearInterference:true,clearance:0.25,carveSide:'B'});
const bvhB=new MeshBVH(res.geoB);
const pos=A.geometry.attributes.position; const t=new THREE.Vector3();
const ds=[];
for(let i=0;i<pos.count;i+=7){
  const p=new THREE.Vector3().fromBufferAttribute(pos,i);
  // 只看靠近原接口的点
  if (p.distanceTo(info.center) > 9) continue;
  const h=bvhB.closestPointToPoint(p,t);
  if(h) ds.push(h.distance);
}
ds.sort((a,b)=>a-b);
const q=(f)=>ds[Math.floor(ds.length*f)];
console.log('采样', ds.length, '点');
console.log('到修复后 B 的距离: min', ds[0].toFixed(3), 'p10', q(0.1).toFixed(3), '中位', q(0.5).toFixed(3), 'p90', q(0.9).toFixed(3));
