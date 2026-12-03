import fs from 'fs';
import JSZip from 'jszip';
import { parse3MF } from './src/threemf.js';
const buf = fs.readFileSync('downloads/full_out.3mf');
const zip = await JSZip.loadAsync(buf);
const xml = await zip.file('3D/3dmodel.model').async('string');
// 手工扫一遍 object
let pos = 0, ids = [];
while (true) {
  const s = xml.indexOf('<object ', pos);
  if (s < 0) break;
  const te = xml.indexOf('>', s);
  const head = xml.slice(s, te + 1);
  const id = /id="(\d+)"/.exec(head)?.[1];
  const e = xml.indexOf('</object>', te);
  const block = xml.slice(te + 1, e);
  const nv = (block.match(/<vertex /g) || []).length;
  const nt = (block.match(/<triangle /g) || []).length;
  ids.push({ id, nv, nt, head: head.slice(0, 80) });
  pos = e + 10;
}
console.log('手工扫描对象数', ids.length);
console.log(ids.slice(0, 3));
const res = await parse3MF(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), () => {});
console.log('解析器得到', res.parts.length, res.parts.map(p => p.name + ':' + p.geometry.index.count/3).slice(0,5));
