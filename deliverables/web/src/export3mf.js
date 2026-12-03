import JSZip from 'jszip';
import * as THREE from 'three';

/* 颜色 → 调色板序号（最近的） */
function nearestIndex(rgb, palette, cache) {
  const key = `${rgb[0]},${rgb[1]},${rgb[2]}`;
  if (cache.has(key)) return cache.get(key);
  let best = 0, bestD = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const d = (rgb[0] - palette[i][0]) ** 2 + (rgb[1] - palette[i][1]) ** 2 + (rgb[2] - palette[i][2]) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  cache.set(key, best);
  return best;
}

function hexToRgb(hex) {
  const h = String(hex || '').replace('#', '').padEnd(6, '0').slice(0, 6);
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}

function rgbToHex(c) {
  const f = (v) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0').toUpperCase();
  return '#' + f(c[0]) + f(c[1]) + f(c[2]);
}

/* 顶点去重（按 1 µm 量化） */
function weld(geo) {
  const pos = geo.attributes.position.array;
  const idx = geo.index ? geo.index.array : null;
  const tri = idx ? idx.length / 3 : pos.length / 9;
  const map = new Map();
  const verts = [];
  const tris = new Uint32Array(tri * 3);
  let n = 0;
  for (let i = 0; i < tri; i++) {
    for (let k = 0; k < 3; k++) {
      const src = idx ? idx[i * 3 + k] : i * 3 + k;
      const x = pos[src * 3], y = pos[src * 3 + 1], z = pos[src * 3 + 2];
      const key = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
      let id = map.get(key);
      if (id === undefined) {
        id = n++;
        map.set(key, id);
        verts.push(x, y, z);
      }
      tris[i * 3 + k] = id;
    }
  }
  return { verts: new Float32Array(verts), tris };
}

const f4 = (v) => {
  const s = v.toFixed(3);
  return s.endsWith('.000') ? s.slice(0, -4) : s;
};

/* 导出 3MF：标准 basematerials + 逐面 pid/p1（Bambu / Orca / PrusaSlicer 都认） */
export async function build3MF(parts, paletteHex, onProgress = () => {}) {
  const base = (paletteHex && paletteHex.length ? paletteHex.slice() : ['#CCCCCC']);
  const needNeutral = parts.some(p => !p.geometry.attributes.color);
  if (needNeutral) base.push('#B8B8B8');
  const neutralIdx = base.length;
  const palette = base.map(hexToRgb);
  const cache = new Map();
  const objects = [];
  let totalTri = 0;

  for (let pi = 0; pi < parts.length; pi++) {
    const part = parts[pi];
    onProgress(`打包 ${part.name}（${pi + 1}/${parts.length}）`);
    const geo = part.geometry;
    const { verts, tris } = weld(geo);
    const col = geo.attributes.color ? geo.attributes.color.array : null;
    const srcIdx = geo.index ? geo.index.array : null;
    const faceIdx = new Uint8Array(tris.length / 3);
    if (col) {
      for (let i = 0; i < faceIdx.length; i++) {
        const o = (srcIdx ? srcIdx[i * 3] : i * 3) * 3;
        faceIdx[i] = nearestIndex([col[o], col[o + 1], col[o + 2]], palette, cache) + 1;
      }
    } else {
      faceIdx.fill(neutralIdx);
    }
    totalTri += faceIdx.length;
    objects.push({ name: part.name, verts, tris, faceIdx });
  }

  // 紧凑 XML：不缩进、批量拼接，体积约为逐行缩进的一半
  const out = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push('<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">');
  out.push('<metadata name="Application">Dowel Studio</metadata>');
  out.push('<resources>');
  out.push('<basematerials id="1">');
  palette.forEach((c, i) => {
    out.push(`<base name="filament_${i + 1}" displaycolor="${rgbToHex(c)}FF"/>`);
  });
  out.push('</basematerials>');

  objects.forEach((o, i) => {
    const oid = i + 2;                       // 1 已被 basematerials 占用
    out.push(`<object id="${oid}" type="model" pid="1" pindex="0" name="${escapeXml(o.name)}"><mesh><vertices>`);
    let chunk = [];
    const v = o.verts;
    for (let k = 0; k < v.length; k += 3) {
      chunk.push(`<vertex x="${f4(v[k])}" y="${f4(v[k + 1])}" z="${f4(v[k + 2])}"/>`);
      if (chunk.length >= 512) { out.push(chunk.join('')); chunk = []; }
    }
    if (chunk.length) { out.push(chunk.join('')); chunk = []; }
    out.push('</vertices><triangles>');
    const t = o.tris;
    for (let k = 0; k < t.length; k += 3) {
      const f = o.faceIdx[k / 3] - 1;
      chunk.push(`<triangle v1="${t[k]}" v2="${t[k + 1]}" v3="${t[k + 2]}" p1="${f}"/>`);
      if (chunk.length >= 512) { out.push(chunk.join('')); chunk = []; }
    }
    if (chunk.length) out.push(chunk.join(''));
    out.push('</triangles></mesh></object>');
  });
  out.push('</resources><build>');
  objects.forEach((o, i) => out.push(`<item objectid="${i + 2}"/>`));
  out.push('</build></model>');

  const zip = new JSZip();
  zip.file('[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
    '</Types>');
  zip.folder('_rels').file('.rels',
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>' +
    '</Relationships>');
  zip.folder('3D').file('3dmodel.model', out.join(''));
  zip.folder('Metadata').file('project_settings.config',
    `{\n  "filament_colour": [${palette.map(c => `"${rgbToHex(c)}"`).join(', ')}]\n}\n`);

  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 4 } });
  return { blob, palette: palette.map(rgbToHex), triangles: totalTri, objects: objects.length };
}

function escapeXml(s) {
  return String(s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
}
