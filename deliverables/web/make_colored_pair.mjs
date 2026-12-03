import fs from 'fs';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { build3MF } from './src/export3mf.js';
const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/web/testdata/';
const load = (f) => { const b = fs.readFileSync(base + f); return new STLLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
function paint(geo, rgb) {
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i*3] = rgb[0]; col[i*3+1] = rgb[1]; col[i*3+2] = rgb[2]; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
// 手臂红色，躯干深灰蓝，做成两个零件
const arm = paint(load('part_11.stl'), [0.85, 0.12, 0.10]);
const body = paint(load('part_2.stl'), [0.16, 0.18, 0.22]);
const { blob } = await build3MF([
  { name: 'arm_red', geometry: arm },
  { name: 'body_dark', geometry: body },
], ['#D91F1A', '#2A2E38'], () => {});
fs.writeFileSync(base + 'colored_pair.3mf', Buffer.from(await blob.arrayBuffer()));
console.log('生成', (fs.statSync(base + 'colored_pair.3mf').size / 1048576).toFixed(2), 'MB');
