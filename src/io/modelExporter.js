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

function pickNeutralSlotIndex(paletteLinear) {
  if (!paletteLinear.length) return 0;
  let bestIdx = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < paletteLinear.length; i++) {
    const [r, g, b] = paletteLinear[i];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const sat = maxC - minC;
    // Prefer neutral light colors (white/gray) already in palette so we don't add an extra AMS slot
    const score = lum * 1.2 - sat * 1.8;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Export parts as a multi-color 3MF Uint8Array compatible with Bambu Studio / OrcaSlicer / Snapmaker Orca.
 * Dual-mode automatic export:
 *   1) Native Bambu Studio 3MF (when `bambuSource` + `paint_color` masks exist): preserves original
 *      `BambuStudio` header, complete `Metadata/project_settings.config`, `Metadata/model_settings.config`,
 *      and per-face `paint_color` masks so Bambu Studio opens directly with ZERO color-matching popup!
 *   2) Standard 3MF Materials Extension `<m:colorgroup id="1">` (for GLB/FBX/OBJ/STL/non-Bambu 3MF):
 *      encodes exact per-triangle RGB colors (`pid="1" p1="c" p2="c" p3="c"`).
 */
export async function export3MF(parts, opts = {}) {
  const {
    paletteHex = [],
    bambuSource = null,
    assembly = true,
    onProgress = () => {},
  } = opts;

  const hasPaintMask = parts.some((p) => p.geometry?.userData?.faceMaskId);
  const useBambuNative = !!(bambuSource?.projectSettingsText && hasPaintMask);
  const hasVertexColor = parts.some((p) => p.geometry?.attributes?.color);

  // Build palette: use existing palette if provided, else auto-quantize from vertex colors
  let basePalette = paletteHex.length
    ? paletteHex.map((c) => {
      const hex = String(c || '#CCCCCC').replace('#', '').slice(0, 6).padEnd(6, '0').toUpperCase();
      return `#${hex}`;
    })
    : [];
  if (!basePalette.length && hasVertexColor) {
    basePalette = buildPaletteFromParts(parts, 32).map((c) => {
      const hex = String(c || '#CCCCCC').replace('#', '').slice(0, 6).padEnd(6, '0').toUpperCase();
      return `#${hex}`;
    });
  }
  if (!basePalette.length) {
    basePalette = ['#CCCCCC'];
  }

  const paletteLinear = basePalette.map(hexToLinearRgb);
  // Reuse the closest neutral existing palette slot for unpainted pins so a 4-color AMS model stays 4 colors
  const neutralIdx = pickNeutralSlotIndex(paletteLinear) + 1;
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
    const baseEx = geo.userData?.baseExtruder;

    let masks = null;
    if (useBambuNative && maskId) {
      masks = new Array(triCount);
      for (let i = 0; i < triCount; i++) {
        masks[i] = maskTable[maskId[keep[i]]] || '';
      }
    }

    const faceColorIdx = useBambuNative ? null : new Uint16Array(triCount);
    const counts = useBambuNative ? null : new Uint32Array(basePalette.length);

    if (!useBambuNative) {
      for (let i = 0; i < triCount; i++) {
        const srcTri = keep[i];
        let cIdx = neutralIdx - 1;
        const maskStr = maskId ? (maskTable[maskId[srcTri]] || '') : '';
        if (maskStr) {
          const f = decodePaintIndex(maskStr);
          if (f >= 1 && f <= basePalette.length) {
            cIdx = f - 1;
          } else if (colAttr) {
            const i0 = (srcIdx ? srcIdx[srcTri * 3] : srcTri * 3) * 3;
            const i1 = (srcIdx ? srcIdx[srcTri * 3 + 1] : srcTri * 3 + 1) * 3;
            const i2 = (srcIdx ? srcIdx[srcTri * 3 + 2] : srcTri * 3 + 2) * 3;
            const r = (colAttr[i0] + colAttr[i1] + colAttr[i2]) / 3;
            const g = (colAttr[i0 + 1] + colAttr[i1 + 1] + colAttr[i2 + 1]) / 3;
            const b = (colAttr[i0 + 2] + colAttr[i1 + 2] + colAttr[i2 + 2]) / 3;
            cIdx = nearestPaletteIndex(r, g, b, paletteLinear, nearestCache);
          }
        } else if (colAttr) {
          const i0 = (srcIdx ? srcIdx[srcTri * 3] : srcTri * 3) * 3;
          const i1 = (srcIdx ? srcIdx[srcTri * 3 + 1] : srcTri * 3 + 1) * 3;
          const i2 = (srcIdx ? srcIdx[srcTri * 3 + 2] : srcTri * 3 + 2) * 3;
          const r = (colAttr[i0] + colAttr[i1] + colAttr[i2]) / 3;
          const g = (colAttr[i0 + 1] + colAttr[i1 + 1] + colAttr[i2 + 1]) / 3;
          const b = (colAttr[i0 + 2] + colAttr[i1 + 2] + colAttr[i2 + 2]) / 3;
          cIdx = nearestPaletteIndex(r, g, b, paletteLinear, nearestCache);
        } else if (baseEx >= 1 && baseEx <= basePalette.length) {
          cIdx = baseEx - 1;
        } else {
          cIdx = neutralIdx - 1;
        }
        faceColorIdx[i] = cIdx;
        counts[cIdx]++;
      }
    }

    let defaultColorIdx = 0;
    if (counts) {
      let maxCount = -1;
      for (let i = 0; i < counts.length; i++) {
        if (counts[i] > maxCount) {
          maxCount = counts[i];
          defaultColorIdx = i;
        }
      }
    }

    let extruder = baseEx || neutralIdx;
    if (masks) {
      const firstMask = masks.find((s) => s);
      if (!baseEx && firstMask) extruder = decodePaintIndex(firstMask) || neutralIdx;
    }
    extruder = Math.max(1, Math.min(basePalette.length, extruder));

    objects.push({
      id: useBambuNative ? objects.length + 1 : objects.length + 2,
      name: part.name,
      verts,
      tris,
      triCount,
      masks,
      faceColorIdx,
      defaultColorIdx,
      extruder,
    });
  }

  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  if (useBambuNative) {
    lines.push(
      '<model unit="millimeter" xml:lang="en-US"' +
      ' xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"' +
      ' xmlns:BambuStudio="http://schemas.bambulab.com/package/2021">',
    );
    lines.push(`<metadata name="Application">${escapeXml(bambuSource.application)}</metadata>`);
    lines.push(`<metadata name="BambuStudio:3mfVersion">${escapeXml(bambuSource.version || '1')}</metadata>`);
  } else {
    lines.push(
      '<model unit="millimeter" xml:lang="en-US"' +
      ' xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"' +
      ' xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">',
    );
    lines.push('<metadata name="Application">PinCraft 3D</metadata>');
  }
  lines.push('<resources>');

  if (!useBambuNative) {
    // Standard 3MF Materials Extension <m:colorgroup>: recognized with exact RGB colors by Bambu Studio / OrcaSlicer
    lines.push('<m:colorgroup id="1">');
    for (let i = 0; i < basePalette.length; i++) {
      const hex = basePalette[i].replace('#', '').slice(0, 6).padEnd(6, '0').toUpperCase();
      lines.push(`<m:color color="#${hex}FF"/>`);
    }
    lines.push('</m:colorgroup>');
  }

  for (const obj of objects) {
    if (useBambuNative) {
      lines.push(`<object id="${obj.id}" name="${escapeXml(obj.name)}" type="model">`);
    } else {
      lines.push(`<object id="${obj.id}" name="${escapeXml(obj.name)}" type="model" pid="1" pindex="${obj.defaultColorIdx}">`);
    }
    lines.push('<mesh><vertices>');
    let chunk = [];
    for (let i = 0; i < obj.verts.length; i += 3) {
      chunk.push(`<vertex x="${fmtNum(obj.verts[i])}" y="${fmtNum(obj.verts[i + 1])}" z="${fmtNum(obj.verts[i + 2])}"/>`);
      if (chunk.length >= 512) {
        lines.push(chunk.join(''));
        chunk = [];
      }
    }
    if (chunk.length) {
      lines.push(chunk.join(''));
      chunk = [];
    }
    lines.push('</vertices><triangles>');
    const triCount = obj.triCount;
    for (let t = 0; t < triCount; t++) {
      const v1 = obj.tris[t * 3];
      const v2 = obj.tris[t * 3 + 1];
      const v3 = obj.tris[t * 3 + 2];
      if (useBambuNative) {
        const m = obj.masks ? obj.masks[t] : '';
        chunk.push(m
          ? `<triangle v1="${v1}" v2="${v2}" v3="${v3}" paint_color="${m}"/>`
          : `<triangle v1="${v1}" v2="${v2}" v3="${v3}"/>`);
      } else {
        const c = obj.faceColorIdx[t];
        chunk.push(`<triangle v1="${v1}" v2="${v2}" v3="${v3}" pid="1" p1="${c}" p2="${c}" p3="${c}"/>`);
      }
      if (chunk.length >= 512) {
        lines.push(chunk.join(''));
        chunk = [];
      }
    }
    if (chunk.length) {
      lines.push(chunk.join(''));
    }
    lines.push('</triangles></mesh></object>');
  }

  const wrapRoot = useBambuNative ? (objects.length >= 1) : (assembly && objects.length > 1);
  const rootId = useBambuNative ? objects.length + 1 : objects.length + 2;
  const rootName = objects.length === 1 ? objects[0].name : 'Assembly';

  if (wrapRoot) {
    lines.push(`<object id="${rootId}" name="${escapeXml(rootName)}" type="model"><components>`);
    for (const obj of objects) {
      lines.push(`<component objectid="${obj.id}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>`);
    }
    lines.push('</components></object>');
  }

  lines.push('</resources>');
  lines.push('<build>');
  if (wrapRoot) {
    if (useBambuNative) {
      lines.push(`<item objectid="${rootId}" transform="1 0 0 0 1 0 0 0 1 128 128 0" printable="1"/>`);
    } else {
      lines.push(`<item objectid="${rootId}"/>`);
    }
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
    '</Types>');

  zip.file('_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n' +
    '  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>\n' +
    '</Relationships>');

  zip.file('3D/3dmodel.model', lines.join('\n'));

  if (useBambuNative) {
    zip.file('Metadata/project_settings.config', bambuSource.projectSettingsText);

    const totalFaces = objects.reduce((s, o) => s + o.triCount, 0);
    const identity = '1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1';
    const ms = ['<?xml version="1.0" encoding="UTF-8"?>', '<config>'];
    ms.push(`  <object id="${rootId}">`);
    ms.push(`    <metadata key="name" value="${escapeXml(rootName)}"/>`);
    ms.push(`    <metadata key="extruder" value="${objects[0]?.extruder || 1}"/>`);
    ms.push(`    <metadata face_count="${totalFaces}"/>`);
    for (const obj of objects) {
      ms.push(`    <part id="${obj.id}" subtype="normal_part">`);
      ms.push(`      <metadata key="name" value="${escapeXml(obj.name)}"/>`);
      ms.push(`      <metadata key="matrix" value="${identity}"/>`);
      ms.push(`      <metadata key="extruder" value="${obj.extruder}"/>`);
      ms.push(`      <mesh_stat face_count="${obj.triCount}" edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>`);
      ms.push('    </part>');
    }
    ms.push('  </object>');
    ms.push('  <plate>');
    ms.push('    <metadata key="plater_id" value="1"/>');
    ms.push('    <metadata key="plater_name" value=""/>');
    ms.push('    <metadata key="locked" value="false"/>');
    ms.push('    <metadata key="filament_map_mode" value="Auto For Flush"/>');
    ms.push('    <model_instance>');
    ms.push(`      <metadata key="object_id" value="${rootId}"/>`);
    ms.push('      <metadata key="instance_id" value="0"/>');
    ms.push('      <metadata key="identify_id" value="1"/>');
    ms.push('    </model_instance>');
    ms.push('  </plate>');
    ms.push('</config>');
    zip.file('Metadata/model_settings.config', ms.join('\n'));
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
