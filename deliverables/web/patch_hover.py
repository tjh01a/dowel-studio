# -*- coding: utf-8 -*-
import io

p = 'src/main.js'
s = io.open(p, encoding='utf-8').read()

# 平面求交替代网格拾取
old = """function toPlane(point) {
  const { center: c, normal: n } = state.info;
  return point.clone().sub(n.clone().multiplyScalar(point.clone().sub(c).dot(n)));
}"""
new = """function planePointAt(e) {
  const rect = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1
  );
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndc, camera);
  const { center: c, normal: n } = state.info;
  const denom = ray.ray.direction.dot(n);
  if (Math.abs(denom) < 1e-6) return null;
  const t = c.clone().sub(ray.ray.origin).dot(n) / denom;
  if (t <= 0) return null;
  return ray.ray.origin.clone().addScaledVector(ray.ray.direction, t);
}"""
assert old in s
s = s.replace(old, new, 1)

s = s.replace("""  const hit = pickAt(e);
  if (!hit) { ghost.visible = false; state.hoverPoint = null; return; }
  const p = toPlane(hit.point);
  const uv = hullUV(p);""", """  const p = planePointAt(e);
  if (!p) { ghost.visible = false; state.hoverPoint = null; return; }
  const uv = hullUV(p);""")

# 测试接口
old2 = """  setPlaceMode,
  selectByName(name, asB = false) {"""
new2 = """  setPlaceMode,
  get hoverInfo() { return { mode: state.placeMode, ghost: ghost.visible, hover: !!state.hoverPoint }; },
  selectByName(name, asB = false) {"""
assert old2 in s
s = s.replace(old2, new2, 1)

io.open(p, 'w', encoding='utf-8').write(s)
print('plane hover patched')
