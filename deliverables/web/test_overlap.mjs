import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import Module from 'manifold-3d';

const wasm = await Module();
wasm.setup();
const { Manifold, Mesh } = wasm;

const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f) {
  const b = fs.readFileSync(base + f);
  return new STLLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}
function toMan(geo) {
  const pos = geo.attributes.position.array;
  const tri = new Uint32Array(geo.index ? geo.index.array : Array.from({ length: pos.length / 3 }, (_, i) => i));
  const m = new Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts: tri });
  m.merge();
  return new Manifold(m);
}

const A = toMan(load('part_11.stl'));   // 手臂
const B = toMan(load('part_2.stl'));    // 身体
console.log('A vol', A.volume().toFixed(0), 'tris', A.numTri());
console.log('B vol', B.volume().toFixed(0), 'tris', B.numTri());

let t = Date.now();
const inter = A.intersect(B);
const ov = inter.volume();
console.log('overlap vol', ov.toFixed(1), 'mm3  ratio', (ov / A.volume() * 100).toFixed(1) + '% of A', Date.now() - t, 'ms');

// 方案 1：B' = B - A（零间隙）
t = Date.now();
const B1 = B.subtract(A);
console.log('B - A', Date.now() - t, 'ms  vol', B1.volume().toFixed(0), 'tris', B1.numTri(), 'status', String(B1.status()));
const ov1 = A.intersect(B1).volume();
console.log('  overlap after', ov1.toFixed(3), 'mm3');

// 方案 2：B' = B - (A ⊕ sphere(c))
for (const c of [0.1, 0.2]) {
  t = Date.now();
  const ball = Manifold.sphere(c, 12);
  const t1 = Date.now();
  const Aexp = A.minkowskiSum(ball);
  const t2 = Date.now();
  console.log(`minkowski c=${c}`, t2 - t1, 'ms  tris', Aexp.numTri(), 'status', String(Aexp.status()), 'vol', Aexp.volume().toFixed(0));
  const B2 = B.subtract(Aexp);
  const t3 = Date.now();
  console.log(`  B - (A⊕${c})`, t3 - t2, 'ms  vol', B2.volume().toFixed(0), 'tris', B2.numTri());
  const ov2 = A.intersect(B2).volume();
  // 间隙检查：B2 与 A 的最近距离近似用 A 外扩后减去 B2 的体积差
  const gapShell = Aexp.subtract(B2).subtract(A);
  console.log(`  overlap after`, ov2.toFixed(3), 'mm3  |  A 外扩壳剩余体积', gapShell.volume().toFixed(1), 'mm3 (越小=贴合越好)');
  ball.delete(); Aexp.delete(); B2.delete(); ov2 && gapShell.delete();
}

inter.delete(); B1.delete();
