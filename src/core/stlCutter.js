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
import { planPinsOnJoint, machinePinOnJoint, probeWallThickness } from './pinGenerator.js';
import {
  computeSafeContourOffset,
  contourToWorldPoints,
  ensureCCW,
  selectTargetContour,
} from './smartCutter.js';

function polygonArea2D(loop) {
  let a = 0;
  for (let i = 0; i < loop.length; i++) {
    const [x0, y0] = loop[i];
    const [x1, y1] = loop[(i + 1) % loop.length];
    a += x0 * y1 - x1 * y0;
  }
  return Math.abs(a) * 0.5;
}

function polygonCentroid2D(loop) {
  let sx = 0, sy = 0;
  for (const [x, y] of loop) {
    sx += x;
    sy += y;
  }
  return loop.length ? [sx / loop.length, sy / loop.length] : [0, 0];
}

/**
 * Robust 2D segment chaining with 3x3 neighbor-cell snapping & bidirectional growth.
 * Handles high-poly (2M+ tri) non-indexed textured GLB meshes where adjacent triangles
 * can straddle a quantization cell boundary or have micro floating-point gaps.
 */
function chainSegments2D(segments, eps = 0.12) {
  if (!segments.length) return [];
  const snapSq = eps * eps;
  const inv = 1 / eps;
  const cellOf = (x, y) => [Math.floor(x * inv), Math.floor(y * inv)];
  const keyOf = (cx, cy) => `${cx},${cy}`;

  // Register every segment endpoint into a spatial hash grid
  const grid = new Map();
  const addEnd = (segIdx, endIdx, p) => {
    const [cx, cy] = cellOf(p[0], p[1]);
    const k = keyOf(cx, cy);
    let list = grid.get(k);
    if (!list) { list = []; grid.set(k, list); }
    list.push({ segIdx, endIdx, p });
  };

  const valid = [];
  for (let i = 0; i < segments.length; i++) {
    const [a, b] = segments[i];
    if ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 < 1e-10) continue;
    const vi = valid.length;
    valid.push([a, b]);
    addEnd(vi, 0, a);
    addEnd(vi, 1, b);
  }
  if (!valid.length) return [];

  const used = new Uint8Array(valid.length);
  const findNext = (pt) => {
    const [cx, cy] = cellOf(pt[0], pt[1]);
    let best = null;
    let bestDSq = snapSq;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = grid.get(keyOf(cx + dx, cy + dy));
        if (!list) continue;
        for (const item of list) {
          if (used[item.segIdx]) continue;
          const dSq = (item.p[0] - pt[0]) ** 2 + (item.p[1] - pt[1]) ** 2;
          if (dSq <= bestDSq) {
            bestDSq = dSq;
            best = item;
          }
        }
      }
    }
    return best;
  };

  const loops = [];
  for (let i = 0; i < valid.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const chain = [valid[i][0], valid[i][1]];

    // Grow forward
    let guard = 0;
    while (guard++ < valid.length) {
      const tip = chain[chain.length - 1];
      const next = findNext(tip);
      if (!next) break;
      used[next.segIdx] = 1;
      const otherEnd = valid[next.segIdx][1 - next.endIdx];
      chain.push(otherEnd);
      const start = chain[0];
      if ((otherEnd[0] - start[0]) ** 2 + (otherEnd[1] - start[1]) ** 2 <= snapSq * 2.25) break;
    }

    // Grow backward if not yet closed (bridges single micro-seam splits)
    let start = chain[0];
    let end = chain[chain.length - 1];
    if ((end[0] - start[0]) ** 2 + (end[1] - start[1]) ** 2 > snapSq * 2.25) {
      const prefix = [];
      let bGuard = 0;
      while (bGuard++ < valid.length) {
        const next = findNext(start);
        if (!next) break;
        used[next.segIdx] = 1;
        const otherEnd = valid[next.segIdx][1 - next.endIdx];
        prefix.push(otherEnd);
        start = otherEnd;
        if ((end[0] - start[0]) ** 2 + (end[1] - start[1]) ** 2 <= snapSq * 2.25) break;
      }
      if (prefix.length) {
        prefix.reverse();
        chain.unshift(...prefix);
      }
    }

    if (chain.length >= 6) {
      loops.push(chain);
    }
  }

  loops.sort((a, b) => polygonArea2D(b) - polygonArea2D(a));
  return loops;
}

/**
 * Compute real-time 2D cross-section loops of a mesh against a cutting plane (whole or local disc).
 */
export function computeLiveCrossSection(geometry, center, normal, radius = 25, localOnly = true) {
  const posAttr = geometry?.attributes?.position;
  if (!posAttr || posAttr.count < 3) {
    return { valid: false, loops: [], primaryLoop: null, area: 0 };
  }

  const { u, v, n } = orthonormalBasis(normal);
  const pos = posAttr.array;
  const idx = geometry.index ? geometry.index.array : null;
  const triCount = idx ? Math.floor(idx.length / 3) : Math.floor(posAttr.count / 3);
  const rSq = radius * radius;
  const cx = center.x, cy = center.y, cz = center.z;
  const nx = n.x, ny = n.y, nz = n.z;

  const segments = [];

  for (let t = 0; t < triCount; t++) {
    const i0 = (idx ? idx[t * 3] : t * 3) * 3;
    const i1 = (idx ? idx[t * 3 + 1] : t * 3 + 1) * 3;
    const i2 = (idx ? idx[t * 3 + 2] : t * 3 + 2) * 3;

    const x0 = pos[i0], y0 = pos[i0 + 1], z0 = pos[i0 + 2];
    const x1 = pos[i1], y1 = pos[i1 + 1], z1 = pos[i1 + 2];
    const x2 = pos[i2], y2 = pos[i2 + 1], z2 = pos[i2 + 2];

    const d0 = (x0 - cx) * nx + (y0 - cy) * ny + (z0 - cz) * nz;
    const d1 = (x1 - cx) * nx + (y1 - cy) * ny + (z1 - cz) * nz;
    const d2 = (x2 - cx) * nx + (y2 - cy) * ny + (z2 - cz) * nz;

    const s0 = d0 >= 0;
    const s1 = d1 >= 0;
    const s2 = d2 >= 0;
    if (s0 === s1 && s1 === s2) continue;

    // Intersect the two crossing edges
    const pts = [];
    const interp = (ax, ay, az, da, bx, by, bz, db) => {
      const denom = da - db;
      if (Math.abs(denom) < 1e-12) return;
      const f = da / denom;
      pts.push([ax + (bx - ax) * f, ay + (by - ay) * f, az + (bz - az) * f]);
    };

    if (s0 !== s1) interp(x0, y0, z0, d0, x1, y1, z1, d1);
    if (s1 !== s2) interp(x1, y1, z1, d1, x2, y2, z2, d2);
    if (s2 !== s0) interp(x2, y2, z2, d2, x0, y0, z0, d0);
    if (pts.length < 2) continue;

    const pA = pts[0];
    const pB = pts[1];
    if (localOnly) {
      const mx = (pA[0] + pB[0]) * 0.5 - cx;
      const my = (pA[1] + pB[1]) * 0.5 - cy;
      const mz = (pA[2] + pB[2]) * 0.5 - cz;
      if (mx * mx + my * my + mz * mz > rSq) continue;
    }

    const ax = pA[0] - cx, ay = pA[1] - cy, az = pA[2] - cz;
    const bx = pB[0] - cx, by = pB[1] - cy, bz = pB[2] - cz;
    segments.push([
      [ax * u.x + ay * u.y + az * u.z, ax * v.x + ay * v.y + az * v.z],
      [bx * u.x + by * u.y + bz * u.z, bx * v.x + by * v.y + bz * v.z],
    ]);
  }

  const loops = chainSegments2D(segments, 0.12);
  const primaryLoop = loops[0] || null;
  const area = primaryLoop ? polygonArea2D(primaryLoop) : 0;
  const centroid2D = primaryLoop ? polygonCentroid2D(primaryLoop) : [0, 0];

  let radius2D = 1;
  if (primaryLoop) {
    for (const [x, y] of primaryLoop) {
      radius2D = Math.max(radius2D, Math.hypot(x - centroid2D[0], y - centroid2D[1]));
    }
  }

  return {
    valid: !!primaryLoop && area > 0.05,
    loops,
    primaryLoop,
    area: +area.toFixed(2),
    centroid2D,
    radius2D: +radius2D.toFixed(2),
    u,
    v,
    n,
    segmentCount: segments.length,
  };
}

/**
 * Build an adaptive contour-fitted blade Manifold solid strictly hugging the single target loop
 * (never touches neighboring torso / beard / wings even 1mm away).
 */
function buildContourBladeSolid(scope, targetLoop, holeLoops, allLoops, targetIndex, center, u, v, n, thickness) {
  const wasm = getManifoldWasm();
  const safeOffset = computeSafeContourOffset(targetLoop, allLoops, targetIndex, 0.85);
  const ccwOuter = ensureCCW(targetLoop);
  const polys = [ccwOuter];
  for (const h of holeLoops) {
    // CW winding for interior holes in CrossSection
    const cw = ensureCCW(h).reverse();
    polys.push(cw);
  }
  const rawCs = scope.own(new wasm.CrossSection(polys));
  const offsetCs = scope.own(rawCs.offset(safeOffset, 'Round', 2, 20));
  const outPolys = offsetCs.toPolygons();
  if (!outPolys.length) {
    throw new Error('目标轮廓过小，无法生成贴形刀片');
  }
  const rawExtrude = scope.own(wasm.Manifold.extrude(outPolys, thickness));
  const centered = scope.own(rawExtrude.translate([0, 0, -thickness * 0.5]));
  const frame = new THREE.Matrix4().makeBasis(u, v, n).setPosition(center);
  return {
    blade: scope.own(centered.transform(frame.elements)),
    safeOffset: +safeOffset.toFixed(2),
  };
}

/**
 * Compute lightweight (and optionally solid-verified) cut preview with contour locking.
 */
export function previewContourCut(mesh, cutParams, opts = {}) {
  const center = cutParams.center.clone();
  const { u, v, n } = orthonormalBasis(cutParams.normal);
  const localOnly = cutParams.localOnly !== false;
  const radius = Math.max(3, cutParams.radius ?? 25);
  const selectMode = cutParams.selectMode || 'center';
  const contourFit = cutParams.contourFit !== false && localOnly;

  let section = computeLiveCrossSection(mesh.geometry, center, n, radius, localOnly);
  // If local radius missed part of a large head/torso contour, widen automatically once
  if ((!section.valid || !section.loops.length) && localOnly) {
    section = computeLiveCrossSection(mesh.geometry, center, n, radius * 2.0, true);
  }
  if ((!section.valid || !section.loops.length) && localOnly) {
    section = computeLiveCrossSection(mesh.geometry, center, n, radius, false);
  }
  if (!section.valid || !section.loops.length) {
    return {
      valid: false,
      reason: '当前切面未穿过模型实体形成闭合轮廓，请重画或调整位置',
      loops: [],
      avoidedCount: 0,
    };
  }

  const sel = selectTargetContour(section.loops, {
    mode: selectMode,
    segA: cutParams.segA,
    segB: cutParams.segB,
  });
  const targetLoop = sel.loop;
  if (!targetLoop) {
    return { valid: false, reason: '未锁定到有效目标轮廓', loops: section.loops, avoidedCount: 0 };
  }

  const avoidedCount = Math.max(0, section.loops.length - 1 - sel.holes.length);
  const safeOffset = contourFit
    ? computeSafeContourOffset(targetLoop, section.loops, sel.index, 0.85)
    : 0;
  const targetWorldPts = contourToWorldPoints(targetLoop, center, u, v);
  const targetArea = polygonArea2D(targetLoop);
  const targetCentroid = polygonCentroid2D(targetLoop);

  const out = {
    valid: true,
    section,
    center,
    normal: n,
    u,
    v,
    targetIndex: sel.index,
    targetLoop,
    holeLoops: sel.holes,
    targetWorldPts,
    area: +targetArea.toFixed(1),
    centroid2D: targetCentroid,
    avoidedCount,
    safeOffset: +safeOffset.toFixed(2),
    separated: null,
    pendingGeo: null,
    pendingVol: null,
    mainVol: null,
    reason: '',
  };

  if (opts.computeSolid) {
    const scope = new GeoScope();
    try {
      const wasm = getManifoldWasm();
      const srcMan = scope.own(geoToManifold(mesh.geometry));
      const effectiveKerf = Math.max(0.05, cutParams.kerf ?? 0.05);
      let blade;
      if (contourFit) {
        blade = buildContourBladeSolid(
          scope, targetLoop, sel.holes, section.loops, sel.index, center, u, v, n, effectiveKerf,
        ).blade;
      } else {
        const cutterR = localOnly ? radius : 1e4;
        const frame = new THREE.Matrix4().makeBasis(u, v, n).setPosition(center);
        const disc = scope.own(wasm.Manifold.cylinder(effectiveKerf, cutterR, cutterR, 64, true));
        blade = scope.own(disc.transform(frame.elements));
      }
      const rest = scope.own(srcMan.subtract(blade));
      validVolume(rest, '预览切割');
      const comps = rest.decompose().map((c) => scope.own(c)).filter((c) => c.volume() > 0.1);
      if (comps.length >= 2) {
        comps.sort((a, b) => a.volume() - b.volume());
        out.separated = true;
        out.pendingVol = +comps[0].volume().toFixed(1);
        out.mainVol = +comps.slice(1).reduce((s, c) => s + c.volume(), 0).toFixed(1);
        out.pendingGeo = manifoldToGeometry(comps[0]);
      } else {
        out.separated = false;
        out.reason = '未能完全切断该部位（可能旁边还有连接处），请微调位置或倾角';
      }
    } catch (e) {
      out.separated = false;
      out.reason = e?.message || String(e);
    } finally {
      scope.close();
    }
  }

  return out;
}

/**
 * Ensure `info.normal` strictly points from part A (-normal) toward part B (+normal),
 * so `extractDir = -info.normal` always pulls A AWAY from B instead of pushing it into B.
 */
export function orientContactInfoForPair(geoOrMeshA, geoOrMeshB, info) {
  if (!info || !info.normal || !info.center) return info;
  const geoA = geoOrMeshA?.isBufferGeometry ? geoOrMeshA : geoOrMeshA?.geometry;
  const geoB = geoOrMeshB?.isBufferGeometry ? geoOrMeshB : geoOrMeshB?.geometry;
  if (!geoA || !geoB) return info;

  const normal = info.normal.clone().normalize();
  let shouldFlip = false;
  const probe = probeWallThickness(bvhOf(geoA), bvhOf(geoB), info.center, normal);
  if (probe.ok) {
    shouldFlip = !!probe.reversed;
  } else {
    geoA.computeBoundingBox();
    geoB.computeBoundingBox();
    const cA = geoA.boundingBox.getCenter(new THREE.Vector3());
    const cB = geoB.boundingBox.getCenter(new THREE.Vector3());
    shouldFlip = cB.sub(cA).dot(normal) < 0;
  }

  if (!shouldFlip) {
    return { ...info, normal };
  }

  const nextNormal = normal.clone().negate();
  const { u, v } = orthonormalBasis(nextNormal);
  let hull = info.hull;
  if (info.pts?.length) {
    hull = info.pts.map((pt) => {
      const rel = pt.clone().sub(info.center);
      return [rel.dot(u), rel.dot(v)];
    });
  }
  return {
    ...info,
    normal: nextNormal,
    u,
    v,
    hull,
  };
}

/**
 * Cut a single solid mesh (STL / colored GLB / colored 3MF) via Whole Plane Split (zero kerf),
 * Adaptive Contour-Fitted Blade (zero collateral damage to nearby limbs/beard), or Local Disc Split.
 */
export function cutMeshAndJoinery(mesh, cutParams, pinParams = {}) {
  const wasm = getManifoldWasm();
  const scope = new GeoScope();

  try {
    const center = cutParams.center.clone();
    const { u, v, n } = orthonormalBasis(cutParams.normal);
    const localOnly = cutParams.localOnly !== false;
    const radius = Math.max(2, cutParams.radius ?? 25);
    const kerf = Math.max(0, Math.min(1.0, cutParams.kerf ?? 0));
    const contourFit = !!cutParams.contourFit && localOnly;
    const selectMode = cutParams.selectMode || 'center';

    const srcMan = scope.own(geoToManifold(mesh.geometry));
    let manA = null;
    let manB = null;
    let section = computeLiveCrossSection(mesh.geometry, center, n, radius, localOnly);
    if ((!section.valid || !section.loops.length) && contourFit) {
      section = computeLiveCrossSection(mesh.geometry, center, n, radius * 2.0, true);
    }
    if ((!section.valid || !section.loops.length) && contourFit) {
      section = computeLiveCrossSection(mesh.geometry, center, n, radius, false);
    }
    let avoidedCount = 0;
    let chosenLoop = section.primaryLoop;

    if (!localOnly && kerf <= 1e-4) {
      // Exact zero-kerf whole plane split! Zero material loss, 100% watertight capped halves.
      const planeOffset = center.dot(n);
      const [posHalf, negHalf] = srcMan.splitByPlane([n.x, n.y, n.z], planeOffset).map((m) => scope.own(m));
      manA = negHalf;
      manB = posHalf;
      if (validVolume(manA, '整件切割-A侧') <= 0.1 || validVolume(manB, '整件切割-B侧') <= 0.1) {
        throw new Error('切面未穿过模型实体，请调整切面位置');
      }
    } else {
      const effectiveKerf = Math.max(0.05, kerf);
      let cutterSolid;

      if (contourFit && section.valid && section.loops.length) {
        const sel = selectTargetContour(section.loops, {
          mode: selectMode,
          segA: cutParams.segA,
          segB: cutParams.segB,
        });
        chosenLoop = sel.loop;
        avoidedCount = Math.max(0, section.loops.length - 1 - sel.holes.length);
        cutterSolid = buildContourBladeSolid(
          scope, sel.loop, sel.holes, section.loops, sel.index, center, u, v, n, effectiveKerf,
        ).blade;
      } else {
        const cutterR = localOnly ? radius : 1e4;
        const frame = new THREE.Matrix4().makeBasis(u, v, n).setPosition(center);
        const localDisc = scope.own(
          wasm.Manifold.cylinder(effectiveKerf, cutterR, cutterR, 64, true),
        );
        cutterSolid = scope.own(localDisc.transform(frame.elements));
      }

      const rest = scope.own(srcMan.subtract(cutterSolid));
      validVolume(rest, '局部切割');

      const comps = rest.decompose().map((c) => scope.own(c));
      if (comps.length < 2) {
        throw new Error('当前切刀未完全切断该部位（仍是连通整体），请微调切面位置/倾角或重画');
      }

      // Partition connected components into Side A (-n) and Side B (+n) relative to cut plane
      // When contourFit cuts off a limb from a huge body that spans both sides of the plane,
      // simply isolate the smallest separated piece as B (the limb) and keep the rest as A (the body)!
      const significant = comps.filter((c) => c.volume() >= 0.05);
      if (significant.length < 2) {
        throw new Error('切刀只切掉了极小碎片，未能有效分离，请调整位置');
      }

      const groupA = [];
      const groupB = [];
      const planeD = center.dot(n);

      for (const comp of significant) {
        const b = comp.boundingBox();
        const mid = new THREE.Vector3(
          (b.min[0] + b.max[0]) * 0.5,
          (b.min[1] + b.max[1]) * 0.5,
          (b.min[2] + b.max[2]) * 0.5,
        );
        if (mid.dot(n) >= planeD) groupB.push(comp);
        else groupA.push(comp);
      }

      if (!groupA.length || !groupB.length) {
        // Fallback for contour-fit curved limbs (e.g., elbow cut where forearm wraps back across torso's midplane):
        // Separate the smallest disconnected limb from the main body!
        if (contourFit) {
          significant.sort((a, b) => a.volume() - b.volume());
          groupB.push(significant[0]);
          groupA.push(...significant.slice(1));
        } else {
          throw new Error('切刀只切掉了局部碎片，两侧未能分离，请调整圆盘位置或半径');
        }
      }

      manA = groupA.length === 1 ? groupA[0] : scope.own(wasm.Manifold.union(groupA));
      manB = groupB.length === 1 ? groupB[0] : scope.own(wasm.Manifold.union(groupB));
    }

    const volA = validVolume(manA, '切件A');
    const volB = validVolume(manB, '切件B');

    // Compute cut face info for pin placement using the locked contour
    const chosenCentroid = chosenLoop && chosenLoop.length
      ? polygonCentroid2D(chosenLoop)
      : section.centroid2D || [0, 0];
    const chosenArea = chosenLoop && chosenLoop.length
      ? polygonArea2D(chosenLoop)
      : section.area || 0;
    const cutCenterWorld = chosenLoop && chosenLoop.length
      ? center.clone().addScaledVector(u, chosenCentroid[0]).addScaledVector(v, chosenCentroid[1])
      : center.clone();

    const chosenHull = (chosenLoop || []).map(([x, y]) => [x - chosenCentroid[0], y - chosenCentroid[1]]);
    let chosenRadius = 4;
    for (const [hx, hy] of chosenHull) {
      chosenRadius = Math.max(chosenRadius, Math.hypot(hx, hy));
    }
    const cutInfo = {
      center: cutCenterWorld,
      normal: n.clone(),
      u,
      v,
      hull: chosenHull,
      hullRadius: +chosenRadius.toFixed(2),
      area: +chosenArea.toFixed(2),
      count: (chosenLoop || []).length,
      pts: (chosenLoop || []).map(([x, y]) =>
        center.clone().addScaledVector(u, x).addScaledVector(v, y),
      ),
    };

    // Optional pin generation right on the fresh cut plane
    const pins = [];
    const pinStats = [];
    const rejected = [];

    if ((pinParams.pinType || 'dowel') !== 'none') {
      const tmpA = scope.own(manifoldToGeometry(manA));
      const tmpB = scope.own(manifoldToGeometry(manB));

      // Convert optional 2D manual pin points [u, v] into 3D world positions on the cut plane
      const resolvedPinParams = { ...pinParams };
      if (pinParams.manualUV?.length) {
        resolvedPinParams.manualPositions = pinParams.manualUV.map(([pu, pv]) =>
          center.clone().addScaledVector(u, pu).addScaledVector(v, pv),
        );
      }

      const planned = planPinsOnJoint(tmpA, tmpB, cutInfo, n, resolvedPinParams);
      scope.drop(tmpA);
      scope.drop(tmpB);
      rejected.push(...planned.rejected);

      for (const plan of planned.plans) {
        try {
          const res = machinePinOnJoint(manA, manB, plan, resolvedPinParams, pins);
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
    }

    // Transfer original colors (GLB textures / 3MF paint_color / basematerials) onto both cut halves!
    const rawGeoA = scope.own(manifoldToGeometry(manA));
    const rawGeoB = scope.own(manifoldToGeometry(manB));
    const geoA = transferColors(rawGeoA, mesh);
    const geoB = transferColors(rawGeoB, mesh);
    if (geoA !== rawGeoA) scope.drop(rawGeoA);
    if (geoB !== rawGeoB) scope.drop(rawGeoB);
    scope.take(geoA);
    scope.take(geoB);

    const dowelGeos = pins.map((pm) => manifoldToGeometry(pm));

    const orientedCutInfo = orientContactInfoForPair(geoA, geoB, cutInfo);

    return {
      geoA,
      geoB,
      dowelGeos,
      volA: +volA.toFixed(1),
      volB: +volB.toFixed(1),
      sectionArea: section.area,
      pinStats,
      rejected,
      cutCenter: cutCenterWorld,
      cutNormal: orientedCutInfo.normal,
      cutInfo: orientedCutInfo,
      avoidedCount,
    };
  } finally {
    scope.close();
  }
}

/**
 * Extract ALL closed 3D contour loops across the full cutting plane (for slicer-style flat-bottom / plane-cut preview).
 */
export function computeAllCutContoursWorld(geometry, center, normal) {
  const sec = computeLiveCrossSection(geometry, center, normal, 0, false);
  if (!sec.loops?.length) return { valid: false, worldLoops: [], totalArea: 0, section: sec };
  const worldLoops = sec.loops.map((loop) => contourToWorldPoints(loop, center, sec.u, sec.v));
  let totalArea = 0;
  for (const loop of sec.loops) totalArea += polygonArea2D(loop);
  return {
    valid: true,
    worldLoops,
    loopCount: worldLoops.length,
    totalArea: +totalArea.toFixed(1),
    section: sec,
  };
}

function orientHalfToBed(geo, planeCenter, planeNormal, isUpper, toBed, flip) {
  if (!toBed && !flip) return;
  geo.computeBoundingBox();
  const origCenter = geo.boundingBox.getCenter(new THREE.Vector3());

  if (toBed) {
    // Upper half cut face points along -planeNormal; to rest flat on Z=0, align planeNormal -> +Z
    // Lower half cut face points along +planeNormal; to rest flat on Z=0, align planeNormal -> -Z
    const targetDir = isUpper ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 0, -1);
    const q = new THREE.Quaternion().setFromUnitVectors(planeNormal.clone().normalize(), targetDir);
    const m = new THREE.Matrix4().compose(new THREE.Vector3(0, 0, 0), q, new THREE.Vector3(1, 1, 1));
    const toOrigin = new THREE.Matrix4().makeTranslation(-planeCenter.x, -planeCenter.y, -planeCenter.z);
    const backXY = new THREE.Matrix4().makeTranslation(planeCenter.x, planeCenter.y, 0);
    geo.applyMatrix4(toOrigin);
    geo.applyMatrix4(m);
    if (flip) {
      geo.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI));
    }
    geo.applyMatrix4(backXY);
    geo.computeBoundingBox();
    geo.translate(0, 0, -geo.boundingBox.min.z);
  } else if (flip) {
    geo.translate(-origCenter.x, -origCenter.y, -origCenter.z);
    geo.applyMatrix4(new THREE.Matrix4().makeRotationX(Math.PI));
    geo.translate(origCenter.x, origCenter.y, origCenter.z);
    geo.computeBoundingBox();
    if (geo.boundingBox.min.z < 0) geo.translate(0, 0, -geo.boundingBox.min.z);
  }
  geo.computeVertexNormals();
  geo.computeBoundingBox();
}

/**
 * Slicer-style Zero-Kerf Color-Preserving Plane Cut (Bambu / Orca / Snapmaker style).
 * Supports keeping Upper / Lower independently, placing cut face flat onto build plate (Z=0),
 * and flipping — while preserving 100% of GLB textures & 3MF paint_color masks!
 */
export function sliceByPlaneKeepOptions(mesh, planeParams, keepOpts = {}) {
  const {
    keepUpper = true,
    keepLower = false,
    upperToBed = true,
    lowerToBed = false,
    flipUpper = false,
    flipLower = false,
  } = keepOpts;

  if (!keepUpper && !keepLower) {
    throw new Error('请至少勾选保留「上半部分」或「下半部分」之一');
  }

  const center = planeParams.center.clone();
  const { n } = orthonormalBasis(planeParams.normal);
  const planeOffset = center.dot(n);
  const scope = new GeoScope();

  try {
    const srcMan = scope.own(geoToManifold(mesh.geometry));
    const [posHalf, negHalf] = srcMan.splitByPlane([n.x, n.y, n.z], planeOffset).map((m) => scope.own(m));

    const volUpper = validVolume(posHalf, '切片-上半部分');
    const volLower = validVolume(negHalf, '切片-下半部分');

    if (keepUpper && volUpper <= 0.05) {
      throw new Error('切面位于模型上方之外，上半部分为空，请调低切割位置');
    }
    if (keepLower && volLower <= 0.05) {
      throw new Error('切面位于模型下方之外，下半部分为空，请调高切割位置');
    }

    const parts = [];
    let upperGeo = null;
    let lowerGeo = null;

    if (keepUpper) {
      const raw = scope.own(manifoldToGeometry(posHalf));
      // Transfer colors BEFORE moving/rotating to bed so BVH alignment is 100% exact!
      const colored = transferColors(raw, mesh);
      if (colored !== raw) scope.drop(raw);
      orientHalfToBed(colored, center, n, true, upperToBed, flipUpper);
      scope.take(colored);
      upperGeo = colored;
      parts.push({ role: 'upper', geometry: upperGeo, volume: +volUpper.toFixed(1) });
    }

    if (keepLower) {
      const raw = scope.own(manifoldToGeometry(negHalf));
      const colored = transferColors(raw, mesh);
      if (colored !== raw) scope.drop(raw);
      orientHalfToBed(colored, center, n, false, lowerToBed, flipLower);
      // When keeping both halves flat on bed, nudge lower part beside upper so they don't overlap
      if (keepUpper && upperToBed && lowerToBed) {
        upperGeo.computeBoundingBox();
        colored.computeBoundingBox();
        const shiftX = (upperGeo.boundingBox.max.x - colored.boundingBox.min.x) + 12;
        colored.translate(shiftX, 0, 0);
        colored.computeBoundingBox();
      }
      scope.take(colored);
      lowerGeo = colored;
      parts.push({ role: 'lower', geometry: lowerGeo, volume: +volLower.toFixed(1) });
    }

    return {
      parts,
      upperGeo,
      lowerGeo,
      volUpper: +volUpper.toFixed(1),
      volLower: +volLower.toFixed(1),
      planeCenter: center,
      planeNormal: n,
    };
  } finally {
    scope.close();
  }
}

/**
 * Place independent dowel pins neatly on the Z = 0 build plate beside the model for direct printing.
 */
export function layoutDowelsBesideModel(dowelGeos, modelBox) {
  if (!dowelGeos.length) return [];
  const baseX = (modelBox ? modelBox.max.x : 40) + 12;
  let curY = modelBox ? modelBox.min.y : 0;

  return dowelGeos.map((geo) => {
    const clone = geo.clone();
    clone.computeBoundingBox();
    const box = clone.boundingBox;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());

    // Center at origin
    clone.translate(-center.x, -center.y, -center.z);

    // Orient longest axis horizontally along X for stronger FDM layer adhesion
    if (size.z > size.x && size.z >= size.y) {
      clone.rotateY(Math.PI / 2);
    } else if (size.y > size.x && size.y >= size.z) {
      clone.rotateZ(Math.PI / 2);
    }

    clone.computeBoundingBox();
    const b2 = clone.boundingBox;
    const s2 = b2.getSize(new THREE.Vector3());
    clone.translate(baseX + s2.x * 0.5, curY + s2.y * 0.5, -b2.min.z);
    clone.computeBoundingBox();
    curY += s2.y + 6;
    return clone;
  });
}
