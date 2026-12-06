import JSZip from 'jszip';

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

/* Orca/Bambu 的 paint_color 掩码：最低置位 → 耗材序号（1 起） */
function maskFilament(str) {
  for (let i = str.length - 1; i >= 0; i--) {
    const v = parseInt(str[i], 16);
    if (v) return Math.log2(v & -v) + 1;
  }
  return 1;
}

/* 顶点去重（精确坐标；不做 1µm 量化，避免把相近但不同的点合成退化三角形）
   三角形顺序保持不变；顺带过滤 weld 后出现的退化三角形，并给出源三角形索引 */
function weld(geo) {
  const pos = geo.attributes.position.array;
  const idx = geo.index ? geo.index.array : null;
  const tri = idx ? idx.length / 3 : pos.length / 9;
  const map = new Map();
  const verts = [];
  const tris = [];
  const keep = [];
  let n = 0;
  for (let i = 0; i < tri; i++) {
    const ids = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const src = idx ? idx[i * 3 + k] : i * 3 + k;
      const x = pos[src * 3], y = pos[src * 3 + 1], z = pos[src * 3 + 2];
      const key = `${x},${y},${z}`;
      let id = map.get(key);
      if (id === undefined) {
        id = n++;
        map.set(key, id);
        verts.push(x, y, z);
      }
      ids[k] = id;
    }
    if (ids[0] === ids[1] || ids[1] === ids[2] || ids[0] === ids[2]) continue;
    keep.push(i);
    tris.push(ids[0], ids[1], ids[2]);
  }
  return { verts: new Float32Array(verts), tris: new Uint32Array(tris), keep };
}

const f4 = (v) => {
  const s = v.toFixed(3);
  return s.endsWith('.000') ? s.slice(0, -4) : s;
};

/* 导出 3MF：
   - 有 paint_color 掩码的模型：逐面原样写回 + model_settings（拓竹/快造都认）
   - 没有掩码：标准 basematerials + 逐面 p1（通用查看器）
   - 默认把所有零件包进一个装配根（components），避免 Orca 系切片器逐件回正、全部叠在一起 */
export async function build3MF(parts, paletteHex, onProgress = () => {}, opts = {}) {
  const assembly = opts.assembly !== false;
  const hasMask = parts.some(p => p.geometry.userData && p.geometry.userData.faceMaskId);
  const base = (paletteHex && paletteHex.length ? paletteHex.slice() : []);
  const needNeutral = parts.some(p => {
    const hasM = !!(p.geometry.userData && p.geometry.userData.faceMaskId);
    return hasMask ? !hasM : !p.geometry.attributes.color;
  });
  let neutralIdx = 1;
  if (needNeutral) {
    const found = base.findIndex(c => String(c).toUpperCase() === '#B8B8B8');
    if (found >= 0) neutralIdx = found + 1;
    else { base.push('#B8B8B8'); neutralIdx = base.length; }
  }
  if (!base.length) base.push('#CCCCCC');
  const palette = base.map(hexToRgb);
  const cache = new Map();
  const objects = [];
  let totalTri = 0;

  for (let pi = 0; pi < parts.length; pi++) {
    const part = parts[pi];
    onProgress(`打包 ${part.name}（${pi + 1}/${parts.length}）`);
    const geo = part.geometry;
    const { verts, tris, keep } = weld(geo);
    const triCount = tris.length / 3;
    const col = geo.attributes.color ? geo.attributes.color.array : null;
    const srcIdx = geo.index ? geo.index.array : null;
    const maskId = geo.userData.faceMaskId;
    const maskTable = geo.userData.maskTable || [''];

    const faceIdx = new Uint16Array(triCount);
    for (let i = 0; i < triCount; i++) {
      const srcTri = keep[i];
      if (col) {
        const o = (srcIdx ? srcIdx[srcTri * 3] : srcTri * 3) * 3;
        faceIdx[i] = nearestIndex([col[o], col[o + 1], col[o + 2]], palette, cache) + 1;
      } else {
        faceIdx[i] = neutralIdx;
      }
    }

    let masks = null;
    if (maskId) {
      masks = new Array(triCount);
      for (let i = 0; i < triCount; i++) masks[i] = maskTable[maskId[keep[i]]] || '';
    }

    const baseEx = geo.userData.baseExtruder;
    let extruder;
    if (masks) {
      extruder = baseEx || (masks.find(s => s) ? maskFilament(masks.find(s => s)) : neutralIdx);
    } else {
      // 没有原始涂色的零件用对象级 extruder 上色，不硬造 paint_color 掩码
      extruder = baseEx || (col ? (faceIdx[0] || 1) : neutralIdx);
    }
    extruder = Math.max(1, Math.min(palette.length, extruder));

    totalTri += triCount;
    objects.push({ name: part.name, verts, tris, masks, faceIdx, extruder });
  }

  /* ---------------- 3dmodel.model ---------------- */
  const out = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push('<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">');
  out.push('<metadata name="Application">Dowel Studio</metadata>');
  out.push('<resources>');

  if (!hasMask) {
    out.push('<basematerials id="1">');
    palette.forEach((c, i) => {
      out.push(`<base name="filament_${i + 1}" displaycolor="${rgbToHex(c)}FF"/>`);
    });
    out.push('</basematerials>');
  }

  const objId = (i) => i + 2;
  objects.forEach((o, i) => {
    const pidAttr = hasMask ? '' : ' pid="1" pindex="0"';
    out.push(`<object id="${objId(i)}" type="model"${pidAttr} name="${escapeXml(o.name)}"><mesh><vertices>`);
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
      if (o.masks) {
        const m = o.masks[k / 3] || '';
        chunk.push(`<triangle v1="${t[k]}" v2="${t[k + 1]}" v3="${t[k + 2]}"${m ? ` paint_color="${m}"` : ''}/>`);
      } else if (!hasMask) {
        const f = Math.max(0, o.faceIdx[k / 3] - 1);
        chunk.push(`<triangle v1="${t[k]}" v2="${t[k + 1]}" v3="${t[k + 2]}" p1="${f}"/>`);
      } else {
        chunk.push(`<triangle v1="${t[k]}" v2="${t[k + 1]}" v3="${t[k + 2]}"/>`);
      }
      if (chunk.length >= 512) { out.push(chunk.join('')); chunk = []; }
    }
    if (chunk.length) out.push(chunk.join(''));
    out.push('</triangles></mesh></object>');
  });

  const rootId = objects.length + 2;
  if (assembly) {
    out.push(`<object id="${rootId}" type="model" name="DowelResult"><components>`);
    objects.forEach((o, i) => {
      out.push(`<component objectid="${objId(i)}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>`);
    });
    out.push('</components></object>');
  }
  out.push('</resources><build>');
  if (assembly) {
    out.push(`<item objectid="${rootId}" printable="1"/>`);
  } else {
    objects.forEach((o, i) => out.push(`<item objectid="${objId(i)}" printable="1"/>`));
  }
  out.push('</build></model>');
  // XML 已生成，释放中间网格数组，降低大模型导出时的内存峰值
  objects.forEach(o => { o.verts = null; o.tris = null; o.masks = null; o.faceIdx = null; });

  /* ---------------- model_settings.config ---------------- */
  const ms = ['<?xml version="1.0" encoding="UTF-8"?>', '<config>'];
  const identity = '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1';
  if (assembly) {
    ms.push(`<object id="${rootId}">`);
    ms.push('<metadata key="name" value="DowelResult"/>');
    ms.push(`<metadata key="extruder" value="${objects[0] ? objects[0].extruder : 1}"/>`);
    objects.forEach((o, i) => {
      ms.push(`<part id="${i + 1}" subtype="normal_part">`);
      ms.push(`<metadata key="name" value="${escapeXml(o.name)}"/>`);
      ms.push(`<metadata key="matrix" value="${identity}"/>`);
      ms.push(`<metadata key="extruder" value="${o.extruder}"/>`);
      ms.push('<mesh_stat edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>');
      ms.push('</part>');
    });
    ms.push('</object>');
  } else {
    objects.forEach((o, i) => {
      ms.push(`<object id="${objId(i)}">`);
      ms.push(`<metadata key="name" value="${escapeXml(o.name)}"/>`);
      ms.push(`<metadata key="extruder" value="${o.extruder}"/>`);
      ms.push('</object>');
    });
  }
  ms.push('</config>');

  /* ---------------- 打包 ---------------- */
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
  zip.folder('Metadata').file('model_settings.config', ms.join(''));
  zip.folder('Metadata').file('project_settings.config',
    `{\n  "filament_colour": [${palette.map(c => `"${rgbToHex(c)}"`).join(', ')}]\n}\n`);

  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 4 } });
  return {
    blob,
    palette: palette.map(rgbToHex),
    triangles: totalTri,
    objects: objects.length,
    assembly,
    paint: hasMask,
  };
}

function escapeXml(s) {
  return String(s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
}
