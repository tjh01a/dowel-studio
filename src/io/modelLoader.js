import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { parse3MF } from './threemfParser.js';
import { bakeMaterialColorsToGeometry } from '../core/colorSystem.js';

const SUPPORTED_EXT = new Set(['stl', '3mf', 'glb', 'gltf', 'fbx', 'obj']);
export const DEFAULT_TARGET_HEIGHT_MM = 150;

function collectSceneMeshes(root, baseName) {
  const out = [];
  root.updateMatrixWorld(true);
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    const pos = obj.geometry.attributes?.position;
    if (!pos || pos.count < 3) return;

    let geo = obj.geometry.clone();
    geo.applyMatrix4(obj.matrixWorld);
    geo = bakeMaterialColorsToGeometry(obj, geo);

    if (!geo.index) {
      const n = geo.attributes.position.count;
      const idx = new Uint32Array(n);
      for (let i = 0; i < n; i++) idx[i] = i;
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
    }
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    out.push({
      name: obj.name || baseName,
      geometry: geo,
    });
  });
  return out;
}

function checkExternalGltfRef(buf) {
  try {
    const json = JSON.parse(new TextDecoder().decode(buf));
    for (const arr of [json.buffers || [], json.images || []]) {
      for (const item of arr) {
        if (typeof item?.uri === 'string' && item.uri && !/^data:/i.test(item.uri)) {
          return item.uri;
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Parse one or more File/Buffer objects into normalized Z-up millimeter parts.
 * @param {Array<{name: string, arrayBuffer: () => Promise<ArrayBuffer>}>} files
 * @param {(msg: string, progress?: number) => void} [onProgress]
 * @param {{ targetHeightMm?: number | null }} [opts]
 */
export async function loadModelFiles(files, onProgress = () => {}, opts = {}) {
  const parts = [];
  const diagnostics = [];
  let palette = [];
  let bambuSource = null;
  let unitFixed = false;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const name = file.name || `model_${i + 1}`;
    const ext = name.toLowerCase().split('.').pop();
    const baseName = name.replace(/\.[^.]+$/, '');
    const diag = { name, ext, ok: false, reason: '', meshes: 0, tris: 0 };
    diagnostics.push(diag);

    if (!SUPPORTED_EXT.has(ext)) {
      diag.reason = `不支持的格式 .${ext}（支持 stl / 3mf / glb / gltf / fbx / obj）`;
      continue;
    }

    onProgress(`正在读取 ${name}...`, (i + 0.3) / files.length);
    const buf = await file.arrayBuffer();

    if (ext === 'gltf') {
      const extRef = checkExternalGltfRef(buf);
      if (extRef) {
        diag.reason = `glTF 引用了外部文件 ${extRef}，请导出为单文件 .glb 后导入`;
        continue;
      }
    }

    let list = [];
    // FBX / GLB / GLTF are typically Y-up; rotate +90deg around X to match 3D printing Z-up
    const needsUpFix = ext === 'fbx' || ext === 'glb' || ext === 'gltf';

    try {
      if (ext === 'stl') {
        const geo = new STLLoader().parse(buf);
        if (geo.attributes?.position?.count >= 3) {
          list = [{ name: baseName, geometry: geo }];
        }
      } else if (ext === '3mf') {
        const res = await parse3MF(buf, (m) => onProgress(m, (i + 0.6) / files.length));
        list = res.parts;
        if (res.palette?.length) palette = res.palette;
        if (res.bambuSource && !bambuSource) bambuSource = res.bambuSource;
        if (res.unitFixed) unitFixed = true;
      } else if (ext === 'glb' || ext === 'gltf') {
        const gltf = await new Promise((resolve, reject) => {
          new GLTFLoader().parse(buf, '', resolve, reject);
        });
        list = collectSceneMeshes(gltf.scene, baseName);
      } else if (ext === 'fbx') {
        const scene = new FBXLoader().parse(buf, '');
        list = collectSceneMeshes(scene, baseName);
      } else if (ext === 'obj') {
        const text = new TextDecoder().decode(buf);
        const scene = new OBJLoader().parse(text);
        list = collectSceneMeshes(scene, baseName);
      }
    } catch (e) {
      diag.reason = `解析失败：${e?.message || e}`;
      continue;
    }

    if (!list.length) {
      diag.reason = '文件中没有有效三角网格';
      continue;
    }

    const rotX90 = new THREE.Matrix4().makeRotationX(Math.PI / 2);
    diag.ok = true;
    diag.meshes = list.length;

    for (const item of list) {
      const geo = item.geometry;
      if (needsUpFix) geo.applyMatrix4(rotX90);
      if (!geo.index) {
        const n = geo.attributes.position.count;
        const idx = new Uint32Array(n);
        for (let k = 0; k < n; k++) idx[k] = k;
        geo.setIndex(new THREE.BufferAttribute(idx, 1));
      }
      geo.computeVertexNormals();
      geo.computeBoundingBox();
      diag.tris += Math.floor(geo.index.count / 3);
      parts.push(item);
    }
  }

  // Unit normalization (mm) — default normalize total model height to 150mm (15cm)
  const targetHeightMm = opts.targetHeightMm === undefined ? DEFAULT_TARGET_HEIGHT_MM : opts.targetHeightMm;
  let scaleFactor = 1;
  let scaledToHeightMm = null;
  let finalSize = [0, 0, 0];
  if (parts.length) {
    const box = new THREE.Box3();
    for (const p of parts) {
      p.geometry.computeBoundingBox();
      box.union(p.geometry.boundingBox);
    }
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);

    if (targetHeightMm && targetHeightMm > 0) {
      if (size.z > 1e-4) {
        scaleFactor = targetHeightMm / size.z;
        scaledToHeightMm = targetHeightMm;
      } else if (maxDim > 1e-6) {
        scaleFactor = targetHeightMm / maxDim;
        scaledToHeightMm = targetHeightMm;
      }
    } else if (!unitFixed) {
      if (maxDim > 5000) scaleFactor = 0.01;
      else if (maxDim < 10 && maxDim > 1e-6) scaleFactor = 1000;
    }

    if (Math.abs(scaleFactor - 1) > 1e-6) {
      for (const p of parts) {
        p.geometry.scale(scaleFactor, scaleFactor, scaleFactor);
        p.geometry.computeBoundingBox();
      }
    }

    // Drop model onto Z = 0 build plate and center XY around origin
    const afterBox = new THREE.Box3();
    for (const p of parts) {
      p.geometry.computeBoundingBox();
      afterBox.union(p.geometry.boundingBox);
    }
    const cx = (afterBox.min.x + afterBox.max.x) * 0.5;
    const cy = (afterBox.min.y + afterBox.max.y) * 0.5;
    const minZ = afterBox.min.z;
    for (const p of parts) {
      p.geometry.translate(-cx, -cy, -minZ);
      p.geometry.computeBoundingBox();
    }
    finalSize = afterBox.getSize(new THREE.Vector3()).toArray();
  }

  // Deduplicate part names
  const seen = new Map();
  for (const p of parts) {
    const count = (seen.get(p.name) || 0) + 1;
    seen.set(p.name, count);
    if (count > 1) p.name = `${p.name}_${count}`;
  }

  return {
    parts,
    palette,
    bambuSource,
    unitFixed,
    scaleFactor,
    scaledToHeightMm,
    finalSize,
    diagnostics,
  };
}
