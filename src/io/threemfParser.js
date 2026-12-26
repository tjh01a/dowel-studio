import JSZip from 'jszip';
import * as THREE from 'three';
import { decodePaintIndex } from '../core/paintCodec.js';
import { hexToLinearRgb } from '../core/colorSystem.js';

const UNIT_MM = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

function parseAttrs(tag) {
  const out = {};
  const re = /([\w:.-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(tag))) out[m[1]] = m[2];
  return out;
}

function modelUnitOf(xml) {
  const m = xml.match(/<model\b[^>]*\bunit="([^"]+)"/i);
  if (!m) return 1;
  return UNIT_MM[m[1].toLowerCase()] || 1;
}

async function readBambuSource(zip, rootXml) {
  try {
    const appMatch = rootXml.match(/<metadata\s+name="Application">([^<]+)<\/metadata>/i);
    const verMatch = rootXml.match(/<metadata\s+name="BambuStudio:3mfVersion">([^<]+)<\/metadata>/i);
    const application = appMatch ? appMatch[1].trim() : '';
    const version = verMatch ? verMatch[1].trim() : '';
    const isBambuApp = /^BambuStudio/i.test(application) || !!verMatch;
    if (!isBambuApp) return null;
    const psFile = zip.file('Metadata/project_settings.config');
    if (!psFile) return null;
    const projectSettingsText = await psFile.async('string');
    if (!projectSettingsText || !projectSettingsText.includes('filament_colour')) return null;
    return {
      application: application || 'BambuStudio-02.00.01.50',
      version: version || '1',
      projectSettingsText,
    };
  } catch {
    return null;
  }
}

async function readFilamentPalette(zip) {
  try {
    const f = zip.file('Metadata/project_settings.config');
    if (!f) return [];
    const txt = await f.async('string');
    const m = txt.match(/"filament_colour"\s*:\s*\[([\s\S]*?)\]/);
    if (!m) return [];
    return m[1].split(',').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
  } catch {
    return [];
  }
}

async function readObjectExtruders(zip) {
  const map = new Map();
  try {
    const f = zip.file('Metadata/model_settings.config');
    if (!f) return map;
    const txt = await f.async('string');
    const re = /<object\s+id="(\d+)">([\s\S]*?)<\/object>/g;
    let m;
    while ((m = re.exec(txt))) {
      const ex = m[2].match(/key="extruder"\s+value="(\d+)"/);
      if (ex) map.set(m[1], parseInt(ex[1], 10));
    }
  } catch {
    // ignore
  }
  return map;
}

/**
 * Scan both <basematerials> and 3MF Materials Extension <m:colorgroup> / <colorgroup>.
 */
function scanColorResources(xml) {
  const groups = new Map();

  // <basematerials id="1"><base displaycolor="#RRGGBBAA"/></basematerials>
  const baseRe = /<basematerials\s+id="(\d+)"[^>]*>([\s\S]*?)<\/basematerials>/g;
  let m;
  while ((m = baseRe.exec(xml))) {
    const list = [];
    const itemRe = /<base\s+[^>]*displaycolor="([^"]+)"/g;
    let b;
    while ((b = itemRe.exec(m[2]))) list.push(b[1].slice(0, 7));
    groups.set(m[1], list);
  }

  // <m:colorgroup id="2"><m:color color="#RRGGBBAA"/></m:colorgroup>
  const cgRe = /<(?:\w+:)?colorgroup\s+id="(\d+)"[^>]*>([\s\S]*?)<\/(?:\w+:)?colorgroup>/g;
  while ((m = cgRe.exec(xml))) {
    const list = [];
    const itemRe = /<(?:\w+:)?color\s+[^>]*color="([^"]+)"/g;
    let c;
    while ((c = itemRe.exec(m[2]))) list.push(c[1].slice(0, 7));
    groups.set(m[1], list);
  }

  return groups;
}

function parseMeshBlock(block) {
  const vs = block.indexOf('<vertices>');
  const ve = block.indexOf('</vertices>');
  const ts = block.indexOf('<triangles>');
  const te = block.indexOf('</triangles>');
  if (vs < 0 || ve < 0 || ts < 0 || te < 0) return null;

  const vBlock = block.slice(vs + 10, ve);
  const tBlock = block.slice(ts + 11, te);

  // Count vertices & triangles first for exact typed array allocation
  let vCount = 0;
  for (let i = vBlock.indexOf('<vertex'); i >= 0; i = vBlock.indexOf('<vertex', i + 7)) vCount++;
  let tCount = 0;
  for (let i = tBlock.indexOf('<triangle'); i >= 0; i = tBlock.indexOf('<triangle', i + 9)) tCount++;
  if (vCount < 3 || tCount < 1) return null;

  const positions = new Float32Array(vCount * 3);
  const vRe = /<vertex\s+[^>]*>/g;
  let vm;
  let vi = 0;
  while ((vm = vRe.exec(vBlock))) {
    const a = parseAttrs(vm[0]);
    positions[vi * 3] = parseFloat(a.x) || 0;
    positions[vi * 3 + 1] = parseFloat(a.y) || 0;
    positions[vi * 3 + 2] = parseFloat(a.z) || 0;
    vi++;
  }

  const indices = new Uint32Array(tCount * 3);
  const faces = new Uint8Array(tCount);
  const matPid = new Array(tCount);
  const matRef = new Int32Array(tCount);
  const maskId = new Uint32Array(tCount);
  const maskTable = [''];
  const maskMap = new Map([['', 0]]);
  let painted = false;

  const tRe = /<triangle\s+([^>]*)\/?>/g;
  let tm;
  let ti = 0;
  while ((tm = tRe.exec(tBlock))) {
    const attrs = parseAttrs(tm[1]);
    indices[ti * 3] = parseInt(attrs.v1, 10) || 0;
    indices[ti * 3 + 1] = parseInt(attrs.v2, 10) || 0;
    indices[ti * 3 + 2] = parseInt(attrs.v3, 10) || 0;

    if (attrs.paint_color) {
      painted = true;
      const pc = attrs.paint_color;
      let id = maskMap.get(pc);
      if (id === undefined) {
        id = maskTable.length;
        maskTable.push(pc);
        maskMap.set(pc, id);
      }
      maskId[ti] = id;
      faces[ti] = decodePaintIndex(pc);
    }

    if (attrs.pid) matPid[ti] = attrs.pid;
    if (attrs.p1 !== undefined) {
      matRef[ti] = parseInt(attrs.p1, 10) + 1;
    }
    ti++;
  }

  return {
    positions,
    indices,
    faces,
    matPid,
    matRef,
    maskId: painted ? maskId : null,
    maskTable: painted ? maskTable : null,
    painted,
    vCount: vi,
    tCount: ti,
  };
}

function scanObjects(xml) {
  const objects = new Map();
  const findTagEnd = (from) => {
    let q = 0;
    for (let i = from; i < xml.length; i++) {
      const ch = xml[i];
      if (ch === '"') q = q ? 0 : 1;
      else if (ch === '>' && !q) return i;
    }
    return -1;
  };

  let pos = 0;
  while (true) {
    const re = /<object\b/g;
    re.lastIndex = pos;
    const hit = re.exec(xml);
    if (!hit) break;
    const s = hit.index;
    const tagEnd = findTagEnd(s);
    if (tagEnd < 0) break;

    const head = xml.slice(s, tagEnd + 1);
    const attrs = parseAttrs(head);
    const id = attrs.id;
    if (id == null) {
      pos = tagEnd + 1;
      continue;
    }

    const selfClose = head.endsWith('/>');
    const e = selfClose ? tagEnd + 1 : xml.indexOf('</object>', tagEnd);
    if (e < 0) break;

    const block = selfClose ? '' : xml.slice(tagEnd + 1, e);
    pos = selfClose ? tagEnd + 1 : e + 9;

    const obj = {
      id,
      name: attrs.name || '',
      type: attrs.type || 'model',
      pid: attrs.pid || null,
      pindex: attrs.pindex !== undefined ? parseInt(attrs.pindex, 10) : null,
    };

    if (block.includes('<components')) {
      obj.components = [];
      const cRe = /<component\b([^>]*?)\/?>/g;
      let cm;
      while ((cm = cRe.exec(block))) {
        const a = parseAttrs(cm[1]);
        if (a.objectid) {
          obj.components.push({
            objectid: a.objectid,
            transform: a.transform,
            path: a['p:path'] || a.path || null,
          });
        }
      }
    } else if (block.includes('<mesh')) {
      obj.mesh = parseMeshBlock(block);
    }

    objects.set(id, obj);
  }
  return objects;
}

function scanBuildItems(xml) {
  const m = xml.match(/<build\b[^>]*>([\s\S]*?)<\/build>/);
  if (!m) return [];
  const items = [];
  const re = /<item\b([^>]*)\/?>/g;
  let im;
  while ((im = re.exec(m[1]))) {
    const a = parseAttrs(im[1]);
    if (a.objectid) {
      items.push({
        objectid: a.objectid,
        transform: a.transform,
        path: a['p:path'] || a.path || null,
      });
    }
  }
  return items;
}

function matrixFrom3mfTransform(str) {
  if (!str) return new THREE.Matrix4();
  const v = str.trim().split(/\s+/).map(Number);
  if (v.length < 12) return new THREE.Matrix4();
  return new THREE.Matrix4().set(
    v[0], v[3], v[6], v[9],
    v[1], v[4], v[7], v[10],
    v[2], v[5], v[8], v[11],
    0, 0, 0, 1,
  );
}

function buildGeometryFrom3mfMesh(mesh, palette, baseExtruder, matrix, matGroups, objPid, objPindex) {
  const pos = mesh.positions;
  const idx = mesh.indices;
  const triCount = mesh.tCount;
  const outPos = new Float32Array(triCount * 9);
  const outCol = new Float32Array(triCount * 9);
  const v = new THREE.Vector3();

  let defaultHex = palette[Math.max(0, baseExtruder - 1)] || '#CCCCCC';
  if (objPid && objPindex != null && matGroups.get(objPid)?.[objPindex]) {
    defaultHex = matGroups.get(objPid)[objPindex];
  }
  const defaultRgb = hexToLinearRgb(defaultHex);
  const rgbCache = new Map();
  const getRgb = (hex) => {
    let c = rgbCache.get(hex);
    if (!c) {
      c = hexToLinearRgb(hex);
      rgbCache.set(hex, c);
    }
    return c;
  };

  let hasNonDefaultColor = mesh.painted;

  for (let t = 0; t < triCount; t++) {
    let rgb = defaultRgb;
    const pid = mesh.matPid[t] || objPid;
    const group = pid ? matGroups.get(pid) : null;

    if (mesh.faces[t] > 0 && palette[mesh.faces[t] - 1]) {
      rgb = getRgb(palette[mesh.faces[t] - 1]);
      hasNonDefaultColor = true;
    } else if (group && mesh.matRef[t] > 0 && group[mesh.matRef[t] - 1]) {
      rgb = getRgb(group[mesh.matRef[t] - 1]);
      hasNonDefaultColor = true;
    } else if (palette[baseExtruder - 1]) {
      rgb = getRgb(palette[baseExtruder - 1]);
      hasNonDefaultColor = true;
    }

    for (let k = 0; k < 3; k++) {
      const vi = idx[t * 3 + k];
      v.set(pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]);
      if (matrix) v.applyMatrix4(matrix);
      const o = (t * 3 + k) * 3;
      outPos[o] = v.x;
      outPos[o + 1] = v.y;
      outPos[o + 2] = v.z;
      outCol[o] = rgb[0];
      outCol[o + 1] = rgb[1];
      outCol[o + 2] = rgb[2];
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  const seq = new Uint32Array(triCount * 3);
  for (let i = 0; i < seq.length; i++) seq[i] = i;
  geo.setIndex(new THREE.BufferAttribute(seq, 1));

  geo.userData.hasBakedColor = hasNonDefaultColor;
  geo.userData.baseExtruder = baseExtruder;
  if (mesh.maskId) {
    geo.userData.faceMaskId = mesh.maskId;
    geo.userData.maskTable = mesh.maskTable;
  }
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  return geo;
}

/**
 * Parse a 3MF ArrayBuffer into parts with full color support (paint_color, basematerials, colorgroup, p:path).
 */
export async function parse3MF(buffer, onProgress = () => {}) {
  onProgress('解压 3MF 压缩包...');
  const zip = await JSZip.loadAsync(buffer);

  // Locate root .model file
  let rootPath = '3D/3dmodel.model';
  if (!zip.file(rootPath)) {
    const found = Object.keys(zip.files).find((k) => /\.model$/i.test(k) && !zip.files[k].dir);
    if (!found) throw new Error('3MF 包中未找到 .model 文件');
    rootPath = found;
  }

  const docCache = new Map();
  const loadModelDoc = async (rawPath) => {
    const norm = String(rawPath || rootPath).replace(/^\/+/, '');
    if (docCache.has(norm)) return docCache.get(norm);
    const file = zip.file(norm) || zip.file(Object.keys(zip.files).find((k) => k.toLowerCase() === norm.toLowerCase()));
    if (!file) throw new Error(`3MF 缺少引用的子模型文件: ${norm}`);
    const xml = await file.async('string');
    const doc = {
      path: norm,
      xml,
      objects: scanObjects(xml),
      matGroups: scanColorResources(xml),
      unitScale: modelUnitOf(xml),
      buildItems: scanBuildItems(xml),
    };
    docCache.set(norm, doc);
    return doc;
  };

  const rootDoc = await loadModelDoc(rootPath);
  const palette = await readFilamentPalette(zip);
  const extruders = await readObjectExtruders(zip);
  const bambuSource = await readBambuSource(zip, rootDoc.xml || '');

  // Fallback palette from basematerials / colorgroups if project_settings.config has none
  if (!palette.length) {
    for (const list of rootDoc.matGroups.values()) {
      for (const hex of list) {
        if (!palette.includes(hex)) palette.push(hex);
      }
    }
  }

  const parts = [];
  const rootUnit = rootDoc.unitScale;

  const visit = async (doc, objectId, parentMatrix, inheritedName, inheritedExtruder, depth = 0) => {
    if (depth > 16) return;
    const obj = doc.objects.get(String(objectId));
    if (!obj) return;
    if (obj.type && obj.type !== 'model') return;

    const objName = obj.name || inheritedName || `part_${objectId}`;
    const ext = extruders.get(String(objectId)) || inheritedExtruder || 1;

    if (obj.components && obj.components.length) {
      for (const comp of obj.components) {
        const compDoc = comp.path ? await loadModelDoc(comp.path) : doc;
        const m = parentMatrix.clone().multiply(matrixFrom3mfTransform(comp.transform));
        if (compDoc.unitScale !== doc.unitScale) {
          const s = compDoc.unitScale / doc.unitScale;
          m.multiply(new THREE.Matrix4().makeScale(s, s, s));
        }
        await visit(compDoc, comp.objectid, m, objName, ext, depth + 1);
      }
      return;
    }

    if (obj.mesh) {
      const finalMat = parentMatrix.clone();
      if (rootUnit !== 1) {
        finalMat.premultiply(new THREE.Matrix4().makeScale(rootUnit, rootUnit, rootUnit));
      }
      // Collect any extra colors from sub-doc matGroups into palette if palette is empty
      if (!palette.length) {
        for (const list of doc.matGroups.values()) {
          for (const hex of list) {
            if (!palette.includes(hex)) palette.push(hex);
          }
        }
      }
      const matGroups = doc.matGroups.size > 0 ? doc.matGroups : rootDoc.matGroups;
      const geo = buildGeometryFrom3mfMesh(
        obj.mesh,
        palette,
        ext,
        finalMat,
        matGroups,
        obj.pid,
        obj.pindex,
      );
      parts.push({ name: objName, geometry: geo });
    }
  };

  if (rootDoc.buildItems.length) {
    for (const item of rootDoc.buildItems) {
      const targetDoc = item.path ? await loadModelDoc(item.path) : rootDoc;
      const m = matrixFrom3mfTransform(item.transform);
      await visit(targetDoc, item.objectid, m, '', 1, 0);
    }
  } else {
    for (const [id, obj] of rootDoc.objects) {
      if (obj.mesh) await visit(rootDoc, id, new THREE.Matrix4(), obj.name, 1, 0);
    }
  }

  return {
    parts,
    palette,
    bambuSource,
    unitFixed: true,
    unitScale: 1,
  };
}
