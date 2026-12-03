import fs from 'fs';
import * as THREE from 'three';
import Module from 'manifold-3d';
import { parse3MF } from './src/threemf.js';
import { build3MF } from './src/export3mf.js';
import { transferColors } from './src/geom.js';

const wasm = await Module(); wasm.setup();
const { Manifold, Mesh } = wasm;

const buf = fs.readFileSync('C:/Users/10104/Desktop/多色吸血魔兽.3mf');
const res = await parse3MF(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), () => {});
console.log('零件', res.parts.length, '色板', res.palette);

const hist = (geo) => {
  const h = new Map();
  const c = geo.attributes.color.array;
  for (let i = 0; i < c.length; i += 3 * 37) {
    const k = `${Math.round(c[i]*255)},${Math.round(c[i+1]*255)},${Math.round(c[i+2]*255)}`;
    h.set(k, (h.get(k) || 0) + 1);
  }
  return [...h.entries()].sort((a,b)=>b[1]-a[1]).slice(0,4);
};

// 选一个中等大小、颜色丰富的零件
let target = null;
for (const p of res.parts) {
  const t = p.geometry.index.count / 3;
  if (t > 30000 && t < 120000) { target = p; break; }
}
console.log('测试零件', target.name, target.geometry.index.count / 3, '面');
console.log('原始颜色', hist(target.geometry));

// 布尔：挖一个圆柱，然后传色
const mesh = new THREE.Mesh(target.geometry);
const pos = target.geometry.attributes.position.array;
const idx = target.geometry.index.array;
const m = new Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts: new Uint32Array(idx) });
m.merge();
const man = new Manifold(m);
const cyl = Manifold.cylinder(60, 6, 6, 32, true).translate([0, 0, 0]);
const out = man.subtract(cyl);
console.log('布尔后', out.numTri(), '面, status', String(out.status()));

const om = out.getMesh();
const st = om.numProp;
const opos = new Float32Array(om.triVerts.length * 3);
for (let i = 0; i < om.triVerts.length; i++) {
  const s = om.triVerts[i] * st;
  opos[i*3] = om.vertProperties[s]; opos[i*3+1] = om.vertProperties[s+1]; opos[i*3+2] = om.vertProperties[s+2];
}
const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.BufferAttribute(opos, 3));
geo.setIndex(new THREE.BufferAttribute(new Uint32Array(om.triVerts), 1));
const t0 = Date.now();
const colored = transferColors(geo, mesh);
console.log('传色耗时', Date.now() - t0, 'ms, 输出', colored.index.count/3, '面');
console.log('传色后颜色', hist(colored));

// 导出 3MF 再读回
const t1 = Date.now();
const { blob } = await build3MF([{ name: target.name, geometry: colored }], res.palette, () => {});
const arr = new Uint8Array(await blob.arrayBuffer());
fs.writeFileSync('downloads/color_test.3mf', arr);
console.log('导出', (arr.length/1048576).toFixed(2), 'MB', Date.now() - t1, 'ms');
const back = await parse3MF(arr.buffer, () => {});
console.log('回读', back.parts.length, '零件', back.parts[0].geometry.index.count/3, '面, 色板', back.palette);
console.log('回读颜色', hist(back.parts[0].geometry));
