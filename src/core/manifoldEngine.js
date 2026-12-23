import * as THREE from 'three';
import Module from 'manifold-3d';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';

THREE.Mesh.prototype.raycast = acceleratedRaycast;

let wasmModule = null;

/**
 * Initialize manifold-3d WASM once.
 * @param {string} [wasmUrl='./manifold.wasm']
 */
export async function initManifold(wasmUrl = './manifold.wasm') {
  if (wasmModule) return wasmModule;
  const mod = await Module({
    locateFile: (file) => (file.endsWith('.wasm') ? wasmUrl : file),
  });
  mod.setup();
  wasmModule = mod;
  return wasmModule;
}

export function getManifoldWasm() {
  if (!wasmModule) throw new Error('Manifold WASM 尚未初始化');
  return wasmModule;
}

/**
 * RAII resource scope for WASM Manifold / CrossSection / THREE.BufferGeometry objects.
 * Prevents WASM memory leaks on large meshes.
 */
export class GeoScope {
  constructor() {
    this._items = new Set();
  }

  own(obj) {
    if (obj) this._items.add(obj);
    return obj;
  }

  take(obj) {
    if (obj) this._items.delete(obj);
    return obj;
  }

  drop(obj) {
    if (!obj) return;
    this._items.delete(obj);
    safeDispose(obj);
  }

  close() {
    for (const obj of this._items) safeDispose(obj);
    this._items.clear();
  }
}

export function safeDispose(obj) {
  if (!obj) return;
  try {
    if (typeof obj.delete === 'function') obj.delete();
    else if (typeof obj.dispose === 'function') obj.dispose();
  } catch {
    // ignore double-delete
  }
}

/**
 * Build or retrieve cached MeshBVH for a BufferGeometry or Mesh.
 */
export function bvhOf(meshOrGeo) {
  const geo = meshOrGeo?.isBufferGeometry ? meshOrGeo : meshOrGeo?.geometry;
  if (!geo || !geo.attributes?.position) {
    throw new Error('网格缺少顶点数据，无法建立空间索引');
  }
  if (!geo.boundsTree) {
    if (!geo.index) {
      const n = geo.attributes.position.count;
      const idx = new Uint32Array(n);
      for (let i = 0; i < n; i++) idx[i] = i;
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
    }
    // CRITICAL: indirect:true prevents MeshBVH from reordering geo.index in place!
    // Without it, 3MF per-face `paint_color` masks (faceMaskId[t]) get scrambled along spatial BVH splits (e.g. X=0)!
    geo.boundsTree = new MeshBVH(geo, { targetLeafSize: 10, indirect: true });
  }
  return geo.boundsTree;
}

/**
 * Weld vertices within tolerance and filter degenerate triangles.
 */
function weldMeshData(geometry, quantScale = 1e4) {
  const posAttr = geometry.attributes.position;
  const pos = posAttr.array;
  const idx = geometry.index ? geometry.index.array : null;
  const triCount = idx ? Math.floor(idx.length / 3) : Math.floor(posAttr.count / 3);

  const vertMap = new Map();
  const verts = [];
  const tris = [];
  let nextId = 0;

  for (let t = 0; t < triCount; t++) {
    const ids = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const src = idx ? idx[t * 3 + k] : t * 3 + k;
      const x = pos[src * 3];
      const y = pos[src * 3 + 1];
      const z = pos[src * 3 + 2];
      const key = `${Math.round(x * quantScale)},${Math.round(y * quantScale)},${Math.round(z * quantScale)}`;
      let id = vertMap.get(key);
      if (id === undefined) {
        id = nextId++;
        vertMap.set(key, id);
        verts.push(x, y, z);
      }
      ids[k] = id;
    }
    if (ids[0] === ids[1] || ids[1] === ids[2] || ids[0] === ids[2]) continue;
    tris.push(ids[0], ids[1], ids[2]);
  }

  return {
    vertProperties: new Float32Array(verts),
    triVerts: new Uint32Array(tris),
  };
}

/**
 * Convert a Three.js BufferGeometry into a valid closed Manifold solid.
 * Automatically tries exact weld -> progressive weld merge if needed.
 */
export function geoToManifold(geometry) {
  const wasm = getManifoldWasm();
  if (!geometry?.attributes?.position || geometry.attributes.position.count < 3) {
    throw new Error('空网格，无法转为实体');
  }

  const scales = [1e4, 1e3, 200];
  let lastErr = '';

  for (const scale of scales) {
    const { vertProperties, triVerts } = weldMeshData(geometry, scale);
    if (triVerts.length < 12) continue;

    let meshObj = null;
    try {
      meshObj = new wasm.Mesh({
        numProp: 3,
        vertProperties,
        triVerts,
      });
      meshObj.merge();
      const man = new wasm.Manifold(meshObj);
      const status = String(man.status());
      if (status === 'NoError' && man.volume() > 1e-6) {
        return man;
      }
      if (status === 'NoError' && man.volume() < -1e-6) {
        // Inverted normals: flip winding order
        man.delete();
        for (let i = 0; i < triVerts.length; i += 3) {
          const tmp = triVerts[i + 1];
          triVerts[i + 1] = triVerts[i + 2];
          triVerts[i + 2] = tmp;
        }
        const flippedMesh = new wasm.Mesh({ numProp: 3, vertProperties, triVerts });
        flippedMesh.merge();
        const flippedMan = new wasm.Manifold(flippedMesh);
        if (String(flippedMan.status()) === 'NoError' && flippedMan.volume() > 1e-6) {
          return flippedMan;
        }
        lastErr = String(flippedMan.status());
        flippedMan.delete();
      } else {
        lastErr = status;
        man.delete();
      }
    } catch (e) {
      lastErr = e?.message || String(e);
    }
  }

  throw new Error(`网格不是封闭流形，无法进行实体布尔运算 (${lastErr || 'NonManifold'})`);
}

/**
 * Convert a Manifold solid back to an indexed THREE.BufferGeometry.
 */
export function manifoldToGeometry(man) {
  const m = man.getMesh();
  const stride = m.numProp || 3;
  let pos;
  if (stride === 3) {
    pos = new Float32Array(m.vertProperties);
  } else {
    const n = Math.floor(m.vertProperties.length / stride);
    pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = m.vertProperties[i * stride];
      pos[i * 3 + 1] = m.vertProperties[i * stride + 1];
      pos[i * 3 + 2] = m.vertProperties[i * stride + 2];
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(m.triVerts), 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  return geo;
}

/**
 * Safe volume check for Manifold.
 */
export function validVolume(man, label = '布尔运算') {
  if (!man) throw new Error(`${label}返回空结果`);
  const status = String(man.status());
  if (status !== 'NoError') throw new Error(`${label}失败: ${status}`);
  const v = man.volume();
  if (!Number.isFinite(v)) throw new Error(`${label}体积无效`);
  return Math.max(0, v);
}

/**
 * Orthonormal basis (u, v, n) where u x v = n.
 */
export function orthonormalBasis(normal) {
  const n = normal.clone().normalize();
  const ref = Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(ref, n).normalize();
  const v = new THREE.Vector3().crossVectors(n, u).normalize();
  return { u, v, n };
}
