import fs from 'fs';
import JSZip from 'jszip';
const zip = await JSZip.loadAsync(fs.readFileSync('downloads/full_out.3mf'));
const xml = await zip.file('3D/3dmodel.model').async('string');
// 复刻 scanBaseMaterials
const groups = new Map();
const re = /<basematerials\s+id="(\d+)"[^>]*>([\s\S]*?)<\/basematerials>/g;
let m;
while ((m = re.exec(xml))) {
  const list = [];
  const reB = /<base\s+[^>]*displaycolor="([^"]+)"/g;
  let b;
  while ((b = reB.exec(m[2]))) list.push(b[1].slice(0, 7));
  groups.set(m[1], list);
}
console.log('groups', [...groups.entries()].map(([k,v]) => [k, v.length, v[0], v[2]]));
// 复刻对象头解析
const s = xml.indexOf('<object ');
const head = xml.slice(s, xml.indexOf('>', s) + 1);
const attrs = {};
const reA = /([\w:.-]+)="([^"]*)"/g; let a;
while ((a = reA.exec(head))) attrs[a[1]] = a[2];
console.log('attrs', attrs);
// 复刻三角面解析
const t0 = xml.indexOf('<triangles>');
const rest = xml.slice(xml.indexOf('<triangle ', t0), xml.indexOf('<triangle ', t0) + 80);
console.log('triangle', rest);
const p1 = /p1="(\d+)"/.exec(' pid="1" p1="2"/');
console.log('p1 正则匹配', p1 && p1[1]);
