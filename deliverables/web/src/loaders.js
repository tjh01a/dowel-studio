import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { parse3MF } from './threemf.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';

const SUPPORTED = new Set(['stl', 'obj', '3mf', 'glb', 'gltf', 'fbx']);

/* 只取第一行、砍到 200 字：原始错误里常带整段堆栈，塞进提示行会糊成一片 */
function reasonLine(msg) {
  return String(msg == null ? '' : msg).split('\n')[0].trim().slice(0, 200) || '原因不明';
}

/* v2.13：glTF 允许把顶点数据和贴图放在旁边的 .bin / .png 里。
   浏览器只拿到用户拖进来的那一个文件，GLTFLoader 必定失败，
   报出来的是英文堆栈。这里先读 JSON 找出外置引用，直接告诉用户「导成 .glb」。 */
function externalGltfRef(buf) {
  let json = null;
  try { json = JSON.parse(new TextDecoder().decode(buf)); } catch (e) { return null; }
  const lists = [json.buffers || [], json.images || []];
  for (const arr of lists) {
    for (const item of arr) {
      const uri = item && item.uri;
      if (typeof uri === 'string' && uri && !/^data:/i.test(uri)) return uri;
    }
  }
  return null;
}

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
  /* v2.13：每个文件都要留下一个明确结论。
     以前不支持的后缀、空网格、坏文件都是「静默跳过」，用户只看到拖进去没反应。 */
  const diagnostics = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    onProgress(`读取 ${file.name}`, (i + 0.5) / files.length);
    const ext = String(file.name || '').toLowerCase().split('.').pop();
    const base = String(file.name || 'part').replace(/\.[^.]+$/, '');
    const diag = { name: file.name, ext, ok: false, reason: '', meshes: 0, tris: 0 };
    diagnostics.push(diag);

    if (!SUPPORTED.has(ext)) {
      diag.reason = `不支持的格式 .${ext || '(无扩展名)'}（只认 stl / obj / 3mf / glb / gltf / fbx）`;
      onProgress(`跳过 ${file.name}：${diag.reason}`, (i + 1) / files.length);
      continue;
    }

    let buf = null;
    try {
      buf = await file.arrayBuffer();
    } catch (e) {
      diag.reason = `读文件失败：${reasonLine(e && e.message)}`;
      onProgress(`跳过 ${file.name}：${diag.reason}`, (i + 1) / files.length);
      continue;
    }

    if (ext === 'gltf') {
      const ref = externalGltfRef(buf);
      if (ref) {
        diag.reason = `glTF 引用了外部资源「${ref}」，浏览器只读得到你拖进来的这一个文件；` +
          `请在建模软件里导出成 .glb（单文件内嵌）再拖进来`;
        onProgress(`跳过 ${file.name}：引用了外部资源`, (i + 1) / files.length);
        continue;
      }
    }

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
      diag.reason = `解析失败：${reasonLine(e && e.message)}`;
      onProgress(`跳过 ${file.name}：${diag.reason}`, (i + 1) / files.length);
      continue;
    }

    if (!list.length) {
      diag.reason = '文件里没有可用的网格（可能是空文件，或只有点 / 线）';
      onProgress(`跳过 ${file.name}：${diag.reason}`, (i + 1) / files.length);
      continue;
    }

    diag.ok = true;
    diag.meshes = list.length;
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
      diag.tris += geo.index.count / 3;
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
  parts.diagnostics = diagnostics;
  return parts;
}
