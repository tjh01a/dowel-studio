import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { initManifold, analyzeContact, generate } from './src/geom.js';

await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f) { const b = fs.readFileSync(base + f); return new STLLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); }

const pairs = [['part_2', 'part_14'], ['part_11', 'part_2'], ['part_14', 'part_13']];
const shapes = ['circle', 'hex', 'square', 'triangle'];
for (const [a, b] of pairs) {
  const A = new THREE.Mesh(load(a + '.stl')), B = new THREE.Mesh(load(b + '.stl'));
  const info = analyzeContact(A, B);
  if (!info) { console.log(a, b, 'NO CONTACT'); continue; }
  for (const shape of shapes) {
    try {
      const res = generate(A, B, info, { type: 'dowel', style: 'prism', shape, depth: 4, depthTol: 0.1, size: 2.0, sizeTol: 0.2, count: 2 });
      console.log(`${a}↔${b} ${shape}: ${res.count} 根`, res.stats.map(s => `hA=${s.holeA} hB=${s.holeB} len=${s.pegLen}`).join(' | '), res.rejected.length ? 'rej:' + res.rejected.join(',') : '');
    } catch (e) {
      console.log(`${a}↔${b} ${shape}: FAIL ${e.message}`);
    }
  }
}
