import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { MeshBVH } from 'three-mesh-bvh';
import { initManifold, analyzeContact } from './src/geom.js';

await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); const ab=b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength); return new STLLoader().parse(ab); }
const meshA = new THREE.Mesh(load('part_11.stl'));
const meshB = new THREE.Mesh(load('part_2.stl'));
const info = analyzeContact(meshA, meshB);
console.log('contact', info.count, 'rms', info.rms.toFixed(3), 'area', info.area.toFixed(1));
const bvhA = new MeshBVH(meshA.geometry), bvhB = new MeshBVH(meshB.geometry);
const n = info.normal;
function hits(bvh, o, d){ const r=new THREE.Ray(o.clone(), d.clone().normalize()); const h=bvh.raycast(r, THREE.DoubleSide)||[]; return h.sort((a,b)=>a.distance-b.distance); }
for (const [du,dv] of [[0,0],[0,2.6],[0,-2.6],[2.6,0],[-2.6,0]]) {
  const p = info.center.clone().addScaledVector(info.u,du).addScaledVector(info.v,dv);
  const hA = hits(bvhA, p, n.clone().negate());
  const hB = hits(bvhB, p, n.clone());
  const dA = hA.length? hA[0].distance : null;
  const dB = hB.length? hB[0].distance : null;
  const thickA = hA.length>1? hA[1].distance-hA[0].distance : null;
  const thickB = hB.length>1? hB[1].distance-hB[0].distance : null;
  console.log(`uv(${du},${dv}) dA=${dA?.toFixed(2)} thickA=${thickA?.toFixed(2)} dB=${dB?.toFixed(2)} thickB=${thickB?.toFixed(2)}`);
}
// 统计整个接触面内 dA/dB 分布
const hull = info.hull; let worstA=0, worstB=0, cnt=0, noA=0, noB=0;
for (const [x,y] of hull) {
  const p = info.center.clone().addScaledVector(info.u,x).addScaledVector(info.v,y);
  const hA=hits(bvhA,p,n.clone().negate()), hB=hits(bvhB,p,n.clone());
  cnt++;
  if(!hA.length) noA++; else worstA=Math.max(worstA,hA[0].distance);
  if(!hB.length) noB++; else worstB=Math.max(worstB,hB[0].distance);
}
console.log('hull pts', cnt, 'no hit A', noA, 'no hit B', noB, 'max dA', worstA.toFixed(2), 'max dB', worstB.toFixed(2));
