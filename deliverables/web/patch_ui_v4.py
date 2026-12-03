import io

p = 'src/main.js'
s = io.open(p, encoding='utf-8').read()

# ---------- imports ----------
s = s.replace(
  "import { initManifold, analyzeContact, generate, insidePoly, distToPoly } from './geom.js';",
  "import { initManifold, analyzeContact, generate, insidePoly, distToPoly, planPeg, bvhOf } from './geom.js';")

# ---------- state ----------
s = s.replace("""  sceneRadius: 30,
  lastPegs: [],
};""", """  sceneRadius: 30,
  lastPegs: [],
  isolate: false,
  section: false,
  plans: [],
  rings: [],
};""")

# ---------- renderer clipping ----------
s = s.replace("renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);",
              "renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);\nrenderer.localClippingEnabled = true;")

# ---------- clip plane + animate ----------
s = s.replace("""let grid = null;""", """let grid = null;
const clipPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);""")

s = s.replace("""function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}""", """function animate() {
  requestAnimationFrame(animate);
  controls.update();
  if (state.section && state.info) {
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    clipPlane.normal.copy(dir).negate();
    clipPlane.constant = -clipPlane.normal.dot(state.info.center);
  }
  renderer.render(scene, camera);
}""")

# ---------- ghost 材质：绿色半透明，透视时可见 ----------
s = s.replace("""const ghost = new THREE.Mesh(
  new THREE.CylinderGeometry(1, 1, 1, 24),
  new THREE.MeshBasicMaterial({ color: 0x3fb950, transparent: true, opacity: 0.5, depthTest: false })
);""", """const ghost = new THREE.Mesh(
  new THREE.CylinderGeometry(1, 1, 1, 24),
  new THREE.MeshBasicMaterial({ color: 0x3fb950, transparent: true, opacity: 0.42, depthTest: false })
);""")

s = s.replace("""const markerGeo = new THREE.CylinderGeometry(1, 1, 1, 24);
const markerMat = new THREE.MeshBasicMaterial({ color: 0xf2c14e, transparent: true, opacity: 0.55, depthTest: false });""",
"""const markerGeo = new THREE.CylinderGeometry(1, 1, 1, 24);
const markerMat = new THREE.MeshBasicMaterial({ color: 0xf2c14e, transparent: true, opacity: 0.38, depthTest: false });
const ringGeo = new THREE.RingGeometry(0.92, 1.12, 40);""")

# ---------- 选择时清空 ring ----------
s = s.replace("""function clearManual() {
  for (const m of state.markers) { scene.remove(m); m.material.dispose(); }
  state.markers = [];
  state.manual = [];
  updateManualUI();
}""", """function clearManual() {
  for (const m of state.markers) { scene.remove(m); m.material.dispose(); }
  for (const r of state.rings) { scene.remove(r); r.material.dispose(); }
  state.markers = [];
  state.rings = [];
  state.manual = [];
  state.plans = [];
  updateManualUI();
}""")

# ---------- 拾取过滤不可见 ----------
s = s.replace("""  const hits = ray.intersectObjects(state.parts, false);
  return hits.length ? hits[0] : null;""",
"""  const hits = ray.intersectObjects(state.parts, false).filter(h => h.object.visible);
  return hits.length ? hits[0] : null;""")

# ---------- 悬停：用真实销钉预览 ----------
old_hover = s[s.index("canvas.addEventListener('pointermove', (e) => {"):s.index("canvas.addEventListener('pointerup', (e) => {")]
new_hover = """function planAt(p) {
  if (!state.info || !state.a || !state.b) return null;
  const params = getParams();
  return planPeg(bvhOf(state.a), bvhOf(state.b), p, state.info.normal, params);
}

// 把销钉摆到 (aEnd..bEnd) 的真实区间
function placeCylinder(mesh, plan, radius, n, p) {
  const len = Math.max(0.2, plan.len);
  mesh.position.copy(p).addScaledVector(n, (plan.aEnd + plan.bEnd) / 2);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
  mesh.scale.set(radius, len, radius);
}

canvas.addEventListener('pointermove', (e) => {
  if (state.placeMode !== 'manual' || !state.info || state.busy || state.exploded || e.buttons) {
    ghost.visible = false;
    state.hoverPoint = null;
    return;
  }
  const p = planePointAt(e);
  if (!p) { ghost.visible = false; state.hoverPoint = null; return; }
  const uv = hullUV(p);
  const inside = insidePoly(uv.x, uv.y, state.info.hull);
  const near = distToPoly(uv.x, uv.y, state.info.hull);
  if (!inside && near > 2.5) { ghost.visible = false; state.hoverPoint = null; return; }
  const params = getParams();
  const n = state.info.normal;
  const plan = planAt(p);
  if (!plan || !plan.ok) {
    ghost.visible = false;
    state.hoverPoint = null;
    canvas.style.cursor = 'not-allowed';
    return;
  }
  placeCylinder(ghost, plan, params.size / 2, n, p);
  ghost.material.color.set(inside ? 0x3fb950 : 0xf85149);
  ghost.visible = true;
  state.hoverPoint = inside ? p : null;
  state.hoverPlan = plan;
  canvas.style.cursor = inside ? 'crosshair' : 'not-allowed';
});

"""
s = s.replace(old_hover, new_hover)

# ---------- 放置：真实销钉 + 孔口圆环 ----------
old_add = s[s.index("function addManualPeg(p) {"):s.index("function removeManualPeg(i) {")]
new_add = """function addManualPeg(p) {
  if (state.manual.some(q => q.distanceTo(p) < 2)) { toast('这里已经有一根了'); return; }
  const plan = planAt(p);
  if (!plan || !plan.ok) { toast('这个位置放不下：' + (plan ? plan.reason : '无法探测表面'), 'err'); return; }
  const params = getParams();
  const n = state.info.normal;

  const m = new THREE.Mesh(markerGeo, markerMat.clone());
  placeCylinder(m, plan, params.size / 2, n, p);
  m.renderOrder = 1001;
  scene.add(m);
  state.markers.push(m);

  // 孔口圆环：两侧各一个，标出孔的位置和大小
  for (const [sp, col] of [[plan.probe.sA, 0x4c9aff], [plan.probe.sB, 0xf5a623]]) {
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
      color: col, transparent: true, opacity: 0.9, depthTest: false, side: THREE.DoubleSide }));
    ring.position.copy(sp).addScaledVector(n, 0.08);
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    ring.scale.setScalar(plan.hr);
    ring.renderOrder = 1002;
    scene.add(ring);
    state.rings.push(ring);
  }

  state.manual.push(p.clone());
  state.plans.push(plan);
  updateManualUI();
  toast(`已放第 ${state.manual.length} 根 · 孔深 A ${plan.holeA.toFixed(1)} / B ${plan.holeB.toFixed(1)} · 销长 ${plan.len.toFixed(1)} mm`);
}

"""
s = s.replace(old_add, new_add)

s = s.replace("""function removeManualPeg(i) {
  state.manual.splice(i, 1);
  const m = state.markers.splice(i, 1)[0];
  if (m) { scene.remove(m); m.material.dispose(); }
  updateManualUI();
}""", """function removeManualPeg(i) {
  state.manual.splice(i, 1);
  state.plans.splice(i, 1);
  const m = state.markers.splice(i, 1)[0];
  if (m) { scene.remove(m); m.material.dispose(); }
  for (let k = 0; k < 2; k++) {
    const r = state.rings.splice(i * 2, 1)[0];
    if (r) { scene.remove(r); r.material.dispose(); }
  }
  updateManualUI();
}""")

# ---------- 手动模式：隔离 + 透视 ----------
s = s.replace("""  if (mode === 'manual' && state.info) {
    setXray(true);
    focusOnInterface();
  }""", """  if (mode === 'manual' && state.info) {
    setIsolate(true);
    setXray(true);
    focusOnInterface();
    updateFitNote();
  }""")

# ---------- focus 距离略收 ----------
s = s.replace("const dist = Math.max(24, state.sceneRadius * 0.32);",
              "const dist = Math.max(18, state.sceneRadius * 0.24);")

# ---------- resetView ----------
s = s.replace("""  state.exploded = false;
  state.xray = false;
  ghost.visible = false;
  $('#viewTools').classList.add('hidden');
  const be = $('#btnExplode'); if (be) { be.textContent = '分离查看'; be.classList.remove('on'); }
  const bx = $('#btnXray'); if (bx) bx.classList.remove('on');
}""", """  state.exploded = false;
  state.xray = false;
  ghost.visible = false;
  setIsolate(false);
  setSection(false);
  $('#viewTools').classList.add('hidden');
  const be = $('#btnExplode'); if (be) { be.textContent = '分离查看'; be.classList.remove('on'); }
  const bx = $('#btnXray'); if (bx) bx.classList.remove('on');
}""")

# ---------- xray 对比度 ----------
s = s.replace("""  for (const p of state.parts) {
    const sel = (p === state.a || p === state.b);
    p.material.transparent = true;
    p.material.opacity = sel ? 0.45 : 0.16;
    p.material.depthWrite = false;
    p.material.needsUpdate = true;
  }""", """  for (const p of state.parts) {
    const sel = (p === state.a || p === state.b);
    p.material.transparent = true;
    p.material.opacity = sel ? 0.5 : 0.12;
    p.material.depthWrite = false;
    p.material.needsUpdate = true;
  }
  for (const d of state.dowels) {
    d.material.depthTest = false;
    d.renderOrder = 900;
    d.material.needsUpdate = true;
  }""")
s = s.replace("""  if (!on) {
    for (const p of state.xrayParts) setPartOpacity(p, false);
    state.xrayParts = [];
    state.xray = false;
    $('#btnXray').classList.remove('on');
    return;
  }""", """  if (!on) {
    for (const p of state.xrayParts) setPartOpacity(p, false);
    state.xrayParts = [];
    state.xray = false;
    for (const d of state.dowels) { d.material.depthTest = true; d.renderOrder = 0; }
    $('#btnXray').classList.remove('on');
    return;
  }""")

# ---------- 新增 setIsolate / setSection ----------
s = s.replace("""async function analyze() {""", """function setIsolate(on) {
  state.isolate = on;
  const keep = new Set([state.a, state.b].filter(Boolean));
  for (const p of state.parts) p.visible = !on || keep.has(p);
  const cb = $('#isolateBox');
  if (cb) cb.checked = on;
  const btn = $('#btnIsolate');
  if (btn) btn.classList.toggle('on', on);
}

function setSection(on) {
  state.section = on;
  const targets = [...state.parts, ...state.dowels, ...state.markers];
  for (const o of targets) {
    if (!o.material) continue;
    o.material.clippingPlanes = on ? [clipPlane] : null;
    o.material.side = on ? THREE.DoubleSide : THREE.FrontSide;
    o.material.needsUpdate = true;
  }
  if (on) {
    for (const p of state.parts) {
      if (p !== state.a && p !== state.b) p.visible = false;
    }
    if (state.a) state.a.visible = true;
    if (state.b) state.b.visible = true;
  } else if (!state.isolate) {
    for (const p of state.parts) p.visible = true;
  }
  const btn = $('#btnSection');
  if (btn) btn.classList.toggle('on', on);
}

async function analyze() {""")

# ---------- 生成：用真实点位 + 结果里带孔深 ----------
s = s.replace("""    if (state.placeMode === 'manual') {
      if (!state.manual.length) throw new Error('手动模式下请先在接口上点几根销钉');
      params.positions = state.manual.map(q => q.clone());
      params.count = state.manual.length;
    }""", """    if (state.placeMode === 'manual') {
      if (!state.manual.length) throw new Error('手动模式下请先在接口上点几根销钉');
      params.positions = state.manual.map(q => q.clone());
      params.count = state.manual.length;
    }
    const keepIsolate = state.isolate;""")

s = s.replace("""    setPlaceMode('auto');
    setExplode(true);
    focusOnInterface();""", """    setPlaceMode('auto');
    setExplode(true);
    focusOnInterface();
    if (keepIsolate) setIsolate(true);""")

# ---------- 结果卡片：孔深/销长/间隙 ----------
s = s.replace("""    <div><span class="k">尺寸</span> <span class="v">Ø${params.size} × 深 ${params.depth} mm × ${res.count} 根</span></div>""",
"""    <div><span class="k">销钉</span> <span class="v">Ø${params.size} × ${res.count} 根</span></div>
    <div><span class="k">孔径</span> <span class="v">Ø${(params.size + params.sizeTol).toFixed(2)}（销径 + ${params.sizeTol}）</span></div>
    ${res.stats && res.stats.length ? `<div><span class="k">孔深</span> <span class="v">A ${res.stats.map(s2 => s2.holeA.toFixed(1)).join(' / ')} · B ${res.stats.map(s2 => s2.holeB.toFixed(1)).join(' / ')} mm</span></div>
    <div><span class="k">销长</span> <span class="v">${res.stats.map(s2 => s2.pegLen.toFixed(1)).join(' / ')} mm</span></div>
    <div><span class="k">接口间隙</span> <span class="v">${res.stats.map(s2 => s2.gap.toFixed(2)).join(' / ')} mm${res.stats.some(s2 => Math.abs(s2.gap) < 0.4) ? '（贴合）' : ''}</span></div>` : ''}""")

s = s.replace("""    ${res.count < params.count ? `<div class="bad">接触面只放得下 ${res.count} 根（请求 ${params.count} 根），可减小直径或深度。</div>` : ''}""",
"""    ${res.count < params.count ? `<div class="bad">接触面只放得下 ${res.count} 根（请求 ${params.count} 根），可减小直径或深度。</div>` : ''}
    ${res.stats && res.stats.some(s2 => s2.limited) ? `<div class="bad">部分位置材料不够深，孔深已自动收到材料允许值。</div>` : ''}""")

# ---------- 视图工具绑定 ----------
s = s.replace("""$('#btnExplode').addEventListener('click', () => setExplode(!state.exploded));
$('#btnXray').addEventListener('click', () => setXray(!state.xray));""",
"""$('#btnExplode').addEventListener('click', () => setExplode(!state.exploded));
$('#btnXray').addEventListener('click', () => setXray(!state.xray));
$('#btnSection').addEventListener('click', () => {
  setSection(!state.section);
  toast(state.section ? '剖面：转动视角看销钉插到哪' : '已退出剖面');
});
$('#btnIsolate').addEventListener('click', () => {
  setIsolate(!state.isolate);
  toast(state.isolate ? '只显示 A / B' : '显示全部零件');
});
$('#isolateBox').addEventListener('change', (e) => setIsolate(e.target.checked));""")

# ---------- 公差提示 ----------
s = s.replace("""function updateParamNote(type) {""", """function updateFitNote() {
  const el = $('#fitNote');
  if (!el) return;
  const size = parseFloat($('#size').value) || 0;
  const tol = parseFloat($('#sizeTol').value) || 0;
  const depth = parseFloat($('#depth').value) || 0;
  const dtol = parseFloat($('#depthTol').value) || 0;
  el.innerHTML = `销钉 <b>Ø${size.toFixed(2)}</b> → 孔 <b>Ø${(size + tol).toFixed(2)}</b>` +
    `（单边 ${(tol / 2).toFixed(2)} mm）· 孔深 <b>${(depth + dtol).toFixed(2)}</b> mm`;
  if (state.placeMode === 'manual' && state.info) {
    const plan = planAt(state.info.center);
    if (plan && plan.ok) {
      el.innerHTML += `<br>当前接口实测：孔深 A ${plan.holeA.toFixed(1)} / B ${plan.holeB.toFixed(1)} · 销长 ${plan.len.toFixed(1)} mm`;
    }
  }
}

function updateParamNote(type) {""")

s = s.replace("""updateParamNote('plug');""", """updateParamNote('dowel');
document.querySelectorAll('#typeGroup button').forEach(b => b.classList.toggle('on', b.dataset.type === 'dowel'));
['#size', '#sizeTol', '#depth', '#depthTol'].forEach(sel => {
  $(sel).addEventListener('input', updateFitNote);
});
updateFitNote();""")

s = s.replace("""    $('#btnGenerate').disabled = false;
    if (state.placeMode === 'manual') focusOnInterface();""",
"""    $('#btnGenerate').disabled = false;
    if (state.placeMode === 'manual') focusOnInterface();
    updateFitNote();""")

# ---------- 测试接口 ----------
s = s.replace("""  setPlaceMode,
  get hoverInfo() { return { mode: state.placeMode, ghost: ghost.visible, hover: !!state.hoverPoint }; },""",
"""  setPlaceMode,
  setIsolate,
  setSection,
  planAtUV(du, dv) {
    const { center, u, v } = state.info;
    return planAt(center.clone().addScaledVector(u, du).addScaledVector(v, dv));
  },
  get hoverInfo() { return { mode: state.placeMode, ghost: ghost.visible, hover: !!state.hoverPoint, isolate: state.isolate, xray: state.xray, visible: state.parts.filter(p => p.visible).length }; },""")

io.open(p, 'w', encoding='utf-8').write(s)
print('main.js patched')
