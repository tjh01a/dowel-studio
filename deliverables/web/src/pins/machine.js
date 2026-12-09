import { Matrix4, Quaternion, Vector3 } from 'three';
import { GeometryScope, volumeOf } from '../boolean/resources.js';

const zAxis = new Vector3(0, 0, 1);
const unitScale = new Vector3(1, 1, 1);
const minVolume = 1e-6;

export function segmentsFor(shape) {
  return ({ triangle: 3, square: 4, hex: 6 })[shape] || 32;
}

// Every profile is revolved around the same local +Z and transformed by the
// same matrix. Reversing just one tool would mirror its polygonal section.
function profileSolid(kernel, frame, segments, rings) {
  const first = rings[0], last = rings[rings.length - 1];
  const local = kernel.revolve([[[0, first[1]], ...rings, [0, last[1]]]], segments);
  try { return local.transform(frame.elements); }
  finally { local.delete(); }
}

// Commit one location only after the cut on A, the operation on B and the pin
// all succeed. The caller retains ownership of the incoming parts.
export function machinePin(kernel, A, B, candidate, params, previousPins) {
  const { p, plan, n } = candidate;
  const frame = new Matrix4().compose(p, new Quaternion().setFromUnitVectors(zAxis, n), unitScale);
  const seg = segmentsFor(params.shape);
  const { aEnd, bEnd, r, hr, probe, holeA, holeB } = plan;
  const plug = params.type === 'plug';
  const end = plug ? probe.aB + Math.min(0.7, probe.tB / 2) : bEnd;
  const pegLen = end - aEnd;
  const scope = new GeometryScope();
  const solid = rings => scope.own(profileSolid(kernel, frame, seg, rings));
  try {
    const ch = Math.min(0.45, pegLen * 0.12, r * 0.35);
    let outline;
    if (plug) outline = [[params.style === 'frustum' ? r * 0.72 : r, aEnd], [r, end]];
    else if (params.style === 'frustum') outline = [[r * 0.78, aEnd], [r, (end + aEnd) / 2], [r * 0.78, end]];
    else outline = [[r * 0.72, aEnd], [r, aEnd + ch], [r, end - ch], [r * 0.72, end]];
    const peg = solid(outline);
    if (volumeOf(peg, '销钉') <= minVolume) throw new Error('销钉没有厚度');
    for (const other of previousPins) {
      const shared = scope.own(peg.intersect(other));
      if (volumeOf(shared, '销位检查') > minVolume) throw new Error('与已选销钉重叠');
    }

    // Extend the opening through the whole opposing end of the pin. A sloping
    // face can cover the pin beyond the surface hit on its centreline.
    function bore(part, lo, hi, label) {
      const tool = solid([[hr, lo], [hr, hi]]);
      const next = scope.own(part.subtract(tool));
      const after = volumeOf(next, label);
      if (after <= minVolume || part.volume() - after <= minVolume)
        throw new Error(label + '没有形成有效销孔');
      return next;
    }
    const nextA = bore(A, probe.aA - holeA, Math.max(end, probe.aA + 0.6), 'A 件');
    let nextB;
    if (plug) {
      const root = scope.own(B.intersect(peg));
      if (volumeOf(root, '销根') <= minVolume) throw new Error('销根没有进入 B 件');
      nextB = scope.own(B.add(peg));
      if (volumeOf(nextB, 'B 件插销') - B.volume() <= minVolume)
        throw new Error('插销没有伸出 B 件');
    } else {
      nextB = bore(B, Math.min(aEnd, probe.aB - 0.6), probe.aB + holeB, 'B 件');
    }
    for (const part of plug ? [nextA] : [nextA, nextB]) {
      const clash = scope.own(part.intersect(peg));
      if (volumeOf(clash, '销孔配合检查') > minVolume)
        throw new Error('销钉与孔壁相交，请调整孔径或位置');
    }
    return { A: scope.take(nextA), B: scope.take(nextB), peg: scope.take(peg), pegLen };
  } finally { scope.close(); }
}

// The plug profiles are convex. The hull of their two translated end positions
// is their exact swept solid for a straight translation, even for a triangle.
export function checkPlugTravel(kernel, socket, pins, direction) {
  const box = socket.boundingBox();
  const extreme = (b, upper) => [direction.x, direction.y, direction.z].reduce(
    (sum, d, i) => sum + d * ((d >= 0) === upper ? b.max[i] : b.min[i]), 0);
  let blocked = 0, reach = Infinity;
  for (const pin of pins) {
    const distance = Math.max(0, extreme(box, true) - extreme(pin.boundingBox(), false)) + 1;
    function collides(t) {
      const scope = new GeometryScope();
      try {
        const end = scope.own(pin.translate(direction.clone().multiplyScalar(t).toArray()));
        const swept = scope.own(kernel.hull([pin, end]));
        const clash = scope.own(socket.intersect(swept));
        return volumeOf(clash, '插销行程复核') > minVolume;
      } finally { scope.close(); }
    }
    if (!collides(distance)) continue;
    blocked++;
    let lo = 0, hi = distance;
    while (hi - lo > 0.05) {
      const mid = (lo + hi) / 2;
      if (collides(mid)) hi = mid;
      else lo = mid;
    }
    reach = Math.min(reach, lo);
  }
  return { blocked, reach: Number.isFinite(reach) ? +reach.toFixed(2) : null };
}
