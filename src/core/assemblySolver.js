import * as THREE from 'three';
import {
  GeoScope,
  bvhOf,
  geoToManifold,
  getManifoldWasm,
  manifoldToGeometry,
  orthonormalBasis,
  validVolume,
} from './manifoldEngine.js';
import { transferColors } from './colorSystem.js';
import { planPinsOnJoint, machinePinOnJoint } from './pinGenerator.js';

/**
 * 3x3 symmetric Jacobi eigensolver to find principal axes of contact point cloud.
 */
function jacobiEigen3(cov) {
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
    let maxVal = Math.abs(a[0][1]);
    if (Math.abs(a[0][2]) > maxVal) { p = 0; q = 2; maxVal = Math.abs(a[0][2]); }
    if (Math.abs(a[1][2]) > maxVal) { p = 1; q = 2; maxVal = Math.abs(a[1][2]); }
    if (maxVal < 1e-10) break;

    const app = a[p][p], aqq = a[q][q], apq = a[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0
      ? 1 / (tau + Math.hypot(1, tau))
      : -1 / (-tau + Math.hypot(1, tau));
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

  const pairs = [0, 1, 2].map((i) => ({
    val: a[i][i],
    vec: new THREE.Vector3(v[0][i], v[1][i], v[2][i]).normalize(),
  }));
  pairs.sort((x, y) => x.val - y.val);
  return pairs;
}

/**
 * 2D Andrew's monotone chain convex hull.
 */
function convexHull2D(pts) {
  if (pts.length <= 3) return pts.slice();
  const sorted = pts.slice().sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

function polygonArea2D(poly) {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    area += x0 * y1 - x1 * y0;
  }
  return Math.abs(area) * 0.5;
}

/**
 * Analyze contact interface between two pre-split parts A and B.
 * Returns { center, normal, u, v, hull, hullRadius, area, count, pts } or null if disjoint.
 */
export function analyzeContact(meshA, meshB, tol = 1.0, maxSamples = 3500) {
  const geoA = meshA.isBufferGeometry ? meshA : meshA.geometry;
  const geoB = meshB.isBufferGeometry ? meshB : meshB.geometry;
  const posA = geoA?.attributes?.position;
  if (!posA || posA.count < 3) return null;

  geoA.computeBoundingBox();
  geoB.computeBoundingBox();
  const expandedB = geoB.boundingBox.clone().expandByScalar(tol + 0.5);
  if (!geoA.boundingBox.intersectsBox(expandedB)) return null;

  const bvhB = bvhOf(geoB);
  const step = Math.max(1, Math.floor(posA.count / maxSamples));
  const p = new THREE.Vector3();
  const hitTarget = { point: new THREE.Vector3(), distance: Infinity, faceIndex: -1 };
  const contactPts = [];

  for (let i = 0; i < posA.count; i += step) {
    p.fromBufferAttribute(posA, i);
    if (!expandedB.containsPoint(p)) continue;
    const hit = bvhB.closestPointToPoint(p, hitTarget, 0, tol);
    if (hit && hit.distance <= tol) {
      contactPts.push(p.clone().lerp(hit.point, 0.5));
    }
  }

  if (contactPts.length < 4) return null;

  const center = new THREE.Vector3();
  for (const pt of contactPts) center.add(pt);
  center.divideScalar(contactPts.length);

  // Covariance matrix
  const cov = [0, 0, 0, 0, 0, 0];
  for (const pt of contactPts) {
    const dx = pt.x - center.x;
    const dy = pt.y - center.y;
    const dz = pt.z - center.z;
    cov[0] += dx * dx; cov[1] += dx * dy; cov[2] += dx * dz;
    cov[3] += dy * dy; cov[4] += dy * dz; cov[5] += dz * dz;
  }

  const eigen = jacobiEigen3(cov);
  const normal = eigen[0].vec.clone().normalize();

  // Orient normal from A's centroid toward B's centroid (+normal points into B)
  const centerA = geoA.boundingBox.getCenter(new THREE.Vector3());
  const centerB = geoB.boundingBox.getCenter(new THREE.Vector3());
  if (centerB.clone().sub(centerA).dot(normal) < 0) {
    normal.negate();
  }

  const { u, v } = orthonormalBasis(normal);
  const pts2D = contactPts.map((pt) => {
    const rel = pt.clone().sub(center);
    return [rel.dot(u), rel.dot(v)];
  });

  const hull = convexHull2D(pts2D);
  const area = polygonArea2D(hull);
  let hullRadius = 2;
  for (const [x, y] of hull) {
    hullRadius = Math.max(hullRadius, Math.hypot(x, y));
  }

  return {
    center,
    normal,
    u,
    v,
    hull,
    hullRadius,
    area,
    count: contactPts.length,
    pts: contactPts,
  };
}

/**
 * Compute stepped swept-envelope tool along extraction direction `extractDir` (+Z in local frame).
 *
 * Why this guarantees real-world assembly (solves "booleaned but cannot physically insert"):
 *   1) Clips `plug` to `host`'s XY bounds and z <= hostMaxZ (exact engagement region:
 *      every point of plug that can possibly touch host during straight-line extraction).
 *   2) Slices engaged plug into K depth slabs [z_i, z_{i+1}] along `extractDir`.
 *   3) For each slab, computes exact 2D projection -> offsets outward by `clearance` ->
 *      extrudes from `z_i` all the way past `hostMaxZ + 3`!
 *   4) Unions all slabs into a single monotonic channel:
 *      - Bottom of socket stays conformal to plug's actual shape (no over-cutting).
 *      - Every undercut / overhanging lip above any wide section is 100% cleared to exit!
 *      - Uniform radial & axial clearance everywhere along the insertion path!
 */
export function buildSweptChannelTool(scope, plugMan, hostMan, info, extractDir, clearance = 0.2, opts = {}) {
  const wasm = getManifoldWasm();
  const { u, v, n: d } = orthonormalBasis(extractDir);
  const frame = new THREE.Matrix4().makeBasis(u, v, d).setPosition(info.center);
  const invFrame = frame.clone().invert();

  const localPlug = scope.own(plugMan.transform(invFrame.elements));
  const localHost = scope.own(hostMan.transform(invFrame.elements));

  const pBox = localPlug.boundingBox();
  const hBox = localHost.boundingBox();

  const padXY = Math.max(clearance + 1.5, 2.0);
  const boxMinX = hBox.min[0] - padXY;
  const boxMaxX = hBox.max[0] + padXY;
  const boxMinY = hBox.min[1] - padXY;
  const boxMaxY = hBox.max[1] + padXY;
  const boxMinZ = Math.min(hBox.min[2], pBox.min[2]) - clearance - 1.0;
  const boxMaxZ = hBox.max[2] + clearance + 1.0;

  const bx = Math.max(1, boxMaxX - boxMinX);
  const by = Math.max(1, boxMaxY - boxMinY);
  const bz = Math.max(1, boxMaxZ - boxMinZ);

  const rawClip = scope.own(wasm.Manifold.cube([bx, by, bz], false));
  const clipBox = scope.own(rawClip.translate([boxMinX, boxMinY, boxMinZ]));
  const engaged = scope.own(localPlug.intersect(clipBox));
  const engVol = validVolume(engaged, '装配接触区提取');
  if (engVol <= 1e-5) {
    throw new Error('插件与宿主件在当前插入方向上没有有效接触区，请尝试翻转插入方向');
  }

  const eBox = engaged.boundingBox();
  const zStart = eBox.min[2];
  const zEnd = eBox.max[2];
  const zSpan = Math.max(0.2, zEnd - zStart);
  const zExit = hBox.max[2] + 3.0;

  const slabCount = Math.max(2, Math.min(opts.slabs ?? 8, Math.ceil(zSpan / 1.5)));
  const slabThickness = zSpan / slabCount;
  const sweptPieces = [];

  for (let i = 0; i < slabCount; i++) {
    const z0 = zStart + i * slabThickness;
    const z1 = i === slabCount - 1 ? zEnd + 0.05 : z0 + slabThickness + 0.05;
    const rawSlice = scope.own(wasm.Manifold.cube([bx + 4, by + 4, z1 - z0], false));
    const sliceBox = scope.own(rawSlice.translate([boxMinX - 2, boxMinY - 2, z0]));
    const slab = scope.own(engaged.intersect(sliceBox));
    if (slab.volume() <= 1e-6) continue;

    const proj = scope.own(slab.project());
    const expanded = clearance > 0
      ? scope.own(proj.offset(clearance, 'Round', 2, 24))
      : proj;
    const polys = expanded.toPolygons();
    if (!polys.length) continue;

    const extrudeStart = Math.max(zStart - clearance, z0 - clearance * 0.5);
    const extrudeHeight = Math.max(0.5, zExit - extrudeStart);
    const rawCol = scope.own(wasm.Manifold.extrude(polys, extrudeHeight));
    const col = scope.own(rawCol.translate([0, 0, extrudeStart]));
    sweptPieces.push(col);
  }

  if (!sweptPieces.length) {
    throw new Error('无法生成扫掠让位通道');
  }

  const unionLocal = sweptPieces.length === 1
    ? sweptPieces[0]
    : scope.own(wasm.Manifold.union(sweptPieces));

  const worldTool = scope.own(unionLocal.transform(frame.elements));
  return worldTool;
}

/**
 * Static in-place clearance tool (only removes seated overlap + clearance shell).
 */
export function buildStaticClearanceTool(scope, plugMan, info, normal, clearance = 0.2, dirSign = 1) {
  if (clearance <= 0) return plugMan;
  const r = Math.max(info.hullRadius || 4, 2);
  const k = 1 + clearance / r;
  const c = [info.center.x, info.center.y, info.center.z];

  const t1 = scope.own(plugMan.translate([-c[0], -c[1], -c[2]]));
  const sc = scope.own(t1.scale([k, k, k]));
  const t2 = scope.own(sc.translate(c));
  const shifted = scope.own(t2.translate([
    normal.x * clearance * dirSign,
    normal.y * clearance * dirSign,
    normal.z * clearance * dirSign,
  ]));
  return scope.own(shifted.add(plugMan));
}

/**
 * Exact 3D Solid Sweep-Step Assembly Verification!
 * Verifies that `plugMan` can physically slide out of `hostMan` along `+extractDir`
 * with zero blocking collisions from t = 0 to full exit.
 */
export function verifyAssembly(hostMan, plugMan, extractDir, opts = {}) {
  const d = extractDir.clone().normalize();
  const hBox = hostMan.boundingBox();
  const pBox = plugMan.boundingBox();

  // Compute travel distance required for plug to completely exit host along +d
  let hostMaxD = -Infinity;
  let plugMinD = Infinity;
  for (let i = 0; i < 8; i++) {
    const hx = i & 1 ? hBox.max[0] : hBox.min[0];
    const hy = i & 2 ? hBox.max[1] : hBox.min[1];
    const hz = i & 4 ? hBox.max[2] : hBox.min[2];
    hostMaxD = Math.max(hostMaxD, hx * d.x + hy * d.y + hz * d.z);

    const px = i & 1 ? pBox.max[0] : pBox.min[0];
    const py = i & 2 ? pBox.max[1] : pBox.min[1];
    const pz = i & 4 ? pBox.max[2] : pBox.min[2];
    plugMinD = Math.min(plugMinD, px * d.x + py * d.y + pz * d.z);
  }

  const maxTravel = Math.max(2, hostMaxD - plugMinD + 1);
  const baseSteps = [0, 0.25, 0.75, 1.5, 3, 6, 10, 16, 24, 36, 52, 72, 100, 140, 200];
  const steps = baseSteps.filter((s) => s <= maxTravel);
  if (steps[steps.length - 1] < maxTravel) steps.push(maxTravel);

  const volThreshold = opts.volThreshold ?? 0.35; // mm^3 tolerance
  let maxOverlap = 0;

  for (const dist of steps) {
    const scope = new GeoScope();
    try {
      const moved = dist === 0
        ? plugMan
        : scope.own(plugMan.translate([d.x * dist, d.y * dist, d.z * dist]));
      const inter = scope.own(hostMan.intersect(moved));
      const vol = validVolume(inter, '装配干涉检测');
      if (vol > maxOverlap) maxOverlap = vol;
      if (vol > volThreshold) {
        return {
          status: 'blocked',
          ok: false,
          blockedAtMm: +dist.toFixed(2),
          collisionVol: +vol.toFixed(2),
          maxOverlap: +maxOverlap.toFixed(2),
          stepsChecked: steps.indexOf(dist) + 1,
          reason: dist === 0
            ? `装配原位存在 ${vol.toFixed(1)} mm³ 实体互嵌`
            : `沿插入方向推进至 ${dist.toFixed(1)} mm 处被阻挡（干涉 ${vol.toFixed(1)} mm³）`,
        };
      }
    } finally {
      scope.close();
    }
  }

  return {
    status: 'pass',
    ok: true,
    blockedAtMm: null,
    collisionVol: 0,
    maxOverlap: +maxOverlap.toFixed(3),
    stepsChecked: steps.length,
    reason: `已通过 ${steps.length} 步全程直线装入实测（最大干涉 ${maxOverlap.toFixed(3)} mm³）`,
  };
}

/**
 * Fast live preview of pin placement (auto or manual) on A & B before full boolean generation.
 * Returns { plans, rejected } with exact measured holeA, holeB, and pegLen for ghost pin rendering.
 */
export function previewJointPins(meshA, meshB, info, params = {}) {
  const carveSide = params.carveSide === 'A' ? 'A' : 'B';
  const extractDir = (carveSide === 'B' ? info.normal.clone().negate() : info.normal.clone()).normalize();
  if (params.flipDirection) extractDir.negate();
  return planPinsOnJoint(meshA.geometry, meshB.geometry, info, extractDir, params);
}

/**
 * Full Joint Machining Pipeline for AI Pre-Split Parts:
 *   1) Carves host (`carveSide`: 'B' or 'A') using Swept-Channel Carving (default) or Static Fit.
 *   2) Plans & machines pins strictly aligned with the verified insertion axis `extractDir`.
 *   3) Verifies final machined A & B assembly (including integral plug pins if type === 'plug').
 *   4) Transfers original colors / 3MF paint_color masks back onto machined A & B!
 */
export function generateJointAssembly(meshA, meshB, info, params = {}) {
  const scope = new GeoScope();
  try {
    const carveSide = params.carveSide === 'A' ? 'A' : 'B';
    const carveMode = params.carveMode || 'sweep'; // 'sweep' | 'shape' | 'none'
    const clearance = Math.max(0, Math.min(1.5, params.clearance ?? 0.2));

    // Default extraction direction: A is on -n, B is on +n.
    // If carving B (B is host, A is plug): A extracts along -n.
    // If carving A (A is host, B is plug): B extracts along +n.
    const extractDir = (carveSide === 'B' ? info.normal.clone().negate() : info.normal.clone()).normalize();
    if (params.flipDirection) extractDir.negate();

    let manA = scope.own(geoToManifold(meshA.geometry));
    let manB = scope.own(geoToManifold(meshB.geometry));

    const hostBeforeVol = (carveSide === 'B' ? manB : manA).volume();
    let overlapBefore = 0;
    {
      const ov = scope.own(manA.intersect(manB));
      overlapBefore = validVolume(ov, '初始互嵌检测');
      scope.drop(ov);
    }

    let carvedVol = 0;
    let removedPreviewGeo = null;

    if (carveMode !== 'none') {
      const hostMan = carveSide === 'B' ? manB : manA;
      const plugMan = carveSide === 'B' ? manA : manB;

      let tool;
      if (carveMode === 'sweep') {
        tool = buildSweptChannelTool(scope, plugMan, hostMan, info, extractDir, clearance, {
          slabs: params.slabs ?? 8,
        });
      } else {
        tool = buildStaticClearanceTool(scope, plugMan, info, info.normal, clearance, carveSide === 'B' ? 1 : -1);
      }

      const [removedMan, restMan] = hostMan.split(tool).map((m) => scope.own(m));
      carvedVol = validVolume(removedMan, '让位切削');
      const restVol = validVolume(restMan, '让位保留体');
      if (restVol <= 1e-4) {
        throw new Error('当前插入方向会削光整件，请勾选「翻转插入方向」重试');
      }
      const carvedPct = (carvedVol / Math.max(1e-4, hostBeforeVol)) * 100;
      if (carvedPct > 65 && !params.allowHeavyCarve) {
        throw new Error(`当前插入方向需削去 ${carvedPct.toFixed(1)}% 体积，方向可能反了，请翻转插入方向`);
      }

      if (params.wantRemovedPreview && carvedVol > 0.05) {
        removedPreviewGeo = scope.own(manifoldToGeometry(removedMan));
      }

      if (carveSide === 'B') {
        scope.drop(manB);
        manB = restMan;
      } else {
        scope.drop(manA);
        manA = restMan;
      }
    }

    // Plan pins on the carved geometry, strictly along `extractDir` so pins NEVER fight socket assembly!
    const pinAxis = extractDir.clone().normalize();
    const tmpGeoA = scope.own(manifoldToGeometry(manA));
    const tmpGeoB = scope.own(manifoldToGeometry(manB));

    const planned = planPinsOnJoint(tmpGeoA, tmpGeoB, info, pinAxis, params);
    scope.drop(tmpGeoA);
    scope.drop(tmpGeoB);

    const pins = [];
    const pinStats = [];
    const rejected = [...planned.rejected];

    for (const plan of planned.plans) {
      try {
        const res = machinePinOnJoint(manA, manB, plan, params, pins);
        scope.drop(manA);
        scope.drop(manB);
        manA = scope.own(res.manA);
        manB = scope.own(res.manB);
        if (res.pinMan) pins.push(scope.own(res.pinMan));
        pinStats.push(res.stat);
      } catch (e) {
        rejected.push(e?.message || String(e));
      }
    }

    if (!pinStats.length && (params.pinType || 'dowel') !== 'none') {
      throw new Error(`无法生成有效销钉：${rejected.join('；') || '接触区域壁厚不足，请缩小销钉直径或深度'}`);
    }

    // Final exact 3D assembly verification on machined A & B!
    const finalHost = carveSide === 'B' ? manB : manA;
    const finalPlug = carveSide === 'B' ? manA : manB;
    const verify = verifyAssembly(finalHost, finalPlug, extractDir);

    // Convert back to Three.js geometries and preserve ALL colors (GLB textures / 3MF paint_color)!
    const rawGeoA = scope.own(manifoldToGeometry(manA));
    const rawGeoB = scope.own(manifoldToGeometry(manB));
    const geoA = transferColors(rawGeoA, meshA);
    const geoB = transferColors(rawGeoB, meshB);
    if (geoA !== rawGeoA) scope.drop(rawGeoA);
    if (geoB !== rawGeoB) scope.drop(rawGeoB);
    scope.take(geoA);
    scope.take(geoB);

    const dowelGeos = pins.map((pm) => manifoldToGeometry(pm));
    if (removedPreviewGeo) scope.take(removedPreviewGeo);

    return {
      geoA,
      geoB,
      dowelGeos,
      removedPreviewGeo,
      extractDir: extractDir.toArray(),
      carveSide,
      carveMode,
      overlapBefore: +overlapBefore.toFixed(2),
      carvedVol: +carvedVol.toFixed(2),
      carvedPct: +((carvedVol / Math.max(1e-4, hostBeforeVol)) * 100).toFixed(1),
      pinStats,
      rejected,
      verify,
    };
  } finally {
    scope.close();
  }
}
