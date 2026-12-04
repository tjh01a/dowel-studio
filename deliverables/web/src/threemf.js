import JSZip from 'jszip';
import * as THREE from 'three';

/* ---------------------------------------------------------------- 工具 */
function parseAttrs(tag) {
  const out = {};
  const re = /([\w:.-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(tag))) out[m[1]] = m[2];
  return out;
}

/* Orca/Bambu 的逐面涂色：十六进制掩码，最低置位 → 耗材序号（1 起） */
export function paintIndex(str) {
  if (!str) return 0;
  for (let i = str.length - 1; i >= 0; i--) {
    const v = parseInt(str[i], 16);
    if (v) return Math.log2(v & -v) + 1;
  }
  return 0;
}

function hexToRgb(hex) {
  const h = String(hex || '').replace('#', '').padEnd(6, '0').slice(0, 6);
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}

/* 读取耗材颜色表 */
async function readPalette(zip) {
  let list = [];
  try {
    const f = zip.file('Metadata/project_settings.config');
    if (f) {
      const txt = await f.async('string');
      const m = txt.match(/"filament_colour"\s*:\s*\[([\s\S]*?)\]/);
      if (m) list = m[1].split(',').map(s => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
    }
  } catch (e) { /* 忽略 */ }
  return list;
}

/* 对象里的 extruder（基础色） */
async function readExtruders(zip) {
  const map = new Map();
  try {
    const f = zip.file('Metadata/model_settings.config');
    if (!f) return map;
    const txt = await f.async('string');
    const objRe = /<object id="(\d+)">([\s\S]*?)<\/object>/g;
    let m;
    while ((m = objRe.exec(txt))) {
      const id = m[1];
      const ex = m[2].match(/key="extruder" value="(\d+)"/);
      if (ex) map.set(id, parseInt(ex[1], 10));
    }
  } catch (e) { /* 忽略 */ }
  return map;
}

/* 标准 3MF 颜色组：<basematerials id="1"><base displaycolor="#RRGGBBAA"/></basematerials> */
function scanBaseMaterials(xml) {
  const groups = new Map();
  const re = /<basematerials\s+id="(\d+)"[^>]*>([\s\S]*?)<\/basematerials>/g;
  let m;
  while ((m = re.exec(xml))) {
    const id = m[1];
    const list = [];
    const reB = /<base\s+[^>]*displaycolor="([^"]+)"/g;
    let b;
    while ((b = reB.exec(m[2]))) list.push(b[1].slice(0, 7));
    groups.set(id, list);
  }
  return groups;
}

/* ---------------------------------------------------------------- 解析 */
/* 直接扫描 XML 文本，避免 DOMParser 在 200 MB+ 文件上爆内存 */
function scanObjects(xml) {
  const objects = new Map();
  const findTagEnd = (from) => {
    let q = 0;
    for (let i = from; i < xml.length; i++) {
      const c = xml[i];
      if (c === '"') q = q ? 0 : 1;
      else if (c === '>' && !q) return i;
    }
    return -1;
  };
  let pos = 0;
  while (true) {
    const m = /<object\b/g;
    m.lastIndex = pos;
    const hit = m.exec(xml);
    if (!hit) break;
    const s = hit.index;
    const tagEnd = findTagEnd(s);
    if (tagEnd < 0) break;
    const head = xml.slice(s, tagEnd + 1);
    const attrs = parseAttrs(head);
    const id = attrs.id;
    if (id == null) { pos = tagEnd + 1; continue; }
    const selfClose = head.endsWith('/>');
    let e = selfClose ? tagEnd + 1 : xml.indexOf('</object>', tagEnd);
    if (e < 0) break;
    const blockStart = tagEnd + 1;
    const block = selfClose ? '' : xml.slice(blockStart, e);
    pos = selfClose ? tagEnd + 1 : e + 9;   // '</object>' 正好 9 个字符

    const obj = { id, name: attrs.name || '', type: attrs.type || 'model', pid: attrs.pid };
    if (block.includes('<components')) {
      obj.components = [];
      const re = /<component\b([^>]*?)\/?>/g;
      let cm;
      while ((cm = re.exec(block))) {
        const a = parseAttrs(cm[1]);
        if (a.objectid) obj.components.push({ objectid: a.objectid, transform: a.transform, path: a['p:path'] });
      }
    } else if (block.includes('<mesh')) {
      obj.mesh = parseMesh(block);
    }
    objects.set(id, obj);
  }
  return objects;
}

function parseMesh(block) {
  const vs = block.indexOf('<vertices>');
  const ve = block.indexOf('</vertices>');
  const ts = block.indexOf('<triangles>');
  const te = block.indexOf('</triangles>');
  if (vs < 0 || ts < 0) return null;

  const vText = block.slice(vs, ve);
  const tText = block.slice(ts, te);

  // 先数数量，直接分配（属性顺序不敏感，后面有慢速兜底）
  const countTag = (txt, tag) => {
    let n = 0;
    const re = new RegExp('<' + tag + '\\b', 'g');
    while (re.exec(txt)) n++;
    return n;
  };
  const vCount = countTag(vText, 'vertex');
  const tCount = countTag(tText, 'triangle');

  const positions = new Float32Array(vCount * 3);
  const indices = new Uint32Array(tCount * 3);
  const faces = new Uint8Array(tCount);

  let vi = 0;
  const reV = /<vertex\s+x="([^"]+)"\s+y="([^"]+)"\s+z="([^"]+)"/g;
  let m;
  while ((m = reV.exec(vText))) {
    positions[vi * 3] = +m[1];
    positions[vi * 3 + 1] = +m[2];
    positions[vi * 3 + 2] = +m[3];
    vi++;
  }
  if (vi !== vCount) {          // 属性顺序被打乱（x/y/z 不按顺序写）
    vi = 0;
    const reAll = /<vertex\b([^>]*?)\/?>/g;
    while ((m = reAll.exec(vText))) {
      const a = parseAttrs(m[1]);
      positions[vi * 3] = +(a.x || 0);
      positions[vi * 3 + 1] = +(a.y || 0);
      positions[vi * 3 + 2] = +(a.z || 0);
      vi++;
    }
  }

  const matRef = new Int32Array(tCount);      // p1 + 1，0 表示没有材质引用
  const maskTable = [''];                     // 0 = 没有 paint_color（跟随 object extruder）
  const maskMap = new Map([['', 0]]);
  const maskId = new Uint32Array(tCount);
  let painted = 0;
  const takeFace = (rest, ti) => {
    const pc = /paint_color="([^"]*)"/.exec(rest);
    const p1 = /(?:^|\s)p1="([0-9]+)"/.exec(rest);
    if (pc) {
      painted++;
      let mid = maskMap.get(pc[1]);
      if (mid === undefined) { mid = maskTable.length; maskTable.push(pc[1]); maskMap.set(pc[1], mid); }
      maskId[ti] = mid;
      faces[ti] = paintIndex(pc[1]);
    }
    if (p1) matRef[ti] = parseInt(p1[1], 10) + 1;
  };

  let ti = 0;
  const reT = /<triangle\s+v1="(\d+)"\s+v2="(\d+)"\s+v3="(\d+)"([^>]*)>/g;
  while ((m = reT.exec(tText))) {
    indices[ti * 3] = +m[1];
    indices[ti * 3 + 1] = +m[2];
    indices[ti * 3 + 2] = +m[3];
    takeFace(m[4] || '', ti);
    ti++;
  }
  if (ti !== tCount) {          // 属性顺序被打乱（v1/v2/v3/p1 任意顺序）
    ti = 0;
    const reAll = /<triangle\b([^>]*?)\/?>/g;
    while ((m = reAll.exec(tText))) {
      const a = parseAttrs(m[1]);
      indices[ti * 3] = +(a.v1 || 0);
      indices[ti * 3 + 1] = +(a.v2 || 0);
      indices[ti * 3 + 2] = +(a.v3 || 0);
      takeFace(m[1], ti);
      ti++;
    }
  }
  return {
    positions, indices, faces, matRef,
    maskId: painted ? maskId : null,
    maskTable: painted ? maskTable : null,
    painted, vCount: vi, tCount: ti,
  };
}

/* 组件变换：3MF 是 4x3 行主序（后 3 个数是平移） */
function transformOf(str) {
  if (!str) return new THREE.Matrix4();
  const v = str.trim().split(/\s+/).map(Number);
  if (v.length < 12) return new THREE.Matrix4();
  return new THREE.Matrix4().set(
    v[0], v[3], v[6], v[9],
    v[1], v[4], v[7], v[10],
    v[2], v[5], v[8], v[11],
    0, 0, 0, 1
  );
}

function buildGeometry(mesh, palette, baseIdx, matrix, matGroup) {
  const pos = mesh.positions;
  const idx = mesh.indices;
  const triCount = mesh.tCount;
  const out = new Float32Array(triCount * 9);
  const col = new Float32Array(triCount * 9);
  const v = new THREE.Vector3();
  const baseColor = hexToRgb(palette[Math.max(0, baseIdx - 1)] || '#cccccc');

  for (let t = 0; t < triCount; t++) {
    let c = baseColor;
    if (matGroup && mesh.matRef && mesh.matRef[t] > 0 && matGroup[mesh.matRef[t] - 1]) {
      c = hexToRgb(matGroup[mesh.matRef[t] - 1]);
    } else {
      const f = mesh.faces[t] || baseIdx;
      if (palette[f - 1]) c = hexToRgb(palette[f - 1]);
    }
    for (let k = 0; k < 3; k++) {
      const vi = idx[t * 3 + k];
      v.set(pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]);
      if (matrix) v.applyMatrix4(matrix);
      const o = (t * 3 + k) * 3;
      out[o] = v.x; out[o + 1] = v.y; out[o + 2] = v.z;
      col[o] = c[0]; col[o + 1] = c[1]; col[o + 2] = c[2];
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(out, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.userData.faceFilament = (() => {
    const a = new Uint8Array(triCount);
    for (let t = 0; t < triCount; t++) a[t] = mesh.faces[t] || baseIdx;
    return a;
  })();
  if (mesh.maskId) {
    geo.userData.faceMaskId = mesh.maskId;
    geo.userData.maskTable = mesh.maskTable;
  }
  geo.userData.baseExtruder = baseIdx;
  const seq = new Uint32Array(triCount * 3);
  for (let i = 0; i < seq.length; i++) seq[i] = i;
  geo.setIndex(new THREE.BufferAttribute(seq, 1));
  geo.computeVertexNormals();
  return geo;
}

/* ---------------------------------------------------------------- 入口 */
const UNIT_MM = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

/* <build> 里的 item：决定"用哪个装配根、放在哪、缩放到多大" */
function scanBuild(xml) {
  const b = xml.match(/<build\b[^>]*>([\s\S]*?)<\/build>/);
  if (!b) return [];
  const out = [];
  const re = /<item\b([^>]*)\/?>/g;
  let m;
  while ((m = re.exec(b[1]))) {
    const a = parseAttrs(m[1]);
    if (a.objectid) out.push({ objectid: a.objectid, transform: a.transform });
  }
  return out;
}

export async function parse3MF(buffer, onProgress = () => {}, opts = {}) {
  const zip = await JSZip.loadAsync(buffer);
  let modelPath = '3D/3dmodel.model';
  if (!zip.file(modelPath)) {
    const rels = zip.file('_rels/.rels');
    if (rels) {
      const txt = await rels.async('string');
      const m = txt.match(/Target="\/?([^"]+\.model)"/);
      if (m) modelPath = m[1];
    }
  }
  const file = zip.file(modelPath);
  if (!file) throw new Error('3MF 里找不到 3dmodel.model');

  onProgress('解压 3MF…');
  const xml = await file.async('string');
  onProgress('读取颜色…');
  let palette = opts.palette || await readPalette(zip);
  const extruders = await readExtruders(zip);

  onProgress('解析网格…');
  const matGroups = scanBaseMaterials(xml);
  const objects = scanObjects(xml);
  const groupOf = (id) => (id && matGroups.has(String(id)) ? matGroups.get(String(id)) : null);

  // 没有 project_settings 色表时，用 basematerials 里的颜色兜底（否则导出只能落到 #CCCCCC）
  if (!palette.length) {
    const seen = new Set();
    for (const g of matGroups.values()) {
      for (const c of g) {
        const k = String(c).toUpperCase();
        if (!seen.has(k)) { seen.add(k); palette.push(c); }
      }
    }
  }

  const unit = (xml.match(/<model\b[^>]*\bunit="([^"]+)"/) || [])[1] || 'millimeter';
  const unitScale = UNIT_MM[unit] || 1;
  const unitM = new THREE.Matrix4().makeScale(unitScale, unitScale, unitScale);
  const items = scanBuild(xml);

  const parts = [];
  const usedNames = new Set();

  const pushPart = (name, geo) => {
    let n = name || 'part';
    let i = 2;
    while (usedNames.has(n)) n = `${name}_${i++}`;
    usedNames.add(n);
    parts.push({ name: n, geometry: geo });
  };

  const addObject = (src, matrix) => {
    if (!src || !src.mesh) return;
    const base = extruders.get(String(src.id)) || 1;
    const geo = buildGeometry(src.mesh, palette, base, matrix, groupOf(src.pid));
    pushPart(src.name || `object_${src.id}`, geo);
  };

  // 递归展开 components（最多 8 层，防止环形引用）
  const addNode = (id, matrix, depth = 0) => {
    if (depth > 8) return;
    const src = objects.get(String(id));
    if (!src) return;
    if (src.mesh) { addObject(src, matrix); return; }
    if (src.components) {
      for (const comp of src.components) {
        addNode(comp.objectid, matrix.clone().multiply(transformOf(comp.transform)), depth + 1);
      }
    }
  };

  if (items.length) {
    // 标准路径：只处理 build 里的装配，避免把被引用的零件重复加一遍
    for (const it of items) {
      addNode(it.objectid, transformOf(it.transform).premultiply(unitM));
    }
  } else {
    // 没有 build（或 build 为空）：退回"所有根/所有网格"
    const roots = [...objects.values()].filter(o => o.components && o.components.length);
    if (roots.length) {
      for (const root of roots) addNode(root.id, unitM.clone());
    } else {
      for (const obj of objects.values()) {
        if (obj.mesh) addObject(obj, unitM.clone());
      }
    }
  }

  if (!parts.length) throw new Error('3MF 里没有可用的网格');
  parts.palette = palette;
  parts.unit = unit;
  parts.unitScale = unitScale;
  parts.unitFixed = true;
  parts.itemCount = items.length;
  return { parts, palette, unit, unitScale, unitFixed: true, itemCount: items.length };
}
