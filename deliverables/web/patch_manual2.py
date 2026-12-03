# -*- coding: utf-8 -*-
import io

p = 'src/main.js'
s = io.open(p, encoding='utf-8').read()

# UI 绑定
anchor = """document.querySelectorAll('#typeGroup button').forEach(btn => {"""
add = """document.querySelectorAll('#placeGroup button').forEach(btn => {
  btn.addEventListener('click', () => setPlaceMode(btn.dataset.place));
});
$('#btnClearManual').addEventListener('click', () => { clearManual(); toast('已清空手动销钉'); });
$('#btnExplode').addEventListener('click', () => setExplode(!state.exploded));
$('#btnXray').addEventListener('click', () => setXray(!state.xray));

document.querySelectorAll('#typeGroup button').forEach(btn => {"""
assert anchor in s
s = s.replace(anchor, add, 1)

# 结果文案
s = s.replace('<div class="ok">网格已闭合，可直接导出打印。</div>',
              '<div class="ok">网格已闭合；视图已分离显示，点右上「合拢」恢复。</div>')

# 测试接口
old = """window.__dowel = {
  state,
  selectByName(name, asB = false) {"""
new = """window.__dowel = {
  state,
  addManualAtUV(du, dv) {
    if (!state.info) return false;
    const { center, u, v } = state.info;
    const p = center.clone().addScaledVector(u, du).addScaledVector(v, dv);
    addManualPeg(p);
    return true;
  },
  screenOfContact() {
    if (!state.info) return null;
    const p = state.info.center.clone().project(camera);
    const r = canvas.getBoundingClientRect();
    return { x: (p.x * 0.5 + 0.5) * r.width + r.left, y: (-p.y * 0.5 + 0.5) * r.height + r.top };
  },
  setPlaceMode,
  selectByName(name, asB = false) {"""
assert old in s
s = s.replace(old, new, 1)

io.open(p, 'w', encoding='utf-8').write(s)
print('ui patched')
