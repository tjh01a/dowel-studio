import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { MeshBVH } from 'three-mesh-bvh';
import { initManifold, analyzeContact } from './src/geom.js';
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); const ab=b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength); return new STLLoader().parse(ab); }
const A = new THREE.Mesh(load('part_11.stl')), B = new THREE.Mesh(load('part_2.stl'));
const info = analyzeContact(A,B);
const n=info.normal, bvhA=new MeshBVH(A.geometry), bvhB=new MeshBVH(B.geometry);
function hits(bvh,o,d,maxd=200){const r=new THREE.Ray(o.clone(),d.clone().normalize());const h=bvh.raycast(r,THREE.DoubleSide)||[];return h.filter(x=>x.distance<=maxd).sort((a,b)=>a.distance-b.distance);}
console.log('n',n.toArray().map(v=>v.toFixed(2)).join(','), 'center', info.center.toArray().map(v=>v.toFixed(1)).join(','));
for (const [du,dv] of [[0,0],[0,2.6],[0,-2.6],[2.6,0],[-2.6,0]]) {
  const p=info.center.clone().addScaledVector(info.u,du).addScaledVector(info.v,dv);
  // 从 B 一侧向 A 打：起点 p+n*40，方向 -n
  const hA=hits(bvhA,p.clone().addScaledVector(n,40),n.clone().negate());
  const hB=hits(bvhB,p.clone().addScaledVector(n,-40),n.clone());
  const sA=hA.length?40-hA[0].distance:null;      // 距 p 的距离（A 侧为正）
  const sB=hB.length?40-hB[0].distance:null;      // 距 p 的距离（B 侧为正）
  const tA=hA.length>1?hA[1].distance-hA[0].distance:null;
  const tB=hB.length>1?hB[1].distance-hB[0].distance:null;
  console.log(`uv(${du},${dv}) sA=${sA?.toFixed(2)} tA=${tA?.toFixed(2)} sB=${sB?.toFixed(2)} tB=${tB?.toFixed(2)} gap=${(sA!==null&&sB!==null)?(sA+sB).toFixed(2):'-'}`);
}
