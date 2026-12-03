import fs from 'fs';
import JSZip from 'jszip';
const buf = fs.readFileSync('downloads/full_out.3mf');
const zip = await JSZip.loadAsync(buf);
const xml = await zip.file('3D/3dmodel.model').async('string');
let pos = 0;
for (let i = 0; i < 5; i++) {
  const s = xml.indexOf('<object ', pos);
  const te = xml.indexOf('>', s);
  const e = xml.indexOf('</object>', te);
  console.log(`第${i}次: s=${s} te=${te} e=${e} head=${xml.slice(s, Math.min(te+1, s+90))}`);
  console.log('   块前 60:', JSON.stringify(xml.slice(te+1, te+60)));
  pos = e + 10;
}
