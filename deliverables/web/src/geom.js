import * as THREE from 'three';
import { MeshBVH, INTERSECTED, NOT_INTERSECTED } from 'three-mesh-bvh';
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

/* 只在「两件包围盒重叠的一小块」里找接触点。
   v2.4.1 修复：之前是把整件的顶点等距抽 3000 个去比距离——
   对几十万面的模型，切面只占整件很小一块，3000 个采样里可能一个都落不到切面上，
   于是切开的两件被判成「没有接触面」（实测 202 万顶点只抽到 6 个切面点）。
   现在先按包围盒把候选点筛到重叠区，再在候选里比较距离，采样密度不再跟整件大小挂钩。 */
function contactPointsFrom(srcGeo, otherBvh, otherGeo, tol, cap) {
  srcGeo.computeBoundingBox();
  otherGeo.computeBoundingBox();
  const sa = srcGeo.boundingBox, sb = otherGeo.boundingBox;
  if (!sa || !sb) return [];
  // 先各向外扩 tol 再求交：切开的两个半件本来就有锯缝（0.2 mm），
  // 直接求交会是空集，接触面就被漏掉了
  const box = sa.clone().expandByScalar(tol).intersect(sb.clone().expandByScalar(tol));
  if (box.isEmpty()) return [];        // 包围盒都不相交 → 肯定没接触，省掉 BVH 查询

  const pos = srcGeo.attributes.position;
  const n = pos.count;
  const cand = [];
  const step = Math.max(1, Math.floor(n / 400000)); // 超大网格先粗筛一遍，候选仍按重叠区过滤
  for (let i = 0; i < n; i += step) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (x < box.min.x || x > box.max.x) continue;
    if (y < box.min.y || y > box.max.y) continue;
    if (z < box.min.z || z > box.max.z) continue;
    cand.push(x, y, z);
  }
  const total = cand.length / 3;
  if (!total) return [];

  const stride = Math.max(1, Math.ceil(total / cap));
  const out = [];
  const p = new THREE.Vector3(), tgt = new THREE.Vector3();
  for (let i = 0; i < total; i += stride) {
    p.set(cand[i * 3], cand[i * 3 + 1], cand[i * 3 + 2]);
    const hit = otherBvh.closestPointToPoint(p, tgt);
    if (hit && hit.distance < tol) out.push(p.clone());
  }
  return out;
}

export function analyzeContact(meshA, meshB, tol = 0.8, maxSamples = 3000) {
  const geoA = meshA.geometry, geoB = meshB.geometry;
  const bvhA = buildBVH(geoA);
  const bvhB = buildBVH(geoB);
  // 两侧都采：切开的两件里，切面三角在某一侧可能很粗，只采一侧会点太少
  const half = Math.max(60, Math.floor(maxSamples / 2));
  const ptsA = contactPointsFrom(geoA, bvhB, geoB, tol, half);
  const ptsB = contactPointsFrom(geoB, bvhA, geoA, tol, half);
  const pts = ptsA.concat(ptsB);
  // 只看点数够不够拟合：低面数的简单件，切面本身就只有十几个顶点，
  // 用 30 这个门槛会把「真接触」也判成没接触（10 mm 方块切开只有 18 个点）
  if (pts.length < 6) return null;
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

/* 刚切开的两件：直接按「这一刀的切面」做接口，不再靠通用接触检测去猜。
   锯缝调大（比如 1 mm）时两件之间的缝会超过 0.8 mm 的接触容差，
   通用检测会判成「没有接触面」，但接口其实是确定的 —— 就是这一刀。
   geoA / geoB 是两侧半件的几何，point / normal 是切刀位置与朝向，
   tol 是「切面附近多厚算这一刀锯出来的面」。 */
export function interfaceFromPlane(geoA, geoB, point, normal, radius = Infinity, tol = 0.8) {
  const n = normal.clone().normalize();
  const p0 = point.clone();
  const R = Math.max(1, radius) + 1;
  const gather = (geo) => {
    const out = [];
    if (!geo || !geo.attributes || !geo.attributes.position) return out;
    const pos = geo.attributes.position;
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i));
      const dx = v.x - p0.x, dy = v.y - p0.y, dz = v.z - p0.z;
      const d = dx * n.x + dy * n.y + dz * n.z;
      if (d > tol || d < -tol) continue;
      if (dx * dx + dy * dy + dz * dz - d * d > R * R) continue;
      out.push(v.clone());
    }
    return out;
  };
  const pa = gather(geoA), pb = gather(geoB);
  if (pa.length < 3 || pb.length < 3) return null;
  const mean = (arr) => {
    const c = new THREE.Vector3();
    for (const p of arr) c.add(p);
    return c.multiplyScalar(1 / arr.length);
  };
  const ca = mean(pa), cb = mean(pb);
  if (n.dot(cb.clone().sub(ca)) < 0) n.negate();
  const pts = pa.concat(pb);
  const c = mean(pts);
  const u = new THREE.Vector3(1, 0, 0);
  if (Math.abs(n.dot(u)) > 0.9) u.set(0, 1, 0);
  u.crossVectors(n, u).normalize();
  const v = new THREE.Vector3().crossVectors(n, u).normalize();
  let rms = 0;
  for (const p of pts) { const d = p.clone().sub(c).dot(n); rms += d * d; }
  rms = Math.sqrt(rms / pts.length);
  const uv = pts.map(p => {
    const d = p.clone().sub(c);
    return { x: d.dot(u), y: d.dot(v) };
  });
  const hull = hull2d(uv);
  return {
    count: pts.length, center: c, normal: n, u, v, rms,
    area: polyArea(hull), hull, fromCut: true,
  };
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
      del(Ah); del(Bh); del(A); del(B);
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

  del(A); del(B); del(Ah); del(Bh);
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

/* 切刀实体：中心 point、轴向 n、厚度 2*half、半径 R 的薄圆柱（disc）/ 薄六棱柱（hex）/ 薄方片（square） */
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
  const seg = shape === 'hex' ? 6 : 48;
  return cylinder(R, half * 2, seg, point.clone().addScaledVector(axis, -half), axis);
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
      longCyl = cylinder(R, BIG, shape === 'hex' ? 6 : 48, point.clone().addScaledVector(n, -BIG / 2), n);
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
  const shape = (cutter.shape === 'square' || cutter.shape === 'hex') ? cutter.shape : 'disc';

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

/* 这一块身上有没有「真正被锯出来的切面」。
   真切开的半件，切面顶点一定落在锯缝那一薄层里（±half 平面上、且切刀半径内）。
   模型本来就分成互不相连的几块时，某一块可能整块落在切面另一侧，
   但它身上没有切面 —— 这种情况不能当作「切开了」。 */
function hasCutCap(geo, point, n, half, R, shape = 'disc') {
  if (!geo) return false;
  const pos = geo.attributes.position;
  const lim = half + Math.max(0.05, half * 0.5);
  // 方片切到角上时顶点离轴心 1.41R，六边形最远就是 R
  const latMax = shape === 'square' ? R * Math.SQRT2 : R;
  const R2 = (latMax + 0.6) * (latMax + 0.6);
  let hit = 0;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) - point.x, y = pos.getY(i) - point.y, z = pos.getZ(i) - point.z;
    const d = x * n.x + y * n.y + z * n.z;
    if (d > lim || d < -lim) continue;
    if (x * x + y * y + z * z - d * d > R2) continue;
    if (++hit >= 3) return true;
  }
  return false;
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
    /* v2.4.1：切刀范围不够时，模型本来就分开的几块会被误判成「切开了」。
       两块身上都没有这一刀锯出来的切面 → 其实没切断，按「开了道槽」处理。 */
    const capA = hasCutCap(geoA, r.point, r.n, r.half, r.R, r.shape);
    const capB = hasCutCap(geoB, r.point, r.n, r.half, r.R, r.shape);
    if (!capA || !capB) {
      r.stats.fakeSeparation = true;
      let geoRest = manifoldToGeometry(r.rest);
      if (colored) geoRest = transferColors(geoRest, mesh);
      if (geoA) geoA.dispose();
      if (geoB) geoB.dispose();
      return { separated: false, fake: true, geoRest, kerfVolume: r.hitVol, stats: r.stats };
    }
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
   返回 { ok, error, kerf:{geo,volume}, separated, comps[], volA, volB, groupMode, stats }
   v2.4：opts.wantSideGeo 为 true 时，额外返回体积较小一侧的几何（画圈切割的「将被切下」高亮用）。
   默认关闭，不影响既有行为。 */
export function previewSplit(mesh, cutter, opts = {}) {
  const out = {
    ok: false, error: null, kerf: null, kerfVolume: 0,
    separated: false, comps: [], volA: null, volB: null,
    groupMode: null, stats: null,
    sideSmall: null, geoSmall: null,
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
    // v2.4：把「体积较小的一侧」（切手脚时就是被切下来的那一截）转成几何。
    // 必须在 finally 释放 r.comps 之前完成，否则 Manifold 已被 delete。
    if (opts.wantSideGeo && r.separated && r.part.hasA && r.part.hasB) {
      const smallIsA = r.part.volA <= r.part.volB;
      // groupGeometry 内部已经做完 compose + manifoldToGeometry，直接返回 BufferGeometry
      const gSmall = groupGeometry(smallIsA ? r.part.gA : r.part.gB);
      const gBig = groupGeometry(smallIsA ? r.part.gB : r.part.gA);
      /* v2.4.1：和确认时同一套判据——两块身上都得有这一刀锯出来的切面，
         否则只是「模型本来分开的几块」被分到了两侧，不能提示「会切下」。 */
      const real = hasCutCap(gSmall, r.point, r.n, r.half, r.R) && hasCutCap(gBig, r.point, r.n, r.half, r.R);
      if (real) {
        out.sideSmall = smallIsA ? 'A' : 'B';
        out.geoSmall = gSmall;
        if (gBig) gBig.dispose();
      } else {
        out.separated = false;
        out.fake = true;
        r.stats.fakeSeparation = true;
        if (gSmall) gSmall.dispose();
        if (gBig) gBig.dispose();
      }
    }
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

/* 切面交线：切刀平面与模型的截面轮廓（裁到切刀形状内），返回世界坐标线段数组 */
export function cutOutline(mesh, cutter) {
  const n = cutter.normal.clone().normalize();
  const R = Math.max(0.5, cutter.radius);
  const shape = (cutter.shape === 'square' || cutter.shape === 'hex') ? cutter.shape : 'disc';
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
        const clip = clipSegToShape(a, b, R, shape);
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

/* 按切面形状裁线段：圆用解方程，正方形/六边形用凸多边形半平面逐边夹 */
function clipSegToShape(a, b, R, shape) {
  if (shape !== 'square' && shape !== 'hex') return clipSegToCircle(a, b, R);
  let planes;
  if (shape === 'square') {
    planes = [[1, 0, R], [-1, 0, R], [0, 1, R], [0, -1, R]];
  } else {
    planes = [];
    const ap = R * Math.cos(Math.PI / 6);   // 边心距
    for (let k = 0; k < 6; k++) {
      const th = Math.PI / 6 + k * Math.PI / 3;
      planes.push([Math.cos(th), Math.sin(th), ap]);
    }
  }
  const ax = a[0], ay = a[1];
  const dx = b[0] - ax, dy = b[1] - ay;
  let lo = 0, hi = 1;
  for (const [nx, ny, dd] of planes) {
    const s0 = nx * ax + ny * ay - dd;
    const s1 = nx * (ax + dx) + ny * (ay + dy) - dd;
    if (Math.abs(s1 - s0) < 1e-12) {
      if (s0 > 0) return null;
      continue;
    }
    const t = -s0 / (s1 - s0);
    if (s1 > s0) hi = Math.min(hi, t); else lo = Math.max(lo, t);
    if (hi - lo < 1e-9) return null;
  }
  if (hi - lo < 1e-9) return null;
  return [[ax + dx * lo, ay + dy * lo], [ax + dx * hi, ay + dy * hi]];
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

/* ---------------------------------------------------------------- v2.4.2 按真实截面修正切刀
   为什么要有这套：画圈时手只能碰到朝向相机的那半圈。按笔迹直接求圆，
   圆心会往观察者一侧偏、半径会偏小（实测 150 万面的手臂：半径 8.1 mm、偏 23 mm），
   切下去就成了在表面刮一刀 —— 看起来歪歪扭扭。
   这里把切面与模型求交，取「这一刀所在部位」的那一圈截面，用它的中心与半径当切刀。
   实现上不碰 Manifold，只用已有的 BVH 把方盒附近的三角形挑出来做平面求交，
   一百多万面的模型也是几十毫秒，可以每画一笔都跑一次。 */

/* 切面与模型的交线：只处理以 point 为中心、边长 2*half 的方盒内的三角形。
   返回每 6 个数一条线段（世界坐标）。 */
export function planeSegments(mesh, point, normal, half) {
  const geo = mesh && mesh.geometry;
  if (!geo || !geo.attributes || !geo.attributes.position) return new Float32Array(0);
  const n = normal.clone().normalize();
  const M = mesh.matrixWorld || new THREE.Matrix4();
  const inv = new THREE.Matrix4().copy(M).invert();
  const lp = point.clone().applyMatrix4(inv);                 // 切面点 → 局部
  const ln = n.clone().transformDirection(inv).normalize();   // 切面法线 → 局部
  const box = new THREE.Box3(
    new THREE.Vector3(lp.x - half, lp.y - half, lp.z - half),
    new THREE.Vector3(lp.x + half, lp.y + half, lp.z + half),
  );
  const bvh = bvhOf(mesh);
  const segs = [];
  const w0 = new THREE.Vector3(), w1 = new THREE.Vector3();
  const eps = 1e-6;
  const pushEdge = (pts, a, b, da, db) => {
    if ((da > eps && db > eps) || (da < -eps && db < -eps)) return;
    const dd = da - db;
    if (Math.abs(dd) < 1e-14) return;
    const t = da / dd;
    if (t < -1e-6 || t > 1 + 1e-6) return;
    pts.push(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
  };
  bvh.shapecast({
    intersectsBounds: (b) => (b.intersectsBox(box) ? INTERSECTED : NOT_INTERSECTED),
    intersectsTriangle: (tri) => {
      const d0 = (tri.a.x - lp.x) * ln.x + (tri.a.y - lp.y) * ln.y + (tri.a.z - lp.z) * ln.z;
      const d1 = (tri.b.x - lp.x) * ln.x + (tri.b.y - lp.y) * ln.y + (tri.b.z - lp.z) * ln.z;
      const d2 = (tri.c.x - lp.x) * ln.x + (tri.c.y - lp.y) * ln.y + (tri.c.z - lp.z) * ln.z;
      if ((d0 > eps && d1 > eps && d2 > eps) || (d0 < -eps && d1 < -eps && d2 < -eps)) return;
      const pts = [];
      pushEdge(pts, tri.a, tri.b, d0, d1);
      pushEdge(pts, tri.b, tri.c, d1, d2);
      pushEdge(pts, tri.c, tri.a, d2, d0);
      if (pts.length < 6) return;
      w0.set(pts[0], pts[1], pts[2]).applyMatrix4(M);
      w1.set(pts[3], pts[4], pts[5]).applyMatrix4(M);
      segs.push(w0.x, w0.y, w0.z, w1.x, w1.y, w1.z);
    },
  });
  return new Float32Array(segs);
}

/* 把交线按端点连通性分成若干圈，给出每圈的中心、最大半径、是否闭合。
   segs 每 6 个数一条线段；tol 是端点重合判定（按模型尺度传，太严会把一圈拆碎）。 */
export function sectionContours(segs, tol) {
  const n = segs ? segs.length / 6 : 0;
  if (!n) return [];
  const t = Math.max(1e-6, tol || 1e-4);
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };

  const grid = new Map();
  const cellCount = new Map();
  const keyOf = (x, y, z) => `${Math.round(x / t)},${Math.round(y / t)},${Math.round(z / t)}`;
  for (let i = 0; i < n; i++) {
    const o = i * 6;
    for (let k = 0; k < 2; k++) {
      const kk = keyOf(segs[o + k * 3], segs[o + k * 3 + 1], segs[o + k * 3 + 2]);
      const prev = grid.get(kk);
      if (prev !== undefined) union(i, prev); else grid.set(kk, i);
      cellCount.set(kk, (cellCount.get(kk) || 0) + 1);
    }
  }
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let g = groups.get(r);
    if (!g) { g = { pts: [], segs: 0, cells: new Map() }; groups.set(r, g); }
    g.segs++;
    const o = i * 6;
    g.pts.push([segs[o], segs[o + 1], segs[o + 2]], [segs[o + 3], segs[o + 4], segs[o + 5]]);
    for (let k = 0; k < 2; k++) {
      const kk = keyOf(segs[o + k * 3], segs[o + k * 3 + 1], segs[o + k * 3 + 2]);
      g.cells.set(kk, (g.cells.get(kk) || 0) + 1);
    }
  }
  const out = [];
  for (const g of groups.values()) {
    const c = new THREE.Vector3();
    for (const p of g.pts) c.x += p[0], c.y += p[1], c.z += p[2];
    c.multiplyScalar(1 / g.pts.length);
    let maxR = 0;
    for (const p of g.pts) maxR = Math.max(maxR, Math.hypot(p[0] - c.x, p[1] - c.y, p[2] - c.z));
    let open = 0;
    for (const k of g.cells.values()) if (k !== 2) open++;
    /* 截面内主方向与长短轴比：这一刀要是斜着切的，截面就是个椭圆，
       长轴方向 ≈ 部位轴线在切面上的投影，可以据此把切面扳正 */
    let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
    for (const p of g.pts) {
      const dx = p[0] - c.x, dy = p[1] - c.y, dz = p[2] - c.z;
      xx += dx * dx; xy += dx * dy; xz += dx * dz;
      yy += dy * dy; yz += dy * dz; zz += dz * dz;
    }
    const k2 = 1 / g.pts.length;
    const eig = jacobiEigen3([[xx * k2, xy * k2, xz * k2], [xy * k2, yy * k2, yz * k2], [xz * k2, yz * k2, zz * k2]]);
    const ord = [0, 1, 2].sort((i, j) => eig.values[j] - eig.values[i]);
    const v1 = Math.max(0, eig.values[ord[0]]), v2 = Math.max(0, eig.values[ord[1]]);
    /* 闭合判定：截面内极角覆盖是否接近一整圈。
       （直接数「端点必须成对」在百万面模型上会因为顶点恰好落在切面上而误判成开口） */
    const e1 = eig.vectors[ord[0]].clone().normalize();
    const e2 = eig.vectors[ord[1]].clone().normalize();
    const ang = [];
    for (const p of g.pts) {
      const dx = p[0] - c.x, dy = p[1] - c.y, dz = p[2] - c.z;
      ang.push(Math.atan2(dx * e2.x + dy * e2.y + dz * e2.z, dx * e1.x + dy * e1.y + dz * e1.z));
    }
    const cover = angularCoverage(ang, 8);
    out.push({
      center: c,
      maxR,
      segs: g.segs,
      closed: g.segs >= 4 && cover >= 330,
      cover: +cover.toFixed(1),
      pts: g.pts,
      majorDir: e1,
      aspect: v2 > 1e-9 ? Math.sqrt(v1 / v2) : Infinity,
    });
  }
  out.sort((a, b) => b.maxR - a.maxR);
  return out;
}

/* 在一组圈里挑「我画的那一圈」，必要时把方盒放大重算；返回 { g, d, cover, contours, half } */
function pickSection(mesh, point, normal, half, seed, cap, log) {
  let h = Math.max(2, half);
  for (let attempt = 0; attempt < 4; attempt++) {
    const segs = planeSegments(mesh, point, normal, h);
    if (!segs.length) { if (log) log({ half: +h.toFixed(1), contours: 0 }); return null; }
    const groups = sectionContours(segs, h * 1e-4);
    if (!groups.length) { if (log) log({ half: +h.toFixed(1), contours: 0 }); return null; }
    let best = null;
    for (const g of groups) {
      const d = g.center.distanceTo(seed);
      const cover = d <= g.maxR * 1.08;
      const score = (cover ? 0 : 1e6) + d * 1000 + g.maxR;
      if (!best || score < best.score) best = { g, d, cover, score };
    }
    let maxD = 0;
    for (const p of best.g.pts) {
      maxD = Math.max(maxD, Math.hypot(p[0] - point.x, p[1] - point.y, p[2] - point.z));
    }
    if (log) log({ half: +h.toFixed(1), contours: groups.length, pickR: +best.g.maxR.toFixed(2), pickD: +best.d.toFixed(2), closed: best.g.closed, aspect: +best.g.aspect.toFixed(2) });
    const clipped = maxD > h * 0.9 || !best.g.closed;
    if (clipped && h < cap * 0.98) { h = Math.min(cap, h * 1.8); continue; }
    return { g: best.g, d: best.d, cover: best.cover, contours: groups.length, half: h };
  }
  return null;
}

/* 用真实截面修正切刀：返回 { point, normal, radius, sectionR, offset, contours, closed, aspect, half, tried }
   anchor：画圈笔迹的重心（用来挑「我画的是哪一个部位」的那一圈），缺省用 cutter.point。
   返回 null 表示这一刀压根没切到模型 / 算不出来。 */
export function refineCutterFromSection(mesh, cutter, opts = {}) {
  const { grow = 1.06, pad = 0.4, minR = 1.2, anchor = null, startHalf = 0, snapAxis = true, search = false, ringRadius = 0, avgNormal = null } = opts;
  const n0 = cutter.normal.clone().normalize();
  const geo = mesh.geometry;
  if (geo && geo.computeBoundingBox) geo.computeBoundingBox();
  const bb = geo && geo.boundingBox;
  const diag = bb ? bb.getSize(new THREE.Vector3()).length() : 0;
  const cap = diag > 0 ? diag * 0.5 : Math.max(60, cutter.radius * 8);
  const half0 = startHalf || Math.max(8, Math.min(cap, Math.max(1, cutter.radius) * 4));
  const seed = (anchor && anchor.isVector3) ? anchor.clone() : cutter.point.clone();
  const tried = [];
  const base = pickSection(mesh, cutter.point, n0, half0, seed, cap, (o) => tried.push(o));
  if (!base) return null;

  let best = base, bestN = n0.clone(), aspect = base.g.aspect;
  /* 切面没跟部位垂直 → 截面是椭圆。往长轴方向扳一点再比一次，取更圆的那一刀。
     这一步很关键：圈只画到半边时，估出来的轴向常常偏，切出来就是斜口（歪歪扭扭）。 */
  if (snapAxis && base.g.closed && isFinite(base.g.aspect)) {
    for (let it = 0; it < 3 && aspect > 1.02 && best.g.closed; it++) {
      const phi = Math.min(THREE.MathUtils.degToRad(30), Math.acos(Math.min(1, 1 / aspect)) * 0.9);
      if (!isFinite(phi) || phi < THREE.MathUtils.degToRad(1.5)) break;
      const dir = best.g.majorDir.clone();
      let improved = false;
      for (const sgn of [1, -1]) {
        const nn = bestN.clone().multiplyScalar(Math.cos(phi)).addScaledVector(dir, sgn * Math.sin(phi)).normalize();
        const cand = pickSection(mesh, best.g.center.clone(), nn, best.half, seed, cap, null);
        if (cand && cand.g.aspect < aspect - 0.01) { aspect = cand.g.aspect; best = cand; bestN = nn; improved = true; }
      }
      if (!improved) break;
    }
    tried.push({ snap: true, aspect: +aspect.toFixed(2) });
  }

  /* 切口只是「擦」过表面（截面不闭合）时，在「稍微挪一点 / 稍微转一点」里挑一个真能穿过部位的。
     只试 5 个候选（挪 ±0.5 个部位半径、转 ±10°），一两百毫秒，避免大模型上卡手。 */
  if (search && (!best.g.closed || aspect > 1.15)) {
    const R = Math.max(1, ringRadius || cutter.radius);
    const scoreOf = (s, offK, tiltDeg) =>
      (s.g.closed ? 0 : 1000) +
      Math.max(0, s.g.aspect - 1) * 300 +
      Math.abs(offK) * 60 + Math.abs(tiltDeg) * 2.5 +
      Math.max(0, s.g.maxR / R - 2.2) * 400;
    let bestScore = scoreOf(best, 0, 0);
    const rockAxis = (avgNormal && Math.abs(avgNormal.dot(bestN)) < 0.95) ? avgNormal.clone().normalize() : perpOf(bestN);
    const cands = [[0, -10], [0, 10], [0.5, 0], [-0.5, 0], [1.2, 0], [-1.2, 0]];
    for (const [offK, tiltDeg] of cands) {
      const nn = tiltDeg === 0 ? bestN.clone()
        : bestN.clone().applyAxisAngle(rockAxis, THREE.MathUtils.degToRad(tiltDeg)).normalize();
      const pt = (offK === 0 ? best.g.center.clone() : best.g.center.clone().addScaledVector(bestN, offK * R));
      const s = pickSection(mesh, pt, nn, best.half, seed, cap, null);
      if (!s) continue;
      const sc = scoreOf(s, offK, tiltDeg);
      if (sc < bestScore - 1) { bestScore = sc; best = s; bestN = nn; aspect = s.g.aspect; }
    }
    tried.push({ search: true, score: +bestScore.toFixed(1) });
  }

  const g = best.g;
  if (!g.closed && best.d > Math.max(g.maxR * 1.6, 3)) return null;
  const normal = bestN.clone();
  if (normal.dot(n0) < 0) normal.negate();      // 朝向跟原来一致，免得 A/B 互换
  return {
    point: g.center.clone(),
    normal,
    radius: Math.max(minR, g.maxR * grow + pad),
    sectionR: g.maxR,
    offset: best.d,
    contours: best.contours,
    closed: g.closed,
    aspect: +Number(aspect).toFixed(3),
    half: best.half,
    tried,
  };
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

/* ================================================================ v2.4 表面画圈切割
   用户沿模型表面画一圈（可分多笔），把笔迹逐点投影到表面得到 3D 折线，
   再用这条折线本身作为几何证据：拟合切面平面 + 拟合圆 → 切刀。
   与 v1.3「屏幕圆 + 61 点采样」的根本区别：
   ① 笔迹形状不再被丢弃；② 不依赖视角；③ 只画前半圈也能算出肢体轴向。 */

/* 法线符号：让它朝向观察者（与 main.js 的 pickSign 语义一致） */
function signToward(v, camDir) {
  const u = v.clone().normalize();
  return camDir && u.dot(camDir) > 0 ? u.negate() : u;
}

/* 由点集 + 表面法线估计切面方向。
   points: Vector3[]（世界坐标，已投影到模型表面）
   normals: Vector3[]（对应外法线，可为 null）
   返回 { n, centroid, basis:[u,v], normal, method, confidence,
           planarity, spread, planeOk, axisOk, axisNormal, normalsFlat, angleDeg,
           strokeDir, avgNormal } */
export function fitRingPlane(points, normals) {
  const n = points ? points.length : 0;
  const out = {
    n,
    centroid: new THREE.Vector3(),
    basis: null,
    normal: null,
    method: null,          // 'points' | 'normals' | 'line' | null
    confidence: 'low',     // 'high' | 'medium' | 'low'
    planarity: Infinity,
    spread: Infinity,
    planeOk: false,
    axisOk: false,
    axisNormal: null,
    normalsFlat: false,
    angleDeg: null,
    strokeDir: null,
    avgNormal: null,
  };
  if (n < 3) return out;

  const c = new THREE.Vector3();
  for (const p of points) c.add(p);
  c.multiplyScalar(1 / n);
  out.centroid = c;

  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (const p of points) {
    const dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z;
    xx += dx * dx; xy += dx * dy; xz += dx * dz;
    yy += dy * dy; yz += dy * dz; zz += dz * dz;
  }
  const k = 1 / n;
  const eig = jacobiEigen3([
    [xx * k, xy * k, xz * k],
    [xy * k, yy * k, yz * k],
    [xz * k, yz * k, zz * k],
  ]);
  const order = [0, 1, 2].sort((i, j) => eig.values[j] - eig.values[i]);
  const vals = order.map(i => Math.max(0, eig.values[i]));
  const axes = order.map(i => eig.vectors[i].clone().normalize());
  const s1 = Math.sqrt(vals[0]), s2 = Math.sqrt(vals[1]), s3 = Math.sqrt(vals[2]);
  out.strokeDir = axes[0].clone();
  out.planarity = s1 > 1e-9 ? s3 / s1 : 0;
  out.spread = s2 > 1e-9 ? s1 / s2 : Infinity;
  const planeN = axes[2].clone();
  out.planeOk = n >= 12 && out.spread <= 3.5 && out.planarity <= 0.35;

  // 由表面法线反推肢体轴向：沿横截面一圈画时，这些法线全都垂直于肢体轴线，
  // 所以轴向 = 与所有法线都最垂直的方向（M 的最小特征向量）。
  if (normals && normals.length === n) {
    let mxx = 0, mxy = 0, mxz = 0, myy = 0, myz = 0, mzz = 0;
    const avg = new THREE.Vector3();
    for (const nn of normals) {
      mxx += nn.x * nn.x; mxy += nn.x * nn.y; mxz += nn.x * nn.z;
      myy += nn.y * nn.y; myz += nn.y * nn.z; mzz += nn.z * nn.z;
      avg.add(nn);
    }
    avg.multiplyScalar(1 / n);
    out.avgNormal = avg.lengthSq() > 1e-12 ? avg.clone().normalize() : null;
    const e2 = jacobiEigen3([
      [mxx * k, mxy * k, mxz * k],
      [mxy * k, myy * k, myz * k],
      [mxz * k, myz * k, mzz * k],
    ]);
    const o2 = [0, 1, 2].sort((i, j) => e2.values[j] - e2.values[i]);
    const mu = o2.map(i => Math.max(0, e2.values[i]));
    out.axisNormal = e2.vectors[o2[2]].clone().normalize();
    // 法线几乎全平行 → 画在一块平面上，轴向在平面内任意，不可用
    out.normalsFlat = mu[1] < 0.02;
    out.axisOk = mu[2] < 0.15 && !out.normalsFlat;
  }

  let normal = null;
  if (out.planeOk && out.axisOk) {
    const dot = Math.min(1, Math.abs(planeN.dot(out.axisNormal)));
    out.angleDeg = THREE.MathUtils.radToDeg(Math.acos(dot));
    if (out.angleDeg < 25) { out.method = 'points'; out.confidence = 'high'; normal = planeN; }
    else if (out.angleDeg < 60) { out.method = 'points'; out.confidence = 'medium'; normal = planeN; }
    else { out.method = 'normals'; out.confidence = 'low'; normal = out.axisNormal; }
  } else if (out.planeOk) {
    out.method = 'points';
    out.confidence = n >= 24 ? 'high' : 'medium';
    normal = planeN;
  } else if (out.axisOk) {
    out.method = 'normals';
    out.confidence = 'medium';
    normal = out.axisNormal;
  } else if (out.avgNormal) {
    // 兜底：切面包含这一笔，并且垂直于表面 ——「我画一条线，就从这里切」
    const nn = new THREE.Vector3().crossVectors(out.strokeDir, out.avgNormal);
    if (nn.lengthSq() > 1e-10) {
      out.method = 'line';
      out.confidence = 'low';
      normal = nn.normalize();
    }
  }
  if (!normal) return out;

  out.normal = normal;
  const u = perpOf(normal);
  const v = new THREE.Vector3().crossVectors(normal, u).normalize();
  out.basis = [u, v];
  return out;
}

/* 2D 圆拟合（Kåsa 代数最小二乘）。xy: [[x,y], ...]
   返回 { cx, cy, r, rms, degenerate } */
export function fitCircle2D(xy) {
  const out = { cx: 0, cy: 0, r: 0, rms: 0, degenerate: false };
  const n = xy ? xy.length : 0;
  if (n < 3) { out.degenerate = true; return out; }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of xy) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const mx = (minX + maxX) / 2, my = (minY + maxY) / 2;
  const scale = Math.max(maxX - minX, maxY - minY, 1e-9);

  // 在归一化坐标里解，避免病态
  let sxx = 0, syy = 0, sxy = 0, sx = 0, sy = 0, sxz = 0, syz = 0, sz = 0;
  for (const [x, y] of xy) {
    const px = (x - mx) / scale, py = (y - my) / scale;
    const z = px * px + py * py;
    sxx += px * px; syy += py * py; sxy += px * py;
    sx += px; sy += py; sxz += px * z; syz += py * z; sz += z;
  }
  const A = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]];
  const b = [-sxz, -syz, -sz];
  const det = A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1])
    - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0])
    + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);

  let cx = 0, cy = 0, r = 0, ok = false;
  if (Math.abs(det) > 1e-12) {
    const solve = (col) => {
      const M = A.map((row, i) => row.map((v, j) => (j === col ? b[i] : v)));
      return M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1])
        - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0])
        + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
    };
    const D = solve(0) / det, E = solve(1) / det, F = solve(2) / det;
    cx = -D / 2; cy = -E / 2;
    const r2 = cx * cx + cy * cy - F;
    if (r2 > 0) { r = Math.sqrt(r2); ok = r <= 4; }   // 归一化后正常圆半径约 0.5
  }
  if (ok) {
    out.cx = mx + cx * scale;
    out.cy = my + cy * scale;
    out.r = r * scale;
  } else {
    // 退化为「包围盒中心 + 最大离心距」
    out.degenerate = true;
    out.cx = mx; out.cy = my;
    let far = 0;
    for (const [x, y] of xy) far = Math.max(far, Math.hypot(x - mx, y - my));
    out.r = far;
  }
  let sum = 0;
  for (const [x, y] of xy) {
    const d = Math.hypot(x - out.cx, y - out.cy) - out.r;
    sum += d * d;
  }
  out.rms = Math.sqrt(sum / n);
  return out;
}

/* 覆盖角（度）：极角集合覆盖了圆周上多少度。间隔 < mergeDeg 视为连续。 */
export function angularCoverage(angles, mergeDeg = 15) {
  if (!angles || !angles.length) return 0;
  const a = angles.slice().sort((x, y) => x - y);
  const merge = THREE.MathUtils.degToRad(mergeDeg);
  let open = 0;
  for (let i = 0; i < a.length; i++) {
    const next = i + 1 < a.length ? a[i + 1] : a[0] + Math.PI * 2;
    const gap = next - a[i];
    if (gap >= merge) open += gap;
  }
  const cov = Math.PI * 2 - open;
  return THREE.MathUtils.radToDeg(Math.max(0, Math.min(Math.PI * 2, cov)));
}

/* 由表面折线推导切刀。
   opts: { camDir, grow=1.12, pad=0.6, minR=2, first, last }
   返回 { ok, reason, point, normal, radius, ringRadius, coverage, roundness,
           method, confidence, closed, warnings[], n, centroid, plane } */
export function cutterFromRing(points, normals, opts = {}) {
  const { camDir = null, grow = 1.12, pad = 0.6, minR = 2, first = null, last = null } = opts;
  const out = {
    ok: false, reason: null,
    point: null, normal: null, radius: 0, ringRadius: 0,
    coverage: 0, roundness: 0,
    method: null, confidence: 'low', closed: false,
    warnings: [], n: points ? points.length : 0, centroid: null, plane: null,
  };
  const plane = fitRingPlane(points, normals);
  out.plane = plane;
  out.centroid = plane.centroid.clone();
  if (points.length < 8) { out.reason = 'too-few-points'; return out; }
  if (!plane.normal) { out.reason = 'no-direction'; return out; }

  const [u, v] = plane.basis;
  const c = plane.centroid;
  const xy = [];
  const angles = [];
  for (const p of points) {
    const d = p.clone().sub(c);
    xy.push([d.dot(u), d.dot(v)]);
  }
  const circ = fitCircle2D(xy);
  for (const [x, y] of xy) angles.push(Math.atan2(y - circ.cy, x - circ.cx));

  out.coverage = angularCoverage(angles);
  out.ringRadius = circ.r;
  out.roundness = circ.r > 1e-9 ? circ.rms / circ.r : 0;
  if (circ.degenerate) out.warnings.push('circle-degenerate');
  if (out.roundness > 0.35) out.warnings.push('not-round');

  out.point = c.clone().addScaledVector(u, circ.cx).addScaledVector(v, circ.cy);
  out.normal = signToward(plane.normal, camDir);
  out.radius = Math.max(minR, circ.r * grow + pad);
  out.method = plane.method;
  out.confidence = plane.confidence;
  out.warnings.push('method-' + plane.method);

  if (first && last) {
    const th = Math.max(0.15 * circ.r, 1.5);
    out.closed = first.distanceTo(last) <= th;
  }
  out.ok = true;
  return out;
}

/* 自动补全出来的整圈（世界坐标点列，首尾相同，用于画虚线） */
export function ringCirclePoints(point, normal, radius, n = 96) {
  const ax = normal.clone().normalize();
  const u = perpOf(ax);
  const v = new THREE.Vector3().crossVectors(ax, u).normalize();
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = i / n * Math.PI * 2;
    out.push(point.clone().addScaledVector(u, Math.cos(a) * radius).addScaledVector(v, Math.sin(a) * radius));
  }
  return out;
}

/* 切面交线的统计：最大离心距（平面内）与总长度。
   segs: cutOutline 的返回值（每 6 个数一条线段） */
export function outlineStats(segs, point, normal) {
  const out = { maxR: 0, length: 0, count: segs ? segs.length / 6 : 0 };
  if (!segs || !segs.length) return out;
  const n = normal.clone().normalize();
  const d = new THREE.Vector3();
  for (let i = 0; i < segs.length; i += 6) {
    d.set(segs[i] - point.x, segs[i + 1] - point.y, segs[i + 2] - point.z);
    d.addScaledVector(n, -d.dot(n));
    out.maxR = Math.max(out.maxR, d.length());
    d.set(segs[i + 3] - point.x, segs[i + 4] - point.y, segs[i + 5] - point.z);
    d.addScaledVector(n, -d.dot(n));
    out.maxR = Math.max(out.maxR, d.length());
    out.length += Math.hypot(segs[i + 3] - segs[i], segs[i + 4] - segs[i + 1], segs[i + 5] - segs[i + 2]);
  }
  return out;
}

/* 交线由几条独立轮廓组成（用于判断「这一刀同时切到了别的部位」）。
   端点按坐标去重后做并查集；长度小于 minLen 的碎轮廓不计数。 */
export function sectionContourCount(segs, opts = {}) {
  const { tol = 1e-4, minLen = 0 } = opts;
  const n = segs ? segs.length / 6 : 0;
  if (!n) return 0;
  const parent = new Int32Array(n * 2);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };

  const grid = new Map();
  const keyOf = (x, y, z) => `${Math.round(x / tol)},${Math.round(y / tol)},${Math.round(z / tol)}`;
  const len = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 6;
    len[i] = Math.hypot(segs[o + 3] - segs[o], segs[o + 4] - segs[o + 1], segs[o + 5] - segs[o + 2]);
    union(i * 2, i * 2 + 1);            // 一条线段自身的两端必然连通
    for (let k = 0; k < 2; k++) {
      const idx = i * 2 + k;
      const key = keyOf(segs[o + k * 3], segs[o + k * 3 + 1], segs[o + k * 3 + 2]);
      const prev = grid.get(key);
      if (prev !== undefined) union(prev, idx);
      else grid.set(key, idx);
    }
  }
  const total = new Map();
  for (let i = 0; i < n; i++) {
    const root = find(i * 2);
    total.set(root, (total.get(root) || 0) + len[i]);
  }
  let count = 0;
  for (const L of total.values()) if (L >= minLen) count++;
  return count;
}


