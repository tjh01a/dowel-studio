import fs from 'fs';
import { parse3MF } from './src/threemf.js';
const buf = fs.readFileSync('C:/Users/10104/Desktop/多色吸血魔兽.3mf');
// 每个耗材号给一个可区分的颜色，用来反推它在模型上的位置
const debugPalette = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff'];
const res = await parse3MF(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), () => {}, { palette: debugPalette });
// 统计每个耗材号的位置分布
const stat = new Map();
let zmin = Infinity, zmax = -Infinity;
for (const p of res.parts) {
  const pos = p.geometry.attributes.position.array;
  for (let i = 0; i < pos.length; i += 3) { zmin = Math.min(zmin, pos[i + 2]); zmax = Math.max(zmax, pos[i + 2]); }
}
const H = zmax - zmin;
for (const p of res.parts) {
  const pos = p.geometry.attributes.position.array;
  const col = p.geometry.attributes.color.array;
  for (let i = 0; i < pos.length; i += 3 * 7) {
    const k = `${Math.round(col[i] * 255)},${Math.round(col[i + 1] * 255)},${Math.round(col[i + 2] * 255)}`;
    const zRel = (pos[i + 2] - zmin) / H;
    let s = stat.get(k);
    if (!s) { s = { n: 0, z: 0, top: 0, bottom: 0 }; stat.set(k, s); }
    s.n++; s.z += zRel;
    if (zRel > 0.75) s.top++;
    if (zRel < 0.35) s.bottom++;
  }
}
console.log('模型高度范围', zmin.toFixed(0), zmax.toFixed(0), 'H=', H.toFixed(0));
for (const [k, s] of [...stat.entries()].sort((a, b) => b[1].n - a[1].n)) {
  console.log(`颜色 ${k}: 样本 ${s.n}  平均高度 ${(s.z / s.n).toFixed(2)}  顶部占比 ${(s.top / s.n * 100).toFixed(0)}%  底部占比 ${(s.bottom / s.n * 100).toFixed(0)}%`);
}
