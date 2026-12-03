# -*- coding: utf-8 -*-
import io

p = 'src/main.js'
s = io.open(p, encoding='utf-8').read()

s = s.replace(
    "import { initManifold, analyzeContact, generate } from './geom.js';",
    "import { initManifold, analyzeContact, generate, insidePoly, distToPoly } from './geom.js';")

s = s.replace("""const state = {
  parts: [],
  dowels: [],
  a: null,
  b: null,
  info: null,
  undo: null,
  busy: false,
};""", """const state = {
  parts: [],
  dowels: [],
  a: null,
  b: null,
  info: null,
  undo: null,
  busy: false,
  placeMode: 'auto',
  manual: [],
  markers: [],
  hoverPoint: null,
  exploded: false,
  explodedObj: null,
  xray: false,
  xrayParts: [],
  sceneRadius: 30,
  lastPegs: [],
};""")

s = s.replace("""let grid = null;""", """let grid = null;

// 手动布点：预览销钉 + 已放置标记
const ghost = new THREE.Mesh(
  new THREE.CylinderGeometry(1, 1, 1, 24),
  new THREE.MeshBasicMaterial({ color: 0x3fb950, transparent: true, opacity: 0.5, depthTest: false })
);
ghost.visible = false;
ghost.renderOrder = 1000;
scene.add(ghost);

const markerGeo = new THREE.SphereGeometry(1, 12, 12);
const markerMat = new THREE.MeshBasicMaterial({ color: 0xf2c14e, depthTest: false });""")

s = s.replace("""  const radius = Math.max(sphere.radius, 1);""",
              """  const radius = Math.max(sphere.radius, 1);
  state.sceneRadius = radius;""")

s = s.replace("""function afterSelection() {
  state.info = null;
  updateColors();""", """function afterSelection() {
  resetView();
  clearManual();
  state.info = null;
  updateColors();""")

start = s.index("canvas.addEventListener('pointerup', (e) => {")
end = s.index("/* ---------------------------------------------------------------- 分析 */", start)

new = r'''function pickAt(e) {
  const rect = canvas.getBoundingClientRect();
  const pointer = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1
  );
  const ray = new THREE.Raycaster();
  ray.setFromCamera(pointer, camera);
  const hits = ray.intersectObjects(state.parts, false);
  return hits.length ? hits[0] : null;
}

function toPlane(point) {
  const { center: c, normal: n } = state.info;
  return point.clone().sub(n.clone().multiplyScalar(point.clone().sub(c).dot(n)));
}

function hullUV(p) {
  const { center: c, u, v } = state.info;
  return { x: p.clone().sub(c).dot(u), y: p.clone().sub(c).dot(v) };
}

canvas.addEventListener('pointermove', (e) => {
  if (state.placeMode !== 'manual' || !state.info || state.busy || state.exploded || e.buttons) {
    ghost.visible = false;
    state.hoverPoint = null;
    return;
  }
  const hit = pickAt(e);
  if (!hit) { ghost.visible = false; state.hoverPoint = null; return; }
  const p = toPlane(hit.point);
  const uv = hullUV(p);
  const inside = insidePoly(uv.x, uv.y, state.info.hull);
  const near = distToPoly(uv.x, uv.y, state.info.hull);
  if (!inside && near > 2.5) { ghost.visible = false; state.hoverPoint = null; return; }
  const params = getParams();
  const n = state.info.normal;
  const len = Math.max(0.5, params.depth);
  const mid = params.centered ? p.clone() : p.clone().addScaledVector(n, -len / 2);
  ghost.position.copy(mid);
  ghost.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
  ghost.scale.set(params.size / 2, len, params.size / 2);
  ghost.material.color.set(inside ? 0x3fb950 : 0xf85149);
  ghost.visible = true;
  state.hoverPoint = inside ? p : null;
});

canvas.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
  if (state.busy) return;
  if (state.placeMode === 'manual') {
    if (state.hoverPoint) addManualPeg(state.hoverPoint);
    return;
  }
  const hit = pickAt(e);
  if (!hit) {
    if (!e.shiftKey) { state.a = null; state.b = null; afterSelection(); }
    return;
  }
  const p = hit.object;
  if (e.shiftKey) selectB(p);
  else selectA(p);
});

canvas.addEventListener('contextmenu', (e) => {
  if (state.placeMode !== 'manual' || !state.manual.length) return;
  e.preventDefault();
  const rect = canvas.getBoundingClientRect();
  let best = -1, bestD = 40;
  state.manual.forEach((p, i) => {
    const v = p.clone().project(camera);
    const sx = (v.x * 0.5 + 0.5) * rect.width;
    const sy = (-v.y * 0.5 + 0.5) * rect.height;
    const d = Math.hypot(sx - (e.clientX - rect.left), sy - (e.clientY - rect.top));
    if (d < bestD) { bestD = d; best = i; }
  });
  if (best >= 0) removeManualPeg(best);
});

function addManualPeg(p) {
  if (state.manual.some(q => q.distanceTo(p) < 2)) { toast('这里已经有一根了'); return; }
  state.manual.push(p.clone());
  const m = new THREE.Mesh(markerGeo, markerMat.clone());
  m.position.copy(p);
  m.scale.setScalar(Math.max(0.7, getParams().size * 0.4));
  m.renderOrder = 1001;
  scene.add(m);
  state.markers.push(m);
  updateManualUI();
}

function removeManualPeg(i) {
  state.manual.splice(i, 1);
  const m = state.markers.splice(i, 1)[0];
  if (m) { scene.remove(m); m.material.dispose(); }
  updateManualUI();
}

function clearManual() {
  for (const m of state.markers) { scene.remove(m); m.material.dispose(); }
  state.markers = [];
  state.manual = [];
  updateManualUI();
}

function updateManualUI() {
  const el = $('#manualCount');
  if (el) el.textContent = String(state.manual.length);
  const bar = $('#manualBar');
  if (bar) bar.classList.toggle('hidden', state.placeMode !== 'manual');
}

function setPlaceMode(mode) {
  state.placeMode = mode;
  document.querySelectorAll('#placeGroup button').forEach(b => b.classList.toggle('on', b.dataset.place === mode));
  if (mode === 'auto') clearManual();
  ghost.visible = false;
  state.hoverPoint = null;
  canvas.style.cursor = mode === 'manual' ? 'crosshair' : 'default';
  updateManualUI();
  if (mode === 'manual' && (!state.a || !state.b || !state.info)) {
    toast('先选好 A/B 并完成接口检测，再在接口上点击放置', 'err');
  }
}

function resetView() {
  if (state.explodedObj) { state.explodedObj.position.set(0, 0, 0); state.explodedObj = null; }
  if (state.xrayParts.length) {
    for (const p of state.xrayParts) setPartOpacity(p, false);
    state.xrayParts = [];
  }
  state.exploded = false;
  state.xray = false;
  ghost.visible = false;
  $('#viewTools').classList.add('hidden');
  const be = $('#btnExplode'); if (be) { be.textContent = '分离查看'; be.classList.remove('on'); }
  const bx = $('#btnXray'); if (bx) bx.classList.remove('on');
}

function setPartOpacity(p, on) {
  p.material.transparent = on;
  p.material.opacity = on ? 0.26 : 1;
  p.material.depthWrite = !on;
  p.material.needsUpdate = true;
}

function setExplode(on) {
  if (!state.a || !state.info) return;
  if (state.explodedObj) { state.explodedObj.position.set(0, 0, 0); state.explodedObj = null; }
  if (!on) {
    state.exploded = false;
    $('#btnExplode').textContent = '分离查看';
    $('#btnExplode').classList.remove('on');
    return;
  }
  const dist = Math.max(8, state.sceneRadius * 0.5);
  state.a.position.copy(state.info.normal).multiplyScalar(-dist);
  state.explodedObj = state.a;
  state.exploded = true;
  ghost.visible = false;
  $('#btnExplode').textContent = '合拢';
  $('#btnExplode').classList.add('on');
}

function setXray(on) {
  if (!state.a || !state.b) return;
  if (!on) {
    for (const p of state.xrayParts) setPartOpacity(p, false);
    state.xrayParts = [];
    state.xray = false;
    $('#btnXray').classList.remove('on');
    return;
  }
  for (const p of [state.a, state.b]) setPartOpacity(p, true);
  state.xrayParts = [state.a, state.b];
  state.xray = true;
  $('#btnXray').classList.add('on');
}

'''
s = s[:start] + new + s[end:]

s = s.replace("""  const t0 = performance.now();
  try {
    const params = getParams();
    const res = generate(state.a, state.b, state.info, params);""", """  const t0 = performance.now();
  try {
    const params = getParams();
    if (state.placeMode === 'manual') {
      if (!state.manual.length) throw new Error('手动模式下请先在接口上点几根销钉');
      params.positions = state.manual.map(q => q.clone());
      params.count = state.manual.length;
    }
    resetView();
    const res = generate(state.a, state.b, state.info, params);""")

s = s.replace("""    showResult(res, params, performance.now() - t0);
    $('#btnExport').disabled = false;
    $('#btnUndo').disabled = false;
    $('#btnGenerate').disabled = true;
    toast(`完成：${res.count} 根销钉`, 'ok');""", """    state.lastPegs = res.positions;
    showResult(res, params, performance.now() - t0);
    $('#btnExport').disabled = false;
    $('#btnUndo').disabled = false;
    $('#btnGenerate').disabled = true;
    $('#viewTools').classList.remove('hidden');
    setPlaceMode('auto');
    setExplode(true);
    toast(`完成：${res.count} 根销钉（已分离显示）`, 'ok');""")

s = s.replace("""  state.undo = null;
  $('#btnUndo').disabled = true;""", """  state.undo = null;
  resetView();
  $('#btnUndo').disabled = true;""")

io.open(p, 'w', encoding='utf-8').write(s)
print('patched ok')
