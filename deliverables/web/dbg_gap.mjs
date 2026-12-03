import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { MeshBVH } from 'three-mesh-bvh';
import { initManifold, analyzeContact, generate, probeAxis } from './src/geom.js';
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)); }
const A=new THREE.Mesh(load('part_11.stl')), B=new THREE.Mesh(load('part_2.stl'));
const info=analyzeContact(A,B);
const p=info.center.clone(), n=info.normal;
const before=probeAxis(new MeshBVH(A.geometry), new MeshBVH(B.geometry), p, n);
console.log('before: aA',before.aA.toFixed(2),'aB',before.aB.toFixed(2),'gap',before.gap.toFixed(2),'tA',before.tA?.toFixed(1),'tB',before.tB?.toFixed(1));
const res=generate(A,B,info,{type:'dowel',style:'prism',shape:'circle',depth:4,depthTol:0.1,size:2,sizeTol:0.2,count:1,clearInterference:true,clearance:0.2,carveSide:'B'});
const after=probeAxis(new MeshBVH(res.geoA), new MeshBVH(res.geoB), p, n);
console.log('after:  aA',after.aA.toFixed(2),'aB',after.aB.toFixed(2),'gap',after.gap.toFixed(2),'tA',after.tA?.toFixed(1),'tB',after.tB?.toFixed(1));
console.log('stats', JSON.stringify(res.stats));
// 沿轴采样 B 是否还有材料
const bvhB=new MeshBVH(res.geoB);
for (const d of [-2,-1.5,-1,-0.5,0,0.5,1,1.5,2,3]) {
  const q=p.clone().addScaledVector(n,d);
  const ray=new THREE.Ray(q.clone().addScaledVector(n,-0.01), n.clone());
  const h=bvhB.raycast(ray, THREE.DoubleSide, 0, 60)||[];
  h.sort((a,b)=>a.distance-b.distance);
  console.log(`  d=${d}  前方 B 命中 ${h.length?h[0].distance.toFixed(2):'-'}`);
}
