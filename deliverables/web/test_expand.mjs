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

// 26 方向单位向量（面/棱/角）
const DIRS = (() => {
  const d = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
    if (!x && !y && !z) continue;
    const l = Math.hypot(x, y, z);
    d.push([x / l, y / l, z / l]);
  }
  return d;
})();

// A ⊕ 多面体核 ≈ A 外扩 c（精确等于与 26 点多面体的闵可夫斯基和）
function expand(A, c) {
  let acc = null;
  for (const [x, y, z] of DIRS) {
    const cp = A.translate([x * c, y * c, z * c]);
    if (!acc) acc = cp;
    else { const next = acc.add(cp); acc.delete(); cp.delete(); acc = next; }
  }
  return acc;
}

const A = toMan(load('part_11.stl'));
const B = toMan(load('part_2.stl'));
const ov = A.intersect(B).volume();

for (const c of [0.15, 0.2]) {
  const t0 = Date.now();
  const Aexp = expand(A, c);
  const t1 = Date.now();
  const B2 = B.subtract(Aexp);
  const t2 = Date.now();
  const ov2 = A.intersect(B2).volume();
  // 检查最小间隙：A 外扩 c/2 后是否还与 B2 相交（相交说明间隙 < c/2）
  const half = expand(A, c / 2);
  const ovHalf = half.intersect(B2).volume();
  console.log(`c=${c}: expand ${t1 - t0}ms  subtract ${t2 - t1}ms  |  B 体积 ${B.volume().toFixed(0)} → ${B2.volume().toFixed(0)}（少了 ${(B.volume() - B2.volume()).toFixed(1)}，互嵌 ${ov.toFixed(1)}）`);
  console.log(`        修复后互嵌 ${ov2.toFixed(3)} mm3 | 半间隙测试 ${ovHalf.toFixed(2)} mm3（≈0 说明间隙 ≥ ${c / 2}）`);
  console.log(`        tris Aexp ${Aexp.numTri()}  B2 ${B2.numTri()}  status ${String(B2.status())}`);
  Aexp.delete(); B2.delete(); half.delete();
}
