import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import Module from 'manifold-3d';

const wasm = await Module();
wasm.setup();
const { Manifold, Mesh } = wasm;
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f) { const b = fs.readFileSync(base + f); return new STLLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); }
function toMan(geo) {
  const pos = geo.attributes.position.array;
  const tri = new Uint32Array(geo.index ? geo.index.array : Array.from({ length: pos.length / 3 }, (_, i) => i));
  const m = new Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts: tri });
  m.merge(); return new Manifold(m);
}
const DIRS = [];
for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
  if (!x && !y && !z) continue; const l = Math.hypot(x, y, z); DIRS.push([x / l, y / l, z / l]);
}
const seq = (A, c, dirs) => {
  let acc = null;
  for (const [x, y, z] of dirs) {
    const cp = A.translate([x * c, y * c, z * c]);
    if (!acc) acc = cp; else { const n = acc.add(cp); acc.delete(); cp.delete(); acc = n; }
  }
  return acc;
};
const pair = (A, c, dirs) => {
  let list = dirs.map(([x, y, z]) => A.translate([x * c, y * c, z * c]));
  while (list.length > 1) {
    const next = [];
    for (let i = 0; i < list.length; i += 2) {
      if (i + 1 < list.length) { const u = list[i].add(list[i + 1]); list[i].delete(); list[i + 1].delete(); next.push(u); }
      else next.push(list[i]);
    }
    list = next;
  }
  return list[0];
};

const A = toMan(load('part_11.stl'));
const B = toMan(load('part_2.stl'));
const center = [155.7, 138.9, 104.3];
const nrm = [0.99, 0.10, -0.05];

// 只保留接口附近 ±half 的薄片
function slab(A, half) {
  const n = new THREE.Vector3(...nrm).normalize();
  const c = new THREE.Vector3(...center);
  const off = c.dot(n);
  const lo = A.trimByPlane([-n.x, -n.y, -n.z], -(off - half));
  const hi = lo.trimByPlane([n.x, n.y, n.z], off + half);
  lo.delete();
  return hi;
}

for (const half of [3, 5]) {
  const S = slab(A, half);
  console.log(`slab ±${half}mm: tris ${S.numTri()}`);
  let t = Date.now(); const e1 = seq(S, 0.15, DIRS); console.log(`  seq 26: ${Date.now() - t}ms -> ${e1.numTri()} tris`);
  e1.delete();
  t = Date.now(); const e2 = pair(S, 0.15, DIRS); console.log(`  pair 26: ${Date.now() - t}ms -> ${e2.numTri()} tris`);
  e2.delete();
  S.delete();
}

let t = Date.now(); const full = seq(A, 0.15, DIRS); console.log(`full A seq 26: ${Date.now() - t}ms -> ${full.numTri()} tris`);
full.delete();
t = Date.now(); const fullP = pair(A, 0.15, DIRS); console.log(`full A pair 26: ${Date.now() - t}ms -> ${fullP.numTri()} tris`);
fullP.delete();
