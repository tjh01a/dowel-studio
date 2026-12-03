import fs from 'fs';
import { parse3MF } from './src/threemf.js';
const path = 'C:/Users/10104/Desktop/多色吸血魔兽.3mf';
const t0 = Date.now();
const buf = fs.readFileSync(path);
console.log('文件', (buf.length / 1048576).toFixed(1), 'MB', '读取', Date.now() - t0, 'ms');
const t1 = Date.now();
const res = await parse3MF(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), (m) => console.log('  >', m));
console.log('解析', Date.now() - t1, 'ms  零件', res.parts.length, '色板', res.palette);
let tris = 0;
for (const p of res.parts) tris += p.geometry.index.count / 3;
console.log('总三角面', tris);
// 颜色分布（按零件）
const byColor = new Map();
for (const p of res.parts) {
  const c = p.geometry.attributes.color.array;
  for (let i = 0; i < c.length; i += 3 * 33) {
    const k = `${Math.round(c[i] * 255)},${Math.round(c[i + 1] * 255)},${Math.round(c[i + 2] * 255)}`;
    byColor.set(k, (byColor.get(k) || 0) + 1);
  }
}
console.log('颜色采样分布', [...byColor.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6));
const bb = res.parts[0].geometry.boundingBox || (res.parts[0].geometry.computeBoundingBox(), res.parts[0].geometry.boundingBox);
console.log('第一个零件 bbox', bb.min.toArray().map(v => +v.toFixed(1)), bb.max.toArray().map(v => +v.toFixed(1)));
