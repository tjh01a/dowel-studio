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

  // Check perimeter wall thickness at 8 points around hole radius + proportional skin margin
  // so neither small wrists nor giant 1000mm heads can ever break out the side wall!
  const sideMargin = Math.max(0.5, Math.min(8.0, diameter * 0.16));
  const checkR = hr + sideMargin;
  let minTA = probe.tA;
  let minTB = probe.tB;
  for (let k = 0; k < 8; k++) {
    const ang = (k / 8) * Math.PI * 2;
    const off = point.clone()
      .addScaledVector(u, Math.cos(ang) * checkR)
      .addScaledVector(v, Math.sin(ang) * checkR);
    const sub = probeWallThickness(bvhA, bvhB, off, orientedAxis);
    if (!sub.ok) {
      return { ok: false, reason: '离边缘过近，打孔易穿壁崩边' };
    }
    minTA = Math.min(minTA, sub.tA);
    minTB = Math.min(minTB, sub.tB);
  }

  // Keep proportional solid skin behind blind hole bottom (never punches through!)
  const wallReserve = Math.min(10.0, Math.max(0.9, diameter * 0.22));
  const wantHole = depth + depthTol;
  const holeA = Math.min(wantHole, Math.max(0, minTA - wallReserve));
  const holeB = Math.min(wantHole, Math.max(0, minTB - wallReserve));

  if (holeA < 1.0) return { ok: false, reason: `A 件此处壁厚不足（仅 ${minTA.toFixed(1)} mm，需留底壁 ${wallReserve.toFixed(1)} mm）` };
  if (holeB < 1.0) return { ok: false, reason: `B 件此处壁厚不足（仅 ${minTB.toFixed(1)} mm，需留底壁 ${wallReserve.toFixed(1)} mm）` };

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
  };
}

function roundHalf(v) {
  return Math.max(1.4, Math.round(v * 2) / 2);
}

/**
 * Automatically compute proportional, non-piercing pin dimensions from BOTH the interface area
 * AND real 3D wall thickness along `pinAxis`.
 *   - Small 30mm mini -> ~Ø2.0mm pin
 *   - 200mm figure wrist -> ~Ø3-4mm pin
 *   - 800mm giant octopus head -> ~Ø30-50mm pin (never tiny Ø3mm, never punches through!)
 */
export function computeAutoPinSize(geoA, geoB, info, pinAxis, pinCount = 1) {
  const bvhA = bvhOf(geoA);
  const bvhB = bvhOf(geoB);
  const axis = pinAxis.clone().normalize();

  // Equivalent circular radius of the contact face (more robust than hullRadius on thin elongated joints)
  const areaR = info.area > 1 ? Math.sqrt(info.area / Math.PI) : 0;
  const effR = areaR > 1 ? Math.min(areaR, info.hullRadius || areaR) : Math.max(2, (info.hullRadius || 8) * 0.7);

  // Pick a solid anchor point (center first, else sample contact points) to measure true thickness
  const testPts = [info.center.clone()];
  const srcPts = info.pts || [];
  const step = Math.max(1, Math.floor(srcPts.length / 16));
  for (let i = 0; i < srcPts.length; i += step) testPts.push(srcPts[i]);

  let anchor = info.center.clone();
  let bestThick = 0;
  for (const pt of testPts) {
    const pr = probeWallThickness(bvhA, bvhB, pt, axis);
    if (!pr.ok) continue;
    const minT = Math.min(pr.tA, pr.tB);
    if (minT > bestThick) {
      bestThick = minT;
      anchor = pt;
      if (pt === info.center && minT > 3) break;
    }
  }

  // Fallback safe proportions if thickness probe failed completely
  const countFactor = pinCount >= 3 ? 0.14 : (pinCount === 2 ? 0.19 : 0.28);
  const safeMaxThickness = bestThick > 0 ? bestThick : effR * 1.2;
  const skinReserve = Math.min(10.0, Math.max(1.0, safeMaxThickness * 0.16));
  const maxSafeDepth = Math.max(1.5, safeMaxThickness - skinReserve);

  // Target diameter proportional to cut radius, bounded by available depth so it never looks stubby or bursts out
  let targetDiam = roundHalf(Math.min(effR * countFactor, maxSafeDepth * 1.05, effR * 0.65));
  targetDiam = Math.max(1.6, Math.min(120, targetDiam));

  // Verify with full 8-point perimeter + bottom wall check; step down until guaranteed zero punch-through!
  let chosen = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    const sizeTol = targetDiam <= 12 ? 0.20 : (targetDiam <= 32 ? 0.30 : 0.40);
    const targetDepth = roundHalf(Math.max(1.8, Math.min(targetDiam * 1.25, maxSafeDepth)));
    const depthTol = +Math.min(0.8, Math.max(0.10, targetDepth * 0.03)).toFixed(2);
    const candidate = {
      pinDiameter: targetDiam,
      sizeTol,
      pinDepth: targetDepth,
      depthTol,
    };
    const ev = evaluatePinAt(bvhA, bvhB, anchor, axis, candidate);
    if (ev.ok) {
      chosen = {
        ...candidate,
        // Use actually clamped hole depth if wall limited it further
        pinDepth: roundHalf(Math.max(1.5, Math.min(targetDepth, ev.holeA, ev.holeB) - depthTol)),
        effR: +effR.toFixed(1),
        minWall: +ev.minWall.toFixed(1),
        remainA: ev.remainA,
        remainB: ev.remainB,
        ok: true,
        reason: '',
      };
      break;
    }
    targetDiam = roundHalf(targetDiam * 0.78);
    if (targetDiam < 1.5) break;
  }

  if (chosen) return chosen;

  const fallbackDiam = Math.max(1.6, roundHalf(Math.min(effR * 0.16, 4.0)));
  const fallbackDepth = Math.max(1.5, roundHalf(Math.min(maxSafeDepth * 0.8, fallbackDiam * 1.2)));
  return {
    pinDiameter: fallbackDiam,
    sizeTol: 0.20,
    pinDepth: fallbackDepth,
    depthTol: 0.10,
    effR: +effR.toFixed(1),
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

  // Auto placement: sample center + contact cloud + hull interior
  const rawPts = [info.center.clone()];
  const srcPts = info.pts || [];
  const step = Math.max(1, Math.floor(srcPts.length / 72));
  for (let i = 0; i < srcPts.length; i += step) rawPts.push(srcPts[i]);
  for (const [x, y] of info.hull || []) {
    for (const s of [0.3, 0.6]) {
      rawPts.push(info.center.clone().addScaledVector(info.u, x * s).addScaledVector(info.v, y * s));
    }
  }

  const wantHole = (params.pinDepth ?? 5.0) + (params.depthTol ?? 0.1);
  const valid = [];
  const rejected = [];
  for (const pt of rawPts) {
    if (valid.some((c) => c.point.distanceToSquared(pt) < 0.6)) continue;
    const ev = evaluatePinAt(bvhA, bvhB, pt, pinAxis, params);
    if (ev.ok) {
      // Cap wall thickness benefit so deep torso/limb thickness doesn't pull pin to the joint rim
      const wallScore = Math.min(ev.minWall, wantHole + 2.5) * 0.5;
      ev.score = wallScore - pt.distanceTo(info.center) * 0.8;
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
      pinRings = [[r * 0.78, aEnd], [r, (aEnd + endB) * 0.5], [r * 0.78, endB]];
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
