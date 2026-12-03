import io

p = 'src/geom.js'
s = io.open(p, encoding='utf-8').read()

# ---------- 1) cylinder/frustum 支持绕轴旋转（避开共面布尔） ----------
s = s.replace('''function cylinder(radius, height, segments, base, axis) {
  const c = wasm.Manifold.cylinder(height, radius, radius, segments, false);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis.clone().normalize());
  const m = new THREE.Matrix4().compose(base, q, new THREE.Vector3(1, 1, 1));
  return c.transform(m.elements);
}''', '''function cylinder(radius, height, segments, base, axis, angle = 0) {
  const c = wasm.Manifold.cylinder(height, radius, radius, segments, false);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis.clone().normalize());
  if (angle) q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle));
  const m = new THREE.Matrix4().compose(base, q, new THREE.Vector3(1, 1, 1));
  return c.transform(m.elements);
}''')

# ---------- 2) 自动布点：只取接触面圆心，失败再螺旋找最近点 ----------
start = s.index('/* 布点：用真实材料厚度筛选，不再用固定偏移量猜 */')
end = s.index('/* ---------------------------------------------------------------- Manifold */')
new_place = '''/* 布点：默认就一根，放在接触面圆心；圆心放不下时向外螺旋找最近的可放点 */
export function placePegs(meshA, meshB, info, d, L, count) {
  const r = d / 2;
  const n = info.normal, u = info.u, v = info.v, c = info.center, hull = info.hull;
  if (hull.length < 3) return [];
  const bvhA = bvhOf(meshA), bvhB = bvhOf(meshB);
  const params = { size: d, sizeTol: 0.2, depth: L, depthTol: 0.1 };
  const margin = r + 0.9;

  const valid = (p) => {
    const uv = { x: p.clone().sub(c).dot(u), y: p.clone().sub(c).dot(v) };
    if (!insidePoly(uv.x, uv.y, hull)) return false;
    if (distToPoly(uv.x, uv.y, hull) < margin) return false;
    const plan = planPeg(bvhA, bvhB, p, n, params);
    if (!plan.ok) return false;
    if (Math.abs(plan.probe.gap) > 2.5) return false;
    if (!lateralOk(bvhA, plan.probe.sA, n, u, v, r, -1, L * 0.5)) return false;
    if (!lateralOk(bvhB, plan.probe.sB, n, u, v, r, 1, L * 0.5)) return false;
    return true;
  };

  // 1) 圆心
  if (valid(c)) return [{ p: c.clone(), edge: 999 }];
  // 2) 由内向外找最近的可放点
  for (let rr = 0.4; rr <= 10; rr += 0.4) {
    for (let k = 0; k < 16; k++) {
      const a = k * Math.PI / 8;
      const p = c.clone().addScaledVector(u, Math.cos(a) * rr).addScaledVector(v, Math.sin(a) * rr);
      if (valid(p)) return [{ p, edge: 999 - rr }];
    }
  }
  // 3) 兜底：凸包内离圆心最近的采样点
  let best = null, bestD = Infinity;
  const us = hull.map(q => q[0]), vs = hull.map(q => q[1]);
  for (let x = Math.min(...us); x <= Math.max(...us); x += 0.5) {
    for (let y = Math.min(...vs); y <= Math.max(...vs); y += 0.5) {
      if (!insidePoly(x, y, hull)) continue;
      if (distToPoly(x, y, hull) < margin) continue;
      const dd = x * x + y * y;
      if (dd >= bestD) continue;
      const p = c.clone().addScaledVector(u, x).addScaledVector(v, y);
      if (!valid(p)) continue;
      bestD = dd; best = { p, edge: 0 };
    }
  }
  return best ? [best] : [];
}

'''
s = s[:start] + new_place + s[end:]

# ---------- 3) 布尔失败自动重试 ----------
old_loop = '''  let Ah = A, Bh = B;
  for (const h of holesA) { const next = Ah.subtract(h); if (Ah !== A) Ah.delete(); Ah = next; }
  for (const h of holesB) { const next = Bh.subtract(h); if (Bh !== B) Bh.delete(); Bh = next; }
  for (const peg of pegs) { const next = Bh.add(peg); if (Bh !== B) Bh.delete(); Bh = next; }
  for (const solid of [Ah, Bh]) {
    if (String(solid.status()) !== 'NoError') throw new Error('布尔运算失败（' + solid.status() + '），请检查网格是否有破面');
  }
'''
new_loop = '''  // 逐个孔做减法；失败就旋转半格重试，再失败退化成圆孔
  let Ah = A, Bh = B;
  const nseg = segmentsFor(shape);
  const shift = Math.PI / Math.max(3, nseg);
  for (let i = 0; i < plans.length; i++) {
    const { p, plan } = plans[i];
    const n2 = n.clone();
    const aA = plan.probe.aA, aB = plan.probe.aB;

    const buildA = (mode) => cylinder(plan.hr, plan.holeA + 0.6,
      mode === 2 ? 32 : nseg, p.clone().addScaledVector(n2, aA + 0.6),
      n2.clone().negate(), mode === 1 ? shift : 0);
    const buildB = (mode) => cylinder(plan.hr, plan.holeB + 0.6,
      mode === 2 ? 32 : nseg, p.clone().addScaledVector(n2, aB - 0.6),
      n2.clone(), mode === 1 ? shift : 0);

    const sub = (acc, maker) => {
      for (const mode of [0, 1, 2]) {
        let tool = maker(mode);
        if (String(tool.status()) !== 'NoError') { tool.delete(); continue; }
        const out = acc.subtract(tool);
        tool.delete();
        if (String(out.status()) === 'NoError') return out;
        out.delete();
      }
      return null;
    };

    let nextA = sub(Ah, buildA);
    if (!nextA) { rejected.push('A 件布尔失败（已跳过该位置）'); continue; }
    if (Ah !== A) Ah.delete();
    Ah = nextA;

    let nextB = sub(Bh, buildB);
    if (!nextB) { rejected.push('B 件布尔失败（已跳过该位置）'); continue; }
    if (Bh !== B) Bh.delete();
    Bh = nextB;
  }

  for (const peg of pegs) { const next = Bh.add(peg); if (Bh !== B) Bh.delete(); Bh = next; }
  for (const solid of [Ah, Bh]) {
    if (String(solid.status()) !== 'NoError') {
      throw new Error('布尔运算失败（' + solid.status() + '）：这个位置两件表面共面或太薄，换位置或把直径改小一点。');
    }
  }
'''
assert old_loop in s
s = s.replace(old_loop, new_loop)

io.open(p, 'w', encoding='utf-8').write(s)
print('geom patched')
