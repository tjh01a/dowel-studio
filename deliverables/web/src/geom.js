import * as THREE from 'three';
import { MeshBVH, INTERSECTED, NOT_INTERSECTED } from 'three-mesh-bvh';
import Module from 'manifold-3d';
import { GeometryScope, volumeOf } from './boolean/resources.js';
import { spreadPick, minGapFor } from './pins/spread.js';
import { machinePin, checkPlugTravel } from './pins/machine.js';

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
  return bvhOf({ geometry });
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

  /* 接触点也带出去（抽到 ~240 个）：自动布点在「中心正好落在另一件的洞/空腔上」时，
     要拿一个真实的接触点当锚点，否则轴线上永远探测不到那一件。 */
  const strideP = Math.max(1, Math.ceil(pts.length / 240));
  const samples = [];
  for (let i = 0; i < pts.length; i += strideP) samples.push(pts[i].clone());

  return { count: pts.length, center: c, normal: n, u, v, rms, area: polyArea(hull), hull, pts: samples };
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
  if (!b) { b = new MeshBVH(g, { indirect: true }); bvhCache.set(g, b); }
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
  if (probe.aA === null && probe.aB === null) return { ok: false, reason: '这条轴线上两件都没碰到，位置偏了' };
  if (probe.aA === null) return { ok: false, reason: '这条轴线上没碰到 A 的表面' };
  if (probe.aB === null) return { ok: false, reason: '这条轴线上没碰到 B 的表面（这里可能是空的或有洞）' };
  /* 孔底要留住的材料（壁厚余量）：默认 0.7~1.4 mm。薄壁件（套筒）只有 1.7 mm 壁，
     留太多就"太薄"判死，于是中心放不下、被迫挪到边上——所以薄处允许收到 0.5 mm。 */
  const wall = params.wallReserve != null
    ? params.wallReserve
    : Math.min(1.4, Math.max(0.7, size * 0.35));
  const reserve = wall + 0.35;
  if (!(probe.tA > reserve)) return { ok: false, reason: 'A 件在这个位置太薄' };
  if (!(probe.tB > reserve)) return { ok: false, reason: 'B 件在这个位置太薄' };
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

/* 给任意一根轴线配一对垂直基向量（销钉侧向壁厚检查要用） */
function perpBasis(n) {
  const helper = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(n, helper).normalize();
  const v = new THREE.Vector3().crossVectors(n, u).normalize();
  return { u, v };
}

/* 离 p 最近的那个三角面：点 + 几何法线（不保证朝外，壳体件绕向常常不统一） */
function nearestFace(bvh, p) {
  const t = {};
  const hit = bvh.closestPointToPoint(p, t);
  if (!hit || hit.faceIndex == null) return null;
  const g = bvh.geometry, pos = g.attributes.position, idx = g.index;
  const vi = (i) => new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i));
  const f = hit.faceIndex * 3;
  const a = idx ? vi(idx.getX(f)) : vi(f);
  const b = idx ? vi(idx.getX(f + 1)) : vi(f + 1);
  const c = idx ? vi(idx.getX(f + 2)) : vi(f + 2);
  const n = new THREE.Vector3().crossVectors(b.sub(a), c.sub(a));
  if (n.lengthSq() < 1e-12) return null;
  n.normalize();
  return { point: hit.point.clone(), normal: n, dist: hit.distance };
}

/* 配合面在 p 处的**局部法线**：A 侧与 B 侧最近表面的法线取平均，
   并统一朝向「从 A 穿进 B」。拟合平面法线是全局 PCA，弯接口（卡箍 / 套筒 / 球窝）上
   它可能正对空腔；真正能打销钉的方向是这一处的局部法线。 */
export function localNormalAt(bvhA, bvhB, p, fallback) {
  const fa = nearestFace(bvhA, p), fb = nearestFace(bvhB, p);
  if (!fa || !fb) return fallback ? fallback.clone() : null;
  const dir = fb.point.clone().sub(fa.point);          // 从 A 表面指向 B 表面
  const na = fa.normal.clone(), nb = fb.normal.clone();
  if (dir.lengthSq() > 1e-9) {
    dir.normalize();
    if (na.dot(dir) < 0) na.negate();
    if (nb.dot(dir) > 0) nb.negate();                  // B 的法线要朝回 A
  }
  let m = na.clone().add(nb);
  /* 两件正好对贴时两个最近点重合（dir 退化成 0），两面法线又正好相反，
     平均下来会抵消成 0 —— 这时候直接用 A 侧那一根（调用方 ± 两个方向都会试）。 */
  if (m.lengthSq() < 0.04) m = na.clone();
  if (m.lengthSq() < 1e-9) return fallback ? fallback.clone() : null;
  return m.normalize();
}

/* 同一个位置上，试多根方向：法线、45°、90°、135°、180°……
   环形/筒状接口（一件套着另一件）里，切削面拟合出来的法线往往正对空腔，
   沿它根本穿不到两件的材料；真正能打的销钉是径向的。
   以前只认那一根法线，于是中心永远"打不到 A/B"，只能挪到边上 —— 就是用户看到销钉歪在边缘的原因。 */
export function planPegAt(bvhA, bvhB, p, n, fbU, fbV, params) {
  const axes = [];
  /* 只去重"同向"的，正反两根都要留：planPeg 是分 A 面 / B 面的，
     同一根线从两头看结果完全不同（套筒件就是靠 180° 那根才打得到两件材料）。 */
  const push = (ax) => {
    const a = ax.clone();
    if (a.lengthSq() < 1e-9) return;
    a.normalize();
    if (!axes.some(b => a.dot(b) > 0.999)) axes.push(a);
  };
  push(n);
  push(n.clone().negate());
  for (const deg of [0, 45, 90, 135, 180, 225, 270, 315]) {
    const rad = deg * Math.PI / 180;
    push(fbU.clone().multiplyScalar(Math.cos(rad)).addScaledVector(fbV, Math.sin(rad)));
  }
  let best = null, bestScore = -1, firstFail = null, softBest = null, softScore = -1;
  /* 两轮：先按正常壁厚余量试；一根都放不下时，把余量收到 0.5 mm 再试一遍
     （薄壁套筒就靠这一轮留在中心，而不是被推到边上） */
  for (const reserve of [null, 0.5]) {
    const ps = reserve == null ? params : Object.assign({}, params, { wallReserve: reserve });
    for (const ax of axes) {
      const plan = planPeg(bvhA, bvhB, p, ax, ps);
      if (!plan.ok) { if (!firstFail) firstFail = plan; continue; }
      const s = Math.min(plan.holeA, plan.holeB);
      const cand = Object.assign({}, plan, { axis: ax, thinWall: reserve != null });
      /* 侧向壁厚只是"质量优先"的加分项：薄壁件的壁只有 1~2 mm，这项检查本来就容易
         冤枉好位置，所以先记下来当备选，别直接判死。 */
      if (s > softScore) { softScore = s; softBest = cand; }
      const { u, v } = perpBasis(ax);
      if (!lateralOk(bvhA, plan.probe.sA, ax, u, v, plan.r, -1, plan.len * 0.5)) {
        if (!firstFail) firstFail = { ok: false, reason: 'A 件销钉周围壁太薄' };
        continue;
      }
      if (!lateralOk(bvhB, plan.probe.sB, ax, u, v, plan.r, 1, plan.len * 0.5)) {
        if (!firstFail) firstFail = { ok: false, reason: 'B 件销钉周围壁太薄' };
        continue;
      }
      if (s > bestScore) { bestScore = s; best = cand; }
      if (bestScore >= params.size) break;      // 孔深有一整个直径就够了，不用再试
    }
    if (best) break;
  }
  return best || softBest || firstFail || { ok: false, reason: '这个位置放不下销钉' };
}

/* 硬约束：销钉必须真的「穿过」锚点所在的配合面。
   旧实现只要求 len > 0.8，于是会出现两种荒唐情况：
   ① 销钉躺在配合面里（轴线与接口法线成 90°）；
   ② 销钉画在离锚点 2~8 mm 的地方（两件表面都在锚点同一侧）。
   这两条一起卡死，销钉就一定在光标处、并且跨过配合面。 */
export function straddleOk(plan, tol = 1.5) {
  if (!plan || !plan.ok || !plan.probe) return false;
  const { aA, aB } = plan.probe;
  if (aA === null || aB === null || aA === undefined || aB === undefined) return false;
  if (Math.abs(aA) > tol || Math.abs(aB) > tol) return false;   // 两件表面都在锚点附近
  if (Math.abs(aB - aA) > 2.5) return false;                    // 两件贴得住（允许互嵌）
  if (!(plan.aEnd <= 0.2 && plan.bEnd >= -0.2)) return false;   // 销钉本体跨过锚点
  if (!(plan.len >= 1.0)) return false;
  return true;
}

/* ------------------------------------------------- 平面切割模式（v2.9） */
/* 平面切割之后，两件的配合面**就是那个切面**。所以销钉必须：
     ① 轴线 = 切面法线 —— 不能沿用切之前的局部表面法线（那根跟着原来的斜边/球窝走，钉一定歪）；
     ② 锚点落在切面上；
     ③ 切面必须真的切进**两件**的材料 —— 平面只能削掉材料，补不出一块面。
   孔深按「切完之后」的截面算，所以预览和生成可以走同一个函数，不会预览一套生成另一套。

   probeAxis 的口径：aA 是 A 朝 +n 那一面的坐标（A 在 -n 侧，所以这是它贴切面的那面），
   tA 是从那一面往 -n 的料厚；aB 是 B 朝 -n 那一面的坐标，tB 是往 +n 的料厚。 */
/* 沿切面法线把两件的**全部实体区间**扫出来（壳体件有好几段：壁 → 空腔 → 壁），
   再取贴住切面的那一段。probeAxis 只看第一段，壳体上会把「壁」当成整件料厚，
   于是切面明明从空腔里穿过去了，却被判成「这一头没有材料」。 */
export function probeCutPlane(bvhA, bvhB, p, n, clearance = 0) {
  const segs = (hits, toCoord) => {
    const cs = hits.map(toCoord).sort((a, b) => a - b);
    const out = [];
    for (let i = 0; i + 1 < cs.length; i += 2) out.push([cs[i], cs[i + 1]]);
    return out;
  };
  const sA = segs(hitsFrom(bvhA, p.clone().addScaledVector(n, FAR), n.clone().negate()),
    h => FAR - h.distance);
  const sB = segs(hitsFrom(bvhB, p.clone().addScaledVector(n, -FAR), n.clone()),
    h => h.distance - FAR);
  /* A 取切面 -n 一侧、离切面最近的那一段（跨过切面的算 gap=0，那一截会被切掉）；
     B 取 +n 一侧、离切面最近的那一段。 */
  function nearest(intervals, sign, face) {
    let best = null;
    for (const [lo, hi] of intervals) {
      const start = sign < 0 ? Math.min(hi, face) : Math.max(lo, face);
      const avail = sign < 0 ? start - lo : hi - start;
      if (avail <= 0) continue;
      const gap = Math.abs(start - face);
      if (!best || gap < best.gap) best = { gap, avail, start };
    }
    return best;
  }
  const a = nearest(sA, -1, 0);
  const b = nearest(sB, 1, clearance);
  return { a, b, sA, sB };
}

export function planPegOnCutPlane(bvhA, bvhB, p, n, params) {
  const { size, sizeTol, depth, depthTol } = params;
  const clearance = Math.max(0, Math.min(1, params.clearance ?? 0.2));
  const pc = probeCutPlane(bvhA, bvhB, p, n, clearance);
  if (!pc.a || pc.a.avail <= 0.05) return { ok: false, reason: 'A 件在切面这一侧没有材料' };
  if (!pc.b || pc.b.avail <= 0.05) return { ok: false, reason: 'B 件在切面这一侧没有材料' };
  /* 表面比切面高出一点点没关系 —— 那一截正好被切掉，切完贴切面的就是新面。
     只有「离切面还隔着一截空气」或「整件都在切面另一头」才是不行。 */
  if (pc.a.gap > 0.35) return { ok: false, reason: '切面没切进 A 件（还差 ' + pc.a.gap.toFixed(1) + ' mm）' };
  if (pc.b.gap > 0.35) return { ok: false, reason: '切面没切进 B 件（还差 ' + pc.b.gap.toFixed(1) + ' mm）' };
  const availA = pc.a.avail, availB = pc.b.avail;
  const wall = params.wallReserve != null
    ? params.wallReserve
    : Math.min(1.4, Math.max(0.7, size * 0.35));
  if (!(availA > wall + 0.35)) return { ok: false, reason: 'A 件在这个位置太薄（' + availA.toFixed(1) + ' mm）' };
  if (!(availB > wall + 0.35)) return { ok: false, reason: 'B 件在这个位置太薄（' + availB.toFixed(1) + ' mm）' };
  const wantHole = depth + depthTol;
  const holeA = Math.min(wantHole, Math.max(0.6, availA - wall));
  const holeB = Math.min(wantHole, Math.max(0.6, availB - wall));
  const clear = Math.min(Math.max(depthTol, 0.05), 0.3);
  const aEnd = pc.a.start - (holeA - clear);
  const bEnd = pc.b.start + (holeB - clear);
  const len = bEnd - aEnd;
  if (!(len > 0.8)) return { ok: false, reason: '两件相距太远，销钉连不上' };
  return {
    ok: true,
    axis: n.clone(),
    /* 切完之后配合面就是切面：A 在 0，B 让出 clearance 之后在 c，销钉从这里穿过去 */
    probe: {
      aA: pc.a.start, aB: pc.b.start, tA: availA, tB: availB, gap: pc.b.start - pc.a.start,
      sA: p.clone().addScaledVector(n, pc.a.start), sB: p.clone().addScaledVector(n, pc.b.start),
    },
    holeA, holeB, len, aEnd, bEnd, clear,
    r: size / 2, hr: size / 2 + sizeTol / 2,
    limited: holeA < wantHole - 1e-6 || holeB < wantHole - 1e-6,
    onCutPlane: true,
  };
}

/* 在切面上挑一个「两件都咬得住」的位置。
   切面中心常常正好落在空腔里（未拆件的球窝 / 套筒中心就是个洞），
   所以把接触点投到切面上逐个试，取「孔最深 + 离中心最近」的那一点。
   一个都站不住就返回 null —— 说明这个接口根本没法靠切一刀解决。 */
export function placePegsOnCutPlane(bvhA, bvhB, info, n, d, params, opts = {}) {
  const center = info.center;
  const tol = opts.tol != null ? opts.tol : 3;
  /* 只认切刀覆盖到的地方：销钉落在切面外面的话，打的还是原来那块弯面，等于没切 */
  const cutCenter = center.clone().addScaledVector(info.normal, params.cutOffset || 0);
  const half = Math.max(1.5, Math.max(3, params.cutSize || 16) / 2 - 1.0);
  const insideCut = (p) => {
    const rel = p.clone().sub(cutCenter);
    return Math.abs(rel.dot(info.u)) <= half && Math.abs(rel.dot(info.v)) <= half;
  };
  const all = [];
  const add = (p) => {
    if (!p) return;
    if (p.distanceTo(center) > (opts.maxDist || 40)) return;
    if (all.some(q => q.distanceTo(p) < 0.6)) return;
    all.push(p);
  };
  add(center.clone().addScaledVector(n, d - center.dot(n)));
  for (const q of info.pts || []) {
    const off = q.dot(n) - d;
    if (Math.abs(off) > tol) continue;
    add(q.clone().addScaledVector(n, -off));
  }
  /* 薄壁件（壳、套筒）正常的壁厚余量会把好位置判死，跟 planPegAt 一样收一轮再试 */
  const tryList = (list) => {
    for (const wallReserve of [null, 0.5]) {
      const ps = wallReserve == null ? params : Object.assign({}, params, { wallReserve });
      let best = null, bestScore = -Infinity;
      let bestNear = null, bestNearDist = Infinity;
      let bestLat = null, bestLatScore = -Infinity, bestLatNear = null, bestLatNearDist = Infinity;
      for (const p of list) {
        const pl = planPegOnCutPlane(bvhA, bvhB, p, n, ps);
        if (!pl.ok) continue;
        const m = Math.min(pl.holeA, pl.holeB);
        const dd = p.distanceTo(center);
        /* 用户要的是「放在截面中心」：孔深已经达标的位置里，取离中心最近的那个；
           孔深都不达标，才退而求其次挑孔最深的。 */
        if (m >= params.depth - 1e-6 && dd < bestNearDist) { bestNearDist = dd; bestNear = { pl, p }; }
        const score = m - 0.06 * dd;
        if (score > bestScore) { bestScore = score; best = { pl, p }; }
        /* 侧向也是肉才叫真的咬得住：贴着内孔/边缘打，孔会破到空腔里，打印出来一掰就断。 */
        const { u, v } = perpBasis(n);
        const okLat = lateralOk(bvhA, p, n, u, v, pl.r, -1, pl.len * 0.5) &&
          lateralOk(bvhB, p, n, u, v, pl.r, 1, pl.len * 0.5);
        if (!okLat) continue;
        if (m >= params.depth - 1e-6 && dd < bestLatNearDist) { bestLatNearDist = dd; bestLatNear = { pl, p }; }
        if (score > -Infinity && (!bestLat || score > bestLatScore)) { bestLatScore = score; bestLat = { pl, p }; }
      }
      const pick = bestLatNear || bestLat || bestNear || best;
      if (pick) { pick.pl.thinWall = wallReserve != null; return pick; }
    }
    return null;
  };
  const hit = tryList(all.filter(insideCut));
  if (hit) { hit.pl.p = hit.p; return hit.pl; }
  /* 落在切面外面的点：几何上能打、只是切面太小没盖住它。
     顺手算一下「切面至少要多大」，好让界面直接告诉用户该往哪调。 */
  const loose = tryList(all);
  if (loose && opts) {
    const rel = loose.p.clone().sub(cutCenter);
    opts.needSize = Math.ceil(2 * (Math.max(Math.abs(rel.dot(info.u)), Math.abs(rel.dot(info.v))) + 1.2));
  }
  return null;
}

/* 表面锚点上的销钉方案：沿该处的**局部法线**打。
   弯接口（卡箍 / 套筒 / 球窝）上拟合平面法线会正对空腔，只有局部法线才是能穿过去的方向。
   分三级往外放：① 只用 ±局部法线（最正，就是用户要的「垂直横穿」）；
   ② 不够深才加 20° 小锥；③ 还不够才加到 35°。超过 35° 的一律不用 ——
   销钉不许斜着躺在配合面上。
   opts.stage：1 / 2 / 3（默认 3，自动布点会先用低级别批量筛点）。 */
export function planPegOnSurface(bvhA, bvhB, p, params, opts = {}) {
  const m = localNormalAt(bvhA, bvhB, p, opts.fallback || null);
  if (!m) return { ok: false, reason: '这里摸不到配合面' };
  const stage = opts.stage || 3;
  const axes = [];
  const push = (ax) => {
    const a = ax.clone();
    if (a.lengthSq() < 1e-9) return;
    a.normalize();
    if (!axes.some(b => a.dot(b) > 0.999)) axes.push(a);
  };
  push(m);
  push(m.clone().negate());
  if (stage >= 2) {
    const { u, v } = perpBasis(m);
    for (const tiltDeg of stage >= 3 ? [20, 35] : [20]) {
      const ct = Math.cos(tiltDeg * Math.PI / 180), st = Math.sin(tiltDeg * Math.PI / 180);
      for (let k = 0; k < 4; k++) {
        const ang = k * Math.PI / 2;
        const side = u.clone().multiplyScalar(Math.cos(ang)).addScaledVector(v, Math.sin(ang));
        const base = m.clone().multiplyScalar(ct).addScaledVector(side, st);
        push(base);
        push(base.clone().negate());
      }
    }
  }
  const wantDeep = Math.min(params.size, (params.depth || params.size) + (params.depthTol || 0)) * 0.9;
  /* 排序（字典序）：① 两侧孔深够不够 ② 销钉周围侧壁够不够厚 ③ 偏角小 ④ 孔深大。
     注意侧壁检查只能当「同档之间的取舍」，不能当硬门槛 ——
     否则会出现「为了侧壁好看，把一根只咬 0.8 mm 的斜销钉排在只咬 2.2 mm 的正销钉前面」。 */
  const better = (k1, k2) => {
    if (!k2) return true;
    for (let i = 0; i < k1.length; i++) {
      if (Math.abs(k1[i] - k2[i]) > 1e-9) return k1[i] > k2[i];
    }
    return false;
  };
  let best = null, bestKey = null, firstFail = null;
  for (const reserve of [null, 0.5]) {
    const ps = reserve == null ? params : Object.assign({}, params, { wallReserve: reserve });
    for (const ax of axes) {
      const plan = planPeg(bvhA, bvhB, p, ax, ps);
      if (!plan.ok) { if (!firstFail) firstFail = plan; continue; }
      if (!straddleOk(plan)) {
        if (!firstFail) firstFail = { ok: false, reason: '这个位置销钉穿不过配合面' };
        continue;
      }
      const s = Math.min(plan.holeA, plan.holeB);
      const deep = s >= wantDeep;
      const tilt = Math.acos(Math.min(1, Math.abs(ax.dot(m)))) * 180 / Math.PI;
      const { u: uu, v: vv } = perpBasis(ax);
      const lateral = lateralOk(bvhA, plan.probe.sA, ax, uu, vv, plan.r, -1, plan.len * 0.5) &&
        lateralOk(bvhB, plan.probe.sB, ax, uu, vv, plan.r, 1, plan.len * 0.5);
      const key = [deep ? 1 : 0, lateral ? 1 : 0, -tilt, s];
      if (better(key, bestKey)) {
        bestKey = key;
        best = Object.assign({}, plan, {
          axis: ax, tilt, lateral, deep, onSurface: true, thinWall: reserve != null,
        });
      }
    }
    if (best && best.deep) break;      // 够深就收工，不必再放宽壁厚余量
  }
  const out = best || firstFail || { ok: false, reason: '这个位置放不下销钉' };
  out.localNormal = m;
  return out;
}

/* 布点：默认就一根。候选点从「接触面中心」开始；中心不在真实配合面上时
   （弯接口的质心落在空腔里）退到真实接触点；每个候选都沿该处的局部法线打销钉，
   并且必须真的穿过配合面（straddleOk）。
   分级扫描：先用「只走局部法线」把所有接触点筛一遍（便宜），
   找到够深的位置就收工；找不到再放宽到 20° / 35° 小锥角。 */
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

  const evaluate = (p, stage) => {
    const uv = { x: p.clone().sub(c).dot(u), y: p.clone().sub(c).dot(v) };
    if (!insidePoly(uv.x, uv.y, hull)) return null;
    const plan = planPegOnSurface(bvhA, bvhB, p, params, { fallback: n, stage });
    if (!plan.ok) return null;
    if (Math.abs(plan.probe.gap) > 2.5) return null;
    /* 离凸包边太近（< 销钉半径 + 0.9 mm）算「贴边」，排序上降一档 */
    plan.interior = distToPoly(uv.x, uv.y, hull) >= margin;
    return plan;
  };

  /* 排序：两侧都够深 > 不贴边 > 偏角小 > 孔深大 > 离中心近 */
  let best = null;
  const better = (a, b) => {
    if (!b) return true;
    if (a.deep !== b.deep) return a.deep > b.deep;
    if (a.interior !== b.interior) return a.interior > b.interior;
    if (Math.abs(a.tilt - b.tilt) > 1e-6) return a.tilt < b.tilt;
    if (Math.abs(a.score - b.score) > 1e-6) return a.score > b.score;
    return a.d < b.d;
  };
  const consider = (p, edge, stage) => {
    const plan = evaluate(p, stage);
    if (!plan) return;
    const s = Math.min(plan.holeA, plan.holeB);
    const cand = {
      p: p.clone(), n: plan.axis.clone(), edge, offSurface: false,
      score: s, deep: plan.deep ? 1 : 0, tilt: plan.tilt || 0,
      interior: plan.interior ? 1 : 0,
      d: p.distanceToSquared(c),
    };
    if (better(cand, best)) best = cand;
  };
  const done = () => [{ p: best.p, n: best.n, edge: best.edge, offSurface: false }];
  const good = () => best && best.deep === 1 && best.tilt <= 20.5;

  /* 1) 圆心：平面接口上这里就是配合面。中心能打就一定用中心
        （用户要的就是截面中心，深浅他自己能从提示里看到）；弯接口上它多半落在空腔里。 */
  consider(c, 'center', 3);
  if (best && best.edge === 'center' && best.score >= 0.8) return done();

  /* 2) 真实接触点当锚点：这些点两件表面贴在一起，是一定能穿过去的位置。
        先只用局部法线把靠近中心的 600 个点全扫一遍（每个点 2 根轴，便宜），
        扫完再挑最好的那一个 —— 不能「遇到第一个够深的就收工」，
        否则可能停在 4.1/2.0 上，而旁边 2 mm 就有 4.1/4.1。 */
  const ranked = (info.pts && info.pts.length)
    ? info.pts.slice().sort((a, b) => a.distanceTo(c) - b.distanceTo(c))
    : [];
  if (ranked.length) {
    for (const q of ranked.slice(0, 600)) consider(q, 'contact', 1);
    if (good()) return done();
    /* 局部法线上没有够深的位置（薄壁 / 局部有洞）：放宽到 20° 小锥角 */
    for (const q of ranked.slice(0, 400)) consider(q, 'contact', 2);
    if (good()) return done();
    /* 最后才允许 35°：只在最靠近中心的 120 个点上试，避免拖慢预览 */
    for (const q of ranked.slice(0, 120)) consider(q, 'contact', 3);
    if (best) return done();
  }
  // 3) 由内向外找（平面上的点，靠表面法线 + straddle 约束筛）
  for (let rr = 0.4; rr <= 10; rr += 0.4) {
    for (let k = 0; k < 16; k++) {
      const a = k * Math.PI / 8;
      const p = c.clone().addScaledVector(u, Math.cos(a) * rr).addScaledVector(v, Math.sin(a) * rr);
      consider(p, 'search', 3);
      if (good()) return done();
    }
  }
  if (best) return done();
  /* 4) 兜底：老的多轴方案。它不保证销钉穿过配合面，所以标 offSurface，
     界面会明确警告「这根销钉没有穿过配合面」。 */
  const legacy = planPegAt(bvhA, bvhB, c, n, u, v, params);
  if (legacy.ok) {
    return [{ p: c.clone(), n: legacy.axis.clone(), edge: 'fallback', offSurface: true }];
  }
  return [];
}

/* ---------------------------------------------------------------- Manifold */
function toManifold(geometry) {
  const pos = geometry.attributes.position.array;
  let triVerts;
  if (geometry.index) triVerts = new Uint32Array(geometry.index.array);
  else {
    triVerts = new Uint32Array(pos.length / 3);
    for (let i = 0; i < triVerts.length; i++) triVerts[i] = i;
  }
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts });
  mesh.merge();
  /* 非封闭实体的网格，wasm 构造函数会直接抛 ManifoldError('Not manifold')，
     以前这个异常一路冒到界面上，用户只看到一句英文 “Not manifold”。 */
  const man = new wasm.Manifold(mesh);
  const status = man.status();
  if (String(status) !== 'NoError') {
    man.delete();
    throw new NotSolidError('这件模型不是封闭实体（' + status + '）', null);
  }
  /* 单片（单层曲面）补完洞会变成「零体积的封闭壳」，拓扑合法但布尔运算拿它没辙 */
  if (!(man.volume() > 1e-6)) {
    man.delete();
    throw new NotSolidError('这件没有厚度（单层片），切不出销钉孔', null);
  }
  return man;
}

export function geoToManifold(geometry) {
  try {
    return toManifold(geometry);
  } catch (e) {
    /* 打不开就先试着补洞 —— 拆件类模型经常只是接缝处漏了几个洞，
       补好就能照常切销钉，不用逼用户回去改模型。 */
    const r = repairedOf(geometry);
    if (r.added > 0) {
      try {
        const man = toManifold(r.geo);
        lastRepair = { source: geometry, geo: r.geo, holes: r.holes, added: r.added };
        return man;
      } catch (e2) {
        if (e2 instanceof NotSolidError) {
          throw new NotSolidError(e2.message + '（已自动补了 ' + r.holes + ' 个开口仍然不行）', e2);
        }
      }
    }
    throw new NotSolidError('这件模型是空心的 / 有破面，补洞后仍然不是封闭实体，切不出销钉孔', e);
  }
}

/* 最近一次为了布尔运算而补洞的记录（界面用它告诉用户「已自动补洞」） */
let lastRepair = null;
export function takeRepairInfo() {
  const r = lastRepair;
  lastRepair = null;
  return r;
}

/* 补洞：把「表面基本完整、但接缝/开口处漏了几个洞」的壳补成封闭实体。
   做法很朴素 —— 焊接重复顶点 → 找出只被一个三角形用到的边（洞的边界）→
   把边界串成环 → 每个环用一个中心点扇形补面。
   只负责「把洞封住」，不动原有表面，所以肉眼几乎看不出变化，但布尔运算能用了。 */
export function repairShell(geometry) {
  const src = geometry.attributes.position;
  if (!src) return { geo: geometry, added: 0, holes: 0, welded: 0 };
  const n = src.count;
  const idxArr = geometry.index ? geometry.index.array : null;

  geometry.computeBoundingBox();
  const bb = geometry.boundingBox;
  const diag = bb ? bb.max.clone().sub(bb.min).length() : 1;
  const q = Math.max(1e-9, diag * 1e-7);          // 量化尺度：包围盒对角线的千万分之一

  // 1) 焊接重复顶点（FBX/OBJ 里常见：同一个位置存了好几份顶点）
  const map = new Map();
  const remap = new Uint32Array(n);
  const outPos = [];
  for (let i = 0; i < n; i++) {
    const x = src.getX(i), y = src.getY(i), z = src.getZ(i);
    const k = `${Math.round(x / q)}_${Math.round(y / q)}_${Math.round(z / q)}`;
    let v = map.get(k);
    if (v === undefined) { v = map.size; map.set(k, v); outPos.push(x, y, z); }
    remap[i] = v;
  }
  const V = outPos.length / 3;
  const triCount = (idxArr ? idxArr.length : n) / 3;
  const tri = new Uint32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    tri[t * 3] = remap[idxArr ? idxArr[t * 3] : t * 3];
    tri[t * 3 + 1] = remap[idxArr ? idxArr[t * 3 + 1] : t * 3 + 1];
    tri[t * 3 + 2] = remap[idxArr ? idxArr[t * 3 + 2] : t * 3 + 2];
  }

  // 2) 有向边计数，正反不平衡的就是洞边
  const dir = new Map();
  for (let t = 0; t < triCount; t++) {
    const a = tri[t * 3], b = tri[t * 3 + 1], c = tri[t * 3 + 2];
    if (a === b || b === c || c === a) continue;   // 退化三角形不算边
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const k = u * V + v;
      dir.set(k, (dir.get(k) || 0) + 1);
    }
  }
  const boundary = [];                              // [u, v]
  for (const [k, c] of dir) {
    const u = Math.floor(k / V), v = k % V;
    const rc = dir.get(v * V + u) || 0;
    if (c > rc) for (let i = rc; i < c; i++) boundary.push(u, v);
  }
  if (!boundary.length) return { geo: geometry, added: 0, holes: 0, welded: n - V };

  // 3) 把边界边串成环
  const outgoing = new Map();                       // u -> [v...]
  for (let i = 0; i < boundary.length; i += 2) {
    const u = boundary[i], v = boundary[i + 1];
    if (!outgoing.has(u)) outgoing.set(u, []);
    outgoing.get(u).push(v);
  }
  const loops = [];
  for (const [u0] of outgoing) {
    let u = u0;
    while (outgoing.has(u) && outgoing.get(u).length) {
      const loop = [u];
      let cur = u;
      let guard = 0;
      while (guard++ < 1e6) {
        const list = outgoing.get(cur);
        if (!list || !list.length) break;
        const nxt = list.pop();
        if (nxt === loop[0]) break;                 // 环闭合
        loop.push(nxt);
        cur = nxt;
      }
      if (loop.length >= 3) loops.push(loop);
    }
  }
  if (!loops.length) return { geo: geometry, added: 0, holes: 0, welded: n - V };

  // 4) 每个环用一个中心点扇形补面（绕向与洞边相反，法线才朝外）
  const addTri = [];
  for (const loop of loops) {
    let cx = 0, cy = 0, cz = 0;
    for (const i of loop) { cx += outPos[i * 3]; cy += outPos[i * 3 + 1]; cz += outPos[i * 3 + 2]; }
    cx /= loop.length; cy /= loop.length; cz /= loop.length;
    const ci = outPos.length / 3;
    outPos.push(cx, cy, cz);
    for (let k = 0; k < loop.length; k++) {
      const u = loop[k], v = loop[(k + 1) % loop.length];
      addTri.push(v, u, ci);
    }
  }
  const newTri = new Uint32Array(tri.length + addTri.length);
  newTri.set(tri, 0);
  newTri.set(addTri, tri.length);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(outPos), 3));
  geo.setIndex(new THREE.BufferAttribute(newTri, 1));
  geo.computeVertexNormals();
  geo.userData = { ...(geometry.userData || {}), repaired: true };
  return { geo, added: addTri.length / 3, holes: loops.length, welded: n - V };
}

/* 修好的几何缓存：同一份源几何只补一次洞 */
const repairCache = new WeakMap();
export function repairedOf(geometry) {
  const c = repairCache.get(geometry);
  if (c) return c;
  const r = repairShell(geometry);
  repairCache.set(geometry, r);
  repairCache.set(r.geo, { geo: r.geo, added: 0, holes: 0, welded: 0 });
  return r;
}

/* 「本来就不是实体」这一类错误，界面上要给出可操作的说明，而不是英文报错 */
export class NotSolidError extends Error {
  constructor(msg, cause) {
    super(msg);
    this.name = 'NotSolidError';
    this.notSolid = true;
    this.cause = cause;
  }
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

function cylinder(radius, height, segments, base, axis, angle = 0) {
  const c = wasm.Manifold.cylinder(height, radius, radius, segments, false);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis.clone().normalize());
  if (angle) q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle));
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
  const cutU = u.clone().addScaledVector(n, -u.dot(n)).normalize();
  const cutV = new THREE.Vector3().crossVectors(n, cutU);
  const basis = new THREE.Matrix4().makeBasis(cutU, cutV, n);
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

/* 整体外扩：绕工具件自身包围盒中心放大 1 + c/R（R = 包围盒对角线的一半），
   等效于表面朝各个方向外扩约 c。
   用于「多件一起让位」——额外零件离接口很远，不能复用 clearanceTool
   （那个是绕接口中心缩放 + 沿法线平移，远了会变形）。 */
export function expandUniform(man, c) {
  const b = man.boundingBox();
  const ctr = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  const R = 0.5 * Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) || 1;
  const k = 1 + Math.max(0, c) / R;
  let out = man.translate([-ctr[0], -ctr[1], -ctr[2]]);
  const sc = out.scale([k, k, k]);
  out.delete(); out = sc;
  const back = out.translate(ctr);
  out.delete();
  return back;
}

/* 沿顶点法线把网格整体外扩 c（mm）。顶点按位置合并后共用同一偏移，不会拉开裂缝。
   比绕中心缩放准：细长件的薄方向也能外扩到 c。 */
export function expandGeometryAlongNormals(geometry, c) {
  const src = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  const pos = src.attributes.position;
  const n = pos.count;
  const out = new Float32Array(pos.array);
  const acc = new Map();
  const keyOf = (i) => {
    const x = Math.round(pos.getX(i) * 200), y = Math.round(pos.getY(i) * 200), z = Math.round(pos.getZ(i) * 200);
    return x + ',' + y + ',' + z;
  };
  const a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3(), nrm = new THREE.Vector3();
  for (let i = 0; i + 2 < n; i += 3) {
    a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, i + 1); d.fromBufferAttribute(pos, i + 2);
    nrm.copy(b).sub(a).cross(d.sub(a));
    const len = nrm.length();
    if (len < 1e-12) continue;
    nrm.multiplyScalar(1 / len);
    const fk = nrm.x.toFixed(3) + ',' + nrm.y.toFixed(3) + ',' + nrm.z.toFixed(3);
    for (let k = 0; k < 3; k++) {
      const id = i + k;
      const kk = keyOf(id);
      let e = acc.get(kk);
      if (!e) { e = { x: 0, y: 0, z: 0, ids: [], fn: [], seen: new Set() }; acc.set(kk, e); }
      e.ids.push(id);
      /* 同一个面拆成多个三角时不能重复累加，否则顶点法线会偏向三角形多的那一面 */
      if (!e.seen.has(fk)) {
        e.seen.add(fk);
        e.x += nrm.x; e.y += nrm.y; e.z += nrm.z;
        e.fn.push([nrm.x, nrm.y, nrm.z]);
      }
    }
  }
  for (const e of acc.values()) {
    const l = Math.hypot(e.x, e.y, e.z) || 1;
    const nx = e.x / l, ny = e.y / l, nz = e.z / l;
    /* 尖角处顶点法线是几个面的平均，直接按 c 推会让每个面只外扩 c·cosθ（方盒角上只有 0.58c）。
       按「最斜的那个相邻面」补偿，保证每个相邻面都至少外扩 c；上限 3c 防止针尖处炸开。 */
    let minDot = 1;
    for (const f of e.fn) minDot = Math.min(minDot, nx * f[0] + ny * f[1] + nz * f[2]);
    const k2 = 1 / Math.max(0.34, minDot);
    const dx = nx * c * k2, dy = ny * c * k2, dz = nz * c * k2;
    for (const id of e.ids) {
      out[id * 3] += dx; out[id * 3 + 1] += dy; out[id * 3 + 2] += dz;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(out, 3));
  try { src.dispose(); } catch (e) { /* ignore */ }
  return g;
}

/* 把工具件整体外扩 c：优先沿法线精确外扩，失败则退回绕中心缩放（会略小于 c）。 */
export function dilateManifold(man, c) {
  if (!(c > 0)) return null;
  try {
    const geo = manifoldToGeometry(man);
    const ex = expandGeometryAlongNormals(geo, c);
    try { geo.dispose(); } catch (e) { /* ignore */ }
    try {
      const out = geoToManifold(ex);
      try { ex.dispose(); } catch (e) { /* ignore */ }
      return out;
    } catch (e) {
      try { ex.dispose(); } catch (e2) { /* ignore */ }
      return expandUniform(man, c);
    }
  } catch (e) {
    try { return expandUniform(man, c); } catch (e2) { return null; }
  }
}

/* ---------------------------------------------------------------- 直壁让位（v2.10） */
// Project the local solid into the extraction plane. The oriented contours
// retain internal holes, concavities and disconnected islands.
export function plugSilhouette(mesh, info, d, c = 0, opts = {}) {
  const scope = new GeometryScope();
  try {
    const { u, v } = perpBasis(d);
    const frame = new THREE.Matrix4().makeBasis(u, v, d).setPosition(info.center);
    const plug = opts.solid || scope.own(geoToManifold(mesh.geometry));
    const local = scope.own(plug.transform(frame.clone().invert().elements));
    let radius = 6;
    for (const [x, y] of info.hull || []) radius = Math.max(radius, Math.hypot(x, y));
    const radial = opts.radial ?? radius + 10;
    const window = scope.own(wasm.Manifold.cylinder(2 * (opts.win ?? 14), radial, radial, 64, true));
    const region = scope.own(local.intersect(window));
    if (volumeOf(region, '接口投影') <= 1e-6) return null;
    const projection = scope.own(region.project());
    const outline = c > 0 ? scope.own(projection.offset(c, 'Round', 2, 32)) : projection;
    const contours = outline.toPolygons();
    if (!contours.length) return null;
    const poly = contours.reduce((a, b) => polyArea(a) >= polyArea(b) ? a : b);
    let rMax = 0, count = 0;
    for (const loop of contours) for (const [x, y] of loop) {
      rMax = Math.max(rMax, Math.hypot(x, y));
      count++;
    }
    return { poly, contours, u, v, rMax, count };
  } finally { scope.close(); }
}

/* 把 (u,v) 平面上的凸多边形沿 d 从 s0 拉到 s1，返回世界坐标 BufferGeometry。
   s 是「沿 d 的绝对坐标」（点 · d），凸包逆时针 + u×v=d，保证外侧法线朝外。 */
export function prismAlong(poly, center, u, v, d, s0, s1) {
  let lo = s0, hi = s1;
  if (hi < lo) { const t = lo; lo = hi; hi = t; }
  const sC = center.dot(d);
  const at = (x, y, s) => center.clone()
    .addScaledVector(u, x).addScaledVector(v, y).addScaledVector(d, s - sC);
  const n = poly.length;
  const verts = [];
  for (let i = 0; i < n; i++) verts.push(at(poly[i][0], poly[i][1], lo).toArray());
  for (let i = 0; i < n; i++) verts.push(at(poly[i][0], poly[i][1], hi).toArray());
  const idx = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(i, j, n + j, i, n + j, n + i);          // 侧壁，外法线朝外
  }
  for (let i = 1; i < n - 1; i++) idx.push(n, n + i, n + i + 1);   // hi 端盖朝 +d
  for (let i = 1; i < n - 1; i++) idx.push(0, i + 1, i);           // lo 端盖朝 -d
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts.flat(), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/* 能不能直线装进去：插件表面的每一个点，沿 +d 往外抽，路径上不能有 host 的实体。
   抽得出去 ⇔ 反着推得进来。只看直线，不检查旋转（刻意保守）。
   返回 { ok, blocked, checked, reach, worstAt } */
/* ---------------------------------------------------------------- 装配检查（v2.12） */
/* 表面面积分层抽样：按三角形面积分配采样点，而不是「每 N 个顶点取一个」。
   好处：粗网格也铺得开（顶点少时不会只采到几个角），细网格不会挤在局部，
   同一个形状换个三角密度结论不会跳。用确定性的低差异序列，可复现。 */
function sampleSurface(mesh, maxN) {
  const g = mesh && mesh.geometry;
  const pos = g && g.attributes.position;
  if (!pos || pos.count < 3) return null;
  const idx = g.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  if (!triCount) return null;
  const gi = (t, k) => (idx ? idx.getX(t * 3 + k) : t * 3 + k);
  const areas = new Float64Array(triCount);
  let total = 0;
  const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  for (let t = 0; t < triCount; t++) {
    va.fromBufferAttribute(pos, gi(t, 0));
    vb.fromBufferAttribute(pos, gi(t, 1));
    vc.fromBufferAttribute(pos, gi(t, 2));
    ab.subVectors(vb, va); ac.subVectors(vc, va);
    const ar = 0.5 * ab.cross(ac).length();
    areas[t] = ar > 0 ? ar : 0;
    total += areas[t];
  }
  if (!(total > 0)) return null;
  const N = Math.max(24, Math.min(maxN, triCount * 2));
  const pts = [];
  let acc = 0, t = 0;
  for (let i = 0; i < N; i++) {
    const target = ((i + 0.5) / N) * total;
    while (t < triCount - 1 && acc + areas[t] < target) { acc += areas[t]; t++; }
    // 两个低差异序列 → 三角形内的均匀重心坐标
    let u = (i * 0.6180339887498949) % 1;
    let v = (i * 0.7548776662466927) % 1;
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const w = 1 - u - v;
    const p = new THREE.Vector3();
    p.addScaledVector(va.fromBufferAttribute(pos, gi(t, 0)), w);
    p.addScaledVector(vb.fromBufferAttribute(pos, gi(t, 1)), u);
    p.addScaledVector(vc.fromBufferAttribute(pos, gi(t, 2)), v);
    pts.push(p);
  }
  return { pts, total, triCount };
}

/* 统一的三态返回：pass / blocked / unknown。
   unknown 表示「没算成」——既不能当成通过，也不能触发更激进的削料。 */
function checkResult(status, patch = {}) {
  return {
    status, ok: status === 'pass' ? true : (status === 'blocked' ? false : null),
    blocked: 0, inside: 0, checked: 0, reach: 0, worstAt: null,
    method: 'surface-area', reason: '', ...patch,
  };
}

export function assemblyCheck(hostMesh, plugMesh, d, opts = {}) {
  const maxN = opts.maxN ?? 900;
  if (!d || !isFinite(d.x + d.y + d.z) || d.lengthSq() < 1e-12) {
    return checkResult('unknown', { reason: '插入方向没定下来' });
  }
  const dN = d.clone().normalize();
  let bvhHost;
  try {
    bvhHost = bvhOf(hostMesh);
  } catch (e) {
    return checkResult('unknown', { reason: '对面那件的网格读不出来：' + (e.message || e) });
  }
  const s = sampleSurface(plugMesh, maxN);
  if (!s) return checkResult('unknown', { reason: '插头件没有可采样的表面（空网格？）' });

  // host 沿 d 能伸多远（决定射线要打多长）
  let hb = bvhHost.geometry && bvhHost.geometry.boundingBox;
  if (!hb) {
    try { bvhHost.geometry.computeBoundingBox(); hb = bvhHost.geometry.boundingBox; } catch (e) { hb = null; }
  }
  if (!hb) return checkResult('unknown', { reason: '对面那件没有包围盒' });
  let far = 0, pMin = Infinity;
  for (let i = 0; i < 8; i++) {
    const x = i & 1 ? hb.max.x : hb.min.x;
    const y = i & 2 ? hb.max.y : hb.min.y;
    const z = i & 4 ? hb.max.z : hb.min.z;
    far = Math.max(far, x * dN.x + y * dN.y + z * dN.z);
  }
  for (const p of s.pts) pMin = Math.min(pMin, p.dot(dN));
  if (!isFinite(pMin) || !isFinite(far)) return checkResult('unknown', { reason: '算不出射程' });
  const len = Math.max(4, far - pMin + 4);

  /* 「两件本来就互相占着」和「真的直着扣不进去」分成两件事。
     判据是射线穿过 host 的次数：奇数次 = 起点在 host 实体里面（互插），
     贴形让位会消掉，不算「扣不进」；偶数次才是真挡。 */
  let blocked = 0, inside = 0, checked = 0, reach = len, worstAt = null;
  for (const p of s.pts) {
    checked++;
    const o = p.clone().addScaledVector(dN, 0.03);   // 让开贴合面本身
    const hits = hitsFrom(bvhHost, o, dN);
    if (!hits.length) continue;
    const startsInside = hits.length % 2 === 1;
    if (startsInside) inside++;
    // Ignore the first exit from existing overlap, but count subsequent re-entry.
    const hit = hits[startsInside ? 1 : 0];
    if (!hit) continue;
    if (hit.distance <= len) {
      blocked++;
      const r = hit.distance + 0.03;
      if (r < reach) { reach = r; worstAt = p.clone(); }
    }
  }
  if (checked === 0) return checkResult('unknown', { reason: '一个采样点都没打出去' });
  const status = blocked > 0 ? 'blocked' : 'pass';
  return checkResult(status, {
    blocked, inside, checked, reach: +reach.toFixed(2), worstAt,
    reason: status === 'blocked'
      ? `${blocked} 个点直线走不通（最近被挡在 ${(+reach).toFixed(2)} mm 处）`
      : '',
  });
}

/* 直壁让位：用「插件轮廓沿插入方向拉出的柱体」去打掉 host 的挡料。
   hostMan = 被削的那一件；plugMesh = 插进去的那一件（取它的轮廓）。
   返回 { man（新 host）, removedMan（削掉那块，用于预览/测量）, removed, d, poly, s0, s1 } */
export function carveStraightWall(hostMan, plugMesh, info, params = {}, plugSolid = null) {
  const n = cutNormal(info, params);
  /* d = 插件被抽出的方向。A 在 -n 侧、B 在 +n 侧：
     削 B（B 是空腔件，A 是插件）→ A 往 -n 抽；削 A → B 往 +n 抽。 */
  const side = params.carveSide === 'A' ? 'A' : 'B';
  const d = (side === 'B' ? n.clone().negate() : n.clone());
  if (params.wallFlip) d.negate();
  d.normalize();
  const c = Math.max(0, Math.min(1.5, params.clearance ?? 0.2));
  const sil = plugSilhouette(plugMesh, info, d, c, { solid: plugSolid });
  if (!sil) throw new Error('这一片接口上取不到插件的轮廓，换个位置再试。');

  const hb = hostMan.boundingBox();
  let far = 0;
  for (let i = 0; i < 8; i++) {
    const x = i & 1 ? hb.max[0] : hb.min[0];
    const y = i & 2 ? hb.max[1] : hb.min[1];
    const z = i & 4 ? hb.max[2] : hb.min[2];
    far = Math.max(far, x * d.x + y * d.y + z * d.z);
  }
  const sC = info.center.dot(d);
  const s0 = sC - 1.5;                       // 接口平面稍往里，别把腔底削掉
  const sAuto = far + 2;                     // 自动：一直打通到 host 外面
  const s1 = (params.wallDepth > 0) ? Math.min(sAuto, sC + params.wallDepth) : sAuto;
  if (s1 - s0 < 1) throw new Error('让位深度太小，柱体拉不出来，调大一点再试。');

  const scope = new GeometryScope();
  try {
    const local = scope.own(wasm.Manifold.extrude(sil.contours, s1 - s0));
    const base = info.center.clone().addScaledVector(d, s0 - sC);
    const frame = new THREE.Matrix4().makeBasis(sil.u, sil.v, d).setPosition(base);
    const tool = scope.own(local.transform(frame.elements));
    const [removedMan, next] = hostMan.split(tool).map(m => scope.own(m));
    const removed = volumeOf(removedMan, '直壁让位');
    if (volumeOf(next, '直壁让位') <= 1e-6) throw new Error('这个方向会削光整件，请翻转插入方向');
    return { man: scope.take(next), removedMan: scope.take(removedMan), removed, d, poly: sil.poly, s0, s1, rMax: sil.rMax };
  } finally { scope.close(); }
}

/* ---------------------------------------------------------------- 按需让位（v2.11） */
/* 先贴形、再检查、真挡才拉柱体 —— 三档里最省料的一档。
   ① 贴形：把两件互相占着的部分减掉（这一步任何情况下都得做，否则两件打出来会打架）；
   ② 检查：按插件件每一点沿插入方向直线抽出，看还有没有真挡路的；
   ③ 只有真的挡住才拉柱体，把入口打通。
   对「本来就是贴着的两件」通常停在 ①，削掉的就是互插那一层薄壳，外观几乎看不出来。 */
export function carveByNeed(hostMan, plugMan, plugMesh, info, params = {}) {
  const n = cutNormal(info, params);
  const side = params.carveSide === 'A' ? 'A' : 'B';
  const d = (side === 'B' ? n.clone().negate() : n.clone());
  if (params.wallFlip) d.negate();
  d.normalize();
  const c = Math.max(0, Math.min(1.5, params.clearance ?? 0.2));
  const scope = new GeometryScope();
  try {
    const before = hostMan.volume();
    const tool = scope.own(fitTool(plugMan, info, n, c, side));
    const [first, fitted] = hostMan.split(tool).map(m => scope.own(m));
    volumeOf(first, '接口让位');
    if (volumeOf(fitted, '接口让位') <= 1e-6) throw new Error('让位会削光整件，请检查所选零件');
    const check = solid => {
      const geo = scope.own(manifoldToGeometry(solid));
      try { return assemblyCheck({ geometry: geo }, plugMesh, d); }
      finally { scope.drop(geo); }
    };
    let host = fitted;
    let assemble = check(host);
    let stage = assemble.status === 'unknown' ? 'unknown' : 'shape';
    let wall = { s0: 0, s1: 0, rMax: 0, poly: [] };
    const pieces = [first];
    if (assemble.status === 'blocked') {
      wall = carveStraightWall(fitted, plugMesh, info, params, plugMan);
      host = scope.own(wall.man);
      pieces.push(scope.own(wall.removedMan));
      stage = 'wall';
      assemble = check(host);
    }
    const removed = Math.max(0, before - host.volume());
    const removedPct = +(removed / before * 100).toFixed(1);
    if (stage === 'wall' && removedPct > 60)
      throw new Error('按这个插入方向要削掉 ' + removedPct + '%，请检查让位方向');
    return {
      man: scope.take(host), pieces: pieces.map(m => scope.take(m)), d, side,
      before, removed, removedPct, suspect: removedPct > 35, skipped: stage === 'shape',
      stage, assemble, s0: wall.s0, s1: wall.s1, rMax: wall.rMax, poly: wall.poly,
    };
  } finally { scope.close(); }
}

function fitTool(plug, info, n, clearance, side) {
  let radius = 4;
  for (const [x, y] of info.hull || []) radius = Math.max(radius, Math.hypot(x, y));
  const offset = clearanceTool(plug, n, info.center, clearance, radius, side === 'B' ? 1 : -1);
  if (clearance === 0) return offset;
  // Scaling and translating a concave plug can uncover parts of its original
  // footprint. Include its seated volume so those areas are cleared as well.
  try { return offset.add(plug); }
  finally { offset.delete(); }
}

/* 按接触范围自动算「一键切平」的切面边长：盖住整个接口 + 每边 3 mm 余量 */
export function autoCutSize(info) {
  let mx = 0, my = 0;
  for (const [x, y] of (info && info.hull) || []) {
    mx = Math.max(mx, Math.abs(x));
    my = Math.max(my, Math.abs(y));
  }
  const size = Math.ceil(2 * Math.max(mx, my, 4) + 6);
  return Math.max(6, Math.min(60, size));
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

// Preview and generation consume the same partition, including wall escalation.
function prepareJoint(scope, meshA, meshB, info, params, measureBefore = false) {
  const parts = { A: scope.own(geoToManifold(meshA.geometry)), B: scope.own(geoToManifold(meshB.geometry)) };
  const side = params.carveSide === 'A' ? 'A' : 'B';
  const opposite = side === 'A' ? 'B' : 'A';
  const n = cutNormal(info, params);
  const clearance = Math.max(0, Math.min(1, params.clearance ?? 0.2));
  const pieces = [];
  let wall = null, cutArea = 0, overlapBefore = 0, mode = 'none';
  const partition = (key, tool) => {
    scope.own(tool);
    const [removed, rest] = parts[key].split(tool).map(m => scope.own(m));
    volumeOf(removed, '接口切割');
    if (volumeOf(rest, '接口切割') <= 1e-6) throw new Error('切割失败：此设置会削光 ' + key + ' 件');
    pieces.push({ solid: removed, kind: key });
    scope.drop(parts[key]);
    scope.drop(tool);
    parts[key] = rest;
  };
  if (params.cutMode === 'plane') {
    const size = Math.max(3, params.cutSize || 16);
    const point = info.center.clone().addScaledVector(info.normal, params.cutOffset || 0);
    const d = point.dot(n);
    partition('A', planeCutter(point, info.u, info.v, n, d, size, true, size * 4));
    partition('B', planeCutter(point, info.u, info.v, n, d + clearance, size, false, size * 4));
    cutArea = size * size;
    mode = 'plane';
  } else if (params.clearInterference) {
    if (measureBefore) {
      const overlap = scope.own(parts.A.intersect(parts.B));
      overlapBefore = volumeOf(overlap, '互嵌测量');
      scope.drop(overlap);
    }
    if (params.carveMode === 'wall') {
      const w = carveByNeed(parts[side], parts[opposite], opposite === 'A' ? meshA : meshB, info, params);
      scope.drop(parts[side]);
      parts[side] = scope.own(w.man);
      for (const solid of w.pieces) pieces.push({ solid: scope.own(solid), kind: side });
      wall = { stage: w.stage, skipped: w.skipped, removedPct: w.removedPct, suspect: w.suspect,
        reason: w.assemble.reason, assemble: w.assemble, d: w.d, s0: w.s0, s1: w.s1,
        rMax: w.rMax, sides: w.poly.length };
      mode = 'wall';
    } else {
      partition(side, fitTool(parts[opposite], info, n, clearance, side));
      mode = 'carve';
    }
  }
  return { ...parts, side, n, mode, clearance, cutArea, overlapBefore, wall, pieces,
    removed: pieces.reduce((sum, item) => sum + item.solid.volume(), 0) };
}

export function previewCarve(meshA, meshB, info, params) {
  const scope = new GeometryScope();
  try {
    const joint = prepareJoint(scope, meshA, meshB, info, params);
    const items = [];
    for (const { solid, kind } of joint.pieces) {
      const volume = solid.volume();
      if (volume > 0.05) items.push({ geo: scope.own(manifoldToGeometry(solid)), volume, kind });
    }
    for (const item of items) scope.take(item.geo);
    return { items, mode: joint.mode, side: joint.side, volume: joint.removed, removed: joint.removed, ...joint.wall };
  } catch (e) { return { items: [], error: e.message }; }
  finally { scope.close(); }
}

function outputGeometry(scope, solid, source) {
  const raw = scope.own(manifoldToGeometry(solid));
  const result = transferColors(raw, source);
  if (result !== raw) scope.drop(raw);
  return scope.own(result);
}

function fitExtras(scope, joint, meshA, meshB, params) {
  const results = [];
  const extras = [...new Set(params.extras || [])].filter(m => m?.geometry && m !== meshA && m !== meshB);
  if (!extras.length || joint.mode === 'none') return results;
  const plug = joint.side === 'B' ? joint.A : joint.B;
  const plugMesh = joint.side === 'B' ? meshA : meshB;
  const direction = joint.n.clone().multiplyScalar(joint.side === 'B' ? -1 : 1);
  if (params.wallFlip) direction.negate();
  const tool = joint.clearance > 0 ? dilateManifold(plug, joint.clearance) : plug;
  if (!tool) throw new Error('算不出额外零件的让位间隙');
  if (tool !== plug) scope.own(tool);
  let checked = 0;
  for (const part of extras) {
    const local = new GeometryScope();
    try {
      const input = local.own(geoToManifold(part.geometry));
      const before = input.volume();
      const rest = local.own(input.subtract(tool));
      const after = volumeOf(rest, '零件让位');
      if (after <= 1e-6) throw new Error('让位会削光这件零件');
      const removed = Math.max(0, before - after);
      const geo = outputGeometry(local, rest, part);
      const pass = removed > 0.5 && checked < 3 ? assemblyCheck({ geometry: geo }, plugMesh, direction) : null;
      if (pass) checked++;
      results.push({ part, geo: scope.own(local.take(geo)), before, after, removed,
        pct: +(removed / before * 100).toFixed(1),
        pass: pass && { status: pass.status, blocked: pass.blocked, checked: pass.checked } });
    } catch (e) { results.push({ part, error: e.message, removed: 0 }); }
    finally { local.close(); }
  }
  if (tool !== plug) scope.drop(tool);
  return results;
}

function spreadJointPins(bvhA, bvhB, info, params, n, cutApplied) {
  const center = info.center.clone().addScaledVector(info.normal, cutApplied ? params.cutOffset || 0 : 0);
  const samples = [center];
  const pts = info.pts || [];
  for (let i = 0; i < pts.length; i += Math.max(1, Math.ceil(pts.length / 72))) samples.push(pts[i]);
  // Flat interfaces produced by splitting have a hull but may have no samples.
  for (const [x, y] of info.hull || []) for (const scale of [0.4, 0.75]) {
    samples.push(center.clone().addScaledVector(info.u, x * scale).addScaledVector(info.v, y * scale));
  }
  const candidates = [];
  const cutU = info.u.clone().addScaledVector(n, -info.u.dot(n)).normalize();
  const cutV = new THREE.Vector3().crossVectors(n, cutU);
  const half = (params.cutSize || 16) / 2 - (params.size + params.sizeTol) / 2;
  for (let p of samples) {
    if (cutApplied) {
      const rel = p.clone().sub(center);
      if (Math.abs(rel.dot(cutU)) > half || Math.abs(rel.dot(cutV)) > half) continue;
      p = p.clone().addScaledVector(n, -rel.dot(n));
    }
    if (candidates.some(c => c.p.distanceToSquared(p) < 0.25)) continue;
    const plan = cutApplied ? planPegOnCutPlane(bvhA, bvhB, p, n, params)
      : planPegOnSurface(bvhA, bvhB, p, params, { fallback: n });
    if (plan.ok) candidates.push({ p, n: plan.axis, plan });
  }
  const pick = spreadPick(candidates.map(c => c.p), {
    count: params.count, minGap: minGapFor(params.size + params.sizeTol),
  });
  if (!pick.indexes.length) throw new Error('这个位置切不出销钉：接口上没有可用的孔位');
  return { plans: pick.indexes.map(i => candidates[i]), rejected: [], candidates: candidates.length };
}

function planJointPins(meshA, meshB, info, params, n, cutApplied) {
  const geoAtmp = meshA.geometry, geoBtmp = meshB.geometry;
  const bvhA = bvhOf(meshA), bvhB = bvhOf(meshB);
  if (params.count > 1 && !params.positions?.length)
    return spreadJointPins(bvhA, bvhB, info, params, n, cutApplied);
  const picked = cutApplied ? [] : params.positions?.length
    ? params.positions.map((p, i) => ({ p, n: params.axes?.[i] }))
    : placePegs(meshA, meshB, info, params.size, params.depth, params.count, params);
  const plans = [];
  const rejected = [];
  if (cutApplied) {
    /* 平面切割：配合面现在就是切面本身 —— 一律沿切面法线打，锚点落在切面上。
       预览/落点时那根轴线是「切之前」量的（斜边上的局部法线），照它打就会斜着穿过新切面，
       用户看到的就是「切面切平了、销钉还是歪的」。手动的点位也投到切面上。 */
    const cutPoint = info.center.clone().addScaledVector(info.normal, params.cutOffset || 0);
    const dp = cutPoint.dot(n);
    const manual = (params.positions && params.positions.length)
      ? params.positions.map(q => q.clone().addScaledVector(n, dp - q.dot(n)))
      : null;
    if (manual) {
      for (const q of manual) {
        const pl = planPegOnCutPlane(bvhA, bvhB, q, n, params);
        if (pl.ok) plans.push({ p: q, plan: pl, n: n.clone() });
        else rejected.push(pl.reason || '这个位置打不了');
      }
    } else {
      const found = placePegsOnCutPlane(bvhA, bvhB, info, n, dp, params);
      if (found) plans.push({ p: found.p, plan: found, n: n.clone() });
      else rejected.push('切面上两件都咬不住（中心多半是空腔）');
    }
  } else {
    for (const { p, n: axis } of picked) {
      /* 先照预览/落点时的那根轴线量（保证生成的孔和预览是同一根）；
         量不通再按削后的真实表面重新找局部法线。 */
      const ax = (axis || n).clone().normalize();
      let plan = planPeg(bvhA, bvhB, p, ax, params);
      if (plan.ok && straddleOk(plan)) {
        plans.push({ p, plan: Object.assign({}, plan, { axis: ax }), n: ax });
        continue;
      }
      const surf = planPegOnSurface(bvhA, bvhB, p, params, { fallback: ax });
      if (surf.ok) plans.push({ p, plan: surf, n: surf.axis });
      else rejected.push((surf && surf.reason) || (plan && plan.reason) || '这个位置放不下销钉');
    }
  }
  /* 消除互嵌之后表面挪了位置，预览时量的孔深可能已经变了。
     这里按「削过之后的真实表面」再找一次位置，别直接判死。
     手动点位的场合不自动挪（用户点的位置就是他要的位置）。 */
  if (!plans.length) {
    if (cutApplied) {
      throw new Error('平面切割之后还是切不出销钉：' + (rejected[0] || '切面上两件都咬不住') +
        '。切面中心很可能落在空腔里（球窝/套筒结构，切一刀也补不出材料）——' +
        '调一下切面大小 / 偏移 / 倾角让它切进两件的肉里，或者先在建模软件里把接口封平再过来加销钉。');
    }
    throw new Error('这个位置切不出销钉：' + (rejected[0] || '接触面太小') +
      '。试试换位置、减小直径或深度。');
  }
  return { plans, rejected };
}

export function generate(meshA, meshB, info, params, previewPins = false) {
  const scope = new GeometryScope();
  try {
    const joint = prepareJoint(scope, meshA, meshB, info, params, !previewPins);
    for (const piece of joint.pieces) scope.drop(piece.solid);
    const cutApplied = joint.mode === 'plane';
    const extraResults = previewPins ? [] : fitExtras(scope, joint, meshA, meshB, params);
    const tmpA = scope.own(manifoldToGeometry(joint.A)), tmpB = scope.own(manifoldToGeometry(joint.B));
    const { plans, rejected, candidates } = planJointPins({ geometry: tmpA }, { geometry: tmpB }, info, params, joint.n, cutApplied);
    scope.drop(tmpA);
    scope.drop(tmpB);
    let A = joint.A, B = joint.B;
    const kept = [], pins = [];
    for (const candidate of plans) {
      try {
        const next = machinePin(wasm.Manifold, A, B, candidate, params, pins);
        scope.drop(A);
        scope.drop(B);
        A = scope.own(next.A);
        B = scope.own(next.B);
        pins.push(scope.own(next.peg));
        kept.push({ ...candidate, pegLen: next.pegLen });
      } catch (e) { rejected.push(e.message); }
    }
    if (!kept.length) throw new Error('这个位置切不出销钉：' + rejected.join('；'));

    if (previewPins) {
      let minDist = Infinity;
      for (let i = 1; i < kept.length; i++) for (let j = 0; j < i; j++)
        minDist = Math.min(minDist, kept[i].p.distanceTo(kept[j].p));
      return { plans: kept.map(c => ({ ...c.plan, axis: c.n, anchor: c.p, pegLen: c.pegLen })), candidates,
        minDist: Number.isFinite(minDist) ? +minDist.toFixed(1) : 0,
        reason: kept.length < params.count ? `接口只够 ${kept.length} 根` : '' };
    }
    const geoA = outputGeometry(scope, A, meshA), geoB = outputGeometry(scope, B, meshB);
    const dowelGeos = params.type === 'plug' ? [] : pins.map(pin => scope.own(manifoldToGeometry(pin)));
    let assemble = null;
    if (joint.wall) {
      const host = joint.side === 'B' ? geoB : geoA, plug = joint.side === 'B' ? geoA : geoB;
      assemble = assemblyCheck({ geometry: host }, { geometry: plug }, joint.wall.d);
    }
    let pinTravel = null;
    if (params.type === 'plug' && (joint.wall || cutApplied)) {
      const direction = joint.wall ? joint.wall.d.clone() : joint.n.clone();
      if (joint.wall && joint.side === 'B') direction.negate();
      try {
        pinTravel = checkPlugTravel(wasm.Manifold, A, pins, direction);
        if (pinTravel.blocked && assemble?.status !== 'blocked') {
          assemble = checkResult('blocked', { ...pinTravel, checked: pins.length, method: 'pin-sweep',
            reason: `${pinTravel.blocked} 根插销沿选定方向会碰到孔壁，可直线移动约 ${pinTravel.reach} mm` });
        }
      } catch (e) {
        if (assemble?.status !== 'blocked') assemble = checkResult('unknown', { reason: e.message });
      }
    }
    const notes = [];
    let overlapAfter = null;
    try {
      const inter = scope.own(A.intersect(B));
      overlapAfter = +volumeOf(inter, '成品互嵌复核').toFixed(2);
      if (overlapAfter > 0.5) notes.push(`成品仍互插 ${overlapAfter} mm³，可能装不到底`);
    } catch (e) { notes.push('复核失败：' + e.message); }
    if (assemble?.status === 'unknown') notes.push('装配检查没算成：' + assemble.reason);
    notes.push(assemble ? '只验两件沿直线插入，不验旋转 / 曲线路径' : '未检查直线装配路径');
    const verify = { overlapAfter, pinTravel, assemble: assemble?.status ?? null,
      checked: assemble?.checked ?? 0, method: assemble?.method ?? null, notes };
    const stats = kept.map(({ p, n, plan, pegLen }) => ({
      pos: p.toArray(), axis: n.toArray(), aA: +plan.probe.aA.toFixed(3), aB: +plan.probe.aB.toFixed(3),
      hr: +plan.hr.toFixed(3), holeA: +plan.holeA.toFixed(2), holeB: params.type === 'plug' ? 0 : +plan.holeB.toFixed(2),
      pegLen: +pegLen.toFixed(2), gap: +plan.probe.gap.toFixed(2), limited: plan.limited,
    }));
    const wall = joint.wall && { ...joint.wall, d: joint.wall.d.toArray() };
    for (const geo of [geoA, geoB, ...dowelGeos]) scope.take(geo);
    for (const extra of extraResults) if (extra.geo) scope.take(extra.geo);
    return { geoA, geoB, dowelGeos, positions: kept.map(x => x.p), stats, count: kept.length,
      rejected, cutApplied, cutArea: joint.cutArea, carveMode: wall ? 'wall' : 'shape', wall,
      assemble, verify, overlapBefore: +joint.overlapBefore.toFixed(2),
      carved: cutApplied ? 0 : +joint.removed.toFixed(2), clearance: joint.clearance,
      extraResults, extrasCarved: +extraResults.reduce((sum, x) => sum + x.removed, 0).toFixed(2) };
  } finally { scope.close(); }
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


