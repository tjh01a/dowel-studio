/* v2.13 格式矩阵与往返：导出的东西必须还能被自己读回来；读不回来的必须说清原因。
   全部在 Node 里跑（不需要浏览器）。用法：node test_format_roundtrip.mjs */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import * as THREE from 'three';
import { parseFiles } from './src/loaders.js';
import { build3MF } from './src/export3mf.js';

let pass = 0, fail = 0;
const check = (n, c, x = '') => { if (c) { pass++; console.log('  ok  ' + n + (x ? '  (' + x + ')' : '')); } else { fail++; console.log('  FAIL ' + n + (x ? '  :: ' + x : '')); } };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dowel-fmt-'));
const fake = (name, buf) => ({ name, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) });
/* 故意喂坏文件时，loaders 会 console.error 一堆堆栈；这里临时闭嘴，只留检查结论 */
const quiet = (fn) => async (...a) => {
  const orig = console.error;
  console.error = () => {};
  try { return await fn(...a); } finally { console.error = orig; }
};

/* ---------- 几何小工具 ---------- */
function boxGeometry(sx, sy, sz) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  const geo = g.toNonIndexed ? g.toNonIndexed() : g;
  geo.computeVertexNormals();
  return geo;
}
function bboxOf(list) {
  const box = new THREE.Box3();
  for (const p of list) { p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox); }
  return box;
}
function volumeOf(geo) {
  const pos = geo.attributes.position.array;
  const idx = geo.index ? geo.index.array : null;
  const n = idx ? idx.length : pos.length / 3;
  let v = 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < n; i += 3) {
    const i0 = idx ? idx[i] : i, i1 = idx ? idx[i + 1] : i + 1, i2 = idx ? idx[i + 2] : i + 2;
    a.fromArray(pos, i0 * 3); b.fromArray(pos, i1 * 3); c.fromArray(pos, i2 * 3);
    v += a.dot(b.clone().cross(c)) / 6;
  }
  return Math.abs(v);
}
/* 手写二进制 STL（三角形列表即可） */
function stlFromTris(tris) {
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.writeUInt32LE(tris.length, 80);
  let o = 84;
  for (const t of tris) {
    o += 12;                                   // 法线留 0，读入后会重算
    for (const v of t) { buf.writeFloatLE(v[0], o); buf.writeFloatLE(v[1], o + 4); buf.writeFloatLE(v[2], o + 8); o += 12; }
    buf.writeUInt16LE(0, o); o += 2;
  }
  return buf;
}
/* 12 个三角形拼成的立方体（边长 s，中心在原点） */
function cubeTris(s) {
  const h = s / 2;
  const q = (a, b, c, d) => [[a, b, c], [a, c, d]];
  const V = (x, y, z) => [x * h, y * h, z * h];
  const p = [V(-1, -1, -1), V(1, -1, -1), V(1, 1, -1), V(-1, 1, -1), V(-1, -1, 1), V(1, -1, 1), V(1, 1, 1), V(-1, 1, 1)];
  const [A, B, C, D, E, F, G, H] = p;
  return [
    ...q(A, B, C, D), ...q(E, F, G, H), ...q(A, E, H, D),
    ...q(B, F, G, C), ...q(A, B, F, E), ...q(D, C, G, H),
  ];
}
/* 3MF 夹具：一个立方体 + 指定 unit + 可选 build transform */
async function make3MF(unit, size, transform) {
  const h = size / 2;
  const v = [[-h, -h, -h], [h, -h, -h], [h, h, -h], [-h, h, -h], [-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h]];
  const tri = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  const verts = v.map(p => `<vertex x="${p[0]}" y="${p[1]}" z="${p[2]}"/>`).join('');
  const tris = tri.map(t => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join('');
  const tf = transform ? ` transform="${transform}"` : '';
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="${unit}" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources><object id="1" type="model"><mesh><vertices>${verts}</vertices><triangles>${tris}</triangles></mesh></object></resources>
 <build><item objectid="1"${tf}/></build>
</model>`;
  const zip = new JSZip();
  zip.file('3D/3dmodel.model', xml);
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  return await zip.generateAsync({ type: 'nodebuffer' });
}

console.log('\n[1] 真实 STL 往返 3MF（导入 → 导出 → 再解析）');
{
  const buf = fs.readFileSync('testdata/part_11.stl');
  const a = await parseFiles([fake('part_11.stl', buf)]);
  check('原件导入成功', a.length === 1 && a[0].geometry.attributes.position.count > 1000, `${a.length} 件`);
  const before = bboxOf(a).getSize(new THREE.Vector3());
  const volBefore = volumeOf(a[0].geometry);
  const { blob } = await build3MF(a.map(p => ({ name: p.name, geometry: p.geometry })), [], () => {});
  const outBuf = Buffer.from(await blob.arrayBuffer());
  fs.writeFileSync(path.join(TMP, 'rt.3mf'), outBuf);
  check('3MF 导出非空', outBuf.length > 10000, `${(outBuf.length / 1024).toFixed(0)} KB`);
  const b = await parseFiles([fake('rt.3mf', outBuf)]);
  check('导出件能读回来', b.length === 1 && b[0].geometry.attributes.position.count > 1000, `${b.length} 件`);
  const after = bboxOf(b).getSize(new THREE.Vector3());
  check('包围盒 X 一致', near(before.x, after.x, 0.05), `${before.x.toFixed(2)} → ${after.x.toFixed(2)}`);
  check('包围盒 Y 一致', near(before.y, after.y, 0.05), `${before.y.toFixed(2)} → ${after.y.toFixed(2)}`);
  check('包围盒 Z 一致', near(before.z, after.z, 0.05), `${before.z.toFixed(2)} → ${after.z.toFixed(2)}`);
  const volAfter = volumeOf(b[0].geometry);
  const dv = Math.abs(volAfter - volBefore) / volBefore;
  check('体积差 < 0.5%', dv < 0.005, `${(volBefore / 1000).toFixed(1)} → ${(volAfter / 1000).toFixed(1)} cm³，差 ${(dv * 100).toFixed(3)}%`);
  check('零件名保留', b[0].name === a[0].name, `${a[0].name} → ${b[0].name}`);
}

console.log('\n[2] 3MF 单位换算（unit 与 build transform）');
{
  const mm = await parseFiles([fake('mm.3mf', await make3MF('millimeter', 10))]);
  const s1 = bboxOf(mm).getSize(new THREE.Vector3());
  check('millimeter：10 → 10 mm', near(s1.x, 10, 0.01), `${s1.x.toFixed(2)}`);

  const inch = await parseFiles([fake('inch.3mf', await make3MF('inch', 1))]);
  const s2 = bboxOf(inch).getSize(new THREE.Vector3());
  check('inch：1 in → 25.4 mm', near(s2.x, 25.4, 0.05), `${s2.x.toFixed(3)}`);

  const micron = await parseFiles([fake('micron.3mf', await make3MF('micron', 10000))]);
  const s3 = bboxOf(micron).getSize(new THREE.Vector3());
  check('micron：10000 µm → 10 mm', near(s3.x, 10, 0.01), `${s3.x.toFixed(3)}`);

  /* build transform：先平移到 (100,0,0) 再被读取 */
  const moved = await parseFiles([fake('mv.3mf', await make3MF('millimeter', 10, '1 0 0 0 1 0 0 0 1 100 0 0'))]);
  const c = bboxOf(moved).getCenter(new THREE.Vector3());
  check('build transform 平移生效', near(c.x, 100, 0.01), `中心 x=${c.x.toFixed(2)}`);
}

console.log('\n[3] OBJ 多对象');
{
  const obj = `# two parts
o 左件
v 0 0 0
v 10 0 0
v 0 10 0
f 1 2 3
o 右件
v 20 0 0
v 30 0 0
v 20 10 0
f 4 5 6
`;
  const r = await parseFiles([fake('two.obj', Buffer.from(obj))]);
  check('拆出 2 件', r.length === 2, `${r.length} 件：${r.map(p => p.name).join(', ')}`);
  check('名字来自对象名', r.some(p => p.name.includes('左件')) && r.some(p => p.name.includes('右件')), r.map(p => p.name).join(', '));
}

console.log('\n[4] 读不回来的东西，必须说清原因');
{
  const ply = await parseFiles([fake('a.ply', Buffer.from('ply\nformat ascii 1.0\n'))]);
  const d1 = ply.diagnostics[0];
  check('.ply → 不支持的格式', ply.length === 0 && /不支持的格式/.test(d1.reason), d1.reason);

  const gltf = await parseFiles([fake('scene.gltf', Buffer.from(JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }],
    buffers: [{ uri: 'scene.bin', byteLength: 36 }],
  })))]);
  const d2 = gltf.diagnostics[0];
  check('外置 bin 的 gltf → 提示导 .glb', gltf.length === 0 && /\.glb/.test(d2.reason), d2.reason.slice(0, 80));

  const badStl = Buffer.alloc(200);
  badStl.writeUInt32LE(9999, 80);
  const r3 = await quiet(parseFiles)([fake('broken.stl', badStl)]);
  check('截断 STL → 有原因且不抛', r3.length === 0 && r3.diagnostics[0].reason.length > 4, r3.diagnostics[0].reason);

  const zip = new JSZip();
  zip.file('readme.txt', 'not a 3mf');
  const bad3mf = await zip.generateAsync({ type: 'nodebuffer' });
  const r4 = await quiet(parseFiles)([fake('bad.3mf', bad3mf)]);
  check('坏 3MF → 有原因且不抛', r4.length === 0 && r4.diagnostics[0].reason.length > 4, r4.diagnostics[0].reason.slice(0, 60));

  const emptyObj = await parseFiles([fake('empty.obj', Buffer.from('# nothing\n'))]);
  check('空 OBJ → 提示没有网格', emptyObj.length === 0 && /没有可用的网格/.test(emptyObj.diagnostics[0].reason), emptyObj.diagnostics[0].reason);

  const mixed = await parseFiles([
    fake('good.stl', stlFromTris(cubeTris(10))),
    fake('bad.ply', Buffer.from('ply\n')),
  ]);
  check('好文件照常读、坏文件有记录', mixed.length === 1 && mixed.diagnostics.length === 2 &&
    mixed.diagnostics[0].ok === true && mixed.diagnostics[1].ok === false,
  mixed.diagnostics.map(d => `${d.name}:${d.ok ? 'ok' : d.reason.slice(0, 20)}`).join(' | '));
}

console.log('\n[5] 重名与单位兜底');
{
  const cube = stlFromTris(cubeTris(10));
  const r = await parseFiles([fake('same.stl', cube), fake('same.stl', cube)]);
  check('重名自动 _2', r.length === 2 && r[1].name.endsWith('_2'), r.map(p => p.name).join(', '));

  const small = await parseFiles([fake('tiny.stl', stlFromTris(cubeTris(5)))]);
  check('5 mm 小件 → ×1000', small.scaleFactor === 1000, `×${small.scaleFactor}`);
  const big = await parseFiles([fake('huge.stl', stlFromTris(cubeTris(50000)))]);
  check('50000 mm 巨件 → ×0.01', Math.abs(big.scaleFactor - 0.01) < 1e-9, `×${big.scaleFactor}`);

  const tris = r.diagnostics[0].tris;
  check('诊断里记了面数', tris > 0, `${tris} 面`);
}

console.log('\n[6] 大文件导入稳定性（33 MB 夹具）');
{
  const t0 = Date.now();
  const buf = fs.readFileSync('testdata/big_perf.stl');
  const r = await parseFiles([fake('big_perf.stl', buf)]);
  const ms = Date.now() - t0;
  check('33 MB STL 可读', r.length === 1 && r[0].geometry.attributes.position.count > 100000,
    `${(r[0].geometry.attributes.position.count / 3).toFixed(0)} 面，${ms} ms`);
  check('大文件也有诊断结论', r.diagnostics[0].ok === true, r.diagnostics[0].reason || 'ok');
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
