# -*- coding: utf-8 -*-
import io

p = 'index.html'
s = io.open(p, encoding='utf-8').read()
s = s.replace("""    <section class="card actions">""", """    <section class="card hidden" id="historyCard">
      <div class="card-head"><h3>已加销钉</h3><span id="historyCount" class="badge">0 组</span></div>
      <div id="historyList" class="history-list"></div>
    </section>

    <section class="card actions">""")
io.open(p, 'w', encoding='utf-8').write(s)

p = 'style.css'
s = io.open(p, encoding='utf-8').read()
s = s.replace(""".manual-bar {""", """.history-list { display: flex; flex-direction: column; gap: 4px; font-size: 11px; }
.history-row {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  background: #0f1722; border: 1px solid #1d2938; border-radius: 6px;
  padding: 5px 8px; color: #b9c6d4;
}
.history-row span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.history-row b { color: var(--warm); font-weight: 600; white-space: nowrap; }

.manual-bar {""")
io.open(p, 'w', encoding='utf-8').write(s)

p = 'src/main.js'
s = io.open(p, encoding='utf-8').read()

# 状态
s = s.replace("  undo: null,\n", "  history: [],\n")

# 标记改成圆柱
s = s.replace("const markerGeo = new THREE.SphereGeometry(1, 12, 12);\nconst markerMat = new THREE.MeshBasicMaterial({ color: 0xf2c14e, depthTest: false });",
              "const markerGeo = new THREE.CylinderGeometry(1, 1, 1, 24);\nconst markerMat = new THREE.MeshBasicMaterial({ color: 0xf2c14e, transparent: true, opacity: 0.55, depthTest: false });")

# 点击新零件时清空 B
s = s.replace("""function selectA(p) {
  if (state.busy) return;
  if (state.a === p && !state.b) { state.a = null; }
  else {
    if (state.b === p) state.b = null;
    state.a = p;
  }
  afterSelection();""", """function selectA(p) {
  if (state.busy) return;
  if (state.a === p && !state.b) { state.a = null; }
  else {
    state.a = p;
    state.b = null;
  }
  afterSelection();""")

# afterSelection 隐藏旧结果
s = s.replace("""  state.info = null;
  updateColors();
  renderParts();
  updateStats();""", """  state.info = null;
  updateColors();
  renderParts();
  updateStats();
  $('#resultCard').classList.add('hidden');""")

# 手动放置：圆柱预览
s = s.replace("""  state.manual.push(p.clone());
  const m = new THREE.Mesh(markerGeo, markerMat.clone());
  m.position.copy(p);
  m.scale.setScalar(Math.max(0.7, getParams().size * 0.4));
  m.renderOrder = 1001;""", """  state.manual.push(p.clone());
  const params = getParams();
  const n = state.info.normal;
  const len = Math.max(0.5, params.depth);
  const mid = params.centered ? p.clone() : p.clone().addScaledVector(n, -len / 2);
  const m = new THREE.Mesh(markerGeo, markerMat.clone());
  m.position.copy(mid);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
  m.scale.set(params.size / 2, len, params.size / 2);
  m.renderOrder = 1001;""")

# 进入手动即透视
s = s.replace("""  updateManualUI();
  if (mode === 'manual' && state.info) focusOnInterface();""", """  updateManualUI();
  if (mode === 'manual' && state.info) {
    setXray(true);
    focusOnInterface();
  }""")

# 全局透视
start = s.index("function setXray(on) {")
end = s.index("/* ---------------------------------------------------------------- 生成 */", start) if "/* ---------------------------------------------------------------- 生成 */" in s[start:start+3000] else s.index("async function doGenerate", start)
# 用更稳的结束标记
end = s.index("\nasync function doGenerate", start)
new_xray = '''function setXray(on) {
  if (!state.parts.length) return;
  if (!on) {
    for (const p of state.xrayParts) setPartOpacity(p, false);
    state.xrayParts = [];
    state.xray = false;
    $('#btnXray').classList.remove('on');
    return;
  }
  for (const p of state.parts) {
    const sel = (p === state.a || p === state.b);
    p.material.transparent = true;
    p.material.opacity = sel ? 0.45 : 0.16;
    p.material.depthWrite = false;
    p.material.needsUpdate = true;
  }
  state.xrayParts = [...state.parts];
  state.xray = true;
  $('#btnXray').classList.add('on');
}

'''
s = s[:start] + new_xray + s[end:]

# 生成：入历史栈
s = s.replace("""    const oldA = state.a.geometry, oldB = state.b.geometry;
    state.a.geometry = res.geoA;
    state.b.geometry = res.geoB;
    oldA.dispose(); oldB.dispose();""", """    const oldA = state.a.geometry, oldB = state.b.geometry;
    state.a.geometry = res.geoA;
    state.b.geometry = res.geoB;""")

s = s.replace("""    state.undo = { a: state.a, b: state.b, oldA, oldB, dowels: added };
    state.lastPegs = res.positions;""", """    state.history.push({ a: state.a, b: state.b, oldA, oldB, dowels: added,
                         params, positions: res.positions });
    state.lastPegs = res.positions;""")

s = s.replace("""    $('#viewTools').classList.remove('hidden');
    setPlaceMode('auto');
    setExplode(true);
    focusOnInterface();
    toast(`完成：${res.count} 根销钉（已放大到接口，可点「合拢」恢复）`, 'ok');""", """    $('#viewTools').classList.remove('hidden');
    setPlaceMode('auto');
    setExplode(true);
    focusOnInterface();
    updateHistoryUI();
    toast(`第 ${state.history.length} 组完成：${res.count} 根销钉`, 'ok');""")

# 撤销：按组回退
old_undo_start = s.index("$('#btnUndo').addEventListener('click', () => {")
old_undo_end = s.index("async function buildFBX", old_undo_start)
new_undo = '''$('#btnUndo').addEventListener('click', () => {
  const h = state.history.pop();
  if (!h) return;
  h.a.geometry.dispose();
  h.b.geometry.dispose();
  h.a.geometry = h.oldA;
  h.b.geometry = h.oldB;
  h.dowels.forEach(d => {
    scene.remove(d);
    d.geometry.dispose();
    d.material.dispose();
  });
  state.dowels = state.dowels.filter(d => !h.dowels.includes(d));
  resetView();
  $('#resultCard').classList.add('hidden');
  $('#btnGenerate').disabled = !(state.a && state.b && state.info);
  updateHistoryUI();
  updateStats();
  toast(`已撤销第 ${state.history.length + 1} 组`);
});

function changedParts() {
  const set = new Set();
  for (const h of state.history) { set.add(h.a); set.add(h.b); }
  return [...set];
}

function updateHistoryUI() {
  const card = $('#historyCard');
  if (!card) return;
  const total = state.history.reduce((s, h) => s + h.positions.length, 0);
  card.classList.toggle('hidden', state.history.length === 0);
  $('#historyCount').textContent = `${state.history.length} 组 / ${total} 根`;
  $('#historyList').innerHTML = state.history.map((h, i) =>
    `<div class="history-row"><span>${i + 1}. ${h.a.name} ↔ ${h.b.name}</span><b>${h.positions.length} 根</b></div>`
  ).join('');
  $('#btnUndo').disabled = state.history.length === 0;
  $('#btnExport').disabled = state.history.length === 0;
  $('#btnExportFbx').disabled = state.history.length === 0;
}

'''
s = s[:old_undo_start] + new_undo + s[old_undo_end:]

# 导出范围改为全部修改件
s = s.replace("""  const exportParts = (scope === 'changed' && state.undo)
    ? [state.undo.a, state.undo.b] : state.parts;""", """  const exportParts = (scope === 'changed') ? changedParts() : state.parts;""")

# clearModel 重置历史
s = s.replace("""  state.a = state.b = null;
  state.info = null;
  state.undo = null;""", """  state.a = state.b = null;
  state.info = null;
  state.history = [];
  updateHistoryUI();""")

# 结果卡片显示第几组
s = s.replace("""  $('#resultBadge').textContent = '完成';""", """  $('#resultBadge').textContent = `第 ${state.history.length} 组`;""")

s = s.replace("""    <div><span class="k">耗时</span> <span class="v">${(ms / 1000).toFixed(2)} s</span></div>""", """    <div><span class="k">进度</span> <span class="v">已完成 ${state.history.length} 组 / 共 ${state.history.reduce((s, h) => s + h.positions.length, 0)} 根</span></div>
    <div><span class="k">耗时</span> <span class="v">${(ms / 1000).toFixed(2)} s</span></div>""")

io.open(p, 'w', encoding='utf-8').write(s)
print('multi patched')
