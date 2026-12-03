import io, re

p = 'src/geom.js'
s = io.open(p, encoding='utf-8').read()

start = s.index('/* ---------------------------------------------------------------- 射线工具 */')
end = s.index('/* ---------------------------------------------------------------- Manifold */')

new = r'''/* ---------------------------------------------------------------- 射线工具 */
const FAR = 400;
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
  return hits;
}

/* 沿销钉轴线探测两件的真实表面。
   aA / aB：A、B 表面相对接口平面 p 的有符号距离（沿 n 为正）。
   gap = aB - aA：>0 表示有缝，<0 表示两件互穿。
   tA / tB：该轴线上材料的实际厚度。 */
export function probeAxis(bvhA, bvhB, p, n) {
  const hA = hitsFrom(bvhA, p.clone().addScaledVector(n, FAR), n.clone().negate());
  const hB = hitsFrom(bvhB, p.clone().addScaledVector(n, -FAR), n.clone());
  const aA = hA.length ? FAR - hA[0].distance : null;
  const aB = hB.length ? FAR - hB[0].distance : null;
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

/* 布点：用真实材料厚度筛选，不再用固定偏移量猜 */
export function placePegs(meshA, meshB, info, d, L, count) {
  const r = d / 2;
  const margin = r + 0.9;
  const n = info.normal, u = info.u, v = info.v, c = info.center, hull = info.hull;
  if (hull.length < 3) return [];
  const bvhA = bvhOf(meshA), bvhB = bvhOf(meshB);
  const params = { size: d, sizeTol: 0.2, depth: L, depthTol: 0.1 };

  const us = hull.map(p => p[0]), vs = hull.map(p => p[1]);
  const step = Math.max(0.4, d * 0.25);
  const cands = [];
  for (let x = Math.min(...us); x <= Math.max(...us); x += step) {
    for (let y = Math.min(...vs); y <= Math.max(...vs); y += step) {
      if (!insidePoly(x, y, hull)) continue;
      const edge = distToPoly(x, y, hull);
      if (edge < margin) continue;
      const p = c.clone().addScaledVector(u, x).addScaledVector(v, y);
      const plan = planPeg(bvhA, bvhB, p, n, params);
      if (!plan.ok) continue;
      if (Math.abs(plan.probe.gap) > 2.5) continue;
      if (!lateralOk(bvhA, plan.probe.sA, n, u, v, r, -1, L * 0.5)) continue;
      if (!lateralOk(bvhB, plan.probe.sB, n, u, v, r, 1, L * 0.5)) continue;
      cands.push({ p, edge });
    }
  }
  cands.sort((a, b) => b.edge - a.edge);
  const picked = [];
  for (const cand of cands) {
    if (picked.every(q => q.p.distanceTo(cand.p) >= d * 1.8)) picked.push(cand);
    if (picked.length >= count) break;
  }
  if (!picked.length && cands.length) picked.push(cands[0]);
  return picked;
}

'''
s = s[:start] + new + s[end:]

gstart = s.index('/* ---------------------------------------------------------------- 生成 */')
gend = s.index('function buildSnapPeg(')

gen = r'''/* ---------------------------------------------------------------- 生成 */
export function generate(meshA, meshB, info, params) {
  const { type, style, shape, depth, size, depthTol, sizeTol, count } = params;
  const seg = segmentsFor(shape);
  const bvhA = bvhOf(meshA), bvhB = bvhOf(meshB);
  const n = info.normal;

  const picked = (params.positions && params.positions.length)
    ? params.positions.map(p => ({ p: p.clone() }))
    : placePegs(meshA, meshB, info, size, depth, count);

  const plans = [];
  const rejected = [];
  for (const { p } of picked) {
    const plan = planPeg(bvhA, bvhB, p, n, params);
    if (plan.ok) plans.push({ p, plan }); else rejected.push(plan.reason);
  }
  if (!plans.length) {
    throw new Error('这个位置切不出销钉：' + (rejected[0] || '接触面太小') +
      '。试试换位置、减小直径或深度。');
  }

  const A = geoToManifold(meshA.geometry);
  const B = geoToManifold(meshB.geometry);
  const holesA = [], holesB = [], pegs = [], dowels = [];
  const stats = [];

  for (const { p, plan } of plans) {
    const aA = plan.probe.aA, aB = plan.probe.aB;
    const holeR = plan.hr;
    // A 孔：从 A 表面外 0.6 mm 起，向 A 内挖 holeA
    holesA.push(cylinder(holeR, plan.holeA + 0.6, seg,
      p.clone().addScaledVector(n, aA + 0.6), n.clone().negate()));
    // B 孔：从 B 表面外 0.6 mm 起，向 B 内挖 holeB
    holesB.push(cylinder(holeR, plan.holeB + 0.6, seg,
      p.clone().addScaledVector(n, aB - 0.6), n.clone()));

    if (type === 'dowel') {
      const base = p.clone().addScaledVector(n, plan.aEnd);
      dowels.push(dowelSolid(plan.r, plan.len, seg, base, n, style));
    } else {
      const dir = n.clone().negate();
      const base = p.clone().addScaledVector(n, aB - 0.7);
      const len = plan.aEnd - (aB - 0.7);
      let peg;
      if (type === 'snap') peg = buildSnapPeg(base, dir, plan.r, len, seg);
      else if (type === 'thread') peg = buildThreadPeg(base, dir, plan.r, len, seg);
      else peg = style === 'frustum'
        ? frustum(plan.r * 0.72, plan.r, len, seg, base, dir)
        : cylinder(plan.r, len, seg, base, dir);
      pegs.push(peg);
    }
    stats.push({
      pos: p.toArray(),
      holeA: +plan.holeA.toFixed(2), holeB: +plan.holeB.toFixed(2),
      pegLen: +plan.len.toFixed(2), gap: +plan.probe.gap.toFixed(2),
      limited: plan.limited,
    });
  }

  let Ah = A, Bh = B;
  for (const h of holesA) { const next = Ah.subtract(h); if (Ah !== A) Ah.delete(); Ah = next; }
  for (const h of holesB) { const next = Bh.subtract(h); if (Bh !== B) Bh.delete(); Bh = next; }
  for (const peg of pegs) { const next = Bh.add(peg); if (Bh !== B) Bh.delete(); Bh = next; }
  for (const solid of [Ah, Bh]) {
    if (String(solid.status()) !== 'NoError') throw new Error('布尔运算失败（' + solid.status() + '），请检查网格是否有破面');
  }

  const geoA = manifoldToGeometry(Ah);
  const geoB = manifoldToGeometry(Bh);
  const dowelGeos = dowels.map(manifoldToGeometry);

  A.delete(); B.delete(); Ah.delete(); Bh.delete();
  holesA.forEach(h => h.delete()); holesB.forEach(h => h.delete());
  pegs.forEach(x => x.delete()); dowels.forEach(d => d.delete());

  return {
    geoA, geoB, dowelGeos,
    positions: plans.map(x => x.p),
    count: plans.length,
    stats,
    rejected,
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
  const out = body.add(lead).add(tail);
  body.delete(); lead.delete(); tail.delete();
  return out;
}

'''
s = s[:gstart] + gen + s[gend:]

# 适配 buildSnapPeg / buildThreadPeg 新签名
s = s.replace('''function buildSnapPeg(p, n, r, L, seg) {
  const dir = n.clone().negate();
  const base = p.clone().addScaledVector(n, 0.8);
  const len = L + 0.8;''', '''function buildSnapPeg(base, dir, r, len, seg) {
  const p = base.clone();''')
s = s.replace('const ballC = p.clone().addScaledVector(dir, L * 0.85);',
              'const ballC = p.clone().addScaledVector(dir, len * 0.88);')
s = s.replace('      p.clone().addScaledVector(dir, L * 0.45),',
              '      p.clone().addScaledVector(dir, len * 0.5),')

old_thread_start = s.index('function buildThreadPeg(')
old_thread_end = s.index('\n}', s.index('return peg;', old_thread_start)) + 2
new_thread = '''function buildThreadPeg(base, dir, r, len, seg) {
  let peg = cylinder(r, len, seg, base, dir);
  const ridges = 6;
  for (let i = 0; i < ridges; i++) {
    const t = (i + 0.8) / (ridges + 0.6);
    const disc = cylinder(r * 1.18, len / (ridges * 1.8), seg,
      base.clone().addScaledVector(dir, t * len), dir);
    const next = peg.add(disc); peg.delete(); disc.delete(); peg = next;
  }
  const tip = frustum(r, r * 0.25, len * 0.1, seg,
    base.clone().addScaledVector(dir, len * 0.9), dir);
  const out = peg.add(tip); peg.delete(); tip.delete();
  return out;
}'''
s = s[:old_thread_start] + new_thread + s[old_thread_end:]

io.open(p, 'w', encoding='utf-8').write(s)
print('patched, lines =', len(s.split('\n')))
