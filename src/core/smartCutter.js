import * as THREE from 'three';
import { orthonormalBasis } from './manifoldEngine.js';

/**
 * Signed area of a 2D polygon loop (> 0 = CCW, < 0 = CW).
 */
export function signedArea2D(loop) {
  let sum = 0;
  for (let i = 0; i < loop.length; i++) {
    const [x0, y0] = loop[i];
    const [x1, y1] = loop[(i + 1) % loop.length];
    sum += x0 * y1 - x1 * y0;
  }
  return sum * 0.5;
}

export function ensureCCW(loop) {
  return signedArea2D(loop) >= 0 ? loop.slice() : loop.slice().reverse();
}

export function loopCentroid2D(loop) {
  let sx = 0;
  let sy = 0;
  for (const [x, y] of loop) {
    sx += x;
    sy += y;
  }
  return loop.length ? [sx / loop.length, sy / loop.length] : [0, 0];
}

export function loopBounds2D(loop) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of loop) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

export function pointInLoop2D(px, py, loop) {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const xi = loop[i][0], yi = loop[i][1];
    const xj = loop[j][0], yj = loop[j][1];
    const intersect = ((yi > py) !== (yj > py)) &&
      (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointToSegDist2D(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function segsIntersect2D(ax, ay, bx, by, cx, cy, dx, dy) {
  const orient = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  return (o1 > 0 !== o2 > 0) && (o3 > 0 !== o4 > 0);
}

/**
 * Check if a 2D segment intersects or passes inside a loop.
 */
export function segmentTouchesLoop2D(segA, segB, loop) {
  if (pointInLoop2D(segA[0], segA[1], loop) || pointInLoop2D(segB[0], segB[1], loop)) return true;
  const midX = (segA[0] + segB[0]) * 0.5;
  const midY = (segA[1] + segB[1]) * 0.5;
  if (pointInLoop2D(midX, midY, loop)) return true;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i];
    const q = loop[(i + 1) % loop.length];
    if (segsIntersect2D(segA[0], segA[1], segB[0], segB[1], p[0], p[1], q[0], q[1])) return true;
  }
  return false;
}

/**
 * Approximate minimum vertex-to-segment distance from `targetLoop` to any other loop.
 */
export function minGapToOtherLoops(targetLoop, otherLoops) {
  let minD = Infinity;
  const tStep = Math.max(1, Math.floor(targetLoop.length / 48));
  for (const other of otherLoops) {
    const oStep = Math.max(1, Math.floor(other.length / 48));
    for (let i = 0; i < targetLoop.length; i += tStep) {
      const [px, py] = targetLoop[i];
      for (let j = 0; j < other.length; j += oStep) {
        const a = other[j];
        const b = other[(j + 1) % other.length];
        const d = pointToSegDist2D(px, py, a[0], a[1], b[0], b[1]);
        if (d < minD) minD = d;
      }
    }
  }
  return minD;
}

/**
 * Compute adaptive safe outward offset for a contour-fitted blade:
 * Cuts cleanly past the target skin (up to 0.8 mm) without grazing neighboring loops!
 */
export function computeSafeContourOffset(targetLoop, allLoops, targetIndex, maxOffset = 0.8) {
  const others = [];
  for (let i = 0; i < allLoops.length; i++) {
    if (i === targetIndex) continue;
    const c = loopCentroid2D(allLoops[i]);
    // Ignore holes strictly inside target loop
    if (pointInLoop2D(c[0], c[1], targetLoop)) continue;
    others.push(allLoops[i]);
  }
  if (!others.length) return maxOffset;
  const gap = minGapToOtherLoops(targetLoop, others);
  if (!Number.isFinite(gap)) return maxOffset;
  return Math.max(0.15, Math.min(maxOffset, gap * 0.45));
}

/**
 * Select the single target contour loop matching user intent (line swipe, ring draw, or gizmo click).
 */
export function selectTargetContour(loops, opts = {}) {
  if (!loops || !loops.length) return { index: -1, loop: null, holes: [] };

  const { mode = 'center', segA = null, segB = null } = opts;

  // Classify outer loops vs hole loops
  const infos = loops.map((loop, idx) => {
    const area = Math.abs(signedArea2D(loop));
    const centroid = loopCentroid2D(loop);
    let rMax = 0;
    for (const [x, y] of loop) rMax = Math.max(rMax, Math.hypot(x - centroid[0], y - centroid[1]));
    return { idx, loop, area, centroid, rMax };
  });

  // Pick candidate outer loop
  let bestIdx = 0;

  if (mode === 'line' && segA && segB) {
    const midX = (segA[0] + segB[0]) * 0.5;
    const midY = (segA[1] + segB[1]) * 0.5;
    const touching = infos.filter((it) => it.area > 0.5 && segmentTouchesLoop2D(segA, segB, it.loop));
    if (touching.length) {
      touching.sort((a, b) => {
        const da = Math.hypot(a.centroid[0] - midX, a.centroid[1] - midY);
        const db = Math.hypot(b.centroid[0] - midX, b.centroid[1] - midY);
        // Prefer loop containing segment midpoint, then closest centroid to midpoint, then larger area
        const aIn = pointInLoop2D(midX, midY, a.loop) ? 0 : 1;
        const bIn = pointInLoop2D(midX, midY, b.loop) ? 0 : 1;
        if (aIn !== bIn) return aIn - bIn;
        if (Math.abs(da - db) > 2.5) return da - db;
        return b.area - a.area;
      });
      bestIdx = touching[0].idx;
    } else {
      // Fallback: nearest loop centroid to segment midpoint
      infos.sort((a, b) =>
        Math.hypot(a.centroid[0] - midX, a.centroid[1] - midY) -
        Math.hypot(b.centroid[0] - midX, b.centroid[1] - midY),
      );
      bestIdx = infos[0].idx;
    }
  } else {
    // 'center' / 'ring' / 'gizmo': prefer loop containing (0, 0), else closest centroid to (0, 0)
    const containing = infos.filter((it) => it.area > 0.5 && pointInLoop2D(0, 0, it.loop));
    if (containing.length) {
      // If multiple nested loops contain origin (outer + hole), pick the largest one
      containing.sort((a, b) => b.area - a.area);
      bestIdx = containing[0].idx;
    } else {
      infos.sort((a, b) =>
        Math.hypot(a.centroid[0], a.centroid[1]) - Math.hypot(b.centroid[0], b.centroid[1]),
      );
      bestIdx = infos[0].idx;
    }
  }

  const targetLoop = loops[bestIdx];
  const holes = [];
  for (let i = 0; i < loops.length; i++) {
    if (i === bestIdx) continue;
    const c = loopCentroid2D(loops[i]);
    if (pointInLoop2D(c[0], c[1], targetLoop) && Math.abs(signedArea2D(loops[i])) < Math.abs(signedArea2D(targetLoop))) {
      holes.push(loops[i]);
    }
  }

  return { index: bestIdx, loop: targetLoop, holes };
}

/**
 * Convert a 2D contour loop in plane (center, u, v) back to 3D world Vector3 points (closed).
 */
export function contourToWorldPoints(loop, center, u, v) {
  if (!loop || !loop.length) return [];
  const pts = loop.map(([x, y]) =>
    center.clone().addScaledVector(u, x).addScaledVector(v, y),
  );
  // Ensure closed visual loop
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (first.distanceToSquared(last) > 1e-6) pts.push(first.clone());
  return pts;
}

/**
 * Derive a 3D cutting plane & local swipe segment from a screen-space "Fruit Ninja" line cut.
 */
export function planeFromScreenLine(pStart3D, pEnd3D, camDir) {
  const lineVec = pEnd3D.clone().sub(pStart3D);
  const len = lineVec.length();
  if (len < 1.0) return null;

  const lineDir = lineVec.clone().divideScalar(len);
  const normal = new THREE.Vector3().crossVectors(lineDir, camDir).normalize();
  if (normal.lengthSq() < 1e-6) return null;

  // Keep normal facing upward or toward viewer consistently
  if (normal.z < 0 && Math.abs(normal.z) > 0.7) normal.negate();

  const center = pStart3D.clone().lerp(pEnd3D, 0.5);
  const { u, v, n } = orthonormalBasis(normal);
  const relA = pStart3D.clone().sub(center);
  const relB = pEnd3D.clone().sub(center);
  const segA = [relA.dot(u), relA.dot(v)];
  const segB = [relB.dot(u), relB.dot(v)];

  return {
    center,
    normal: n,
    u,
    v,
    segA,
    segB,
    radius: Math.max(4, len * 0.6),
    lineLength: len,
  };
}

/**
 * Jacobi 3x3 symmetric eigensolver for ring-point PCA plane fitting.
 */
function smallestEigenVec3(cov) {
  const a = [
    [cov[0], cov[1], cov[2]],
    [cov[1], cov[3], cov[4]],
    [cov[2], cov[4], cov[5]],
  ];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let iter = 0; iter < 24; iter++) {
    let p = 0, q = 1;
    let mx = Math.abs(a[0][1]);
    if (Math.abs(a[0][2]) > mx) { p = 0; q = 2; mx = Math.abs(a[0][2]); }
    if (Math.abs(a[1][2]) > mx) { p = 1; q = 2; mx = Math.abs(a[1][2]); }
    if (mx < 1e-10) break;
    const app = a[p][p], aqq = a[q][q], apq = a[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0 ? 1 / (tau + Math.hypot(1, tau)) : -1 / (-tau + Math.hypot(1, tau));
    const c = 1 / Math.hypot(1, t);
    const s = t * c;
    a[p][p] = app - t * apq;
    a[q][q] = aqq + t * apq;
    a[p][q] = a[q][p] = 0;
    const r = 3 - p - q;
    const arp = a[r][p], arq = a[r][q];
    a[r][p] = a[p][r] = c * arp - s * arq;
    a[r][q] = a[q][r] = s * arp + c * arq;
    for (let i = 0; i < 3; i++) {
      const vip = v[i][p], viq = v[i][q];
      v[i][p] = c * vip - s * viq;
      v[i][q] = s * vip + c * viq;
    }
  }
  const vals = [0, 1, 2].map((i) => ({ val: a[i][i], vec: new THREE.Vector3(v[0][i], v[1][i], v[2][i]).normalize() }));
  vals.sort((x, y) => x.val - y.val);
  return vals;
}

/**
 * Algebraic 2D circle fit (Kåsa method with safe centroid fallback).
 */
function fitCircle2D(xy) {
  const n = xy.length;
  if (n < 3) return { cx: 0, cy: 0, r: 5, rms: 0, degenerate: true };
  let mx = 0, my = 0;
  for (const [x, y] of xy) { mx += x; my += y; }
  mx /= n; my /= n;

  let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y] of xy) {
    const u = x - mx;
    const v = y - my;
    suu += u * u; suv += u * v; svv += v * v;
    suuu += u * u * u; svvv += v * v * v;
    suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-8) {
    let r = 0;
    for (const [x, y] of xy) r += Math.hypot(x - mx, y - my);
    return { cx: mx, cy: my, r: Math.max(1, r / n), rms: 0, degenerate: true };
  }
  const b1 = 0.5 * (suuu + suvv);
  const b2 = 0.5 * (svvv + svuu);
  const uc = (svv * b1 - suv * b2) / det;
  const vc = (-suv * b1 + suu * b2) / det;
  const cx = mx + uc;
  const cy = my + vc;

  let rSum = 0;
  for (const [x, y] of xy) rSum += Math.hypot(x - cx, y - cy);
  const r = rSum / n;

  // Reject wild fit on very short flat arcs
  let maxSpread = 0;
  for (const [x, y] of xy) maxSpread = Math.max(maxSpread, Math.hypot(x - mx, y - my));
  if (!Number.isFinite(r) || r > Math.max(maxSpread * 4, 200)) {
    return { cx: mx, cy: my, r: Math.max(1.5, maxSpread), rms: 0, degenerate: true };
  }

  let errSq = 0;
  for (const [x, y] of xy) {
    const dr = Math.hypot(x - cx, y - cy) - r;
    errSq += dr * dr;
  }
  return { cx, cy, r: Math.max(1, r), rms: Math.sqrt(errSq / n), degenerate: false };
}

function angularCoverageDeg(angles, mergeDeg = 18) {
  if (!angles.length) return 0;
  const sorted = angles.slice().sort((a, b) => a - b);
  const merge = THREE.MathUtils.degToRad(mergeDeg);
  let open = 0;
  for (let i = 0; i < sorted.length; i++) {
    const next = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + Math.PI * 2;
    const gap = next - sorted[i];
    if (gap >= merge) open += gap;
  }
  const cov = Math.PI * 2 - open;
  return THREE.MathUtils.radToDeg(Math.max(0, Math.min(Math.PI * 2, cov)));
}

/**
 * Derive a 3D cutting plane + dashed circle preview from user-drawn multi-stroke surface ring points.
 */
export function fitCutterFromRing(points, normals = [], opts = {}) {
  if (!points || points.length < 6) {
    return { ok: false, reason: '点太少，请沿关节再多画一段' };
  }

  const centroid = new THREE.Vector3();
  for (const p of points) centroid.add(p);
  centroid.divideScalar(points.length);

  const cov = [0, 0, 0, 0, 0, 0];
  for (const p of points) {
    const dx = p.x - centroid.x;
    const dy = p.y - centroid.y;
    const dz = p.z - centroid.z;
    cov[0] += dx * dx; cov[1] += dx * dy; cov[2] += dx * dz;
    cov[3] += dy * dy; cov[4] += dy * dz; cov[5] += dz * dz;
  }

  const eigen = smallestEigenVec3(cov);
  const spreadRatio = eigen[2].val > 1e-8 ? eigen[1].val / eigen[2].val : 0;
  let normal;
  let method = 'pca';

  if (spreadRatio > 0.06) {
    normal = eigen[0].vec.clone();
  } else if (normals.length) {
    // Nearly linear short stroke: limb axis ≈ average surface normal × stroke tangent
    const avgN = new THREE.Vector3();
    for (const nm of normals) avgN.add(nm);
    avgN.normalize();
    normal = new THREE.Vector3().crossVectors(avgN, eigen[2].vec).normalize();
    if (normal.lengthSq() < 1e-6) normal = eigen[0].vec.clone();
    method = 'arc-normal';
  } else {
    normal = eigen[0].vec.clone();
  }

  if (opts.camDir && normal.dot(opts.camDir) > 0) normal.negate();
  const { u, v, n } = orthonormalBasis(normal);

  const xy = points.map((p) => {
    const d = p.clone().sub(centroid);
    return [d.dot(u), d.dot(v)];
  });
  const circ = fitCircle2D(xy);
  const angles = xy.map(([x, y]) => Math.atan2(y - circ.cy, x - circ.cx));
  const coverage = angularCoverageDeg(angles);

  const center = centroid.clone().addScaledVector(u, circ.cx).addScaledVector(v, circ.cy);
  const radius = Math.max(2.5, circ.r * 1.18 + 1.0);

  const circlePts = [];
  const segs = 72;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    circlePts.push(
      center.clone()
        .addScaledVector(u, Math.cos(a) * circ.r)
        .addScaledVector(v, Math.sin(a) * circ.r),
    );
  }

  return {
    ok: true,
    center,
    normal: n,
    u,
    v,
    ringRadius: +circ.r.toFixed(2),
    radius: +radius.toFixed(2),
    coverage: Math.round(coverage),
    method,
    circlePts,
    closed: points[0].distanceTo(points[points.length - 1]) <= Math.max(2.0, circ.r * 0.2),
  };
}
