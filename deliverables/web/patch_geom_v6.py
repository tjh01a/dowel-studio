import io

p = 'src/geom.js'
s = io.open(p, encoding='utf-8').read()

# ---------- 1) 外扩（26 方向闵可夫斯基近似） + 互嵌测量 ----------
anchor = '/* ---------------------------------------------------------------- 生成 */'
helpers = '''/* ---------------------------------------------------------------- 互嵌修复 */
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

/* 把实体沿所有方向外扩 c（≈ 圆角偏移），误差 < 8% × c */
export function expandSolid(man, c) {
  let acc = null;
  for (const [x, y, z] of EXPAND_DIRS) {
    const cp = man.translate([x * c, y * c, z * c]);
    if (!acc) acc = cp;
    else { const next = acc.add(cp); acc.delete(); cp.delete(); acc = next; }
  }
  return acc;
}

/* 两件在装配位置的互嵌体积（>0 说明打印后装不进去） */
export function measureOverlap(meshA, meshB) {
  let A, B;
  try {
    A = geoToManifold(meshA.geometry);
    B = geoToManifold(meshB.geometry);
  } catch (e) { return null; }
  const inter = A.intersect(B);
  const v = inter.volume();
  inter.delete(); A.delete(); B.delete();
  return v;
}

/* 消除互嵌：把一件按另一件外扩 c 后相减，得到互补且带间隙的配合面 */
export function carveInterference(meshA, meshB, side, c) {
  const A = geoToManifold(meshA.geometry);
  const B = geoToManifold(meshB.geometry);
  const inter = A.intersect(B);
  const overlap = inter.volume();
  inter.delete();
  let out;
  if (side === 'A') {
    const tool = expandSolid(B, c);
    out = A.subtract(tool);
    tool.delete(); B.delete(); A.delete();
    return { manifold: out, overlap };
  }
  const tool = expandSolid(A, c);
  out = B.subtract(tool);
  tool.delete(); A.delete(); B.delete();
  return { manifold: out, overlap };
}

'''
s = s.replace(anchor, helpers + anchor)

# ---------- 2) generate 里先修互嵌，再钻孔 ----------
old_head = '''export function generate(meshA, meshB, info, params) {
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
'''

new_head = '''export function generate(meshA, meshB, info, params) {
  const { type, style, shape, depth, size, depthTol, sizeTol, count } = params;
  const seg = segmentsFor(shape);
  const n = info.normal;

  const picked = (params.positions && params.positions.length)
    ? params.positions.map(p => ({ p: p.clone() }))
    : placePegs(meshA, meshB, info, size, depth, count);

  const rejected = [];
  let A = geoToManifold(meshA.geometry);
  let B = geoToManifold(meshB.geometry);

  // ① 先修互嵌：一件减去另一件（外扩 c），得到能真正对插的配合面
  let overlapBefore = 0, carved = 0, clearance = 0;
  if (params.clearInterference) {
    clearance = Math.max(0, Math.min(1, params.clearance ?? 0.15));
    const side = params.carveSide === 'A' ? 'A' : 'B';
    const inter = A.intersect(B);
    overlapBefore = inter.volume();
    inter.delete();
    const vBefore = (side === 'B' ? B : A).volume();
    const tool = expandSolid(side === 'B' ? A : B, clearance);
    const target = side === 'B' ? B : A;
    const next = target.subtract(tool);
    tool.delete();
    if (String(next.status()) !== 'NoError') {
      next.delete();
      throw new Error('消除互嵌失败（' + next.status() + '），可以把间隙改小一点再试。');
    }
    const vAfter = next.volume();
    carved = Math.max(0, vBefore - vAfter);
    target.delete();
    if (side === 'B') B = next; else A = next;
  }

  // ② 用修复后的几何重新量孔位（表面已经移开 c）
  const geoAtmp = manifoldToGeometry(A);
  const geoBtmp = manifoldToGeometry(B);
  const bvhA = bvhOf({ geometry: geoAtmp });
  const bvhB = bvhOf({ geometry: geoBtmp });

  const plans = [];
  for (const { p } of picked) {
    const plan = planPeg(bvhA, bvhB, p, n, params);
    if (plan.ok) plans.push({ p, plan }); else rejected.push(plan.reason);
  }
  if (!plans.length) {
    A.delete(); B.delete();
    throw new Error('这个位置切不出销钉：' + (rejected[0] || '接触面太小') +
      '。试试换位置、减小直径或深度。');
  }
'''
assert old_head in s
s = s.replace(old_head, new_head)

# 返回里带互嵌信息
s = s.replace('''    positions: plans.map(x => x.p),
    count: plans.length,
    stats,
    rejected,
  };''', '''    positions: plans.map(x => x.p),
    count: plans.length,
    stats,
    rejected,
    overlapBefore: +overlapBefore.toFixed(2),
    carved: +carved.toFixed(2),
    clearance,
  };''')

io.open(p, 'w', encoding='utf-8').write(s)
print('geom v6 patched')
