import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import Module from 'manifold-3d';

let wasm = null;

export async function initManifold(wasmUrl = './manifold.wasm') {
  wasm = await Module({ locateFile: () => wasmUrl });
  wasm.setup();
  return wasm;
}

/* ---------------------------------------------------------------- 数学 */
export function jacobiEigen3(m) {
  const A = [m[0].slice(), m[1].slice(), m[2].slice()];
  const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let iter = 0; iter < 32; iter++) {
    let p = 0, q = 1, max = Math.abs(A[0][1]);
    if (Math.abs(A[0][2]) > max) { p = 0; q = 2; max = Math.abs(A[0][2]); }
    if (Math.abs(A[1][2]) > max) { p = 1; q = 2; max = Math.abs(A[1][2]); }
    if (max < 1e-10) break;
    const theta = 0.5 * Math.atan2(2 * A[p][q], A[q][q] - A[p][p]);
    const c = Math.cos(theta), s = Math.sin(theta);
    const app = A[p][p], aqq = A[q][q], apq = A[p][q];
    A[p][p] = c * c * app - 2 * s * c * apq + s * s * aqq;
    A[q][q] = s * s * app + 2 * s * c * apq + c * c * aqq;
    A[p][q] = A[q][p] = 0;
    for (let k = 0; k < 3; k++) {
      if (k !== p && k !== q) {
        const akp = A[k][p], akq = A[k][q];
        A[k][p] = A[p][k] = c * akp - s * akq;
        A[k][q] = A[q][k] = s * akp + c * akq;
      }
      const vkp = V[k][p], vkq = V[k][q];
      V[k][p] = c * vkp - s * vkq;
      V[k][q] = s * vkp + c * vkq;
    }
  }
  return {
    values: [A[0][0], A[1][1], A[2][2]],
    vectors: [
      new THREE.Vector3(V[0][0], V[1][0], V[2][0]),
      new THREE.Vector3(V[0][1], V[1][1], V[2][1]),
      new THREE.Vector3(V[0][2], V[1][2], V[2][2]),
    ],
  };
}

function hull2d(uv) {
  const pts = uv.map(p => [p.x, p.y]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const uniq = [];
  for (const p of pts) {
    if (!uniq.length || Math.abs(p[0] - uniq[uniq.length - 1][0]) > 1e-6 || Math.abs(p[1] - uniq[uniq.length - 1][1]) > 1e-6) uniq.push(p);
  }
  if (uniq.length < 3) return [];
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const p of uniq) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop();
    lo.push(p);
  }
  const up = [];
  for (let i = uniq.length - 1; i >= 0; i--) {
    const p = uniq[i];
    while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop();
    up.push(p);
  }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

function polyArea(h) {
  if (h.length < 3) return 0;
  let s = 0;
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) * 0.5;
}

export function insidePoly(x, y, h) {
  let inside = false;
  for (let i = 0, j = h.length - 1; i < h.length; j = i++) {
    const xi = h[i][0], yi = h[i][1], xj = h[j][0], yj = h[j][1];
    if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi)) inside = !inside;
  }
  return inside;
}

export function distToPoly(x, y, h) {
  let best = 1e9;
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy + 1e-12)));
    best = Math.min(best, Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy)));
  }
  return best;
}

/* ---------------------------------------------------------------- 接触与平面 */
export function buildBVH(geometry) {
  return new MeshBVH(geometry);
}

export function analyzeContact(meshA, meshB, tol = 0.8, maxSamples = 3000) {
  const bvhB = buildBVH(meshB.geometry);
  const pos = meshA.geometry.attributes.position;
  const step = Math.max(1, Math.floor(pos.count / maxSamples));
  const target = new THREE.Vector3();
  const pts = [];
  for (let i = 0; i < pos.count; i += step) {
    const p = new THREE.Vector3().fromBufferAttribute(pos, i);
    const hit = bvhB.closestPointToPoint(p, target);
    if (hit && hit.distance < tol) pts.push(p.clone());
  }
  if (pts.length < 30) return null;

  const c = new THREE.Vector3();
  for (const p of pts) c.add(p);
  c.multiplyScalar(1 / pts.length);

  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (const p of pts) {
    const dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z;
    xx += dx * dx; xy += dx * dy; xz += dx * dz;
    yy += dy * dy; yz += dy * dz; zz += dz * dz;
  }
  const n0 = pts.length;
  const eig = jacobiEigen3([[xx / n0, xy / n0, xz / n0], [xy / n0, yy / n0, yz / n0], [xz / n0, yz / n0, zz / n0]]);
  const order = [0, 1, 2].sort((i, j) => eig.values[i] - eig.values[j]);
  let n = eig.vectors[order[0]].clone().normalize();
  const u = eig.vectors[order[2]].clone().normalize();
  const v = eig.vectors[order[1]].clone().normalize();

  // 法线由 A 指向 B
  const ca = new THREE.Vector3(), cb = new THREE.Vector3();
  meshA.geometry.computeBoundingBox();
  meshB.geometry.computeBoundingBox();
  meshA.geometry.boundingBox.getCenter(ca);
  meshB.geometry.boundingBox.getCenter(cb);
  if (n.dot(cb.clone().sub(ca)) < 0) n.negate();

  let rms = 0;
  for (const p of pts) {
    const d = p.clone().sub(c).dot(n);
    rms += d * d;
  }
  rms = Math.sqrt(rms / pts.length);

  const uv = pts.map(p => {
    const d = p.clone().sub(c);
    return { x: d.dot(u), y: d.dot(v) };
  });
  const hull = hull2d(uv);

  return { count: pts.length, center: c, normal: n, u, v, rms, area: polyArea(hull), hull };
}

/* ---------------------------------------------------------------- 射线工具 */
const FAR = 1200;
const bvhCache = new WeakMap();

export function bvhOf(mesh) {
  const g = mesh.geometry;
  let b = bvhCache.get(g);
  if (!b) { b = new MeshBVH(g); bvhCache.set(g, b); }
  return b;
}

function hitsFrom(bvh, origin, dir) {
  const ray = new THREE.Ray(origin.clone(), dir.clone().normalize());
  const hits = bvh.raycast(ray, THREE.DoubleSide, 0, FAR * 2) || [];
  hits.sort((a, b) => a.distance - b.distance);
  // 射线打在三角剖分的公共边/顶点上会返回两个同距离命中，
  // 不去重的话 tA/tB 会算出 0，被误判成“太薄”
  const out = [];
  for (const h of hits) {
    if (!out.length || h.distance - out[out.length - 1].distance > 1e-3) out.push(h);
  }
  return out;
}

/* 沿销钉轴线探测两件的真实表面。
   aA / aB：A、B 表面相对接口平面 p 的有符号距离（沿 n 为正）。
   gap = aB - aA：>0 表示有缝，<0 表示两件互穿。
   tA / tB：该轴线上材料的实际厚度。 */
export function probeAxis(bvhA, bvhB, p, n) {
  const hA = hitsFrom(bvhA, p.clone().addScaledVector(n, FAR), n.clone().negate());
  const hB = hitsFrom(bvhB, p.clone().addScaledVector(n, -FAR), n.clone());
  // A 从 +n 侧打向 -n：命中点坐标 = FAR - d
  const aA = hA.length ? FAR - hA[0].distance : null;
  // B 从 -n 侧打向 +n：命中点坐标 = d - FAR
  const aB = hB.length ? hB[0].distance - FAR : null;
  const tA = hA.length > 1 ? hA[1].distance - hA[0].distance : null;
  const tB = hB.length > 1 ? hB[1].distance - hB[0].distance : null;
  return {
    aA, aB, tA, tB,
    gap: (aA !== null && aB !== null) ? aB - aA : null,
    sA: aA === null ? null : p.clone().addScaledVector(n, aA),
    sB: aB === null ? null : p.clone().addScaledVector(n, aB),
  };
}

function lateralOk(bvh, p, n, u, v, r, sign, depthMid) {
  const base = p.clone().addScaledVector(n, sign * Math.min(depthMid, 1.5));
  for (let k = 0; k < 8; k++) {
    const ang = k * Math.PI / 4;
    const d = u.clone().multiplyScalar(Math.cos(ang)).addScaledVector(v, Math.sin(ang)).normalize();
    const hits = hitsFrom(bvh, base.clone().addScaledVector(d, r + 0.4), d.clone().negate());
    if (hits.length && hits[0].distance < 0.5) return false;
  }
  return true;
}

/* 单根销钉的完整方案：两孔的实际深度、销钉的实际起止点 */
export function planPeg(bvhA, bvhB, p, n, params) {
  const { size, sizeTol, depth, depthTol } = params;
  const probe = probeAxis(bvhA, bvhB, p, n);
  if (probe.aA === null || probe.aB === null) return { ok: false, reason: '轴线上找不到两件的表面' };
  const wall = Math.min(1.4, Math.max(0.9, size * 0.45));
  if (!(probe.tA > wall + 0.6)) return { ok: false, reason: 'A 件在这个位置太薄' };
  if (!(probe.tB > wall + 0.6)) return { ok: false, reason: 'B 件在这个位置太薄' };
  const wantHole = depth + depthTol;
  const holeA = Math.min(wantHole, Math.max(0.6, probe.tA - wall));
  const holeB = Math.min(wantHole, Math.max(0.6, probe.tB - wall));
  const clear = Math.min(Math.max(depthTol, 0.05), 0.3);
  const aEnd = probe.aA - (holeA - clear);
  const bEnd = probe.aB + (holeB - clear);
  const len = bEnd - aEnd;
  if (!(len > 0.8)) return { ok: false, reason: '两件相距太远，销钉连不上' };
  return {
    ok: true, probe, holeA, holeB, len,
    r: size / 2, hr: size / 2 + sizeTol / 2,
    aEnd, bEnd, clear,
    limited: holeA < wantHole - 1e-6 || holeB < wantHole - 1e-6,
  };
}

/* 布点：默认就一根，放在接触面圆心；圆心放不下时向外螺旋找最近的可放点 */
export function placePegs(meshA, meshB, info, d, L, count, tol) {
  const r = d / 2;
  const n = info.normal, u = info.u, v = info.v, c = info.center, hull = info.hull;
  if (hull.length < 3) return [];
  const bvhA = bvhOf(meshA), bvhB = bvhOf(meshB);
  const params = {
    size: d, depth: L,
    sizeTol: tol && tol.sizeTol != null ? tol.sizeTol : 0.2,
    depthTol: tol && tol.depthTol != null ? tol.depthTol : 0.1,
  };
  const margin = r + 0.9;

  const valid = (p) => {
    const uv = { x: p.clone().sub(c).dot(u), y: p.clone().sub(c).dot(v) };
    if (!insidePoly(uv.x, uv.y, hull)) return false;
    if (distToPoly(uv.x, uv.y, hull) < margin) return false;
    const plan = planPeg(bvhA, bvhB, p, n, params);
    if (!plan.ok) return false;
    if (Math.abs(plan.probe.gap) > 2.5) return false;
    if (!lateralOk(bvhA, plan.probe.sA, n, u, v, r, -1, L * 0.5)) return false;
    if (!lateralOk(bvhB, plan.probe.sB, n, u, v, r, 1, L * 0.5)) return false;
    return true;
  };

  // 1) 圆心
  if (valid(c)) return [{ p: c.clone(), edge: 999 }];
  // 2) 由内向外找最近的可放点
  for (let rr = 0.4; rr <= 10; rr += 0.4) {
    for (let k = 0; k < 16; k++) {
      const a = k * Math.PI / 8;
      const p = c.clone().addScaledVector(u, Math.cos(a) * rr).addScaledVector(v, Math.sin(a) * rr);
      if (valid(p)) return [{ p, edge: 999 - rr }];
    }
  }
  // 3) 兜底：凸包内离圆心最近的采样点
  let best = null, bestD = Infinity;
  const us = hull.map(q => q[0]), vs = hull.map(q => q[1]);
  for (let x = Math.min(...us); x <= Math.max(...us); x += 0.5) {
    for (let y = Math.min(...vs); y <= Math.max(...vs); y += 0.5) {
      if (!insidePoly(x, y, hull)) continue;
      if (distToPoly(x, y, hull) < margin) continue;
      const dd = x * x + y * y;
      if (dd >= bestD) continue;
      const p = c.clone().addScaledVector(u, x).addScaledVector(v, y);
      if (!valid(p)) continue;
      bestD = dd; best = { p, edge: 0 };
    }
  }
  return best ? [best] : [];
}

/* ---------------------------------------------------------------- Manifold */
export function geoToManifold(geometry) {
  const pos = geometry.attributes.position.array;
  let triVerts;
  if (geometry.index) triVerts = new Uint32Array(geometry.index.array);
  else {
    triVerts = new Uint32Array(pos.length / 3);
    for (let i = 0; i < triVerts.length; i++) triVerts[i] = i;
  }
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts });
  mesh.merge();
  const man = new wasm.Manifold(mesh);
  const status = man.status();
  if (String(status) !== 'NoError') {
    man.delete();
    throw new Error('网格不是封闭实体（manifold status ' + status + '），请先修复破面/非流形边');
  }
  return man;
}

/* Manifold 缓存：200 万面模型每次 geoToManifold 要 ~1.8 s，
   预览/切割反复重建会卡死主线程。Manifold 的布尔运算都是不可变的（返回新对象），
   所以同一个 geometry 可以安全复用。只保留一份，换几何时释放旧的。 */
let manCache = { geo: null, man: null };
export function clearManifoldCache() {
  if (manCache.man) { try { manCache.man.delete(); } catch (e) { /* ignore */ } }
  manCache = { geo: null, man: null };
}
export function manifoldOf(geometry) {
  if (manCache.geo === geometry && manCache.man) return manCache.man;
  clearManifoldCache();
  const man = geoToManifold(geometry);
  manCache = { geo: geometry, man };
  return man;
}

/* 布尔后把原网格的颜色搬到新网格上：每个输出面取最近原面的颜色。
   输出改为非索引几何，避免相邻面颜色互相污染。 */
export function transferColors(geo, srcMesh) {
  const src = srcMesh && srcMesh.geometry;
  if (!src || !src.attributes.position) return geo;
  const srcMask = src.userData && src.userData.faceMaskId;
  if (!src.attributes.color && !srcMask) return geo;
  if (!geo.index) return geo;
  const bvh = bvhOf(srcMesh);
  const idx = geo.index.array, pos = geo.attributes.position.array;
  const tri = idx.length / 3;
  const outPos = new Float32Array(tri * 9);
  const outCol = new Float32Array(tri * 9);
  const outMask = srcMask ? new Uint32Array(tri) : null;
  const srcTable = (src.userData.maskTable || ['']).slice();
  const table = srcMask ? srcTable : null;
  const tableMap = table ? new Map(table.map((s, i) => [s, i])) : null;
  const internMask = (str) => {
    if (!table) return 0;
    let id = tableMap.get(str);
    if (id === undefined) { id = table.length; table.push(str); tableMap.set(str, id); }
    return id;
  };
  // 新生成的面（孔壁/切面）不复制长掩码（那是三角形内的细分编码），
  // 只保留它所属的耗材号，避免语义错位
  const flatten = (str) => {
    for (let i = str.length - 1; i >= 0; i--) {
      const v = parseInt(str[i], 16);
      if (v) return (v & -v).toString(16).toUpperCase();
    }
    return '';
  };
  const sc = src.attributes.color ? src.attributes.color.array : null;
  const sIdx = src.index ? src.index.array : null;
  const c = new THREE.Vector3(), hitP = new THREE.Vector3();

  for (let i = 0; i < tri; i++) {
    const a = idx[i * 3] * 3, b = idx[i * 3 + 1] * 3, d = idx[i * 3 + 2] * 3;
    c.set((pos[a] + pos[b] + pos[d]) / 3, (pos[a + 1] + pos[b + 1] + pos[d + 1]) / 3, (pos[a + 2] + pos[b + 2] + pos[d + 2]) / 3);
    const hit = bvh.closestPointToPoint(c, hitP);
    let r = 0.72, g = 0.72, bl = 0.72;
    if (hit && hit.faceIndex != null) {
      const f = hit.faceIndex;
      if (outMask) {
        let s = srcTable[srcMask[f]] || '';
        if (hit.distance > 0.02) s = flatten(s);
        outMask[i] = internMask(s);
      }
      if (sc) {
        let i0, i1, i2;
        if (sIdx) { i0 = sIdx[f * 3]; i1 = sIdx[f * 3 + 1]; i2 = sIdx[f * 3 + 2]; }
        else { i0 = f * 3; i1 = f * 3 + 1; i2 = f * 3 + 2; }
        r = (sc[i0 * 3] + sc[i1 * 3] + sc[i2 * 3]) / 3;
        g = (sc[i0 * 3 + 1] + sc[i1 * 3 + 1] + sc[i2 * 3 + 1]) / 3;
        bl = (sc[i0 * 3 + 2] + sc[i1 * 3 + 2] + sc[i2 * 3 + 2]) / 3;
      }
    }
    for (let k = 0; k < 3; k++) {
      const o = i * 9 + k * 3;
      const vi = idx[i * 3 + k] * 3;
      outPos[o] = pos[vi]; outPos[o + 1] = pos[vi + 1]; outPos[o + 2] = pos[vi + 2];
      outCol[o] = r; outCol[o + 1] = g; outCol[o + 2] = bl;
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  out.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  if (outMask) {
    out.userData.faceMaskId = outMask;
    out.userData.maskTable = table;
  }
  if (src.userData.baseExtruder) out.userData.baseExtruder = src.userData.baseExtruder;
  const seq = new Uint32Array(tri * 3);
  for (let i = 0; i < seq.length; i++) seq[i] = i;
  out.setIndex(new THREE.BufferAttribute(seq, 1));
  out.computeVertexNormals();
  return out;
}

function manifoldToGeometry(man) {
  const m = man.getMesh();
  const stride = m.numProp;
  let pos;
  if (stride === 3) pos = new Float32Array(m.vertProperties);
  else {
    const n = m.vertProperties.length / stride;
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
  return geo;
}

function segmentsFor(shape) {
  if (shape === 'square') return 4;
  if (shape === 'hex') return 6;
  if (shape === 'triangle') return 3;
  return 32;
}

function cylinder(radius, height, segments, base, axis, angle = 0) {
  const c = wasm.Manifold.cylinder(height, radius, radius, segments, false);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis.clone().normalize());
  if (angle) q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle));
  const m = new THREE.Matrix4().compose(base, q, new THREE.Vector3(1, 1, 1));
  const out = c.transform(m.elements);
  c.delete();
  return out;
}

function frustum(rLow, rHigh, height, segments, base, axis) {
  const c = wasm.Manifold.cylinder(height, rLow, rHigh, segments, false);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis.clone().normalize());
  const m = new THREE.Matrix4().compose(base, q, new THREE.Vector3(1, 1, 1));
  const out = c.transform(m.elements);
  c.delete();
  return out;
}

/* ---------------------------------------------------------------- 切面 */
/* 用户微调后的切面法线：在接口平均法线基础上绕 u/v 各倾斜 */
export function cutNormal(info, params) {
  const tu = params.cutTiltU || 0;
  const tv = params.cutTiltV || 0;
  const n = info.normal.clone();
  if (!tu && !tv) return n;
  const q1 = new THREE.Quaternion().setFromAxisAngle(info.u, THREE.MathUtils.degToRad(tu));
  const q2 = new THREE.Quaternion().setFromAxisAngle(info.v, THREE.MathUtils.degToRad(tv));
  return n.applyQuaternion(q1).applyQuaternion(q2).normalize();
}

/* 平面切割刀：方柱 ∩ 半空间，只在接口附近切出一个平面 */
function planeCutter(center, u, v, n, d, size, keepAbove, depth) {
  const W = Math.max(3, size);
  const D = Math.max(depth, W * 3);
  const basis = new THREE.Matrix4().makeBasis(u, v, n);
  basis.setPosition(center);
  const cube = wasm.Manifold.cube([W, W, D], true);
  const box = cube.transform(basis.elements);
  cube.delete();
  const cut = keepAbove
    ? box.trimByPlane([n.x, n.y, n.z], d)
    : box.trimByPlane([-n.x, -n.y, -n.z], -d);
  box.delete();
  return cut;
}

/* ---------------------------------------------------------------- 整件切割 */
/* 用一个平面把整块模型切成两半，并留出配合间隙。
   normal 指向 B 侧；返回 { geoA（下）, geoB（上）, area } */
export function splitSolid(mesh, normal, point, clearance = 0.2) {
  const n = normal.clone().normalize();
  const d = point.dot(n);
  const c = Math.max(0, clearance) / 2;
  const man = geoToManifold(mesh.geometry);

  const lo = man.splitByPlane([n.x, n.y, n.z], d - c);
  if (!lo || !lo[0] || !lo[1]) { man.delete(); throw new Error('切面没有穿过模型，换个位置再试'); }
  const hi = man.splitByPlane([n.x, n.y, n.z], d + c);
  if (!hi || !hi[0] || !hi[1]) {
    lo.forEach(m => m && m.delete()); man.delete();
    throw new Error('切面没有穿过模型，换个位置再试');
  }
  const [aboveLo, belowLo] = lo;     // 上、下
  const [aboveHi, belowHi] = hi;
  const A = belowLo;                 // 下半，切面在 d-c
  const B = aboveHi;                 // 上半，切面在 d+c
  for (const m of [aboveLo, belowHi]) { try { m.delete(); } catch (e) {} }
  try { man.delete(); } catch (e) {}

  const volA = A.volume(), volB = B.volume();
  if (volA < 1 || volB < 1) {
    A.delete(); B.delete();
    throw new Error('切开后有一块几乎没有体积，换个位置再试');
  }
  const colored = !!mesh.geometry.attributes.color;
  let geoA = manifoldToGeometry(A);
  let geoB = manifoldToGeometry(B);
  if (colored) {
    geoA = transferColors(geoA, mesh);
    geoB = transferColors(geoB, mesh);
  }
  const area = Math.min(volA, volB) ** (2 / 3) * 4;
  A.delete(); B.delete();
  return { geoA, geoB, volA, volB, area };
}

/* ---------------------------------------------------------------- 互嵌修复 */
// 26 个方向（面心/棱中/角），用「平移副本取并集」精确等于与 26 点多面体的闵可夫斯基和
const EXPAND_DIRS = (() => {
  const d = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
    if (!x && !y && !z) continue;
    const l = Math.hypot(x, y, z);
    d.push([x / l, y / l, z / l]);
  }
  return d;
})();

/* 间隙工具：以接触中心为心放大 (1 + c/R)，再沿法线平移 c。
   dir=+1 用于刻 B（工具是 A，朝 +n 推向 B）；dir=-1 用于刻 A（工具是 B，朝 -n 推向 A）。
   对近似平面的接口，等效于把工具表面整体外推 c；只需两次变换，毫秒级。 */
export function clearanceTool(man, n, center, c, R, dir = 1) {
  const k = 1 + c / Math.max(R, 0.5);
  const p = [center.x, center.y, center.z];
  let out = man.translate([-p[0], -p[1], -p[2]]);
  const sc = out.scale([k, k, k]);
  out.delete(); out = sc;
  const back = out.translate(p);
  out.delete(); out = back;
  const moved = out.translate([n.x * c * dir, n.y * c * dir, n.z * c * dir]);
  out.delete();
  return moved;
}

/* 两件在装配位置的互嵌体积（>0 说明打印后装不进去） */
export function measureOverlap(meshA, meshB) {
  let A, B;
  try {
    A = geoToManifold(meshA.geometry);
    B = geoToManifold(meshB.geometry);
  } catch (e) {
    if (A) A.delete();
    if (B) B.delete();
    return null;
  }
  const inter = A.intersect(B);
  if (String(inter.status()) !== 'NoError') {
    inter.delete(); A.delete(); B.delete();
    return null;
  }
  const v = inter.volume();
  inter.delete(); A.delete(); B.delete();
  return v;
}

/* ---------------------------------------------------------------- 切削预览 */
/* 返回即将被切掉的体积（只用于显示，不改零件）：
   - 消除互嵌：被刻那一件与"外扩后的另一件"的交集
   - 平面切割：A 被切掉的 +n 侧、B 被切掉的 -n 侧 */
export function previewCarve(meshA, meshB, info, params) {
  const n = cutNormal(info, params);
  let A, B;
  try {
    A = geoToManifold(meshA.geometry);
    B = geoToManifold(meshB.geometry);
  } catch (e) {
    return { items: [], error: e.message };
  }
  const items = [];
  const push = (man, kind) => {
    if (!man) return;
    try {
      if (String(man.status()) !== 'NoError') return;   // 交给 finally 统一 delete（delete 不幂等）
      const v = man.volume();
      if (v > 0.05) items.push({ geo: manifoldToGeometry(man), volume: v, kind });
    } finally {
      man.delete();
    }
  };

  try {
    if (params.cutMode === 'plane') {
      const size = Math.max(3, params.cutSize || 16);
      const point = info.center.clone().addScaledVector(info.normal, params.cutOffset || 0);
      const d = point.dot(n);
      const c = Math.max(0, Math.min(1, params.clearance ?? 0.2));
      const cA = planeCutter(point, info.u, info.v, n, d, size, true, size * 4);
      push(A.intersect(cA), 'A');
      cA.delete();
      const cB = planeCutter(point, info.u, info.v, n, d + c, size, false, size * 4);
      push(B.intersect(cB), 'B');
      cB.delete();
      const vol = items.reduce((s, it) => s + it.volume, 0);
      return { items, mode: 'plane', volume: vol };
    }

    if (params.clearInterference) {
      const c = Math.max(0, Math.min(1, params.clearance ?? 0.2));
      const side = params.carveSide === 'A' ? 'A' : 'B';
      let R = 4;
      if (info.hull && info.hull.length) {
        for (const [hx, hy] of info.hull) R = Math.max(R, Math.hypot(hx, hy));
      }
      const tool = clearanceTool(side === 'B' ? A : B, n, info.center, c, R, side === 'B' ? 1 : -1);
      const removed = (side === 'B' ? B : A).intersect(tool);
      tool.delete();
      push(removed, side);
      const vol = items.reduce((s, it) => s + it.volume, 0);
      return { items, mode: 'carve', side, volume: vol };
    }

    return { items, mode: 'none', volume: 0 };
  } catch (e) {
    items.forEach(it => it.geo.dispose());
    return { items: [], error: e.message };
  } finally {
    A.delete();
    B.delete();
  }
}

/* ---------------------------------------------------------------- 生成 */
export function generate(meshA, meshB, info, params) {
  const { type, style, shape, depth, size, depthTol, sizeTol, count } = params;
  const seg = segmentsFor(shape);
  const n = cutNormal(info, params);

  const picked = (params.positions && params.positions.length)
    ? params.positions.map(p => ({ p: p.clone() }))
    : placePegs(meshA, meshB, info, size, depth, count, { sizeTol, depthTol });

  let A = geoToManifold(meshA.geometry);
  let B = geoToManifold(meshB.geometry);

  const clearance0 = Math.max(0, Math.min(1, params.clearance ?? 0.2));
  let cutApplied = false, cutArea = 0;

  // ① 平面切割：用可调的小平面把两件在接口处切平（两边都是平面）
  if (params.cutMode === 'plane') {
    const size = Math.max(3, params.cutSize || 16);
    const point = info.center.clone().addScaledVector(info.normal, params.cutOffset || 0);
    const d = point.dot(n);
    const cA = planeCutter(point, info.u, info.v, n, d, size, true, size * 4);
    const nA = A.subtract(cA);
    cA.delete();
    if (String(nA.status()) !== 'NoError') {
      const st = nA.status(); nA.delete(); A.delete(); B.delete();
      throw new Error('平面切割失败（' + st + '），把切面调小或挪一下位置再试。');
    }
    const cB = planeCutter(point, info.u, info.v, n, d + clearance0, size, false, size * 4);
    const nB = B.subtract(cB);
    cB.delete();
    if (String(nB.status()) !== 'NoError') {
      const st = nB.status(); nB.delete(); nA.delete(); A.delete(); B.delete();
      throw new Error('平面切割失败（' + st + '），把切面调小或挪一下位置再试。');
    }
    A.delete(); B.delete();
    A = nA; B = nB;
    cutApplied = true;
    cutArea = size * size;
  }

  // ② 修互嵌：一件减去另一件（外扩 c），得到能真正对插的配合面
  let overlapBefore = 0, carved = 0, clearance = clearance0;
  if (params.clearInterference && !cutApplied) {
    const side = params.carveSide === 'A' ? 'A' : 'B';
    const inter = A.intersect(B);
    overlapBefore = inter.volume();
    inter.delete();
    const vBefore = (side === 'B' ? B : A).volume();
    let R = 4;
    if (info.hull && info.hull.length) {
      for (const [hx, hy] of info.hull) R = Math.max(R, Math.hypot(hx, hy));
    }
    const tool = clearanceTool(side === 'B' ? A : B, n, info.center, clearance, R, side === 'B' ? 1 : -1);
    const target = side === 'B' ? B : A;
    const next = target.subtract(tool);
    tool.delete();
    if (String(next.status()) !== 'NoError') {
      const st = next.status(); next.delete(); A.delete(); B.delete();
      throw new Error('消除互嵌失败（' + st + '），可以把间隙改小一点再试。');
    }
    const vAfter = next.volume();
    carved = Math.max(0, vBefore - vAfter);
    target.delete();
    if (side === 'B') B = next; else A = next;
  }

  // ③ 用修复后的几何重新量孔位（表面已经移开 c）
  const geoAtmp = manifoldToGeometry(A);
  const geoBtmp = manifoldToGeometry(B);
  const bvhA = bvhOf({ geometry: geoAtmp });
  const bvhB = bvhOf({ geometry: geoBtmp });

  const plans = [];
  const rejected = [];
  for (const { p } of picked) {
    const plan = planPeg(bvhA, bvhB, p, n, params);
    if (plan.ok) plans.push({ p, plan }); else rejected.push(plan.reason);
  }
  if (!plans.length) {
    A.delete(); B.delete();
    throw new Error('这个位置切不出销钉：' + (rejected[0] || '接触面太小') +
      '。试试换位置、减小直径或深度。');
  }
  // ④ 逐个挖孔：只有两侧都成功的孔位才生成销钉，避免“有销无孔”
  const kept = [];
  let Ah = A, Bh = B;
  const nseg = segmentsFor(shape);
  const shift = Math.PI / Math.max(3, nseg);

  for (const { p, plan } of plans) {
    const aA = plan.probe.aA, aB = plan.probe.aB;
    const mkA = (mode) => cylinder(plan.hr, plan.holeA + 0.6,
      mode === 2 ? 32 : nseg, p.clone().addScaledVector(n, aA + 0.6),
      n.clone().negate(), mode === 1 ? shift : 0);
    const mkB = (mode) => cylinder(plan.hr, plan.holeB + 0.6,
      mode === 2 ? 32 : nseg, p.clone().addScaledVector(n, aB - 0.6),
      n.clone(), mode === 1 ? shift : 0);

    const trySub = (acc, maker) => {
      for (const mode of [0, 1, 2]) {
        const tool = maker(mode);
        if (String(tool.status()) !== 'NoError') { tool.delete(); continue; }
        const out = acc.subtract(tool);
        tool.delete();
        if (String(out.status()) === 'NoError') return out;
        out.delete();
      }
      return null;
    };

    const nextA = trySub(Ah, mkA);
    if (!nextA) { rejected.push('A 件布尔失败（已跳过该位置）'); continue; }
    // 插销（plug）只在 A 挖孔，B 上直接长销，不能再给 B 挖孔
    const nextB = type === 'plug' ? Bh : trySub(Bh, mkB);
    if (!nextB) { nextA.delete(); rejected.push('B 件布尔失败（已跳过该位置）'); continue; }

    if (Ah !== A) Ah.delete();
    if (nextB !== Bh) { if (Bh !== B) Bh.delete(); }
    Ah = nextA; Bh = nextB;
    const pegLen = type === 'plug' ? (plan.probe.aB + 0.7) - plan.aEnd : plan.len;
    kept.push({ p, plan, pegLen });
  }

  if (!kept.length) {
    if (Ah !== A) Ah.delete();
    if (Bh !== B) Bh.delete();
    A.delete(); B.delete();
    throw new Error('这个位置切不出销钉：' + (rejected[0] || '布尔失败') +
      '。试试换个位置，或把直径/深度改小。');
  }

  // ⑤ 生成销钉
  const dowels = [], pegs = [];
  for (const { p, plan, pegLen } of kept) {
    const aB = plan.probe.aB;
    if (type === 'dowel') {
      const base = p.clone().addScaledVector(n, plan.aEnd);
      dowels.push(dowelSolid(plan.r, plan.len, seg, base, n, style));
    } else {
      // 插销：从 A 的孔底一直长到 B 内部 0.7 mm，方向 +n
      const len = Math.max(0.8, pegLen);
      const base = p.clone().addScaledVector(n, plan.aEnd);
      const peg = style === 'frustum'
        ? frustum(plan.r * 0.72, plan.r, len, seg, base, n)
        : cylinder(plan.r, len, seg, base, n);
      pegs.push(peg);
    }
  }

  for (const peg of pegs) {
    const next = Bh.add(peg);
    if (Bh !== B) Bh.delete();
    Bh = next;
  }
  for (const solid of [Ah, Bh]) {
    if (String(solid.status()) !== 'NoError') {
      const st = solid.status();
      Ah.delete(); Bh.delete(); A.delete(); B.delete();
      dowels.forEach(d => d.delete()); pegs.forEach(x => x.delete());
      throw new Error('布尔运算失败（' + st + '）：这个位置表面共面或太薄，换位置或把直径改小一点。');
    }
  }

  const colored = !!(meshA.geometry.attributes.color || meshB.geometry.attributes.color ||
    (meshA.geometry.userData && meshA.geometry.userData.faceMaskId) ||
    (meshB.geometry.userData && meshB.geometry.userData.faceMaskId));
  const geoA = colored
    ? transferColors(manifoldToGeometry(Ah), meshA)
    : manifoldToGeometry(Ah);
  const geoB = colored
    ? transferColors(manifoldToGeometry(Bh), meshB)
    : manifoldToGeometry(Bh);
  const dowelGeos = dowels.map(manifoldToGeometry);

  A.delete(); B.delete(); Ah.delete(); Bh.delete();
  dowels.forEach(d => d.delete()); pegs.forEach(x => x.delete());

  const stats = kept.map(({ p, plan, pegLen }) => ({
    pos: p.toArray(),
    aA: +plan.probe.aA.toFixed(3), aB: +plan.probe.aB.toFixed(3),
    hr: +plan.hr.toFixed(3),
    holeA: +plan.holeA.toFixed(2), holeB: type === 'plug' ? 0 : +plan.holeB.toFixed(2),
    pegLen: +pegLen.toFixed(2), gap: +plan.probe.gap.toFixed(2),
    limited: plan.limited,
  }));

  return {
    geoA, geoB, dowelGeos,
    positions: kept.map(x => x.p),
    count: kept.length,
    stats,
    rejected,
    cutApplied, cutArea: +cutArea.toFixed(1),
    overlapBefore: +overlapBefore.toFixed(2),
    carved: +carved.toFixed(2),
    clearance,
  };
}

/* 销钉本体：棱柱（两端导入倒角）/ 锥台（双锥） */
function dowelSolid(r, len, seg, base, n, style) {
  const ch = Math.min(0.45, len * 0.12, r * 0.35);
  if (style === 'frustum') {
    const mid = len / 2;
    const low = frustum(r * 0.78, r, mid, seg, base, n);
    const high = frustum(r, r * 0.78, mid, seg, base.clone().addScaledVector(n, mid), n);
    const out = low.add(high); low.delete(); high.delete();
    return out;
  }
  const body = cylinder(r, Math.max(0.2, len - 2 * ch), seg,
    base.clone().addScaledVector(n, ch), n);
  const lead = frustum(r * 0.72, r, ch, seg, base, n);
  const tail = frustum(r, r * 0.72, ch, seg, base.clone().addScaledVector(n, len - ch), n);
  const bl = body.add(lead);
  const out = bl.add(tail);
  bl.delete(); body.delete(); lead.delete(); tail.delete();
  return out;
}

/* ================================================================ v1.3 局部切刀切割
   v1.2.1 的 splitSolid 用无限半空间，圈一个关节会把整个模型劈开。
   这里把「无限平面」换成「有限切刀」：只在半径 R 内下刀，圈外材料一律不动。 */

export const KERF_MIN = 0.05;

function del(m) {
  if (!m) return;
  try { m.delete(); } catch (e) { /* delete 不幂等，重复调用忽略 */ }
}

function perpOf(axis) {
  const ref = Math.abs(axis.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  return new THREE.Vector3().crossVectors(axis, ref).normalize();
}

/* 切刀实体：中心 point、轴向 n、厚度 2*half、半径 R 的薄圆柱（disc）或薄方片（square） */
export function cutterSolid(point, n, R, half, shape = 'disc') {
  const axis = n.clone().normalize();
  if (shape === 'square') {
    const c = wasm.Manifold.cube([R * 2, R * 2, half * 2], true);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis);
    const m = new THREE.Matrix4().compose(point, q, new THREE.Vector3(1, 1, 1));
    const out = c.transform(m.elements);
    c.delete();
    return out;
  }
  return cylinder(R, half * 2, 48, point.clone().addScaledVector(axis, -half), axis);
}

/* 布尔失败时的回退：不用薄片，改用「半空间 trim + 长圆柱 subtract」拼出同一个 rest。
   rest = (man ∩ n·x<d-h) ∪ (man ∩ n·x>d+h) ∪ (圈外 ∩ d-h<n·x<d+h)
   导出仅供测试验证它与主路径语义等价。 */
export function fallbackRest(man, point, n, R, half, shape) {
  const d = point.dot(n);
  const BIG = 1e4;
  const parts = [];
  let longCyl = null;
  try {
    if (shape === 'square') {
      const c = wasm.Manifold.cube([R * 2, R * 2, BIG], true);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      const m = new THREE.Matrix4().compose(point, q, new THREE.Vector3(1, 1, 1));
      longCyl = c.transform(m.elements);
      c.delete();
    } else {
      longCyl = cylinder(R, BIG, 48, point.clone().addScaledVector(n, -BIG / 2), n);
    }
    const outside = man.subtract(longCyl);
    parts.push(outside);
    parts.push(man.trimByPlane([-n.x, -n.y, -n.z], -(d - half)));
    parts.push(man.trimByPlane([n.x, n.y, n.z], d + half));
    const mid = outside
      .trimByPlane([n.x, n.y, n.z], d - half)
      .trimByPlane([-n.x, -n.y, -n.z], -(d + half));
    parts.push(mid);
    const rest = wasm.Manifold.union(parts);
    if (String(rest.status()) !== 'NoError') {
      del(rest);
      throw new Error('回退构造也失败了（' + rest.status() + '）');
    }
    return rest;
  } finally {
    parts.forEach(del);
    del(longCyl);
  }
}

/* 把切开后的连通块归成 A（-n 侧）/ B（+n 侧）两组。
   注意两点：
   ① 切完之后各块与切刀天然不相交，所以「有没有被这一刀切到」必须用**加厚一点**的切刀去判；
   ② 切刀没把材料切断时会留下**负体积的空腔壳**，它不是一个零件，必须挂回包含它的实体块。
   规则：被切到的实体块按自身质心所在侧；没被切到的跟随主体（最大实体块）；
        某一侧没有实体块时退化为「主体 vs 其余」；碎屑并入主体。 */
export function partitionComps(comps, point, n, R, half, shape) {
  const eps = Math.max(0.02, half * 0.5);
  let wide = null;
  try {
    const list = comps.map(m => {
      const v = m.volume();
      const bb = m.boundingBox();
      const cen = new THREE.Vector3(
        (bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2);
      return {
        m, v, cen, solid: v > 1e-9,
        bbMin: new THREE.Vector3(bb.min[0], bb.min[1], bb.min[2]),
        bbMax: new THREE.Vector3(bb.max[0], bb.max[1], bb.max[2]),
        side: cen.clone().sub(point).dot(n) >= 0 ? 1 : -1,
        touched: false, isMain: false, debris: false, host: null,
      };
    });
    const solids = list.filter(c => c.solid);
    const sum = g => g.reduce((s, c) => s + c.v, 0);
    if (!solids.length) {
      return {
        list, solids: [], gA: [], gB: [], main: null, total: 0, groupMode: null,
        compCount: 0, cavityCount: list.length, debrisCount: 0,
        volA: 0, volB: 0, hasA: false, hasB: false,
      };
    }

    // 常见情况：只有两块实体、质心分列两侧 —— 不需要再做两次全模型布尔来判 touched。
    // 这一步在 72 万面上能省约 2 s。
    if (solids.length === 2 && solids[0].side !== solids[1].side) {
      solids[0].touched = true;
      solids[1].touched = true;
    } else {
      wide = cutterSolid(point, n, R, half + eps, shape);
      for (const c of solids) {
        const t = c.m.intersect(wide);
        const tv = String(t.status()) === 'NoError' ? t.volume() : 0;
        del(t);
        c.touched = tv > 1e-4;
      }
    }

    let main = solids[0];
    for (const c of solids) if (c.v > main.v) main = c;
    main.isMain = true;

    // 空腔挂到包含它的实体块（包围盒最小且包住空腔中心的那个）
    for (const cav of list) {
      if (cav.solid) continue;
      let best = null, bestSize = Infinity;
      for (const s of solids) {
        if (s.bbMin.x - 1e-6 <= cav.cen.x && cav.cen.x <= s.bbMax.x + 1e-6 &&
            s.bbMin.y - 1e-6 <= cav.cen.y && cav.cen.y <= s.bbMax.y + 1e-6 &&
            s.bbMin.z - 1e-6 <= cav.cen.z && cav.cen.z <= s.bbMax.z + 1e-6) {
          const size = s.bbMax.clone().sub(s.bbMin).length();
          if (size < bestSize) { bestSize = size; best = s; }
        }
      }
      cav.host = best || main;
    }

    const total = sum(solids);
    for (const c of solids) if (!c.isMain && !c.touched) c.side = main.side;

    let groupMode = 'side';
    if (!solids.some(c => c.side < 0) || !solids.some(c => c.side > 0)) {
      groupMode = 'main-vs-rest';
      for (const c of solids) c.side = c.isMain ? main.side : -main.side;
    }

    const debrisMin = Math.max(1e-3, total * 0.002);
    for (const c of solids) {
      if (!c.isMain && c.v < debrisMin) { c.side = main.side; c.debris = true; }
    }
    for (const cav of list) if (!cav.solid && cav.host) cav.side = cav.host.side;

    const gA = list.filter(c => c.side < 0), gB = list.filter(c => c.side > 0);
    return {
      list, solids, gA, gB, main, total, groupMode,
      compCount: solids.length,
      cavityCount: list.length - solids.length,
      debrisCount: solids.filter(c => c.debris).length,
      volA: sum(gA), volB: sum(gB),
      hasA: gA.some(c => c.solid), hasB: gB.some(c => c.solid),
    };
  } finally {
    del(wide);
  }
}

/* 一组的 Manifold 合成一个几何（组内各块本就不相交，compose 即可，无需布尔并） */
function groupGeometry(group) {
  if (!group.length) return null;
  let man = group[0].m, owned = false;
  if (group.length > 1) {
    man = wasm.Manifold.compose(group.map(c => c.m));
    owned = true;
  }
  const st = String(man.status());
  if (st !== 'NoError') {
    if (owned) del(man);
    throw new Error('合并切块失败（' + st + '）');
  }
  const geo = manifoldToGeometry(man);
  if (owned) del(man);
  return geo;
}

/* 核心：一次 split 拿到「被锯掉的材料」和「剩下的材料」，再按连通块归组 */
function runCut(mesh, cutter) {
  const point = cutter.point.clone();
  const n = cutter.normal.clone().normalize();
  const R = Math.max(0.5, cutter.radius);
  const half = Math.max(KERF_MIN, cutter.kerf ?? 0.2) / 2;
  const shape = cutter.shape === 'square' ? 'square' : 'disc';

  const man = manifoldOf(mesh.geometry);
  const cut = cutterSolid(point, n, R, half, shape);
  const stats = { fallback: false, groupMode: null, debris: 0, compCount: 0, solidCount: 0, cavityCount: 0 };
  let hit = null, rest = null, comps = null;
  try {
    const pair = man.split(cut);
    hit = pair[0];
    rest = pair[1];
    const hitVol = String(hit.status()) === 'NoError' ? hit.volume() : 0;
    if (hitVol < 1e-3) throw new Error('切刀没有碰到模型，把切面往模型上挪一点');

    if (String(rest.status()) !== 'NoError') {
      del(rest); rest = null;
      stats.fallback = true;
      rest = fallbackRest(man, point, n, R, half, shape);
    }
    comps = rest.decompose();
    stats.compCount = comps.length;

    const part = partitionComps(comps, point, n, R, half, shape);
    stats.solidCount = part.compCount;
    stats.cavityCount = part.cavityCount;
    stats.groupMode = part.groupMode;
    stats.debris = part.debrisCount;

    return {
      point, n, R, half, shape, cut, stats, rest,
      hit, hitVol, comps, part,
      separated: part.hasA && part.hasB,
    };
  } catch (e) {
    del(hit); del(rest);
    if (comps) comps.forEach(del);
    del(cut);
    throw e;
  }
}

/* 局部切刀切割（确认时调用）。
   返回 { separated:true, geoA, geoB, volA, volB, kerfVolume, stats }
     或 { separated:false, geoRest, kerfVolume, stats }   ← 只开了一道槽 */
export function splitLocal(mesh, cutter) {
  const r = runCut(mesh, cutter);
  try {
    const colored = !!(mesh.geometry.attributes.color ||
      (mesh.geometry.userData && mesh.geometry.userData.faceMaskId));
    if (!r.separated) {
      // 只开了一道槽：rest 本身就是带槽的整体（含内部空腔），不能只取某个连通块
      let geoRest = manifoldToGeometry(r.rest);
      if (colored) geoRest = transferColors(geoRest, mesh);
      return { separated: false, geoRest, kerfVolume: r.hitVol, stats: r.stats };
    }
    if (r.part.volA < 1 || r.part.volB < 1) {
      throw new Error('切下来的一小块几乎没有体积，换个位置再试');
    }
    let geoA = groupGeometry(r.part.gA);
    let geoB = groupGeometry(r.part.gB);
    if (colored) {
      geoA = transferColors(geoA, mesh);
      geoB = transferColors(geoB, mesh);
    }
    return {
      separated: true,
      geoA, geoB,
      volA: r.part.volA, volB: r.part.volB,
      kerfVolume: r.hitVol,
      area: r.hitVol / (r.half * 2),
      stats: r.stats,
    };
  } finally {
    del(r.hit); del(r.rest); del(r.cut);
    if (r.comps) r.comps.forEach(del);
  }
}

/* 切削预览（拖动时调用，不做颜色转移）。
   返回 { ok, error, kerf:{geo,volume}, separated, comps[], volA, volB, groupMode, stats } */
export function previewSplit(mesh, cutter, opts = {}) {
  const out = {
    ok: false, error: null, kerf: null, kerfVolume: 0,
    separated: false, comps: [], volA: null, volB: null,
    groupMode: null, stats: null,
  };
  let r = null;
  try {
    r = runCut(mesh, cutter);
    out.ok = true;
    out.kerfVolume = r.hitVol;
    out.stats = r.stats;
    if (opts.kerfGeo !== false) out.kerf = { geo: manifoldToGeometry(r.hit), volume: r.hitVol };
    out.separated = r.separated;
    out.groupMode = r.part.groupMode;
    out.volA = r.part.hasA ? r.part.volA : null;
    out.volB = r.part.hasB ? r.part.volB : null;
    out.comps = r.part.solids.map(c => ({
      volume: c.v, side: c.side, touched: c.touched, isMain: c.isMain, debris: c.debris,
      center: c.cen.toArray(),
    }));
    return out;
  } catch (e) {
    out.error = e.message || String(e);
    return out;
  } finally {
    if (r) {
      del(r.hit); del(r.rest); del(r.cut);
      if (r.comps) r.comps.forEach(del);
    }
  }
}

/* 切面交线：切刀平面与模型的截面轮廓（裁到半径 R 内），返回世界坐标线段数组 */
export function cutOutline(mesh, cutter) {
  const n = cutter.normal.clone().normalize();
  const R = Math.max(0.5, cutter.radius);
  const q = new THREE.Quaternion().setFromUnitVectors(n, new THREE.Vector3(0, 0, 1));
  const m = new THREE.Matrix4().compose(cutter.point, q, new THREE.Vector3(1, 1, 1));
  const inv = m.clone().invert();
  let man = null, local = null, cs = null;
  const segs = [];
  try {
    man = manifoldOf(mesh.geometry);
    local = man.transform(inv.elements);
    if (String(local.status()) !== 'NoError') return new Float32Array(0);
    cs = local.slice(0);
    const polys = cs.toPolygons();
    const p1 = new THREE.Vector3(), p2 = new THREE.Vector3();
    for (const poly of polys) {
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        const clip = clipSegToCircle(a, b, R);
        if (!clip) continue;
        p1.set(clip[0][0], clip[0][1], 0).applyMatrix4(m);
        p2.set(clip[1][0], clip[1][1], 0).applyMatrix4(m);
        segs.push(p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
      }
    }
    return new Float32Array(segs);
  } catch (e) {
    return new Float32Array(0);
  } finally {
    del(local);
    if (cs) { try { cs.delete(); } catch (e) { /* ignore */ } }
  }
}

function clipSegToCircle(a, b, R) {
  const ax = a[0], ay = a[1], bx = b[0], by = b[1];
  const da = ax * ax + ay * ay - R * R, db = bx * bx + by * by - R * R;
  if (da <= 0 && db <= 0) return [a, b];
  const dx = bx - ax, dy = by - ay;
  const A = dx * dx + dy * dy, B = 2 * (ax * dx + ay * dy), C = da;
  const disc = B * B - 4 * A * C;
  if (A < 1e-12 || disc <= 0) return null;
  const sq = Math.sqrt(disc);
  const lo = Math.max(0, (-B - sq) / (2 * A));
  const hi = Math.min(1, (-B + sq) / (2 * A));
  if (hi - lo < 1e-9) return null;
  return [[ax + dx * lo, ay + dy * lo], [ax + dx * hi, ay + dy * hi]];
}

/* 用切面处的真实截面轮廓修正切刀。
   圈选采样只落在朝向相机的半边，直接用采样点定圆心会往观察者一侧偏，
   半径也会偏小 —— 结果就是「方向对了但切不断」。这里取切面与模型的交线
   （裁到 2×R0 的邻域内，避免把远处的躯干也算进来）重新求圆心与半径。 */
export function refineCutterBySection(mesh, cutter, opts = {}) {
  const { grow = 1.15, pad = 0.5, minR = 2, passes = 2 } = opts;
  const n = cutter.normal.clone().normalize();
  let cur = { point: cutter.point.clone(), normal: n.clone(), radius: Math.max(0.5, cutter.radius) };
  for (let pass = 0; pass < passes; pass++) {
    const clip = cur.radius >= 1e5 ? 1e6 : cur.radius * 2;
    const segs = cutOutline(mesh, { point: cur.point, normal: n, radius: clip, kerf: cutter.kerf, shape: 'disc' });
    if (segs.length < 6) return pass === 0 ? null : cur;
    const u = perpOf(n);
    const v = new THREE.Vector3().crossVectors(n, u).normalize();
    const d = new THREE.Vector3();
    const ab = [];
    let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
    for (let i = 0; i < segs.length; i += 3) {
      d.set(segs[i] - cur.point.x, segs[i + 1] - cur.point.y, segs[i + 2] - cur.point.z);
      const a = d.dot(u), b = d.dot(v);
      ab.push([a, b]);
      if (a < aMin) aMin = a; if (a > aMax) aMax = a;
      if (b < bMin) bMin = b; if (b > bMax) bMax = b;
    }
    const ca = (aMin + aMax) / 2, cb = (bMin + bMax) / 2;
    let r = 0;
    for (const [a, b] of ab) r = Math.max(r, Math.hypot(a - ca, b - cb));
    const shift = u.clone().multiplyScalar(ca).addScaledVector(v, cb);
    cur = {
      point: cur.point.clone().add(shift),
      normal: n.clone(),
      radius: Math.max(minR, r * grow + pad),
    };
  }
  return cur;
}

/* ---------------------------------------------------------------- 圈选定面辅助 */
/* 点集的 PCA：返回均值、降序特征值与特征向量，以及细长比 / 扁平比 */
export function shapeAxes(pts) {
  if (!pts || pts.length < 3) return null;
  const c = new THREE.Vector3();
  for (const p of pts) c.add(p);
  c.multiplyScalar(1 / pts.length);
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (const p of pts) {
    const dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z;
    xx += dx * dx; xy += dx * dy; xz += dx * dz;
    yy += dy * dy; yz += dy * dz; zz += dz * dz;
  }
  const k = 1 / pts.length;
  const eig = jacobiEigen3([
    [xx * k, xy * k, xz * k],
    [xy * k, yy * k, yz * k],
    [xz * k, yz * k, zz * k],
  ]);
  const order = [0, 1, 2].sort((i, j) => eig.values[j] - eig.values[i]);
  const values = order.map(i => Math.max(0, eig.values[i]));
  const axes = order.map(i => eig.vectors[i].clone().normalize());
  const elong = values[1] > 1e-12 ? Math.sqrt(values[0] / values[1]) : Infinity;
  const flat = values[2] > 1e-12 ? Math.sqrt(values[1] / values[2]) : Infinity;
  return { mean: c, axes, values, elong, flat };
}

/* 按采样点拟合切刀：横向取包围盒中心（保证覆盖整段截面），
   沿法线的位置取 anchor（圈心落点）的坐标 —— 圈心在哪，刀就从哪过。 */
export function fitCutterToPoints(pts, normal, anchor, opts = {}) {
  const { grow = 1.25, pad = 1.0, minR = 4 } = opts;
  const axis = normal.clone().normalize();
  const u = perpOf(axis);
  const v = new THREE.Vector3().crossVectors(axis, u).normalize();
  let aMin = Infinity, aMax = -Infinity, bMin = Infinity, bMax = -Infinity;
  const ts = [];
  for (const p of pts) {
    const a = p.dot(u), b = p.dot(v);
    if (a < aMin) aMin = a; if (a > aMax) aMax = a;
    if (b < bMin) bMin = b; if (b > bMax) bMax = b;
    ts.push(p.dot(axis));
  }
  const ca = (aMin + aMax) / 2, cb = (bMin + bMax) / 2;
  let r = 0;
  for (const p of pts) {
    r = Math.max(r, Math.hypot(p.dot(u) - ca, p.dot(v) - cb));
  }
  const t = anchor ? anchor.dot(axis) : (Math.min(...ts) + Math.max(...ts)) / 2;
  return {
    point: u.clone().multiplyScalar(ca).addScaledVector(v, cb).addScaledVector(axis, t),
    normal: axis.clone(),
    radius: Math.max(minR, r * grow + pad),
  };
}


