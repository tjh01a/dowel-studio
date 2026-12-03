import fs from 'fs';
import { parse3MF } from './src/threemf.js';
const a = await parse3MF(fs.readFileSync('downloads/full_out.3mf').buffer, () => {});
const hist = (geo) => {
  const c = geo.attributes.color.array, m = new Map();
  for (let i = 0; i < c.length; i += 3 * 41) {
    const k = [c[i], c[i+1], c[i+2]].map(v => Math.round(v*255)).join(',');
    m.set(k, (m.get(k)||0)+1);
  }
  return [...m.entries()].sort((x,y)=>y[1]-x[1]).slice(0,3);
};
console.log('object_1', hist(a.parts[0].geometry));
console.log('object_4', hist(a.parts.find(p=>p.name==='object_4').geometry));
