import io

p = 'src/main.js'
s = io.open(p, encoding='utf-8').read()

# ---------------- state ----------------
s = s.replace("""  isolate: false,
  section: false,""", """  isolate: false,
  section: false,
  step: 1,
  maxStep: 1,
  xrayPref: true,""")

# ---------------- 预览几何：跟随形状/样式 ----------------
s = s.replace("""const markerGeo = new THREE.CylinderGeometry(1, 1, 1, 24);
const markerMat = new THREE.MeshBasicMaterial({ color: 0xf2c14e, transparent: true, opacity: 0.38, depthTest: false });""",
"""const SEGS = { circle: 32, square: 4, hex: 6, triangle: 3 };
const prevGeoCache = new Map();
function previewGeo(shape, style) {
  const key = shape + '|' + style;
  let g = prevGeoCache.get(key);
  if (!g) {
    const seg = SEGS[shape] || 32;
    g = style === 'frustum'
      ? new THREE.CylinderGeometry(0.78, 1, 1, seg, 1, false)
      : new THREE.CylinderGeometry(1, 1, 1, seg, 1, false);
    prevGeoCache.set(key, g);
  }
  return g;
}
const markerMat = new THREE.MeshBasicMaterial({
  color: 0xf2c14e, transparent: true, opacity: 0.38, depthTest: false, flatShading: true });""")

s = s.replace("""  new THREE.MeshBasicMaterial({ color: 0x3fb950, transparent: true, opacity: 0.42, depthTest: false })""",
"""  new THREE.MeshBasicMaterial({ color: 0x3fb950, transparent: true, opacity: 0.45, depthTest: false, flatShading: true })""")

# placeCylinder 同时切几何
s = s.replace("""function placeCylinder(mesh, plan, radius, n, p) {
  const len = Math.max(0.2, plan.len);
  mesh.position.copy(p).addScaledVector(n, (plan.aEnd + plan.bEnd) / 2);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
  mesh.scale.set(radius, len, radius);
}""", """function placeCylinder(mesh, plan, radius, n, p, params) {
  const len = Math.max(0.2, plan.len);
  const pp = params || getParams();
  mesh.geometry = previewGeo(pp.shape, pp.style);
  mesh.position.copy(p).addScaledVector(n, (plan.aEnd + plan.bEnd) / 2);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
  mesh.scale.set(radius, len, radius);
}""")

s = s.replace("""  placeCylinder(ghost, plan, params.size / 2, n, p);""",
"""  placeCylinder(ghost, plan, params.size / 2, n, p, params);""")

s = s.replace("""  const m = new THREE.Mesh(markerGeo, markerMat.clone());
  placeCylinder(m, plan, params.size / 2, n, p);""",
"""  const m = new THREE.Mesh(previewGeo(params.shape, params.style), markerMat.clone());
  placeCylinder(m, plan, params.size / 2, n, p, params);""")

# ---------------- 参数：去掉数量 ----------------
s = s.replace("""    count: Math.max(1, parseInt($('#count').value) || 1),
    centered: false,""", """    count: 1,
    centered: false,""")

# ---------------- 透视：全程 + 记忆 ----------------
s = s.replace("""function setXray(on) {
  if (!state.parts.length) return;
  if (!on) {""", """function setXray(on) {
  if (!state.parts.length) return;
  state.xrayPref = on;
  if (!on) {""")
s = s.replace("""  for (const p of state.parts) {
    const sel = (p === state.a || p === state.b);
    p.material.transparent = true;
    p.material.opacity = sel ? 0.5 : 0.12;
    p.material.depthWrite = false;
    p.material.needsUpdate = true;
  }""", """  const hasSel = !!(state.a || state.b);
  for (const p of state.parts) {
    const sel = (p === state.a || p === state.b);
    p.material.transparent = true;
    p.material.opacity = sel ? 0.5 : (hasSel ? 0.14 : 0.3);
    p.material.depthWrite = false;
    p.material.needsUpdate = true;
  }""")

# resetView：不再关掉透视，改为恢复偏好
s = s.replace("""  state.exploded = false;
  state.xray = false;
  ghost.visible = false;
  setIsolate(false);
  setSection(false);
  clearGenRings();
  $('#viewTools').classList.add('hidden');""", """  state.exploded = false;
  state.xray = false;
  ghost.visible = false;
  setIsolate(false);
  setSection(false);
  clearGenRings();
  if (state.parts.length) setXray(state.xrayPref);""")

# ---------------- 步骤控制器 ----------------
s = s.replace("""function setIsolate(on) {""", """/* ---------------------------------------------------------------- 四步向导 */
function setStep(n) {
  n = Math.max(1, Math.min(state.maxStep, n));
  state.step = n;
  document.querySelectorAll('#stepper .step').forEach(b => {
    const k = +b.dataset.step;
    b.classList.toggle('on', k === n);
    b.classList.toggle('done', k < n);
    b.disabled = k > state.maxStep;
  });
  document.querySelectorAll('.step-card').forEach(c => {
    c.classList.toggle('hidden', +c.dataset.for !== n);
  });
  document.querySelectorAll('#hud .hud-step').forEach((el, i) => {
    el.classList.toggle('on', i + 1 === n);
    el.classList.toggle('done', i + 1 < n);
  });
  const isolate = $('#isolateBox') ? $('#isolateBox').checked : false;
  if (n >= 3 && state.a && state.b) setIsolate(isolate);
  else setIsolate(false);
  if (n === 3 && state.placeMode === 'manual' && state.info) focusOnInterface(1.3);
  updateStepButtons();
  const p = $('#panel'); if (p) p.scrollTop = 0;
}

function unlockStep(n) {
  state.maxStep = Math.max(state.maxStep, n);
  document.querySelectorAll('#stepper .step').forEach(b => {
    b.disabled = +b.dataset.step > state.maxStep;
  });
}

function updateStepButtons() {
  const ready = !!(state.a && state.b && state.info);
  const b3 = $('#btnStep3'); if (b3) b3.disabled = !ready;
  const placed = state.placeMode === 'manual' ? state.manual.length > 0 : true;
  const b4 = $('#btnStep4'); if (b4) b4.disabled = !(ready && placed);
  const bg = $('#btnGenerate'); if (bg) bg.disabled = !ready;
}

function setIsolate(on) {""")

# ---------------- 选择受步骤限制 ----------------
s = s.replace("""canvas.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
  if (state.busy) return;
  if (state.placeMode === 'manual') {
    if (state.hoverPoint) addManualPeg(state.hoverPoint);
    return;
  }
  const hit = pickAt(e);""", """canvas.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
  if (state.busy) return;
  if (state.step === 3 && state.placeMode === 'manual') {
    if (state.hoverPoint) addManualPeg(state.hoverPoint);
    return;
  }
  if (state.step !== 2) return;
  const hit = pickAt(e);""")

s = s.replace("""canvas.addEventListener('pointermove', (e) => {
  if (state.placeMode !== 'manual' || !state.info || state.busy || state.exploded || e.buttons) {""",
"""canvas.addEventListener('pointermove', (e) => {
  if (state.step !== 3 || state.placeMode !== 'manual' || !state.info || state.busy || state.exploded || e.buttons) {""")

s = s.replace("""    row.addEventListener('click', (ev) => {
      if (ev.shiftKey) selectB(p);
      else selectA(p);
    });""", """    row.addEventListener('click', (ev) => {
      if (state.step !== 2) { toast('先回到第 2 步再换关节', 'err'); return; }
      if (ev.shiftKey) selectB(p);
      else selectA(p);
    });""")

# ---------------- 载入 / 检测后解锁 ----------------
s = s.replace("""    renderParts();
    updateStats();
    toast(`已加载 ${parts.length} 个零件`, 'ok');""",
"""    renderParts();
    updateStats();
    $('#viewTools').classList.remove('hidden');
    setXray(state.xrayPref);
    unlockStep(2);
    setStep(2);
    toast(`已加载 ${parts.length} 个零件 · 现在点两个相连的零件`, 'ok');""")

s = s.replace("""    $('#btnGenerate').disabled = false;
    if (state.placeMode === 'manual') focusOnInterface();
    updateFitNote();""",
"""    unlockStep(3);
    updateStepButtons();
    if (state.placeMode === 'manual') focusOnInterface();
    updateFitNote();""")

s = s.replace("""  } catch (e) {
    state.info = null;
    $('#btnGenerate').disabled = true;""",
"""  } catch (e) {
    state.info = null;
    updateStepButtons();""")

# ---------------- 手动布点后更新按钮 ----------------
s = s.replace("""  state.manual.push(p.clone());
  state.plans.push(plan);
  updateManualUI();""", """  state.manual.push(p.clone());
  state.plans.push(plan);
  updateManualUI();
  updateStepButtons();""")

s = s.replace("""function clearManual() {
  for (const m of state.markers) { if (m.parent) m.parent.remove(m); m.material.dispose(); }""",
"""function clearManual() {
  for (const m of state.markers) { if (m.parent) m.parent.remove(m); m.material.dispose(); }""")

# clearManual 末尾同步按钮
s = s.replace("""  state.manual = [];
  state.plans = [];
  updateManualUI();
}""", """  state.manual = [];
  state.plans = [];
  updateManualUI();
  updateStepButtons();
}""")

# ---------------- 布点方式切换 ----------------
s = s.replace("""function setPlaceMode(mode) {
  state.placeMode = mode;""", """function setPlaceMode(mode) {
  state.placeMode = mode;
  updateStepButtons();""")

s = s.replace("""  if (mode === 'manual' && state.info) {
    setIsolate(true);
    setXray(true);
    focusOnInterface();
    updateFitNote();
  }""", """  if (mode === 'manual' && state.info) {
    setIsolate(true);
    setXray(true);
    focusOnInterface(1.3);
    updateFitNote();
  }""")

# ---------------- 生成后：结果 + 继续下一个 ----------------
s = s.replace("""    $('#btnUndo').disabled = false;
    $('#btnGenerate').disabled = true;
    $('#viewTools').classList.remove('hidden');""",
"""    $('#btnUndo').disabled = false;
    $('#btnGenerate').disabled = true;
    $('#btnNextJoint').classList.remove('hidden');
    $('#viewTools').classList.remove('hidden');""")

# ---------------- 结果卡片：去掉“数量放不下”的旧提示 ----------------
s = s.replace("""    ${res.count < params.count ? `<div class="bad">接触面只放得下 ${res.count} 根（请求 ${params.count} 根），可减小直径或深度。</div>` : ''}""", "")

# ---------------- 历史/导出卡片 ----------------
s = s.replace("""  $('#btnUndo').disabled = state.history.length === 0;
  $('#btnExport').disabled = state.history.length === 0;
  $('#btnExportFbx').disabled = state.history.length === 0;""",
"""  $('#btnUndo').disabled = state.history.length === 0;
  $('#btnExport').disabled = state.history.length === 0;
  $('#btnExportFbx').disabled = state.history.length === 0;
  const ec = $('#exportCard');
  if (ec) ec.classList.toggle('hidden', state.history.length === 0);""")

# ---------------- 类型说明（只剩插销/销钉） ----------------
s = s.replace("""  const notes = {
    plug: '插销：B 上长销，A 挖孔。销长 = 深度（勾选“几何中心”则以接口面为中心）。',
    dowel: '销钉：两件各挖盲孔，另生成独立销钉，建议卧打。',
    snap: '按扣（实验）：球头 + 十字槽，配球腔；适合 PETG 等有韧性的材料。',
    thread: '螺纹（实验）：环形牙自攻，孔为光孔；建议先用小件试拧。',
  };""", """  const notes = {
    plug: '插销：销长在 B 上，只给 A 挖孔；适合只改一侧的场合。',
    dowel: '销钉：两件各挖一个盲孔，另生成独立销钉（推荐，销钉可卧打）。',
  };""")

s = s.replace("""updateParamNote('dowel');
document.querySelectorAll('#typeGroup button').forEach(b => b.classList.toggle('on', b.dataset.type === 'dowel'));
['#size', '#sizeTol', '#depth', '#depthTol'].forEach(sel => {
  $(sel).addEventListener('input', updateFitNote);
});
updateFitNote();""", """updateParamNote('dowel');
['#size', '#sizeTol', '#depth', '#depthTol'].forEach(sel => {
  $(sel).addEventListener('input', () => { updateFitNote(); refreshMarkers(); });
});
['#shape', '#style'].forEach(sel => {
  $(sel).addEventListener('change', () => { refreshMarkers(); });
});
updateFitNote();

function refreshMarkers() {
  if (!state.info || !state.manual.length) return;
  const params = getParams();
  state.plans = state.manual.map(p => planAt(p));
  state.markers.forEach((m, i) => {
    const plan = state.plans[i];
    if (!plan || !plan.ok) return;
    placeCylinder(m, plan, params.size / 2, state.info.normal, state.manual[i], params);
  });
}""")

# ---------------- 新按钮绑定 ----------------
s = s.replace("""$('#btnAnalyze').addEventListener('click', () => {""", """document.querySelectorAll('#stepper .step').forEach(btn => {
  btn.addEventListener('click', () => setStep(+btn.dataset.step));
});
$('#btnStep3').addEventListener('click', () => {
  if (!(state.a && state.b && state.info)) return;
  setStep(3);
  setPlaceMode(state.placeMode);
  focusOnInterface(1.3);
});
$('#btnStep4').addEventListener('click', () => {
  if (state.placeMode === 'manual' && !state.manual.length) {
    toast('先在接口上点几根销钉，或者切回“自动”', 'err');
    return;
  }
  setStep(4);
});
$('#btnNextJoint').addEventListener('click', () => {
  state.a = null;
  state.b = null;
  afterSelection();
  setStep(2);
  $('#btnNextJoint').classList.add('hidden');
  toast('选下一对零件，继续加销钉');
});
$('#btnSavePlan').addEventListener('click', () => {
  if (!(state.a && state.b && state.info)) return;
  const params = getParams();
  const plan = {
    app: 'Dowel Studio', savedAt: new Date().toISOString(),
    a: state.a.name, b: state.b.name,
    params,
    interface: { points: state.info.count, rms: +state.info.rms.toFixed(3), area: +state.info.area.toFixed(1) },
    positions: state.placeMode === 'manual'
      ? state.manual.map(p => p.toArray().map(v => +v.toFixed(3)))
      : [state.info.center.toArray().map(v => +v.toFixed(3))],
    mode: state.placeMode,
  };
  const blob = new Blob([JSON.stringify(plan, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `dowel_plan_${safeName(state.a.name)}_${safeName(state.b.name)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  toast('布点已保存为 JSON', 'ok');
});

$('#btnAnalyze').addEventListener('click', () => {""")

# 旧的选择/生成按钮引用清理
s = s.replace("""$('#btnGenerate').addEventListener('click', doGenerate);""",
"""$('#btnGenerate').addEventListener('click', doGenerate);""")

# ---------------- 测试接口 ----------------
s = s.replace("""  setPlaceMode,
  setIsolate,""", """  setPlaceMode,
  setIsolate,
  setStep,
  unlockStep,
  get stepInfo() { return { step: state.step, max: state.maxStep }; },""")

io.open(p, 'w', encoding='utf-8').write(s)
print('main patched')
