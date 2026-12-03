import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { MeshBVH } from 'three-mesh-bvh';
import { initManifold, analyzeContact, probeAxis } from './src/geom.js';
import Module from 'manifold-3d';
const wasm = await Module(); wasm.setup();
await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f){ const b=fs.readFileSync(base+f); return new STLLoader().parse(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)); }
const A=new THREE.Mesh(load('part_11.stl')), B=new THREE.Mesh(load('part_2.stl'));
const info=analyzeContact(A,B);
const p=info.center.clone(), n=info.normal;
const geoB2 = (await import('./src/geom.js')).carveInterference(A,B,'B',0.2);
const bvhA=new MeshBVH(A.geometry), bvhB=new MeshBVH(B.geometry);
// 用 manifold 结果转几何
const m=geoB2.manifold.getMesh();
const pos=new Float32Array(m.triVerts.length*3), st=m.numProp;
for(let i=0;i<m.triVerts.length;i++){const s=m.triVerts[i]*st;pos[i*3]=m.vertProperties[s];pos[i*3+1]=m.vertProperties[s+1];pos[i*3+2]=m.vertProperties[s+2];}
const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(pos,3)); g.setIndex(new THREE.BufferAttribute(new Uint32Array(m.triVerts),1));
const r=probeAxis(bvhA, new MeshBVH(g), p, n);
console.log('carve only: aA',r.aA.toFixed(2),'aB',r.aB.toFixed(2),'gap',r.gap.toFixed(2),'tB',r.tB?.toFixed(1));
// 沿轴看 B 的命中序列
const ray=new THREE.Ray(p.clone().addScaledVector(n,-30), n.clone());
const hits=(new MeshBVH(g)).raycast(ray, THREE.DoubleSide, 0, 80)||[];
hits.sort((a,b)=>a.distance-b.distance);
console.log('B 沿轴命中（距 -30 起点）:', hits.slice(0,6).map(h=>h.distance.toFixed(2)).join(', '));
console.log('对应坐标(相对 p):', hits.slice(0,6).map(h=>(h.distance-30).toFixed(2)).join(', '));
