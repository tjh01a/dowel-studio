import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { initManifold, analyzeContact, generate, cutNormal } from './src/geom.js';
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)); }
const A=new THREE.Mesh(load('part_11.stl')), B=new THREE.Mesh(load('part_2.stl'));
const info=analyzeContact(A,B);
const params={type:'dowel',style:'prism',shape:'circle',depth:4,depthTol:0.1,size:2,sizeTol:0.2,count:1,clearance:0.2,cutMode:'plane',cutSize:20,cutTiltU:0,cutTiltV:0,cutOffset:0};
const res=generate(A,B,info,params);
const n=cutNormal(info,params);
const point=info.center.clone();
const d=point.dot(n);
function stats(geo,label){
  const pos=geo.attributes.position; const v=new THREE.Vector3();
  let beyond=0, onPlane=0, minD=1e9, maxD=-1e9;
  const u=info.u, vv=info.v, half=params.cutSize/2;
  for(let i=0;i<pos.count;i++){
    v.fromBufferAttribute(pos,i);
    const rel=v.clone().sub(point);
    const du=rel.dot(u), dv=rel.dot(vv);
    if(Math.abs(du)>half+1 || Math.abs(dv)>half+1) continue;  // 只看切面方柱内
    const dn=v.dot(n)-d;
    minD=Math.min(minD,dn); maxD=Math.max(maxD,dn);
    if(dn>0.02) beyond++;
    if(Math.abs(dn)<0.02) onPlane++;
  }
  console.log(`${label}: 柱内顶点 越界(+n) ${beyond}  贴平面 ${onPlane}  范围 ${minD.toFixed(2)}..${maxD.toFixed(2)}`);
}
stats(res.geoA,'A 手臂');
// B 的平面在 d + c
const dB=d+0.2;
function statsB(geo){
  const pos=geo.attributes.position; const v=new THREE.Vector3();
  let before=0,onPlane=0;
  const u=info.u, vv=info.v, half=params.cutSize/2;
  for(let i=0;i<pos.count;i++){
    v.fromBufferAttribute(pos,i);
    const rel=v.clone().sub(point); const du=rel.dot(u), dv=rel.dot(vv);
    if(Math.abs(du)>half+1 || Math.abs(dv)>half+1) continue;
    const dn=v.dot(n)-dB;
    if(dn<-0.02) before++;
    if(Math.abs(dn)<0.02) onPlane++;
  }
  console.log(`B 躯干: 柱内顶点 越界(-n) ${before}  贴平面 ${onPlane}`);
}
statsB(res.geoB);
