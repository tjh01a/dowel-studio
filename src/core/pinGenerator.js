import * as THREE from 'three';
import {
  GeoScope,
  bvhOf,
  getManifoldWasm,
  orthonormalBasis,
  validVolume,
} from './manifoldEngine.js';

const Z_AXIS = new THREE.Vector3(0, 0, 1);
const UNIT_SCALE = new THREE.Vector3(1, 1, 1);
const MIN_VOL = 1e-5;

function segmentsFor(shape) {
  return ({ triangle: 3, square: 4, hex: 6 })[shape] || 32;
}

/**
 * Create a 2D cross-section polygon for D-shape (non-rotationally-symmetric) or general extrude.
 */
function dShapePoly(radius) {
  const segs = 28;
  const flatY = radius * 0.65;
  const pts = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push([Math.cos(a) * radius, Math.min(flatY, Math.sin(a) * radius)]);
  }
  return pts;
}

/**
 * Build a coaxial solid in the shared local frame (Z along pin axis) from z = z0 to z = z1.
 * Uses Manifold.revolve for circle/triangle/square/hex so holes and pins share IDENTICAL
 * angular orientation and never mirror or misalign!
 */
function buildCoaxialSolid(scope, frame, shape, rings) {
  const wasm = getManifoldWasm();
  if (shape === 'd_shape') {
    const z0 = rings[0][1];
    const z1 = rings[rings.length - 1][1];
    const r = Math.max(...rings.map((p) => p[0]));
    const h = Math.max(0.2, z1 - z0);
    const poly = dShapePoly(r);
    const rawLocal = scope.own(wasm.Manifold.extrude([poly], h));
    const local = scope.own(rawLocal.translate([0, 0, z0]));
    return scope.own(local.transform(frame.elements));
  }

  const segs = segmentsFor(shape);
  const first = rings[0];
  const last = rings[rings.length - 1];
  const profile = [[0, first[1]], ...rings, [0, last[1]]];
  const local = scope.own(wasm.Manifold.revolve([profile], segs));
  return scope.own(local.transform(frame.elements));
}

function raycastHits(bvh, origin, dir) {
  const ray = new THREE.Ray(origin, dir);
  const hits = bvh.raycast(ray, THREE.DoubleSide);
  if (!hits || !hits.length) return [];
  const sorted = hits.map((h) => h.distance).sort((a, b) => a - b);
  // Deduplicate coplanar/shared-edge double hits within 1e-4 mm
  const clean = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - clean[clean.length - 1] > 1e-4) clean.push(sorted[i]);
  }
  return clean;
}

function hitsToIntervals(sortedCoords) {
  const out = [];
  for (let i = 0; i + 1 < sortedCoords.length; i += 2) {
    const a = sortedCoords[i];
    const b = sortedCoords[i + 1];
    if (b - a > 0.08) out.push([a, b]);
  }
  return out;
}

function safeRayRange(bvhA, bvhB) {
  let maxSpan = 500;
  for (const bvh of [bvhA, bvhB]) {
    const geo = bvh?.geometry;
    if (!geo) continue;
    if (!geo.boundingBox) geo.computeBoundingBox();
    const bb = geo.boundingBox;
    if (bb && !bb.isEmpty()) {
      const sz = bb.getSize(new THREE.Vector3());
      maxSpan = Math.max(maxSpan, sz.length() * 1.5 + 50);
    }
  }
  return maxSpan;
}

/**
 * Probe exact interface surfaces and wall thicknesses of A and B along `axis` at point `p`.
 * Convention: `axis` points from A side (-axis) toward B side (+axis).
 * Finds the best facing interval pair (ivA on -axis, ivB on +axis) nearest to s = 0,
 * handling nested sockets / wrapped shells accurately (never picks outer back wall!).
 */
export function probeWallThickness(bvhA, bvhB, point, axis) {
  const dir = axis.clone().normalize();
  const far = safeRayRange(bvhA, bvhB);
  const start = point.clone().addScaledVector(dir, -far);

  const coordsA = raycastHits(bvhA, start, dir).map((d) => d - far);
  const coordsB = raycastHits(bvhB, start, dir).map((d) => d - far);
  const intA = hitsToIntervals(coordsA);
  const intB = hitsToIntervals(coordsB);

  if (!intA.length) return { ok: false, reason: '该位置轴线未穿过 A 件实体' };
  if (!intB.length) return { ok: false, reason: '该位置轴线未穿过 B 件实体（可能是空腔）' };

  // Find the facing pair (ivA, ivB) whose interface (ivA[1] facing ivB[0]) is closest to s = 0
  // and has small gap (after carving, ivB[0] >= ivA[1] - 0.5).
  let bestPair = null;
  let bestCost = Infinity;

  for (const a of intA) {
    for (const b of intB) {
      // Normal orientation: A is on -dir (ends at a[1]), B is on +dir (starts at b[0])
      const gap = b[0] - a[1];
      if (gap < -1.5 || gap > 8.0) continue;
      const midDist = Math.abs((a[1] + b[0]) * 0.5);
      const cost = midDist + Math.abs(gap) * 1.5;
      if (cost < bestCost) {
        bestCost = cost;
        bestPair = { aA: a[1], tA: a[1] - a[0], aB: b[0], tB: b[1] - b[0], gap, reversed: false };
      }
    }
  }

  // Fallback: check reversed pairing in case caller passed axis pointing B -> A
  if (!bestPair) {
    for (const a of intA) {
      for (const b of intB) {
        const gap = a[0] - b[1];
        if (gap < -1.5 || gap > 8.0) continue;
        const midDist = Math.abs((b[1] + a[0]) * 0.5);
        const cost = midDist + Math.abs(gap) * 1.5;
        if (cost < bestCost) {
          bestCost = cost;
          bestPair = { aA: -a[0], tA: a[1] - a[0], aB: -b[1], tB: b[1] - b[0], gap, reversed: true };
        }
      }
    }
  }

  if (!bestPair) {
    return { ok: false, reason: '该点 A/B 未形成有效对接面（间距过大或完全重合）' };
  }

  return {
    ok: true,
    aA: bestPair.aA,
    aB: bestPair.aB,
    tA: bestPair.tA,
    tB: bestPair.tB,
    gap: bestPair.gap,
    reversed: bestPair.reversed,
  };
}

/**
 * Evaluate a single candidate pin position on (bvhA, bvhB) along `pinAxis`.
 * Returns full plan including exact hole depths, pin endpoints [aEnd, bEnd], and wall safety.
 */
export function evaluatePinAt(bvhA, bvhB, point, pinAxis, params = {}) {
  const diameter = Math.max(1.0, params.pinDiameter ?? 3.0);
  const sizeTol = Math.max(0.05, params.sizeTol ?? 0.2);
  const depth = Math.max(1.5, params.pinDepth ?? 5.0);
  const depthTol = Math.max(0.05, params.depthTol ?? 0.1);
  const r = diameter * 0.5;
  const hr = r + sizeTol * 0.5;

  const axis = pinAxis.clone().normalize();
  const probe = probeWallThickness(bvhA, bvhB, point, axis);
  if (!probe.ok) return { ok: false, reason: probe.reason };

  // Normalize axis so A is ALWAYS on -axis and B is ALWAYS on +axis
  const orientedAxis = probe.reversed ? axis.clone().negate() : axis.clone();
  const { u, v } = orthonormalBasis(orientedAxis);

  // Check perimeter wall thickness at 12 points around hole radius + proportional skin margin
  // so neither small wrists nor giant heads can ever break out the side wall!
  const sideMargin = Math.max(0.8, Math.min(4.0, diameter * 0.14));
  const checkR = hr + sideMargin;
  let minTA = probe.tA;
  let minTB = probe.tB;
  for (let k = 0; k < 12; k++) {
    const ang = (k / 12) * Math.PI * 2;
    const off = point.clone()
      .addScaledVector(u, Math.cos(ang) * checkR)
      .addScaledVector(v, Math.sin(ang) * checkR);
    const sub = probeWallThickness(bvhA, bvhB, off, orientedAxis);
    if (!sub.ok) {
      return { ok: false, reason: '离边缘过近，打孔易穿壁崩边' };
    }
    // Use actual axial reach relative to the hole mouth plane so sloped/curved walls never punch through
    const reachA = probe.aA - (sub.aA - sub.tA);
    const reachB = (sub.aB + sub.tB) - probe.aB;
    if (reachA <= 0 || reachB <= 0) {
      return { ok: false, reason: '离边缘过近，打孔易穿壁崩边' };
    }
    minTA = Math.min(minTA, reachA);
    minTB = Math.min(minTB, reachB);
  }

  // Keep solid skin behind blind hole bottom (never punches through, without wasting depth on large diameters)
  const wallReserve = Math.min(2.0, Math.max(1.0, diameter * 0.08));
  const wantHole = depth + depthTol;
  const rawHoleA = Math.min(wantHole, Math.max(0, minTA - wallReserve));
  const rawHoleB = Math.min(wantHole, Math.max(0, minTB - wallReserve));

  if (rawHoleA < 1.0) return { ok: false, reason: `A 件此处壁厚不足（仅 ${minTA.toFixed(1)} mm，需留底壁 ${wallReserve.toFixed(1)} mm）` };
  if (rawHoleB < 1.0) return { ok: false, reason: `B 件此处壁厚不足（仅 ${minTB.toFixed(1)} mm，需留底壁 ${wallReserve.toFixed(1)} mm）` };

  // Balance A/B hole depths so one thin side (e.g. forked tail root) never yields a lopsided 1.3mm vs 10.2mm pin
  const thinHole = Math.min(rawHoleA, rawHoleB);
  const maxThickHole = Math.max(thinHole * 1.5, thinHole + 2.0);
  const holeA = Math.min(rawHoleA, maxThickHole);
  const holeB = Math.min(rawHoleB, maxThickHole);
  const balanced = holeA < rawHoleA - 1e-4 || holeB < rawHoleB - 1e-4;
  const thinSide = rawHoleA <= rawHoleB ? 'A' : 'B';
  const shallow = thinHole < 2.5;

  const endClear = Math.min(Math.max(depthTol, 0.08), 0.8);
  let aEnd, bEnd;
  if (probe.gap < 0) {
    // Pre-carve overlap: preview symmetrically around interface midpoint so preview length matches post-carve reality
    const mid = (probe.aA + probe.aB) * 0.5;
    aEnd = mid - Math.max(0.8, holeA - endClear);
    bEnd = mid + Math.max(0.8, holeB - endClear);
  } else {
    aEnd = probe.aA - Math.max(0.8, holeA - endClear);
    bEnd = probe.aB + Math.max(0.8, holeB - endClear);
  }
  const pegLen = bEnd - aEnd;
  if (pegLen < 1.2) return { ok: false, reason: '两件间距异常，无法生成有效销钉' };

  const remainA = +(minTA - holeA).toFixed(1);
  const remainB = +(minTB - holeB).toFixed(1);

  return {
    ok: true,
    point: point.clone(),
    axis: orientedAxis,
    probe,
    r,
    hr,
    holeA,
    holeB,
    aEnd,
    bEnd,
    pegLen,
    minWall: Math.min(minTA, minTB),
    remainA,
    remainB,
    limited: holeA < wantHole - 1e-4 || holeB < wantHole - 1e-4,
    balanced,
    thinSide,
    shallow,
  };
}

function roundHalf(v) {
  return Math.max(1.5, Math.round(v * 2) / 2);
}

function pointToSegmentDist2D(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-10) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/**
 * Estimate effective inscribed radius of the contact face.
 * Prevents narrow/elongated cross-sections (e.g. 40x10mm neck/fin) from being over-estimated by area alone.
 */
function estimateContactEffRadius(info) {
  const areaR = info.area > 1 ? Math.sqrt(info.area / Math.PI) : 0;
  const hullR = info.hullRadius || areaR || 6;
  const baseR = areaR > 1 ? Math.min(areaR, hullR) : Math.max(2, hullR * 0.7);

  const hull = info.hull;
  if (!hull || hull.length < 3) return baseR;

  // Minimum half-span across 8 directions captures true narrow width of elongated shapes
  let minHalfSpan = Infinity;
  for (let k = 0; k < 8; k++) {
    const ang = (k / 8) * Math.PI;
    const cx = Math.cos(ang);
    const cy = Math.sin(ang);
    let lo = Infinity;
    let hi = -Infinity;
    for (const [x, y] of hull) {
      const p = x * cx + y * cy;
      if (p < lo) lo = p;
      if (p > hi) hi = p;
    }
    const half = (hi - lo) * 0.5;
    if (half > 0.2 && half < minHalfSpan) minHalfSpan = half;
  }

  // Distance from centroid [0,0] to hull edges (approximate inscribed radius at center)
  let minEdgeDist = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const [ax, ay] = hull[i];
    const [bx, by] = hull[(i + 1) % hull.length];
    const d = pointToSegmentDist2D(0, 0, ax, ay, bx, by);
    if (d < minEdgeDist) minEdgeDist = d;
  }

  let effR = Math.min(baseR, minHalfSpan);
  if (minEdgeDist > 0.5 && Number.isFinite(minEdgeDist)) {
    effR = Math.min(effR, minEdgeDist * 1.15);
  }
  return Math.max(1.5, effR);
}

/**
 * Sample interior-first candidate points on a contact or fresh cut interface.
 * Freshly cut `cutInfo.pts` only lie on the outer contour rim, so we synthesize interior rings first.
 */
function buildContactSamplePoints(info, maxBoundary = 24) {
  const pts = [info.center.clone()];
  const hull = info.hull || [];
  if (hull.length >= 3 && info.u && info.v) {
    const hStep = Math.max(1, Math.floor(hull.length / 24));
    for (const scale of [0.2, 0.4, 0.6, 0.78]) {
      for (let i = 0; i < hull.length; i += hStep) {
        const [x, y] = hull[i];
        pts.push(info.center.clone().addScaledVector(info.u, x * scale).addScaledVector(info.v, y * scale));
      }
    }
  }
  const srcPts = info.pts || [];
  if (srcPts.length) {
    const step = Math.max(1, Math.floor(srcPts.length / maxBoundary));
    for (let i = 0; i < srcPts.length; i += step) {
      // Pull boundary points slightly inward toward centroid so they don't sit on outer skin
      pts.push(srcPts[i].clone().lerp(info.center, 0.35));
    }
  }
  return pts;
}

function estimateModelHeightMm(geoA, geoB, overrideHeightMm = null) {
  if (overrideHeightMm && overrideHeightMm > 1) return overrideHeightMm;
  const box = new THREE.Box3();
  for (const g of [geoA, geoB]) {
    if (!g) continue;
    if (!g.boundingBox) g.computeBoundingBox();
    if (g.boundingBox && !g.boundingBox.isEmpty()) box.union(g.boundingBox);
  }
  if (box.isEmpty()) return 150;
  const sz = box.getSize(new THREE.Vector3());
  return Math.max(sz.z, Math.max(sz.x, sz.y) * 0.6, 10);
}

/**
 * Automatically compute sturdy, FDM-printable, non-piercing pin dimensions anchored to 150mm (15cm) model height,
 * combining contact inscribed width AND real 3D wall thickness along `pinAxis`.
 *   - Maximizes printable diameter & depth safely while guaranteeing zero side breakout and zero bottom punch-through.
 *   - Asymmetric hole depths let thick sides carry deeper engagement while thin sides stay protected.
 */
export function computeAutoPinSize(geoA, geoB, info, pinAxis, pinCount = 1, opts = {}) {
  const bvhA = bvhOf(geoA);
  const bvhB = bvhOf(geoB);
  const axis = pinAxis.clone().normalize();

  const effR = estimateContactEffRadius(info);
  const modelHeightMm = estimateModelHeightMm(geoA, geoB, opts.modelHeightMm);
  const scale150 = Math.max(0.25, modelHeightMm / 150);

  // Caps anchored to 150mm standard (Ø <= 14.0mm, depth <= 18.0mm at 150mm; scales linearly for larger models)
  const maxDiamCap = roundHalf(Math.max(5.0, Math.min(90, 14.0 * scale150)));
  const maxDepthCap = roundHalf(Math.max(6.0, Math.min(120, 18.0 * scale150)));

  // Pick a solid interior anchor point maximizing min(tA, tB) (avoids shallow V-crotches between forked tails)
  const testPts = buildContactSamplePoints(info, 24);
  let anchor = info.center.clone();
  let bestThick = 0;
  let bestTA = 0;
  let bestTB = 0;
  for (const pt of testPts) {
    const pr = probeWallThickness(bvhA, bvhB, pt, axis);
    if (!pr.ok) continue;
    const minT = Math.min(pr.tA, pr.tB);
    if (minT > bestThick) {
      bestThick = minT;
      bestTA = pr.tA;
      bestTB = pr.tB;
      anchor = pt;
      if (pt === info.center && minT >= maxDepthCap + 2) break;
    }
  }

  // Target thick, sturdy, printable pins (~55% of cross-section diameter for 1 pin)
  const countFactor = pinCount >= 3 ? 0.46 : (pinCount === 2 ? 0.65 : 1.10);
  const maxThickSide = Math.max(bestTA, bestTB) || effR * 1.6;

  let targetDiam = roundHalf(Math.max(2.0, Math.min(effR * countFactor, maxDiamCap)));

  // Verify with full 12-point perimeter + axial bottom wall check; step down finely until zero punch-through!
  let chosen = null;
  for (let attempt = 0; attempt < 20; attempt++) {
    const sizeTol = targetDiam <= 12 ? 0.20 : (targetDiam <= 32 ? 0.30 : 0.40);
    const skinReserve = Math.min(2.0, Math.max(1.0, targetDiam * 0.08));
    const maxSafeLongSide = Math.max(2.0, maxThickSide - skinReserve - 0.15);
    const desiredDepth = Math.max(targetDiam * 1.6, 6.0 * Math.min(1.5, scale150));
    const targetDepth = roundHalf(Math.max(2.0, Math.min(desiredDepth, maxSafeLongSide, maxDepthCap)));
    const depthTol = targetDepth <= 4.0
      ? 0.10
      : (targetDepth <= 12.0 ? 0.15 : +Math.min(0.8, targetDepth * 0.03).toFixed(2));
    const candidate = {
      pinDiameter: targetDiam,
      sizeTol,
      pinDepth: targetDepth,
      depthTol,
    };
    const ev = evaluatePinAt(bvhA, bvhB, anchor, axis, candidate);
    let countOk = true;
    if (ev.ok && pinCount >= 2) {
      const planned = planPinsOnJoint(geoA, geoB, info, axis, { ...candidate, pinCount });
      countOk = planned.plans.length >= Math.min(pinCount, 2);
    }
    if (ev.ok && countOk) {
      chosen = {
        ...candidate,
        // Use the balanced hole depth (floored to 0.5mm) so UI matches real machined engagement
        pinDepth: Math.max(1.5, Math.floor(Math.min(targetDepth, Math.max(ev.holeA, ev.holeB) - depthTol) * 2) / 2),
        effR: +effR.toFixed(1),
        modelHeightMm: +modelHeightMm.toFixed(1),
        minWall: +ev.minWall.toFixed(1),
        remainA: ev.remainA,
        remainB: ev.remainB,
        ok: true,
        reason: '',
      };
      break;
    }
    const step = targetDiam <= 12 ? 0.5 : 1.0;
    targetDiam = +Math.max(1.5, targetDiam - step).toFixed(1);
    if (targetDiam < 1.5 || (attempt > 0 && targetDiam === 1.5 && !ev.ok && attempt > 1)) break;
  }

  if (chosen) return chosen;

  const fallbackDiam = Math.max(1.5, roundHalf(Math.min(effR * 0.30, 4.0, maxDiamCap)));
  const fallbackReserve = Math.min(2.0, Math.max(1.0, fallbackDiam * 0.08));
  const fallbackDepth = Math.max(1.5, roundHalf(Math.min(Math.max(1.5, maxThickSide - fallbackReserve - 0.15), fallbackDiam * 1.5, maxDepthCap)));
  return {
    pinDiameter: fallbackDiam,
    sizeTol: 0.20,
    pinDepth: fallbackDepth,
    depthTol: 0.10,
    effR: +effR.toFixed(1),
    modelHeightMm: +modelHeightMm.toFixed(1),
    minWall: +bestThick.toFixed(1),
    remainA: 0,
    remainB: 0,
    ok: false,
    reason: '接口局部较薄，已采用保守小尺寸',
  };
}

/**
 * Plan 1..N pin positions on the joint interface (auto farthest-point or manual positions).
 */
export function planPinsOnJoint(geoA, geoB, info, pinAxis, params = {}) {
  const pinType = params.pinType || 'dowel';
  if (pinType === 'none') return { plans: [], rejected: [] };

  const diameter = Math.max(1.0, params.pinDiameter ?? 3.0);
  const sizeTol = Math.max(0.05, params.sizeTol ?? 0.2);
  const count = Math.max(1, Math.min(6, params.pinCount ?? 1));

  const bvhA = bvhOf(geoA);
  const bvhB = bvhOf(geoB);

  // Manual placement mode
  if (params.manualPositions?.length) {
    const plans = [];
    const rejected = [];
    for (const mp of params.manualPositions) {
      const pt = mp.isVector3 ? mp : new THREE.Vector3(mp[0], mp[1], mp[2]);
      const ev = evaluatePinAt(bvhA, bvhB, pt, pinAxis, params);
      if (ev.ok) plans.push(ev);
      else rejected.push(ev.reason);
    }
    return { plans, rejected };
  }

  // Auto placement: sample center + interior rings of hull + inward-pulled contact cloud
  const rawPts = buildContactSamplePoints(info, 48);
  const srcPts = info.pts || [];
  const step = Math.max(1, Math.floor(srcPts.length / 48));
  for (let i = 0; i < srcPts.length; i += step) rawPts.push(srcPts[i]);

  const wantHole = (params.pinDepth ?? 5.0) + (params.depthTol ?? 0.1);
  const valid = [];
  const rejected = [];
  for (const pt of rawPts) {
    if (valid.some((c) => c.point.distanceToSquared(pt) < 0.6)) continue;
    const ev = evaluatePinAt(bvhA, bvhB, pt, pinAxis, params);
    if (ev.ok) {
      // Prioritize balanced depth on the thinner side so forked/curved roots avoid thin V-valleys
      const minHole = Math.min(ev.holeA, ev.holeB);
      const totalHole = Math.min(ev.holeA + ev.holeB, wantHole * 2);
      ev.score = minHole * 3.5 + totalHole * 0.4 - pt.distanceTo(info.center) * 0.25;
      valid.push(ev);
    } else if (rejected.length < 3) {
      rejected.push(ev.reason);
    }
  }

  if (!valid.length) return { plans: [], rejected };

  valid.sort((a, b) => b.score - a.score);
  const minGap = (diameter + sizeTol) * 1.5 + 1.0;
  const picked = [valid[0]];

  while (picked.length < count) {
    let bestCand = null;
    let bestMinDist = -1;
    for (const cand of valid) {
      if (picked.includes(cand)) continue;
      let md = Infinity;
      for (const p of picked) md = Math.min(md, cand.point.distanceTo(p.point));
      if (md >= minGap && md > bestMinDist) {
        bestMinDist = md;
        bestCand = cand;
      }
    }
    if (!bestCand) break;
    picked.push(bestCand);
  }

  return { plans: picked, rejected };
}

/**
 * Machine a single pin (blind holes + chamfered/frustum pin) in a SINGLE shared coaxial frame.
 * Verifies:
 *   1) Hole A & Hole B actually remove material and extend cleanly through sloped interface walls.
 *   2) Final pin has ZERO intersection with machined hole walls.
 *   3) For integral plug, root embeds securely into B and protrudes cleanly into A's hole.
 */
export function machinePinOnJoint(manA, manB, plan, params = {}, previousPins = []) {
  const scope = new GeoScope();
  try {
    const pinType = params.pinType || 'dowel'; // 'dowel' | 'plug'
    const shape = params.pinShape || 'circle';
    const style = params.pinStyle || 'prism';  // 'prism' | 'frustum'
    const isPlug = pinType === 'plug';

    const { point, axis, probe, r, hr, holeA, holeB, aEnd, bEnd } = plan;
    const frame = new THREE.Matrix4().compose(
      point,
      new THREE.Quaternion().setFromUnitVectors(Z_AXIS, axis),
      UNIT_SCALE,
    );

    const endB = isPlug ? probe.aB + Math.min(1.2, probe.tB * 0.45) : bEnd;
    const pegLen = endB - aEnd;
    if (pegLen < 1.0) throw new Error('销钉有效长度不足');

    const ch = Math.min(0.45, pegLen * 0.14, r * 0.32);
    let pinRings;
    if (isPlug) {
      pinRings = style === 'frustum'
        ? [[r * 0.72, aEnd], [r, endB]]
        : [[r * 0.74, aEnd], [r, aEnd + ch], [r, endB]];
    } else if (style === 'frustum') {
      // Place widest frustum ring at the true mating interface midpoint (supports asymmetric hole depths)
      const midZ = Math.min(endB - 0.3, Math.max(aEnd + 0.3, (probe.aA + probe.aB) * 0.5));
      pinRings = [[r * 0.78, aEnd], [r, midZ], [r * 0.78, endB]];
    } else {
      pinRings = [[r * 0.74, aEnd], [r, aEnd + ch], [r, endB - ch], [r * 0.74, endB]];
    }

    const pinMan = buildCoaxialSolid(scope, frame, shape, pinRings);
    if (validVolume(pinMan, '销钉实体') <= MIN_VOL) {
      throw new Error('销钉实体体积为空');
    }

    for (const prev of previousPins) {
      const ov = scope.own(pinMan.intersect(prev));
      if (validVolume(ov, '销位冲突检测') > MIN_VOL) {
        throw new Error('与已有销钉重叠');
      }
    }

    const boreHole = (partMan, zLo, zHi, label) => {
      const tool = buildCoaxialSolid(scope, frame, shape, [[hr, zLo], [hr, zHi]]);
      const next = scope.own(partMan.subtract(tool));
      const after = validVolume(next, label);
      if (after <= MIN_VOL || partMan.volume() - after <= MIN_VOL) {
        throw new Error(`${label}未能形成有效销孔`);
      }
      return next;
    };

    // Extend hole opening past the opposing end of the pin so sloped/curved interfaces never trap the pin!
    const holeAEnd = probe.aA - holeA;
    const holeAOpen = Math.max(endB, probe.aA + 1.0);
    const nextA = boreHole(manA, holeAEnd, holeAOpen, 'A 件打孔');

    let nextB;
    if (isPlug) {
      const rootCheck = scope.own(manB.intersect(pinMan));
      if (validVolume(rootCheck, '插销根部检测') <= MIN_VOL) {
        throw new Error('一体插销根部未进入 B 件');
      }
      nextB = scope.own(manB.add(pinMan));
      if (validVolume(nextB, 'B 件插销合并') - manB.volume() <= MIN_VOL) {
        throw new Error('一体插销未伸出 B 件');
      }
    } else {
      const holeBOpen = Math.min(aEnd, probe.aB - 1.0);
      const holeBEnd = probe.aB + holeB;
      nextB = boreHole(manB, holeBOpen, holeBEnd, 'B 件打孔');
    }

    // Strict zero-clash check: pin MUST fit freely inside machined blind holes!
    const partsToCheck = isPlug ? [nextA] : [nextA, nextB];
    for (const part of partsToCheck) {
      const clash = scope.own(part.intersect(pinMan));
      if (validVolume(clash, '销孔配合复核') > 0.02) {
        throw new Error('销钉与孔壁发生干涉，请调整位置或间隙');
      }
    }

    return {
      manA: scope.take(nextA),
      manB: scope.take(nextB),
      pinMan: isPlug ? null : scope.take(pinMan),
      stat: {
        pos: point.toArray().map((n) => +n.toFixed(2)),
        axis: axis.toArray().map((n) => +n.toFixed(3)),
        diameter: +(r * 2).toFixed(2),
        holeDiam: +(hr * 2).toFixed(2),
        holeA: +holeA.toFixed(2),
        holeB: isPlug ? 0 : +holeB.toFixed(2),
        pinLen: +pegLen.toFixed(2),
        gap: +probe.gap.toFixed(2),
      },
    };
  } finally {
    scope.close();
  }
}
