import * as THREE from 'three';
import { bvhOf } from './manifoldEngine.js';
import { flattenPaintMask } from './paintCodec.js';

const _tmpColor = new THREE.Color();

/**
 * Extract RGBA pixel buffer from a Three.js Texture (ImageBitmap, HTMLImageElement, Canvas, DataTexture).
 */
function extractTexturePixels(texture) {
  if (!texture || !texture.image) return null;
  const img = texture.image;

  // DataTexture or raw RGBA buffer
  if (img.data && img.width && img.height) {
    return {
      data: img.data,
      width: img.width,
      height: img.height,
      flipY: texture.flipY !== false,
    };
  }

  // Browser canvas extraction
  if (typeof document === 'undefined' && typeof OffscreenCanvas === 'undefined') {
    return null;
  }

  const w = img.naturalWidth || img.videoWidth || img.width;
  const h = img.naturalHeight || img.videoHeight || img.height;
  if (!w || !h) return null;

  try {
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(w, h)
      : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    const imageData = ctx.getImageData(0, 0, w, h);
    return {
      data: imageData.data,
      width: w,
      height: h,
      flipY: texture.flipY !== false,
    };
  } catch {
    return null;
  }
}

function samplePixelLinear(texData, u, v, outRGB) {
  // Handle RepeatWrapping (default in glTF)
  let uu = u - Math.floor(u);
  let vv = v - Math.floor(v);
  if (uu < 0) uu += 1;
  if (vv < 0) vv += 1;

  const px = Math.min(texData.width - 1, Math.max(0, Math.floor(uu * texData.width)));
  const py = texData.flipY
    ? Math.min(texData.height - 1, Math.max(0, Math.floor((1 - vv) * texData.height)))
    : Math.min(texData.height - 1, Math.max(0, Math.floor(vv * texData.height)));

  const off = (py * texData.width + px) * 4;
  _tmpColor.setRGB(
    texData.data[off] / 255,
    texData.data[off + 1] / 255,
    texData.data[off + 2] / 255,
    THREE.SRGBColorSpace,
  );
  outRGB[0] = _tmpColor.r;
  outRGB[1] = _tmpColor.g;
  outRGB[2] = _tmpColor.b;
}

/**
 * Bake GLB / FBX / OBJ material colors & UV textures into per-vertex `attributes.color`
 * so colors survive Manifold CSG booleans and local cuts.
 */
export function bakeMaterialColorsToGeometry(mesh, worldGeo) {
  const geo = worldGeo;
  const posAttr = geo.attributes.position;
  if (!posAttr || posAttr.count < 3) return geo;

  const materials = Array.isArray(mesh.material) ? mesh.material : (mesh.material ? [mesh.material] : []);
  const hasVertexColor = !!geo.attributes.color;
  const hasUV = !!geo.attributes.uv;

  // Check if any material has a texture map or non-default color
  const matInfos = materials.map((m) => {
    if (!m) return { color: [0.75, 0.75, 0.75], tex: null, isColored: false };
    const col = m.color ? [m.color.r, m.color.g, m.color.b] : [1, 1, 1];
    const tex = m.map ? extractTexturePixels(m.map) : null;
    const isWhite = Math.abs(col[0] - 1) < 0.01 && Math.abs(col[1] - 1) < 0.01 && Math.abs(col[2] - 1) < 0.01;
    const isGray = Math.abs(col[0] - col[1]) < 0.01 && Math.abs(col[1] - col[2]) < 0.01 && col[0] > 0.7;
    return {
      color: col,
      tex,
      isColored: !!tex || (!isWhite && !isGray),
    };
  });

  const anyMatColored = matInfos.some((mi) => mi.isColored);
  if (!hasVertexColor && !anyMatColored) {
    return geo;
  }

  // If already has vertex colors and no texture map, preserve as-is
  const anyTex = matInfos.some((mi) => mi.tex);
  if (hasVertexColor && !anyTex && matInfos.length <= 1) {
    geo.userData.hasBakedColor = true;
    return geo;
  }

  // Convert to non-indexed so sharp UV seams & multi-material face colors don't bleed across shared vertices
  const nonIdx = geo.index ? geo.toNonIndexed() : geo.clone();
  const nPos = nonIdx.attributes.position;
  const nUV = nonIdx.attributes.uv;
  const nCol = nonIdx.attributes.color;
  const vCount = nPos.count;
  const outCol = new Float32Array(vCount * 3);

  // Build vertex -> materialIndex lookup from geometry.groups
  const groups = (geo.groups && geo.groups.length)
    ? geo.groups
    : [{ start: 0, count: vCount, materialIndex: 0 }];

  const rgb = [1, 1, 1];
  for (const grp of groups) {
    const mi = matInfos[grp.materialIndex] || matInfos[0] || { color: [0.78, 0.78, 0.78], tex: null };
    const start = Math.max(0, grp.start);
    const end = Math.min(vCount, grp.start + (grp.count === Infinity ? vCount : grp.count));

    for (let i = start; i < end; i++) {
      let r = mi.color[0];
      let g = mi.color[1];
      let b = mi.color[2];

      if (mi.tex && hasUV && nUV) {
        samplePixelLinear(mi.tex, nUV.getX(i), nUV.getY(i), rgb);
        r *= rgb[0];
        g *= rgb[1];
        b *= rgb[2];
      }
      if (nCol) {
        r *= nCol.getX(i);
        g *= nCol.getY(i);
        b *= nCol.getZ(i);
      }

      outCol[i * 3] = Math.min(1, Math.max(0, r));
      outCol[i * 3 + 1] = Math.min(1, Math.max(0, g));
      outCol[i * 3 + 2] = Math.min(1, Math.max(0, b));
    }
  }

  nonIdx.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  const seq = new Uint32Array(vCount);
  for (let i = 0; i < vCount; i++) seq[i] = i;
  nonIdx.setIndex(new THREE.BufferAttribute(seq, 1));
  nonIdx.userData = { ...geo.userData, hasBakedColor: true };
  nonIdx.computeVertexNormals();
  nonIdx.computeBoundingBox();
  return nonIdx;
}

/**
 * Transfer vertex colors and 3MF `paint_color` masks from a source mesh/geometry
 * to a newly booleaned/cut geometry using BVH closest-face projection.
 */
export function transferColors(targetGeo, sourceMeshOrGeo) {
  const src = sourceMeshOrGeo?.isBufferGeometry ? sourceMeshOrGeo : sourceMeshOrGeo?.geometry;
  if (!src || !src.attributes?.position) return targetGeo;

  const srcMask = src.userData?.faceMaskId;
  const srcColAttr = src.attributes.color;
  if (!srcColAttr && !srcMask) return targetGeo;

  const bvh = bvhOf(src);
  const idx = targetGeo.index ? targetGeo.index.array : null;
  const pos = targetGeo.attributes.position.array;
  const triCount = idx ? Math.floor(idx.length / 3) : Math.floor(pos.length / 9);
  if (triCount === 0) return targetGeo;

  const outPos = new Float32Array(triCount * 9);
  const outCol = new Float32Array(triCount * 9);
  const outMask = srcMask ? new Uint32Array(triCount) : null;
  const table = srcMask ? (src.userData.maskTable || ['']).slice() : null;
  const tableMap = table ? new Map(table.map((s, i) => [s, i])) : null;

  const internMask = (str) => {
    if (!table) return 0;
    let id = tableMap.get(str);
    if (id === undefined) {
      id = table.length;
      table.push(str);
      tableMap.set(str, id);
    }
    return id;
  };

  const sc = srcColAttr ? srcColAttr.array : null;
  const sIdx = src.index ? src.index.array : null;
  const centroid = new THREE.Vector3();
  const hitTarget = { point: new THREE.Vector3(), distance: Infinity, faceIndex: -1 };

  for (let i = 0; i < triCount; i++) {
    const i0 = idx ? idx[i * 3] : i * 3;
    const i1 = idx ? idx[i * 3 + 1] : i * 3 + 1;
    const i2 = idx ? idx[i * 3 + 2] : i * 3 + 2;

    const a = i0 * 3;
    const b = i1 * 3;
    const c = i2 * 3;
    centroid.set(
      (pos[a] + pos[b] + pos[c]) / 3,
      (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3,
      (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3,
    );

    const hit = bvh.closestPointToPoint(centroid, hitTarget);
    let r = 0.72;
    let g = 0.72;
    let bl = 0.72;

    if (hit && hit.faceIndex >= 0) {
      const f = hit.faceIndex;
      if (outMask) {
        let maskStr = table[srcMask[f]] || '';
        // Flatten subdivided paint masks on newly generated cut/hole faces
        if (hit.distance > 0.03 && maskStr.length > 2) {
          maskStr = flattenPaintMask(maskStr);
        }
        outMask[i] = internMask(maskStr);
      }
      if (sc) {
        const s0 = sIdx ? sIdx[f * 3] : f * 3;
        const s1 = sIdx ? sIdx[f * 3 + 1] : f * 3 + 1;
        const s2 = sIdx ? sIdx[f * 3 + 2] : f * 3 + 2;
        r = (sc[s0 * 3] + sc[s1 * 3] + sc[s2 * 3]) / 3;
        g = (sc[s0 * 3 + 1] + sc[s1 * 3 + 1] + sc[s2 * 3 + 1]) / 3;
        bl = (sc[s0 * 3 + 2] + sc[s1 * 3 + 2] + sc[s2 * 3 + 2]) / 3;
      }
    }

    const verts = [a, b, c];
    for (let k = 0; k < 3; k++) {
      const o = i * 9 + k * 3;
      const vi = verts[k];
      outPos[o] = pos[vi];
      outPos[o + 1] = pos[vi + 1];
      outPos[o + 2] = pos[vi + 2];
      outCol[o] = r;
      outCol[o + 1] = g;
      outCol[o + 2] = bl;
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  out.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  const seq = new Uint32Array(triCount * 3);
  for (let i = 0; i < seq.length; i++) seq[i] = i;
  out.setIndex(new THREE.BufferAttribute(seq, 1));
  out.userData = {
    ...targetGeo.userData,
    hasBakedColor: true,
  };
  if (outMask) {
    out.userData.faceMaskId = outMask;
    out.userData.maskTable = table;
  }
  if (src.userData?.baseExtruder) {
    out.userData.baseExtruder = src.userData.baseExtruder;
  }
  out.computeVertexNormals();
  out.computeBoundingBox();
  return out;
}

/**
 * Convert linear [r, g, b] (0..1) to sRGB hex "#RRGGBB" for 3MF export.
 */
export function linearRgbToHex(r, g, b) {
  _tmpColor.setRGB(r, g, b);
  return '#' + _tmpColor.getHexString().toUpperCase();
}

/**
 * Convert sRGB hex "#RRGGBB" to linear [r, g, b] (0..1) for Three.js vertex colors.
 */
export function hexToLinearRgb(hex) {
  const clean = String(hex || '#CCCCCC').replace('#', '').slice(0, 6).padEnd(6, '0');
  _tmpColor.set('#' + clean);
  return [_tmpColor.r, _tmpColor.g, _tmpColor.b];
}

/**
 * Auto-quantize a clean palette of hex colors from vertex-colored parts (e.g., colored GLB)
 * when no explicit 3MF filament palette exists.
 */
export function buildPaletteFromParts(parts, maxColors = 32) {
  const buckets = new Map();

  for (const part of parts) {
    const geo = part.geometry;
    const col = geo?.attributes?.color?.array;
    if (!col) continue;
    const step = Math.max(3, Math.floor(col.length / 3 / 5000) * 3);
    for (let i = 0; i + 2 < col.length; i += step) {
      _tmpColor.setRGB(col[i], col[i + 1], col[i + 2]);
      const r8 = Math.round(Math.pow(Math.min(1, Math.max(0, _tmpColor.r)), 1 / 2.2) * 255);
      const g8 = Math.round(Math.pow(Math.min(1, Math.max(0, _tmpColor.g)), 1 / 2.2) * 255);
      const b8 = Math.round(Math.pow(Math.min(1, Math.max(0, _tmpColor.b)), 1 / 2.2) * 255);
      // Quantize to 5-bit per channel for stable clustering
      const qr = r8 >> 3;
      const qg = g8 >> 3;
      const qb = b8 >> 3;
      const key = (qr << 10) | (qg << 5) | qb;
      let entry = buckets.get(key);
      if (!entry) {
        entry = { r: 0, g: 0, b: 0, count: 0 };
        buckets.set(key, entry);
      }
      entry.r += r8;
      entry.g += g8;
      entry.b += b8;
      entry.count++;
    }
  }

  if (!buckets.size) return ['#CCCCCC'];

  const sorted = [...buckets.values()].sort((a, b) => b.count - a.count);
  const chosen = [];
  const minDistSq = 28 * 28;

  for (const b of sorted) {
    if (chosen.length >= maxColors) break;
    const r = Math.round(b.r / b.count);
    const g = Math.round(b.g / b.count);
    const bl = Math.round(b.b / b.count);
    const tooClose = chosen.some((c) => {
      const dr = c[0] - r;
      const dg = c[1] - g;
      const db = c[2] - bl;
      return dr * dr + dg * dg + db * db < minDistSq;
    });
    if (!tooClose) chosen.push([r, g, bl]);
  }

  if (!chosen.length) return ['#CCCCCC'];
  return chosen.map(([r, g, b]) =>
    '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0').toUpperCase()).join(''),
  );
}
