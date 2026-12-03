import io

p = 'src/geom.js'
s = io.open(p, encoding='utf-8').read()

# ---------- 1) placePegs 用真实公差 ----------
s = s.replace("""export function placePegs(meshA, meshB, info, d, L, count) {
  const r = d / 2;
  const n = info.normal, u = info.u, v = info.v, c = info.center, hull = info.hull;
  if (hull.length < 3) return [];
  const bvhA = bvhOf(meshA), bvhB = bvhOf(meshB);
  const params = { size: d, sizeTol: 0.2, depth: L, depthTol: 0.1 };
  const margin = r + 0.9;""",
"""export function placePegs(meshA, meshB, info, d, L, count, tol) {
  const r = d / 2;
  const n = info.normal, u = info.u, v = info.v, c = info.center, hull = info.hull;
  if (hull.length < 3) return [];
  const bvhA = bvhOf(meshA), bvhB = bvhOf(meshB);
  const params = {
    size: d, depth: L,
    sizeTol: tol && tol.sizeTol != null ? tol.sizeTol : 0.2,
    depthTol: tol && tol.depthTol != null ? tol.depthTol : 0.1,
  };
  const margin = r + 0.9;""")

s = s.replace("""    : placePegs(meshA, meshB, info, size, depth, count);""",
"""    : placePegs(meshA, meshB, info, size, depth, count, { sizeTol, depthTol });""")

# ---------- 2) 重写“挖孔 + 生成销钉”，去掉重复构造，失败不留半成品 ----------
start = s.index('  const holesA = [], holesB = [], pegs = [], dowels = [];')
end = s.index('  return {\n    geoA, geoB, dowelGeos,')
new = '''  // ③ 逐个挖孔：只有两侧都成功的孔位才生成销钉，避免“有销无孔”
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
    const nextB = trySub(Bh, mkB);
    if (!nextB) { nextA.delete(); rejected.push('B 件布尔失败（已跳过该位置）'); continue; }

    if (Ah !== A) Ah.delete();
    if (Bh !== B) Bh.delete();
    Ah = nextA; Bh = nextB;
    kept.push({ p, plan });
  }

  if (!kept.length) {
    if (Ah !== A) Ah.delete();
    if (Bh !== B) Bh.delete();
    A.delete(); B.delete();
    throw new Error('这个位置切不出销钉：' + (rejected[0] || '布尔失败') +
      '。试试换个位置，或把直径/深度改小。');
  }

  // ④ 生成销钉
  const dowels = [], pegs = [];
  for (const { p, plan } of kept) {
    const aB = plan.probe.aB;
    if (type === 'dowel') {
      const base = p.clone().addScaledVector(n, plan.aEnd);
      dowels.push(dowelSolid(plan.r, plan.len, seg, base, n, style));
    } else {
      const dir = n.clone().negate();
      const base = p.clone().addScaledVector(n, aB - 0.7);
      const len = plan.aEnd - (aB - 0.7);
      const peg = style === 'frustum'
        ? frustum(plan.r * 0.72, plan.r, len, seg, base, dir)
        : cylinder(plan.r, len, seg, base, dir);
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
      throw new Error('布尔运算失败（' + solid.status() + '）：这个位置表面共面或太薄，换位置或把直径改小一点。');
    }
  }

  const geoA = manifoldToGeometry(Ah);
  const geoB = manifoldToGeometry(Bh);
  const dowelGeos = dowels.map(manifoldToGeometry);

  A.delete(); B.delete(); Ah.delete(); Bh.delete();
  dowels.forEach(d => d.delete()); pegs.forEach(x => x.delete());

  const stats = kept.map(({ p, plan }) => ({
    pos: p.toArray(),
    aA: +plan.probe.aA.toFixed(3), aB: +plan.probe.aB.toFixed(3),
    hr: +plan.hr.toFixed(3),
    holeA: +plan.holeA.toFixed(2), holeB: +plan.holeB.toFixed(2),
    pegLen: +plan.len.toFixed(2), gap: +plan.probe.gap.toFixed(2),
    limited: plan.limited,
  }));

'''
s = s[:start] + new + s[end:]

# positions 用 kept
s = s.replace("    positions: plans.map(x => x.p),", "    positions: kept.map(x => x.p),")
s = s.replace("    count: plans.length,", "    count: kept.length,")

# ---------- 3) 删掉死代码 carveInterference ----------
if 'export function carveInterference' in s:
    a = s.index('/* 消除互嵌：把一件按另一件外扩 c 后相减，得到互补且带间隙的配合面 */')
    b = s.index('/* ---------------------------------------------------------------- 生成 */')
    s = s[:a] + s[b:]

io.open(p, 'w', encoding='utf-8').write(s)
print('geom fixed; carveInterference left:', s.count('carveInterference'))
