import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { parse3MF } from './threemf.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';

function collectMeshes(root, baseName) {
  const out = [];
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const src = o.geometry.attributes.position;
    if (!src || src.count < 3) return;   // 先检查，避免给空网格白 clone 一份
    const geo = o.geometry.clone();
    geo.applyMatrix4(o.matrixWorld);
    if (!geo.attributes.position || geo.attributes.position.count < 3) return;
    if (!geo.index) {
      const n = geo.attributes.position.count;
      const idx = new Uint32Array(n);
      for (let i = 0; i < n; i++) idx[i] = i;
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
    }
    geo.computeVertexNormals();
    out.push({ name: o.name || baseName, geometry: geo });
  });
  return out;
}

export async function parseFiles(files, onProgress = () => {}) {
  const parts = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    onProgress(`读取 ${file.name}`, (i + 0.5) / files.length);
    const ext = file.name.toLowerCase().split('.').pop();
    const buf = await file.arrayBuffer();
    const base = file.name.replace(/\.[^.]+$/, '');
    let list = [];
    const upFix = (ext === 'fbx' || ext === 'glb' || ext === 'gltf');
    try {
      if (ext === 'stl') {
        const geo = new STLLoader().parse(buf);
        if (geo.attributes.position) list = [{ name: base, geometry: geo }];
      } else if (ext === 'obj') {
        const text = new TextDecoder().decode(buf);
        list = collectMeshes(new OBJLoader().parse(text), base);
      } else if (ext === '3mf') {
        // 自写解析器：保留逐面颜色，避免 DOMParser 在大文件上爆内存
        const res = await parse3MF(buf, (m) => onProgress(m), {});
        list = res.parts;
        if (res.palette && res.palette.length) parts.palette = res.palette;
        if (res.unitFixed) { parts.unitFixed = true; parts.unitScale = res.unitScale; }
      } else if (ext === 'glb' || ext === 'gltf') {
        const gltf = await new Promise((resolve, reject) => {
          new GLTFLoader().parse(buf, '', resolve, reject);
        });
        list = collectMeshes(gltf.scene, base);
      } else if (ext === 'fbx') {
        list = collectMeshes(new FBXLoader().parse(buf, ''), base);
      }
    } catch (e) {
      console.error('parse failed', file.name, e);
      onProgress(`跳过 ${file.name}：${e.message}`, (i + 1) / files.length);
      continue;
    }
    for (const item of list) {
      const geo = item.geometry;
      if (!geo.attributes.position) continue;
      if (upFix) geo.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI / 2));
      if (!geo.index) {
        const n = geo.attributes.position.count;
        const idx = new Uint32Array(n);
        for (let k = 0; k < n; k++) idx[k] = k;
        geo.setIndex(new THREE.BufferAttribute(idx, 1));
      }
      geo.computeBoundingBox();
      parts.push(item);
    }
    onProgress(`已加载 ${file.name}`, (i + 1) / files.length);
  }
  // 单位归一化：3MF 已按 unit + build transform 换算成 mm；FBX/GLB 仍用包围盒兜底
  let scale = 1;
  if (parts.unitFixed) {
    scale = parts.unitScale || 1;
  } else if (parts.length) {
    const box = new THREE.Box3();
    for (const p of parts) { p.geometry.computeBoundingBox(); box.union(p.geometry.boundingBox); }
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    if (maxDim > 5000) scale = 0.01;
    else if (maxDim < 10) scale = 1000;
    if (scale !== 1) {
      for (const p of parts) {
        p.geometry.scale(scale, scale, scale);
        p.geometry.computeBoundingBox();
      }
    }
  }
  parts.scaleFactor = parts.unitFixed ? 1 : scale;
  parts.unitFixed = !!parts.unitFixed;

  // 重名处理
  const seen = {};
  for (const p of parts) {
    seen[p.name] = (seen[p.name] || 0) + 1;
    if (seen[p.name] > 1) p.name = `${p.name}_${seen[p.name]}`;
  }
  return parts;
}
