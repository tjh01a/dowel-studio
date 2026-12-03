import io

p = 'src/geom.js'
s = io.open(p, encoding='utf-8').read()

# 0) 切面法线 helper
if 'export function cutNormal' not in s:
    s = s.replace("/* ---------------------------------------------------------------- 互嵌修复 */",
"""/* ---------------------------------------------------------------- 切面 */
/* 用户微调后的切面法线：在接口平均法线基础上绕 u/v 各倾斜 */
export function cutNormal(info, params) {
  const tu = params.cutTiltU || 0;
  const tv = params.cutTiltV || 0;
  const n = info.normal.clone();
  if (!tu && !tv) return n;
  const q1 = new THREE.Quaternion().setFromAxisAngle(info.u, THREE.MathUtils.degToRad(tu));
  const q2 = new THREE.Quaternion().setFromAxisAngle(info.v, THREE.MathUtils.degToRad(tv));
  return n.applyQuaternion(q1).applyQuaternion(q2).normalize();
}

/* 平面切割刀：方柱 ∩ 半空间，只在接口附近切出一个平面 */
function planeCutter(center, u, v, n, d, size, keepAbove, depth) {
  const W = Math.max(3, size);
  const D = Math.max(depth, W * 3);
  const basis = new THREE.Matrix4().makeBasis(u, v, n);
  basis.setPosition(center);
  const box = wasm.Manifold.cube([W, W, D], true).transform(basis.elements);
  const cut = keepAbove
    ? box.trimByPlane([n.x, n.y, n.z], d)
    : box.trimByPlane([-n.x, -n.y, -n.z], -d);
  box.delete();
  return cut;
}

/* ---------------------------------------------------------------- 互嵌修复 */""")

# 1) 用切面法线
s = s.replace("""  const { type, style, shape, depth, size, depthTol, sizeTol, count } = params;
  const seg = segmentsFor(shape);
  const n = info.normal;""",
"""  const { type, style, shape, depth, size, depthTol, sizeTol, count } = params;
  const seg = segmentsFor(shape);
  const n = cutNormal(info, params);""")

# 2) 切割 + 互嵌
old = """  let A = geoToManifold(meshA.geometry);
  let B = geoToManifold(meshB.geometry);

  // ① 先修互嵌：一件减去另一件（外扩 c），得到能真正对插的配合面
  let overlapBefore = 0, carved = 0, clearance = 0;
  if (params.clearInterference) {
    clearance = Math.max(0, Math.min(1, params.clearance ?? 0.2));"""
new = """  let A = geoToManifold(meshA.geometry);
  let B = geoToManifold(meshB.geometry);

  const clearance0 = Math.max(0, Math.min(1, params.clearance ?? 0.2));
  let cutApplied = false, cutArea = 0;

  // ① 平面切割：用可调的小平面把两件在接口处切平（两边都是平面）
  if (params.cutMode === 'plane') {
    const size = Math.max(3, params.cutSize || 16);
    const point = info.center.clone().addScaledVector(info.normal, params.cutOffset || 0);
    const d = point.dot(n);
    const cA = planeCutter(point, info.u, info.v, n, d, size, true, size * 4);
    const nA = A.subtract(cA);
    cA.delete();
    if (String(nA.status()) !== 'NoError') {
      nA.delete();
      throw new Error('平面切割失败（' + nA.status() + '），把切面调小或挪一下位置再试。');
    }
    const cB = planeCutter(point, info.u, info.v, n, d + clearance0, size, false, size * 4);
    const nB = B.subtract(cB);
    cB.delete();
    if (String(nB.status()) !== 'NoError') {
      nB.delete(); nA.delete();
      throw new Error('平面切割失败（' + nB.status() + '），把切面调小或挪一下位置再试。');
    }
    A.delete(); B.delete();
    A = nA; B = nB;
    cutApplied = true;
    cutArea = size * size;
  }

  // ② 修互嵌：一件减去另一件（外扩 c），得到能真正对插的配合面
  let overlapBefore = 0, carved = 0, clearance = clearance0;
  if (params.clearInterference && !cutApplied) {"""
assert old in s, 'generate head not found'
s = s.replace(old, new)

s = s.replace("""    overlapBefore: +overlapBefore.toFixed(2),""",
"""    cutApplied, cutArea: +cutArea.toFixed(1),
    overlapBefore: +overlapBefore.toFixed(2),""")

io.open(p, 'w', encoding='utf-8').write(s)
print('ok')
