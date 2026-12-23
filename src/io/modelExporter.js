import JSZip from 'jszip';
import { decodePaintIndex } from '../core/paintCodec.js';
import { buildPaletteFromParts, hexToLinearRgb } from '../core/colorSystem.js';

function weldGeometryForExport(geo) {
  const pos = geo.attributes.position.array;
  const idx = geo.index ? geo.index.array : null;
  const triCount = idx ? Math.floor(idx.length / 3) : Math.floor(pos.length / 9);

  const map = new Map();
  const verts = [];
  const tris = [];
  const keep = [];
  let nextId = 0;

  for (let i = 0; i < triCount; i++) {
    const ids = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const src = idx ? idx[i * 3 + k] : i * 3 + k;
      const x = pos[src * 3];
      const y = pos[src * 3 + 1];
      const z = pos[src * 3 + 2];
      const key = `${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)}`;
      let id = map.get(key);
      if (id === undefined) {
        id = nextId++;
        map.set(key, id);
        verts.push(x, y, z);
      }
      ids[k] = id;
    }
    if (ids[0] === ids[1] || ids[1] === ids[2] || ids[0] === ids[2]) continue;
    keep.push(i);
    tris.push(ids[0], ids[1], ids[2]);
  }

  return {
    verts: new Float32Array(verts),
    tris: new Uint32Array(tris),
    keep,
  };
}

function fmtNum(v) {
  const s = v.toFixed(4);
  return s.replace(/\.?0+$/, '') || '0';
}

function escapeXml(str) {
  return String(str || 'part')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function nearestPaletteIndex(r, g, b, paletteLinear, cache) {
  const key = `${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;

  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < paletteLinear.length; i++) {
    const p = paletteLinear[i];
    const dr = r - p[0];
    const dg = g - p[1];
    const db = b - p[2];
    const d = dr * dr + dg * dg + db * db;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  cache.set(key, best);
  return best;
}

/**
 * Export parts as a multi-color 3MF Blob/Uint8Array compatible with Bambu Studio / OrcaSlicer / PrusaSlicer.
 * Automatically preserves:
 *   1) Bambu/Orca `paint_color` masks when present.
 *   2) Full vertex-color / baked GLB texture colors via auto-quantized `<basematerials>` + `pid="1" p1="..."`.
 */
export async function export3MF(parts, opts = {}) {
  const {
    paletteHex = [],
    assembly = true,
    onProgress = () => {},
  } = opts;

  const hasPaintMask = parts.some((p) => p.geometry?.userData?.faceMaskId);
  const hasVertexColor = parts.some((p) => p.geometry?.attributes?.color);

  // Build palette: use existing palette if provided, else auto-quantize from vertex colors (fixes GLB gray export!)
  let basePalette = paletteHex.length ? paletteHex.slice() : [];
  if (!basePalette.length && hasVertexColor) {
    basePalette = buildPaletteFromParts(parts, 32);
  }
  if (!basePalette.length) {
    basePalette = ['#CCCCCC'];
  }

  // Ensure a neutral color slot exists for unpainted dowel pins
  const needsNeutral = parts.some((p) => {
    const hasM = !!p.geometry?.userData?.faceMaskId;
    return hasPaintMask ? !hasM : !p.geometry?.attributes?.color;
  });
  let neutralIdx = 1;
  if (needsNeutral) {
    const found = basePalette.findIndex((c) => c.toUpperCase() === '#B8B8B8');
    if (found >= 0) neutralIdx = found + 1;
    else {
      basePalette.push('#B8B8B8');
      neutralIdx = basePalette.length;
    }
  }

  const paletteLinear = basePalette.map(hexToLinearRgb);
  const nearestCache = new Map();
  const objects = [];

  for (let pi = 0; pi < parts.length; pi++) {
    const part = parts[pi];
    onProgress(`正在打包 ${part.name} (${pi + 1}/${parts.length})...`);
    const geo = part.geometry;
    const { verts, tris, keep } = weldGeometryForExport(geo);
    const triCount = Math.floor(tris.length / 3);
    if (triCount === 0) continue;

    const colAttr = geo.attributes.color ? geo.attributes.color.array : null;
    const srcIdx = geo.index ? geo.index.array : null;
    const maskId = geo.userData?.faceMaskId || null;
    const maskTable = geo.userData?.maskTable || [''];

    const faceColorIdx = new Uint16Array(triCount);
    for (let i = 0; i < triCount; i++) {
      const srcTri = keep[i];
      if (colAttr) {
        const i0 = (srcIdx ? srcIdx[srcTri * 3] : srcTri * 3) * 3;
        const i1 = (srcIdx ? srcIdx[srcTri * 3 + 1] : srcTri * 3 + 1) * 3;
        const i2 = (srcIdx ? srcIdx[srcTri * 3 + 2] : srcTri * 3 + 2) * 3;
        const r = (colAttr[i0] + colAttr[i1] + colAttr[i2]) / 3;
        const g = (colAttr[i0 + 1] + colAttr[i1 + 1] + colAttr[i2 + 1]) / 3;
        const b = (colAttr[i0 + 2] + colAttr[i1 + 2] + colAttr[i2 + 2]) / 3;
        faceColorIdx[i] = nearestPaletteIndex(r, g, b, paletteLinear, nearestCache);
      } else {
        faceColorIdx[i] = neutralIdx - 1;
      }
    }

    let masks = null;
    if (maskId) {
      masks = new Array(triCount);
      for (let i = 0; i < triCount; i++) {
        masks[i] = maskTable[maskId[keep[i]]] || '';
      }
    }

    const baseEx = geo.userData?.baseExtruder;
    let extruder = baseEx || neutralIdx;
    if (masks) {
      const firstMask = masks.find((s) => s);
      if (!baseEx && firstMask) extruder = decodePaintIndex(firstMask) || neutralIdx;
    } else if (colAttr) {
      extruder = (faceColorIdx[0] ?? 0) + 1;
    }
    extruder = Math.max(1, Math.min(basePalette.length, extruder));

    objects.push({
      id: objects.length + 2,
      name: part.name,
      verts,
      tris,
      masks,
      faceColorIdx,
      extruder,
      useBaseMat: !hasPaintMask && !!colAttr,
    });
  }

  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">');
  lines.push('<metadata name="Application">PinCraft 3D</metadata>');
  lines.push('<resources>');

  // Always emit <basematerials id="1"> when not purely paint_color so every slicer & viewer sees colors
  if (!hasPaintMask) {
    lines.push('<basematerials id="1">');
    for (let i = 0; i < basePalette.length; i++) {
      const hex = basePalette[i].replace('#', '').slice(0, 6).padEnd(6, '0').toUpperCase();
      lines.push(`<base name="color_${i + 1}" displaycolor="#${hex}FF"/>`);
    }
    lines.push('</basematerials>');
  }

  for (const obj of objects) {
    const pidAttr = obj.useBaseMat ? ' pid="1" pindex="0"' : '';
    lines.push(`<object id="${obj.id}" name="${escapeXml(obj.name)}" type="model"${pidAttr}>`);
    lines.push('<mesh><vertices>');
    for (let i = 0; i < obj.verts.length; i += 3) {
      lines.push(`<vertex x="${fmtNum(obj.verts[i])}" y="${fmtNum(obj.verts[i + 1])}" z="${fmtNum(obj.verts[i + 2])}"/>`);
    }
    lines.push('</vertices><triangles>');
    const triCount = obj.tris.length / 3;
    for (let t = 0; t < triCount; t++) {
      const v1 = obj.tris[t * 3];
      const v2 = obj.tris[t * 3 + 1];
      const v3 = obj.tris[t * 3 + 2];
      if (obj.masks && obj.masks[t]) {
        lines.push(`<triangle v1="${v1}" v2="${v2}" v3="${v3}" paint_color="${obj.masks[t]}"/>`);
      } else if (obj.useBaseMat) {
        lines.push(`<triangle v1="${v1}" v2="${v2}" v3="${v3}" pid="1" p1="${obj.faceColorIdx[t]}"/>`);
      } else {
        lines.push(`<triangle v1="${v1}" v2="${v2}" v3="${v3}"/>`);
      }
    }
    lines.push('</triangles></mesh></object>');
  }

  const rootId = objects.length + 2;
  if (assembly && objects.length > 1) {
    lines.push(`<object id="${rootId}" name="Assembly" type="model"><components>`);
    for (const obj of objects) {
      lines.push(`<component objectid="${obj.id}"/>`);
    }
    lines.push('</components></object>');
  }

  lines.push('</resources>');
  lines.push('<build>');
  if (assembly && objects.length > 1) {
    lines.push(`<item objectid="${rootId}"/>`);
  } else {
    for (const obj of objects) {
      lines.push(`<item objectid="${obj.id}"/>`);
    }
  }
  lines.push('</build>');
  lines.push('</model>');

  const zip = new JSZip();
  zip.file('[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n' +
    '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>\n' +
    '  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>\n' +
    '  <Default Extension="config" ContentType="application/octet-stream"/>\n' +
    '</Types>');

  zip.file('_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n' +
    '  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n' +
    '</Relationships>');

  zip.file('3D/3dmodel.model', lines.join('\n'));

  // Emit Bambu/Orca metadata so filament palette & extruders load natively
  if (hasPaintMask || basePalette.length > 1) {
    const projectSettings = {
      filament_colour: basePalette.slice(0, 16),
    };
    zip.file('Metadata/project_settings.config', JSON.stringify(projectSettings, null, 2));

    const settingsXml = ['<?xml version="1.0" encoding="UTF-8"?>', '<config>'];
    const identity = '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1';
    if (assembly && objects.length > 1) {
      settingsXml.push(`  <object id="${rootId}">`);
      settingsXml.push('    <metadata key="name" value="Assembly"/>');
      settingsXml.push(`    <metadata key="extruder" value="${objects[0]?.extruder || 1}"/>`);
      for (let i = 0; i < objects.length; i++) {
        const obj = objects[i];
        settingsXml.push(`    <part id="${i + 1}" subtype="normal_part">`);
        settingsXml.push(`      <metadata key="name" value="${escapeXml(obj.name)}"/>`);
        settingsXml.push(`      <metadata key="matrix" value="${identity}"/>`);
        settingsXml.push(`      <metadata key="extruder" value="${obj.extruder}"/>`);
        settingsXml.push('    </part>');
      }
      settingsXml.push('  </object>');
    } else {
      for (const obj of objects) {
        settingsXml.push(`  <object id="${obj.id}">`);
        settingsXml.push(`    <metadata key="name" value="${escapeXml(obj.name)}"/>`);
        settingsXml.push(`    <metadata key="extruder" value="${obj.extruder}"/>`);
        settingsXml.push('  </object>');
      }
    }
    settingsXml.push('</config>');
    zip.file('Metadata/model_settings.config', settingsXml.join('\n'));
  }

  onProgress('正在压缩生成 3MF...');
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 5 } });
}

/**
 * Export a single BufferGeometry to Binary STL Uint8Array.
 */
export function exportBinarySTL(geo) {
  const pos = geo.attributes.position.array;
  const idx = geo.index ? geo.index.array : null;
  const triCount = idx ? Math.floor(idx.length / 3) : Math.floor(pos.length / 9);

  const buf = new ArrayBuffer(84 + triCount * 50);
  const view = new DataView(buf);
  const header = 'PinCraft 3D Binary STL';
  for (let i = 0; i < header.length; i++) view.setUint8(i, header.charCodeAt(i));
  view.setUint32(80, triCount, true);

  let offset = 84;
  for (let t = 0; t < triCount; t++) {
    const i0 = (idx ? idx[t * 3] : t * 3) * 3;
    const i1 = (idx ? idx[t * 3 + 1] : t * 3 + 1) * 3;
    const i2 = (idx ? idx[t * 3 + 2] : t * 3 + 2) * 3;

    const ax = pos[i0], ay = pos[i0 + 1], az = pos[i0 + 2];
    const bx = pos[i1], by = pos[i1 + 1], bz = pos[i1 + 2];
    const cx = pos[i2], cy = pos[i2 + 1], cz = pos[i2 + 2];

    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;

    view.setFloat32(offset, nx, true); offset += 4;
    view.setFloat32(offset, ny, true); offset += 4;
    view.setFloat32(offset, nz, true); offset += 4;
    view.setFloat32(offset, ax, true); offset += 4;
    view.setFloat32(offset, ay, true); offset += 4;
    view.setFloat32(offset, az, true); offset += 4;
    view.setFloat32(offset, bx, true); offset += 4;
    view.setFloat32(offset, by, true); offset += 4;
    view.setFloat32(offset, bz, true); offset += 4;
    view.setFloat32(offset, cx, true); offset += 4;
    view.setFloat32(offset, cy, true); offset += 4;
    view.setFloat32(offset, cz, true); offset += 4;
    view.setUint16(offset, 0, true); offset += 2;
  }

  return new Uint8Array(buf);
}

/**
 * Export all parts as a ZIP archive of individual binary STLs + report.json.
 */
export async function exportPartsZip(parts, report = {}) {
  const zip = new JSZip();
  for (const part of parts) {
    const safeName = String(part.name || 'part').replace(/[\\/:*?"<>|]/g, '_');
    zip.file(`${safeName}.stl`, exportBinarySTL(part.geometry));
  }
  zip.file('report.json', JSON.stringify(report, null, 2));
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 5 } });
}
