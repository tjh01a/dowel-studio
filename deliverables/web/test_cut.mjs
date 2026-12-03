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
const base_params={type:'dowel',style:'prism',shape:'circle',depth:4,depthTol:0.1,size:2,sizeTol:0.2,count:1,clearance:0.2,clearInterference:true};
for (const opt of [
  {cutMode:'none'},
  {cutMode:'plane',cutSize:16,cutTiltU:0,cutTiltV:0,cutOffset:0},
  {cutMode:'plane',cutSize:22,cutTiltU:10,cutTiltV:0,cutOffset:0.5},
]) {
  try {
    const t0=Date.now();
    const res=generate(A,B,info,{...base_params,...opt});
    const s=res.stats[0];
    const after=probeAxis(new MeshBVH(res.geoA), new MeshBVH(res.geoB), info.center.clone(), info.normal);
    console.log(JSON.stringify(opt), '->', Date.now()-t0,'ms', `孔A ${s.holeA} 孔B ${s.holeB} 销长 ${s.pegLen} 间隙 ${s.gap} cut=${res.cutApplied}`);
    console.log('   探测 aA',after.aA?.toFixed(2),'aB',after.aB?.toFixed(2),'gap',after.gap?.toFixed(2));
  } catch(e) { console.log(JSON.stringify(opt), 'FAIL', e.message); }
}
