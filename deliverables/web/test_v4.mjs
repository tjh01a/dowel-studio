import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { initManifold, analyzeContact, generate, bvhOf, planPeg, probeAxis } from './src/geom.js';

await initManifold('./node_modules/manifold-3d/manifold.wasm');
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
function load(f) {
  const b = fs.readFileSync(base + f);
  const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  return new STLLoader().parse(ab);
}
function vol(geo) {
  const p = geo.attributes.position.array;
  const idx = geo.index ? geo.index.array : Array.from({length: p.length/3}, (_, i) => i);
  let v = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
        - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
        + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
  }
  return Math.abs(v);
}

const meshA = new THREE.Mesh(load('part_11.stl'));
const meshB = new THREE.Mesh(load('part_2.stl'));
const info = analyzeContact(meshA, meshB);
const vA0 = vol(meshA.geometry), vB0 = vol(meshB.geometry);
console.log('A vol', vA0.toFixed(0), 'B vol', vB0.toFixed(0));

const bvhA = bvhOf(meshA), bvhB = bvhOf(meshB);
const params = { type: 'dowel', style: 'prism', shape: 'circle', depth: 4, depthTol: 0.1, size: 2.0, sizeTol: 0.2, count: 2 };

for (const [du, dv] of [[0, 2.4], [0, -2.4]]) {
  const p = info.center.clone().addScaledVector(info.u, du).addScaledVector(info.v, dv);
  const plan = planPeg(bvhA, bvhB, p, info.normal, params);
  console.log(`manual uv(${du},${dv})`, plan.ok ? {
    holeA: +plan.holeA.toFixed(2), holeB: +plan.holeB.toFixed(2),
    pegLen: +plan.len.toFixed(2), gap: +plan.probe.gap.toFixed(2),
    tA: +plan.probe.tA.toFixed(2), tB: +plan.probe.tB.toFixed(2),
  } : plan.reason);
}

const t0 = Date.now();
const res = generate(meshA, meshB, info, params);
console.log('generate', res.count, 'pegs', Date.now() - t0, 'ms');
console.log('stats', JSON.stringify(res.stats));
const vA1 = vol(res.geoA), vB1 = vol(res.geoB);
const dvA = vA0 - vA1, dvB = vB0 - vB1;
const expectHole = Math.PI * 1.1 * 1.1 * 4.1 * 2;
console.log('A removed', dvA.toFixed(1), 'mm3  B removed', dvB.toFixed(1), 'mm3  expect~', expectHole.toFixed(0));
console.log('dowel vol', vol(res.dowelGeos[0]).toFixed(1), 'expect', (Math.PI * 1 * 1 * res.stats[0].pegLen).toFixed(1));

// 验证 A 上真的有孔：从 A 表面外侧沿轴线打，第一命中应在孔底
for (const s of res.stats) {
  const p = new THREE.Vector3().fromArray(s.pos);
  const hA = probeAxis(bvhOf({ geometry: res.geoA }), bvhOf({ geometry: res.geoB }), p, info.normal);
  console.log('after: A surface at', hA.aA.toFixed(2), 'thickness', hA.tA?.toFixed(2), '| B surface', hA.aB.toFixed(2));
}
