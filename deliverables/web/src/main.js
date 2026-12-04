import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import JSZip from 'jszip';
import { FBXExporter } from '@comfyorg/fbx-exporter-three';
import { build3MF } from './export3mf.js';
import { parseFiles } from './loaders.js';
import { initManifold, analyzeContact, generate, insidePoly, distToPoly, planPeg, placePegs, bvhOf, measureOverlap, cutNormal, splitSolid, previewCarve } from './geom.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  parts: [],
  dowels: [],
  a: null,
  b: null,
  info: null,
  history: [],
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
  isolate: false,
  section: false,
  step: 1,
  maxStep: 1,
  xrayPref: true,
  cutMode: 'none',
  palette: [],
  split: { mesh: null, normal: new THREE.Vector3(1, 0, 0), point: new THREE.Vector3(), size: 20 },
  splitViewAdjusted: false,
  plans: [],
  rings: [],
  genRings: [],
  autoRings: [],
  autoPreviewTimer: null,
  autoPreviewToken: 0,
  cutPreviewMeshes: [],
  cutPreviewTimer: null,
  cutPreviewToken: 0,
  analyzeToken: 0,
};

/* ---------------------------------------------------------------- 场景 */
const canvas = $('#c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
renderer.localClippingEnabled = true;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, canvas.clientWidth / canvas.clientHeight, 0.1, 20000);
camera.up.set(0, 0, 1);
camera.position.set(220, -260, 180);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.rotateSpeed = 0.75;
controls.zoomSpeed = 0.9;

scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x1a2230, 1.15));
const key = new THREE.DirectionalLight(0xffffff, 1.5);
key.position.set(1, -1.2, 1.6);
scene.add(key);
const fill = new THREE.DirectionalLight(0x88aaff, 0.55);
fill.position.set(-1, 0.8, -0.6);
scene.add(fill);

const baseMat = new THREE.MeshStandardMaterial({ color: 0x8d99a8, roughness: 0.82, metalness: 0.06 });
const matA = new THREE.MeshStandardMaterial({ color: 0x4c9aff, roughness: 0.55, metalness: 0.1, emissive: 0x0b2440 });
const matB = new THREE.MeshStandardMaterial({ color: 0xf5a623, roughness: 0.55, metalness: 0.1, emissive: 0x3a2508 });
const matDowel = new THREE.MeshStandardMaterial({ color: 0xf2c14e, roughness: 0.5, metalness: 0.2 });

let grid = null;
const clipPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);

// 手动布点：预览销钉 + 已放置标记
const ghost = new THREE.Mesh(
  new THREE.CylinderGeometry(1, 1, 1, 24),
  new THREE.MeshBasicMaterial({ color: 0x3fb950, transparent: true, opacity: 0.45, depthTest: false, flatShading: true })
);
ghost.visible = false;
ghost.renderOrder = 1500;   // 必须压在切削高亮（900）和孔环（1002）上面，否则会被红色体积盖住
scene.add(ghost);

const SEGS = { circle: 32, square: 4, hex: 6, triangle: 3 };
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
const splitPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.MeshBasicMaterial({ color: 0x54c8ff, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthTest: false })
);
splitPlane.visible = false;
splitPlane.renderOrder = 994;
scene.add(splitPlane);
const splitEdge = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)),
  new THREE.LineBasicMaterial({ color: 0x7fdcff, transparent: true, opacity: 0.95, depthTest: false })
);
splitEdge.visible = false;
splitEdge.renderOrder = 995;
scene.add(splitEdge);

const transform = new TransformControls(camera, renderer.domElement);
transform.setSize(1.15);
// 局部坐标：移动箭头沿切面法线（前后），旋转圆环绕切面自身两轴
transform.setSpace('local');
transform.addEventListener('dragging-changed', (e) => { controls.enabled = !e.value; });
transform.addEventListener('objectChange', () => syncSplit());
transform.addEventListener('mouseUp', () => rebaseSplit());
scene.add(transform.getHelper());

const cutQuad = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.MeshBasicMaterial({ color: 0x54c8ff, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthTest: false })
);
cutQuad.visible = false;
cutQuad.renderOrder = 995;
scene.add(cutQuad);
const cutEdge = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)),
  new THREE.LineBasicMaterial({ color: 0x7fdcff, transparent: true, opacity: 0.9, depthTest: false })
);
cutEdge.visible = false;
cutEdge.renderOrder = 996;
scene.add(cutEdge);

const markerMat = new THREE.MeshBasicMaterial({
  color: 0xf2c14e, transparent: true, opacity: 0.38, depthTest: false, flatShading: true });
const ringGeo = new THREE.RingGeometry(0.92, 1.12, 40);

function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (w === 0 || h === 0) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);

function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}
animate();

/* ---------------------------------------------------------------- UI 工具 */
let toastTimer = null;
function toast(msg, type = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast ' + type;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), type === 'err' ? 6000 : 3200);
}

function setLoading(on, text = '处理中…') {
  $('#loading').classList.toggle('hidden', !on);
  $('#loadingText').textContent = text;
}

function fmtTris(n) {
  return n >= 10000 ? (n / 10000).toFixed(1) + ' 万' : n.toLocaleString();
}

/* ---------------------------------------------------------------- 载入 */
function clearModel() {
  // 先退出切割/圈选，取消所有延时预览，避免旧网格被带进新模型
  exitSplit();
  cancelLasso(true);
  clearTimeout(state.autoPreviewTimer);
  clearTimeout(state.cutPreviewTimer);
  state.autoPreviewTimer = null;
  state.cutPreviewTimer = null;
  clearAutoPreview();
  clearCutPreview();
  for (const r of [...state.markers, ...state.rings, ...state.genRings]) {
    if (r.parent) r.parent.remove(r);
    if (r.material) r.material.dispose();
  }
  state.markers = [];
  state.rings = [];
  state.genRings = [];
  state.manual = [];
  state.plans = [];
  for (const h of state.history) {
    if (h.oldA) h.oldA.dispose();
    if (h.oldB) h.oldB.dispose();
  }
  for (const p of state.parts) {
    scene.remove(p);
    p.geometry.dispose();
    if (p.material) p.material.dispose();
  }
  for (const d of state.dowels) {
    scene.remove(d);
    d.geometry.dispose();
    if (d.material) d.material.dispose();
  }
  state.parts = [];
  state.dowels = [];
  state.a = state.b = null;
  state.info = null;
  state.overlap = null;
  state.history = [];
  state.lastPegs = [];
  state.exploded = false;
  state.explodedObj = null;
  state.xray = false;
  state.xrayParts = [];
  state.isolate = false;
  state.section = false;
  state.step = 1;
  state.maxStep = 1;
  state.cutMode = 'none';
  state.splitViewAdjusted = false;
  const cg = document.querySelectorAll('#cutGroup button');
  cg.forEach(b => b.classList.toggle('on', b.dataset.cut === 'none'));
  const cp = $('#cutPanel'); if (cp) cp.classList.add('hidden');
  const cf = $('#clearFit');
  if (cf) { cf.disabled = false; cf.closest('label').style.opacity = '1'; }
  document.querySelectorAll('#stepper .step').forEach(b => {
    b.disabled = +b.dataset.step > 1;
    b.classList.toggle('on', b.dataset.step === '1');
    b.classList.toggle('done', false);
  });
  const rt = $('#resultCard'); if (rt) rt.classList.add('hidden');
  const nj = $('#btnNextJoint'); if (nj) nj.classList.add('hidden');
  $('#viewTools').classList.add('hidden');
  $('#selectionHud').classList.add('hidden');
  const mc = $('#manualCount'); if (mc) mc.textContent = '0';
  const ii = $('#interfaceInfo'); if (ii) ii.textContent = '在 3D 视图里点一个零件，再 Shift 点与它相连的那个。';
  const bs = $('#btnSection'); if (bs) bs.classList.remove('on');
  const be = $('#btnExplode'); if (be) { be.textContent = '分离查看'; be.classList.remove('on'); }
  const bx = $('#btnXray'); if (bx) bx.classList.remove('on');
  updateHistoryUI();
  if (grid) { scene.remove(grid); grid.geometry.dispose(); grid.material.dispose(); grid = null; }
}

async function loadFiles(files) {
  if (!files || !files.length || state.busy) return;
  state.busy = true;
  setLoading(true, '读取模型…');
  try {
    const parts = await parseFiles(files, (msg) => { $('#loadingText').textContent = msg; });
    if (!parts.length) throw new Error('没有读到可用的网格');
    clearModel();
    state.palette = parts.palette || [];
    for (const p of parts) addPart(p);
    frameModel();
    const scaleNote = parts.scaleFactor && parts.scaleFactor !== 1
      ? ` · 单位×${parts.scaleFactor}` : '';
    $('#fileInfo').textContent = `${parts.length} 个零件 · ${fmtTris(totalTris())}面${scaleNote}`;
    $('#partCount').textContent = String(parts.length);
    renderParts();
    updateStats();
    $('#viewTools').classList.remove('hidden');
    setXray(state.xrayPref);
    unlockStep(2);
    setStep(2);
    toast(`已加载 ${parts.length} 个零件 · 现在点两个相连的零件`, 'ok');
  } catch (e) {
    console.error(e);
    toast(e.message || '加载失败', 'err');
  } finally {
    state.busy = false;
    setLoading(false);
  }
}

function totalTris() {
  return state.parts.reduce((s, p) => s + (p.geometry.index ? p.geometry.index.count / 3 : 0), 0);
}

function addPart({ name, geometry }) {
  const mat = baseMat.clone();
  if (geometry.attributes.color) {
    // 彩色模型：用顶点色，底色保持白色，选中靠自发光提示
    mat.vertexColors = true;
    mat.color.set(0xffffff);
  }
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.name = name;
  mesh.userData.isPart = true;
  scene.add(mesh);
  state.parts.push(mesh);
  return mesh;
}

function frameModel() {
  const box = new THREE.Box3();
  for (const p of state.parts) box.expandByObject(p);
  if (box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const radius = Math.max(sphere.radius, 1);
  state.sceneRadius = radius;
  const dist = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.05;
  controls.target.copy(center);
  camera.position.copy(center).add(new THREE.Vector3(1, -1.15, 0.7).normalize().multiplyScalar(dist));
  camera.near = Math.max(0.1, radius / 200);
  camera.far = Math.max(1000, radius * 60);
  camera.updateProjectionMatrix();
  controls.update();

  if (grid) scene.remove(grid);
  const s = Math.max(radius * 3, 20);
  grid = new THREE.GridHelper(s, 20, 0x2a3646, 0x1b2431);
  grid.rotation.x = Math.PI / 2;
  grid.material.transparent = true;
  grid.material.opacity = 0.45;
  grid.position.set(center.x, center.y, box.min.z - radius * 0.02);
  scene.add(grid);
}

/* ---------------------------------------------------------------- 零件列表 */
function renderParts() {
  const list = $('#partList');
  if (!state.parts.length) {
    list.innerHTML = '<div class="empty">还没有零件</div>';
    return;
  }
  list.innerHTML = '';
  for (const p of state.parts) {
    const row = document.createElement('div');
    row.className = 'part-row';
    if (p === state.a) row.classList.add('a');
    if (p === state.b) row.classList.add('b');
    const tag = p === state.a ? 'A' : p === state.b ? 'B' : '';
    const tris = p.geometry.index ? p.geometry.index.count / 3 : 0;
    row.innerHTML = `<span class="part-tag">${tag}</span>
      <span class="part-name" title="${esc(p.name)}">${esc(p.name)}</span>
      <span class="part-tris">${fmtTris(tris)}</span>`;
    row.addEventListener('click', (ev) => {
      if (state.step !== 2) { toast('先回到第 2 步再换关节', 'err'); return; }
      if (ev.shiftKey) selectB(p);
      else selectA(p);
    });
    row.addEventListener('contextmenu', (ev) => {
      // 右键不再有选择语义，只挡掉浏览器菜单
      ev.preventDefault();
    });
    list.appendChild(row);
  }
}

function updateColors() {
  for (const p of state.parts) {
    const m = p.material;
    const vc = !!p.geometry.attributes.color;
    if (p === state.a) {
      if (!vc) m.color.set(0x4c9aff);
      m.emissive.set(vc ? 0x061726 : 0x0b2440);
    } else if (p === state.b) {
      if (!vc) m.color.set(0xf5a623);
      m.emissive.set(vc ? 0x1a1004 : 0x3a2508);
    } else {
      if (!vc) m.color.set(0x8d99a8);
      m.emissive.set(0x000000);
    }
    m.needsUpdate = true;
  }
}

function selectA(p) {
  if (state.busy) return;
  if (state.a === p) {
    state.a = null;                 // 再点一次取消
    state.b = null;
  } else {
    state.a = p;
    state.b = null;                 // 换了 A，B 清空重新选
  }
  afterSelection();
}

function selectB(p) {
  if (state.busy || !p) return;
  if (!state.a) { toast('先左键点 A，再按住 Shift 点 B', 'err'); return; }
  if (state.a === p) return;
  state.b = state.b === p ? null : p;
  afterSelection();
}

function afterSelection() {
  resetView();
  clearManual();
  clearAutoPreview();
  clearCutPreview();
  state.info = null;
  updateColors();
  renderParts();
  updateStats();
  $('#resultCard').classList.add('hidden');
  if (state.a && state.b) {
    analyze();
  } else {
    $('#selectionHud').classList.add('hidden');
    $('#selectionHud').innerHTML = '';
    updateStepButtons();
  }
}

/* ---------------------------------------------------------------- 拾取 */
let down = { x: 0, y: 0, t: 0 };
canvas.addEventListener('pointerdown', (e) => {
  down = { x: e.clientX, y: e.clientY, t: performance.now() };
  if (lasso.active && e.button === 0) {
    lasso.drawing = true;
    const r = canvas.getBoundingClientRect();
    lasso.pts = [{ x: e.clientX - r.left, y: e.clientY - r.top }];
    // 抓住指针：拖出画布再松手也能正常结束
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
    drawLassoPath();
  }
});
function pickAt(e) {
  const rect = canvas.getBoundingClientRect();
  const pointer = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1
  );
  const ray = new THREE.Raycaster();
  ray.setFromCamera(pointer, camera);
  const hits = ray.intersectObjects(state.parts, false).filter(h => h.object.visible);
  return hits.length ? hits[0] : null;
}

function planePointAt(e) {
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
}

function hullUV(p) {
  const { center: c, u, v } = state.info;
  return { x: p.clone().sub(c).dot(u), y: p.clone().sub(c).dot(v) };
}

function planAt(p) {
  if (!state.info || !state.a || !state.b) return null;
  const params = getParams();
  const n = cutNormal(state.info, params);
  return planPeg(bvhOf(state.a), bvhOf(state.b), p, n, params);
}

/* 切面预览：位置 / 角度 / 大小 */
function updateCutPreview() {
  const on = state.cutMode === 'plane' && state.info && state.step === 3;
  cutQuad.visible = on;
  cutEdge.visible = on;
  if (!on) return;
  const p = getParams();
  const n = cutNormal(state.info, p);
  const c = state.info.center.clone().addScaledVector(state.info.normal, p.cutOffset);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  cutQuad.position.copy(c);
  cutQuad.quaternion.copy(q);
  cutQuad.scale.set(p.cutSize, p.cutSize, 1);
  cutEdge.position.copy(c);
  cutEdge.quaternion.copy(q);
  cutEdge.scale.set(p.cutSize, p.cutSize, 1);
}

// 把销钉摆到 (aEnd..bEnd) 的真实区间
function placeCylinder(mesh, plan, radius, n, p, params) {
  const len = Math.max(0.2, plan.len);
  const pp = params || getParams();
  mesh.geometry = previewGeo(pp.shape, pp.style);
  mesh.position.copy(p).addScaledVector(n, (plan.aEnd + plan.bEnd) / 2);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
  mesh.scale.set(radius, len, radius);
}

canvas.addEventListener('pointermove', (e) => {
  if (state.step !== 3 || state.placeMode !== 'manual' || !state.info || state.busy || state.exploded || e.buttons) {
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
  const n = cutNormal(state.info, params);
  const plan = planAt(p);
  if (!plan || !plan.ok) {
    ghost.visible = false;
    state.hoverPoint = null;
    canvas.style.cursor = 'not-allowed';
    return;
  }
  placeCylinder(ghost, plan, params.size / 2, n, p, params);
  ghost.material.color.set(inside ? 0x3fb950 : 0xf85149);
  ghost.visible = true;
  state.hoverPoint = inside ? p : null;
  state.hoverPlan = plan;
  canvas.style.cursor = inside ? 'crosshair' : 'not-allowed';
});

canvas.addEventListener('pointermove', (e) => {
  if (!lasso.drawing) return;
  const r = canvas.getBoundingClientRect();
  lasso.pts.push({ x: e.clientX - r.left, y: e.clientY - r.top });
  drawLassoPath();
});
canvas.addEventListener('pointerup', (e) => {
  if (lasso.drawing) { finishLasso(); return; }
  if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
  if (state.busy) return;
  if (e.button !== 0) return;   // 只有左键参与选零件 / 放置，右键不再改状态
  if (state.step === 3 && state.placeMode === 'manual') {
    if (state.hoverPoint) addManualPeg(state.hoverPoint);
    return;
  }
  if (state.step !== 2) return;
  const hit = pickAt(e);
  const addB = e.shiftKey;
  if (!hit) {
    if (!addB) { state.a = null; state.b = null; afterSelection(); }
    return;
  }
  if (addB) selectB(hit.object);
  else selectA(hit.object);
});

canvas.addEventListener('contextmenu', (e) => {
  if (lasso.active || lasso.drawing) { e.preventDefault(); cancelLasso(); return; }
  if (state.step === 2) { e.preventDefault(); return; }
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
  if (state.info) {
    const uv = hullUV(p);
    if (!insidePoly(uv.x, uv.y, state.info.hull)) {
      toast('这个位置在接触面之外，往里挪一点', 'err');
      return;
    }
  }
  const plan = planAt(p);
  if (!plan || !plan.ok) { toast('这个位置放不下：' + (plan ? plan.reason : '无法探测表面'), 'err'); return; }
  const params = getParams();
  const n = cutNormal(state.info, params);

  const m = new THREE.Mesh(previewGeo(params.shape, params.style), markerMat.clone());
  placeCylinder(m, plan, params.size / 2, n, p, params);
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
    const host = (col === 0x4c9aff) ? state.a : state.b;
    (host || scene).add(ring);
    state.rings.push(ring);
  }

  state.manual.push(p.clone());
  state.plans.push(plan);
  updateManualUI();
  updateStepButtons();
  toast(`已放第 ${state.manual.length} 根 · 孔深 A ${plan.holeA.toFixed(1)} / B ${plan.holeB.toFixed(1)} · 销长 ${plan.len.toFixed(1)} mm`);
}

function removeManualPeg(i) {
  state.manual.splice(i, 1);
  state.plans.splice(i, 1);
  const m = state.markers.splice(i, 1)[0];
  if (m) { scene.remove(m); m.material.dispose(); }
  for (let k = 0; k < 2; k++) {
    const r = state.rings.splice(i * 2, 1)[0];
    if (r) { if (r.parent) r.parent.remove(r); r.material.dispose(); }
  }
  updateManualUI();
}

function clearManual() {
  for (const m of state.markers) { scene.remove(m); m.material.dispose(); }
  for (const r of state.rings) { if (r.parent) r.parent.remove(r); r.material.dispose(); }
  state.markers = [];
  state.rings = [];
  state.manual = [];
  state.plans = [];
  updateManualUI();
  updateStepButtons();
}

function updateManualUI() {
  const el = $('#manualCount');
  if (el) el.textContent = String(state.manual.length);
  const bar = $('#manualBar');
  if (bar) bar.classList.toggle('hidden', state.placeMode !== 'manual');
}

function setPlaceMode(mode) {
  state.placeMode = mode;
  updateStepButtons();
  document.querySelectorAll('#placeGroup button').forEach(b => b.classList.toggle('on', b.dataset.place === mode));
  if (mode === 'auto') clearManual();
  ghost.visible = false;
  state.hoverPoint = null;
  canvas.style.cursor = mode === 'manual' ? 'crosshair' : 'default';
  updateManualUI();
  if (mode === 'manual' && state.info) {
    if (state.exploded) setExplode(false);
    setIsolate(true);
    setXray(true);
    focusOnInterface(1.3);
    updateFitNote();
  }
  if (mode === 'auto') updateAutoPreview(); else clearAutoPreview();
}

// 按 A/B（及销钉）的包围盒取景，保证整对关节都在画面里
function focusOnInterface(margin = 1.25) {
  if (!state.info) return;
  const box = new THREE.Box3();
  for (const o of [state.a, state.b, ...state.dowels]) {
    if (o && o.visible) box.expandByObject(o);
  }
  if (box.isEmpty()) box.setFromCenterAndSize(state.info.center, new THREE.Vector3(20, 20, 20));
  const c = box.getCenter(new THREE.Vector3());
  const r = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 4);
  const dist = r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * margin;
  const dir = camera.position.clone().sub(controls.target).normalize();
  if (dir.lengthSq() < 1e-6) dir.set(1, -1.1, 0.7).normalize();
  controls.target.copy(c);
  camera.position.copy(c).addScaledVector(dir, dist);
  camera.updateProjectionMatrix();
  controls.update();
}

// 站在 A 一侧斜看接口：既看到 A 的孔，也看到 B 上的销
function viewFromInterface() {
  if (!state.info) return;
  const n = state.info.normal, u = state.info.u, v = state.info.v;
  const box = new THREE.Box3();
  for (const o of [state.a, state.b, ...state.dowels]) if (o && o.visible) box.expandByObject(o);
  if (box.isEmpty()) return;
  const c = box.getCenter(new THREE.Vector3());
  const r = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 4);
  const dist = r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.22;
  const dir = n.clone().multiplyScalar(-0.72)
    .addScaledVector(u, 0.62).addScaledVector(v, 0.22).normalize();
  controls.target.copy(c);
  camera.position.copy(c).addScaledVector(dir, dist);
  camera.updateProjectionMatrix();
  controls.update();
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
  setIsolate(false);
  setSection(false);
  clearGenRings();
  if (state.parts.length) setXray(state.xrayPref);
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
  if (on) { clearCutPreview(); clearAutoPreview(); }   // 预览几何不会跟着 A 平移，先收掉
  if (state.explodedObj) { state.explodedObj.position.set(0, 0, 0); state.explodedObj = null; }
  if (!on) {
    state.exploded = false;
    $('#btnExplode').textContent = '分离查看';
    $('#btnExplode').classList.remove('on');
    return;
  }
  // 分离距离按这一对零件的尺寸来，别按整件模型
  const box = new THREE.Box3();
  for (const o of [state.a, state.b]) if (o) box.expandByObject(o);
  const r = box.isEmpty() ? 10 : box.getBoundingSphere(new THREE.Sphere()).radius;
  const dist = Math.max(4, Math.min(14, r * 0.55));
  state.a.position.copy(state.info.normal).multiplyScalar(-dist);
  state.explodedObj = state.a;
  state.exploded = true;
  ghost.visible = false;
  $('#btnExplode').textContent = '合拢';
  $('#btnExplode').classList.add('on');
}

function setXray(on) {
  if (!state.parts.length) return;
  state.xrayPref = on;
  if (!on) {
    for (const p of state.xrayParts) setPartOpacity(p, false);
    state.xrayParts = [];
    state.xray = false;
    for (const d of state.dowels) { d.renderOrder = 0; }
    $('#btnXray').classList.remove('on');
    return;
  }
  const hasSel = !!(state.a || state.b);
  for (const p of state.parts) {
    const sel = (p === state.a || p === state.b);
    p.material.transparent = true;
    p.material.opacity = sel ? 0.5 : (hasSel ? 0.14 : 0.3);
    p.material.depthWrite = false;
    p.material.needsUpdate = true;
  }
  for (const d of state.dowels) {
    d.renderOrder = 1;
    d.material.needsUpdate = true;
  }
  state.xrayParts = [...state.parts];
  state.xray = true;
  $('#btnXray').classList.add('on');
}


function clearGenRings() {
  for (const r of state.genRings) {
    if (r.parent) r.parent.remove(r);
    r.material.dispose();
  }
  state.genRings = [];
}

function addGenRings(res) {
  clearGenRings();
  if (!res.stats || !state.info) return;
  const n = state.info.normal;
  for (const st of res.stats) {
    const p = new THREE.Vector3().fromArray(st.pos);
    for (const [a, col] of [[st.aA, 0x4c9aff], [st.aB, 0xf5a623]]) {
      const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
        color: col, transparent: true, opacity: 0.85, depthTest: false, side: THREE.DoubleSide }));
      ring.position.copy(p).addScaledVector(n, a + 0.06);
      ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      ring.scale.setScalar(st.hr);
      ring.renderOrder = 1002;
      const host = (col === 0x4c9aff) ? state.a : state.b;
      (host || scene).add(ring);
      state.genRings.push(ring);
    }
  }
}

/* ---------------------------------------------------------------- 自动布点预览 */
/* 自动模式不点生成也能看到：幽灵销钉 + 两侧孔口圆环 + 一行说明。
   与 generate() 走同一套 placePegs / planPeg，保证预览位置=生成位置。 */
function clearAutoPreview() {
  ghost.visible = false;
  for (const r of state.autoRings) {
    if (r.parent) r.parent.remove(r);
    r.material.dispose();
  }
  state.autoRings = [];
  const el = $('#autoPreviewNote');
  if (el) { el.textContent = ''; el.className = 'fit-note hidden'; }
}

function scheduleAutoPreview() {
  clearTimeout(state.autoPreviewTimer);
  state.autoPreviewTimer = setTimeout(() => updateAutoPreview(), 120);
}

function updateAutoPreview() {
  clearTimeout(state.autoPreviewTimer);
  state.autoPreviewTimer = null;
  const token = ++state.autoPreviewToken;
  const el = $('#autoPreviewNote');

  if (state.step !== 3 || state.placeMode !== 'auto' || !state.a || !state.b ||
      !state.info || state.busy || state.split.mesh) {
    clearAutoPreview();
    return;
  }

  try {
    const params = getParams();
    const n = cutNormal(state.info, params);
    const bvhA = bvhOf(state.a), bvhB = bvhOf(state.b);

    let point = state.info.center.clone();
    let plan = planPeg(bvhA, bvhB, point, n, params);
    let moved = 0;
    if (!plan.ok) {
      const arr = placePegs(state.a, state.b, state.info, params.size, params.depth, 1,
        { sizeTol: params.sizeTol, depthTol: params.depthTol });
      if (arr.length) {
        point = arr[0].p.clone();
        moved = point.distanceTo(state.info.center);
        plan = planPeg(bvhA, bvhB, point, n, params);
      }
    }
    if (token !== state.autoPreviewToken) return;   // 参数又变了，丢弃这次结果

    clearAutoPreview();
    ghost.material.color.set(plan.ok ? 0x3fb950 : 0xf85149);
    if (plan.ok) {
      // 插销只在 B 上长销、A 挖孔；销钉是两孔 + 独立销
      const bEnd = params.type === 'plug' ? plan.probe.aB - 0.7 : plan.bEnd;
      const display = { aEnd: plan.aEnd, bEnd, len: Math.max(0.2, bEnd - plan.aEnd) };
      placeCylinder(ghost, display, params.size / 2, n, point, params);
      ghost.visible = true;
      const ringPos = [[plan.probe.sA, 0x4c9aff]];
      if (params.type !== 'plug') ringPos.push([plan.probe.sB, 0xf5a623]);
      for (const [pos, col] of ringPos) {
        if (!pos) continue;
        const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
          color: col, transparent: true, opacity: 0.8, depthTest: false, side: THREE.DoubleSide }));
        ring.material.clippingPlanes = state.section ? [clipPlane] : null;
        ring.position.copy(pos).addScaledVector(n, 0.06);
        ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
        ring.scale.setScalar(plan.hr);
        ring.renderOrder = 1002;
        scene.add(ring);
        state.autoRings.push(ring);
      }
      if (el) {
        el.className = 'fit-note good';
        el.innerHTML =
          `自动位置：<b>${moved < 0.05 ? '接触面中心' : `已外移 ${moved.toFixed(1)} mm`}</b>` +
          ` · 孔 Ø${(params.size + params.sizeTol).toFixed(2)}` +
          ` · 孔深 A ${plan.holeA.toFixed(1)} / B ${plan.holeB.toFixed(1)}` +
          ` · 销长 ${plan.len.toFixed(1)} mm` +
          (plan.limited ? '<br><span class="warn">部分孔深受材料壁厚限制，已自动收短</span>' : '') +
          ($('#clearFit') && $('#clearFit').checked && state.cutMode !== 'plane'
            ? '<br><span class="muted">生成时会按「消除互嵌」后的配合面再微调一次</span>' : '');
      }
    } else {
      const fake = { aEnd: -params.depth, bEnd: params.depth, len: params.depth * 2 };
      placeCylinder(ghost, fake, params.size / 2, n, state.info.center, params);
      ghost.visible = true;
      if (el) {
        el.className = 'fit-note warn';
        el.innerHTML = `<span class="warn">自动位置不可用：${plan.reason || '接触面太小'}</span><br>` +
          `把直径 / 深度改小，或切到「手动放置」自己点一个位置。`;
      }
    }
  } catch (e) {
    console.error(e);
    if (el) { el.className = 'fit-note warn'; el.textContent = '预览失败：' + e.message; }
  }
}

/* ---------------------------------------------------------------- 切削高亮 */
/* 把即将被布尔减掉的材料用半透明色显示：
   红色 = 消除互嵌时被刻掉的部分；蓝/橙 = 平面切割时 A/B 各自被切掉的部分。 */
function disposeCutPreviewMeshes() {
  for (const m of state.cutPreviewMeshes) {
    scene.remove(m);
    m.geometry.dispose();
    m.material.dispose();
  }
  state.cutPreviewMeshes = [];
}

function clearCutPreview() {
  clearTimeout(state.cutPreviewTimer);
  state.cutPreviewTimer = null;
  state.cutPreviewToken++;          // 让已经排队的异步计算作废
  disposeCutPreviewMeshes();
  const lg = $('#cutLegend');
  if (lg) { lg.classList.add('hidden'); lg.innerHTML = ''; }
}

function scheduleCutPreview(delay = 220) {
  clearTimeout(state.cutPreviewTimer);
  state.cutPreviewTimer = setTimeout(updateCutPreview3D, delay);
}

function updateCutPreview3D() {
  clearTimeout(state.cutPreviewTimer);
  const token = ++state.cutPreviewToken;
  disposeCutPreviewMeshes();

  const box = $('#cutPrevBox');
  if (state.step !== 3 || !state.a || !state.b || !state.info || state.split.mesh) return;
  if (box && !box.checked) return;
  const clearOn = $('#clearFit') && $('#clearFit').checked;
  if (state.cutMode !== 'plane' && !clearOn) return;

  const legend = $('#cutLegend');
  if (legend) { legend.classList.remove('hidden'); legend.textContent = '计算切削范围…'; }
  const previewA = state.a, previewB = state.b, previewInfo = state.info;

  state.cutPreviewTimer = setTimeout(() => {
    if (token !== state.cutPreviewToken) return;
    const valid = state.step === 3 && state.a === previewA && state.b === previewB &&
      state.info === previewInfo && !state.split.mesh && !(box && !box.checked);
    if (!valid) { if (legend) { legend.classList.add('hidden'); legend.innerHTML = ''; } return; }
    let res;
    try {
      res = previewCarve(previewA, previewB, previewInfo, getParams());
    } catch (e) {
      console.error(e);
      if (legend) legend.textContent = '切削预览失败：' + e.message;
      return;
    }
    if (token !== state.cutPreviewToken) { res.items.forEach(it => it.geo.dispose()); return; }
    if (!res.items.length) {
      if (legend) legend.textContent = res.error ? ('切削预览失败：' + res.error) : '这个位置没有需要切除的材料';
      return;
    }

    for (const it of res.items) {
      const color = res.mode === 'carve' ? 0xf85149 : (it.kind === 'A' ? 0x4c9aff : 0xf5a623);
      const m = new THREE.Mesh(it.geo, new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: 0.48, depthWrite: false, side: THREE.DoubleSide }));
      m.material.clippingPlanes = state.section ? [clipPlane] : null;
      m.renderOrder = 900;
      m.userData.isCutPreview = true;
      scene.add(m);
      state.cutPreviewMeshes.push(m);
    }

    if (legend) {
      if (res.mode === 'carve') {
        const other = res.side === 'A' ? 'B' : 'A';
        legend.innerHTML = `<i class="cdot cut"></i>刻 <b>${res.side}</b>：` +
          `<b>${res.volume.toFixed(1)} mm³</b> 会被削掉，${other} 保持原形`;
      } else {
        const va = res.items.filter(it => it.kind === 'A').reduce((s, it) => s + it.volume, 0);
        const vb = res.items.filter(it => it.kind === 'B').reduce((s, it) => s + it.volume, 0);
        legend.innerHTML = `<i class="cdot a"></i>A 切掉 <b>${va.toFixed(1)} mm³</b>` +
          `　<i class="cdot b"></i>B 切掉 <b>${vb.toFixed(1)} mm³</b>` +
          `　间隙 ${(getParams().clearance || 0).toFixed(2)} mm`;
      }
    }
  }, 40);
}

/* ---------------------------------------------------------------- 整件切割 */function setSplitView(on) {
  for (const p of state.parts) {
    p.material.transparent = on;
    p.material.opacity = on ? 0.62 : 1;
    p.material.depthWrite = !on;
    p.material.needsUpdate = true;
  }
}

function enterSplit(mesh) {
  if (!mesh) { toast('先点一个零件', 'err'); return; }
  const box = new THREE.Box3().setFromObject(mesh);
  const c = box.getCenter(new THREE.Vector3());
  const sz = box.getSize(new THREE.Vector3());
  const size = Math.max(Math.max(sz.x, sz.y, sz.z) * 1.15, 8);

  // 切面朝向相机，方便直接看到
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  const n = dir.clone().negate().normalize();

  splitPlane.position.copy(c);
  splitPlane.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  splitPlane.scale.set(size, size, 1);
  splitPlane.visible = true;
  splitEdge.visible = true;
  splitEdge.position.copy(splitPlane.position);
  splitEdge.quaternion.copy(splitPlane.quaternion);
  splitEdge.scale.copy(splitPlane.scale);

  state.split.mesh = mesh;
  state.split.normal.copy(n);
  state.split.point.copy(c);
  state.split.size = size;
  state.split.basePos = c.clone();
  state.split.baseNormal = n.clone();
  state.split.baseQuat = splitPlane.quaternion.clone();

  transform.attach(splitPlane);
  transform.setMode('translate');
  transform.setSpace('local');   // Z 轴 = 切面法线（前后）；X/Y 在切面内平移
  transform.showX = true; transform.showY = true; transform.showZ = true;
  transform.enabled = true;

  document.querySelectorAll('#gizmoMode button').forEach(b => b.classList.toggle('on', b.dataset.mode === 'translate'));
  $('#splitPanel').classList.remove('hidden');
  setIsolate(false);
  setXray(true);
  setSplitView(true);
  controls.target.copy(c);
  // 切面是朝相机建的，法线箭头会正对镜头被压成一个点；
  // 第一次进切割时把视角侧转 ~42°，箭头（前后方向）才看得见也抓得住。
  if (!state.splitViewAdjusted) {
    const rel = camera.position.clone().sub(controls.target);
    rel.applyAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(42));
    camera.position.copy(controls.target).add(rel);
    state.splitViewAdjusted = true;
  }
  controls.update();
  syncSplit();
  syncSplitSliders();
  resizeLasso();
  toast('拖动蓝色箭头 = 沿切面法线前后移动；圆环旋转方向；也可用滑块或「圈选」');
}

function exitSplit() {
  if (lasso.active || lasso.drawing) cancelLasso(true);
  setSplitView(false);
  state.split.mesh = null;
  splitPlane.visible = false;
  splitEdge.visible = false;
  transform.detach();
  transform.enabled = false;
  controls.enabled = true;
  $('#splitPanel').classList.add('hidden');
}

function syncSplit() {
  if (!state.split.mesh) return;
  const n = new THREE.Vector3(0, 0, 1).applyQuaternion(splitPlane.quaternion).normalize();
  const size = Math.max(2, splitPlane.scale.x);
  splitPlane.scale.set(size, size, 1);
  splitEdge.position.copy(splitPlane.position);
  splitEdge.quaternion.copy(splitPlane.quaternion);
  splitEdge.scale.copy(splitPlane.scale);
  state.split.normal.copy(n);
  state.split.point.copy(splitPlane.position);
  state.split.size = size;

  const mesh = state.split.mesh;
  const box = new THREE.Box3().setFromObject(mesh);
  const c = box.getCenter(new THREE.Vector3());
  const half = box.getSize(new THREE.Vector3()).length() * 0.5;
  const dist = splitPlane.position.clone().sub(c).dot(n);
  const where = Math.abs(dist) < 0.5 ? '正中' : (dist > 0 ? `偏 B 侧 ${dist.toFixed(1)} mm` : `偏 A 侧 ${(-dist).toFixed(1)} mm`);
  const info = $('#splitInfo');
  if (info) {
    info.innerHTML = `切面位置：<b>${where}</b> · 大小 <b>${size.toFixed(0)} mm</b><br>` +
      `红/绿箭头：在切面内平移　蓝箭头：沿法线前后（改变切割位置）　换方向点「旋转」。` +
      (Math.abs(dist) > half ? '<br><span class="warn">切面已经在模型外面了</span>' : '');
  }
}

async function confirmSplit() {
  const mesh = state.split.mesh;
  if (!mesh || state.busy) return;
  state.busy = true;
  setLoading(true, '切割中…');
  await new Promise(r => setTimeout(r, 30));
  try {
    // 这个零件如果已经参与过加销钉，先恢复原始几何并从 history 移除，
    // 否则切完会留下指向已移出场景零件的“幽灵记录”
    for (let i = state.history.length - 1; i >= 0; i--) {
      const h = state.history[i];
      if (h.a === mesh || h.b === mesh) {
        state.history.splice(i, 1);
        restoreGroup(h);
      }
    }
    state.lastPegs = state.history.length ? state.history[state.history.length - 1].positions : [];
    clearGenRings();
    clearAutoPreview();
    clearCutPreview();
    updateHistoryUI();

    const res = splitSolid(mesh, state.split.normal, state.split.point, 0.2);
    const mat = mesh.material.clone();
    const nameA = `${mesh.name}_A`;
    const nameB = `${mesh.name}_B`;

    scene.remove(mesh);
    state.parts = state.parts.filter(p => p !== mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();

    const mk = (geo, name) => {
      const m = new THREE.Mesh(geo, mat.clone());
      m.name = name;
      m.userData.isPart = true;
      scene.add(m);
      state.parts.push(m);
      return m;
    };
    const A = mk(res.geoA, nameA);
    const B = mk(res.geoB, nameB);

    exitSplit();
    state.a = A; state.b = B;
    updateColors();
    renderParts();
    updateStats();
    setStep(2);
    await analyze();
    unlockStep(3);
    updateStepButtons();
    toast(`已切开：${nameA} / ${nameB}，可以继续布点`);
  } catch (e) {
    console.error(e);
    toast(e.message || '切割失败', 'err');
  } finally {
    state.busy = false;
    setLoading(false);
  }
}

/* ---------------------------------------------------------------- 圈选定切面 */
const lassoCanvas = $('#lasso');
const lctx = lassoCanvas.getContext('2d');
const lasso = { active: false, drawing: false, pts: [], baseRot: 0 };

function resizeLasso() {
  if (!lassoCanvas) return;
  const r = canvas.getBoundingClientRect();
  lassoCanvas.width = r.width;
  lassoCanvas.height = r.height;
}
window.addEventListener('resize', resizeLasso);
window.addEventListener('blur', () => { if (lasso.active || lasso.drawing) cancelLasso(true); });
canvas.addEventListener('pointercancel', () => { if (lasso.active || lasso.drawing) cancelLasso(true); });
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && (lasso.active || lasso.drawing)) {
    e.preventDefault();
    cancelLasso();
  }
});

function drawLassoPath() {
  if (!lctx) return;
  lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
  if (lasso.pts.length < 2) return;
  lctx.beginPath();
  lctx.moveTo(lasso.pts[0].x, lasso.pts[0].y);
  for (const p of lasso.pts) lctx.lineTo(p.x, p.y);
  lctx.strokeStyle = '#ff5d5d';
  lctx.lineWidth = 2.5;
  lctx.lineJoin = 'round';
  lctx.stroke();
  lctx.fillStyle = 'rgba(255, 93, 93, .12)';
  lctx.fill();
}

function startLasso() {
  if (!state.split.mesh) { toast('先进入整件切割', 'err'); return; }
  lasso.active = true;
  lasso.pts = [];
  lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
  canvas.style.cursor = 'crosshair';
  transform.enabled = false;
  controls.enabled = false;   // 圈选期间锁住相机，否则左键拖动会同时转动模型
  toast('在模型上画一圈（围住要切的位置），松手生成切面；Esc 或右键取消');
}

function cancelLasso(silent = false) {
  if (!lasso.active && !lasso.drawing) return;
  lasso.drawing = false;
  lasso.active = false;
  lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
  canvas.style.cursor = 'default';
  controls.enabled = true;
  transform.enabled = !!state.split.mesh;
  if (!silent) toast('已取消圈选');
}

function finishLasso() {
  if (!state.split.mesh) { cancelLasso(true); return; }
  lasso.drawing = false;
  lasso.active = false;
  canvas.style.cursor = 'default';
  transform.enabled = true;
  controls.enabled = true;
  if (lasso.pts.length < 6) { lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height); return; }

  const rect = canvas.getBoundingClientRect();
  const poly = lasso.pts.map(p => [p.x, p.y]);
  const mesh = state.split.mesh;

  // 圈的中心 → 当前视角下模型表面上的一个点，作为切面中心
  let pcx = 0, pcy = 0;
  for (const p of poly) { pcx += p[0]; pcy += p[1]; }
  pcx /= poly.length; pcy /= poly.length;
  let screenR = 0;
  for (const p of poly) screenR = Math.max(screenR, Math.hypot(p[0] - pcx, p[1] - pcy));

  const ndc = new THREE.Vector2((pcx / rect.width) * 2 - 1, -(pcy / rect.height) * 2 + 1);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndc, camera);
  const hits = ray.intersectObject(mesh, false);
  lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
  if (!hits.length) { toast('圈的中心没有落在模型上，把圈往里挪一点再试', 'err'); return; }
  const c = hits[0].point.clone();

  // 圈选 = 以手画的圈定位置和大小，切面平行于你画圈时正对的视角。
  // 竖着画一圈 → 竖着的切面；要横切请画横圈或用「旋转」。
  const camDir = new THREE.Vector3();
  camera.getWorldDirection(camDir);
  const nrm = camDir.clone().negate().normalize();
  const dist = camera.position.distanceTo(c);
  const worldPerPixel = 2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / rect.height;
  const size = Math.max(8, screenR * worldPerPixel * 2 * 1.08);   // 略大于手画的圈

  splitPlane.position.copy(c);
  splitPlane.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), nrm);
  splitPlane.scale.set(size, size, 1);
  transform.attach(splitPlane);
  transform.enabled = true;
  transform.setSpace('local');
  syncSplit();
  // 圈选结果成为新的基准，滑块从这里继续微调（否则一拖滑块就跳回旧切面）
  rebaseSplit();
  toast(`已按圈选生成切面（法线朝 ${nrm.toArray().map(v => v.toFixed(2)).join(', ')}）`);
}

/* 把当前切面记成滑块 / 微调的基准，并复位三个滑块 */
function rebaseSplit() {
  if (!state.split.mesh) return;
  state.split.basePos = splitPlane.position.clone();
  state.split.baseNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(splitPlane.quaternion).normalize();
  state.split.baseQuat = splitPlane.quaternion.clone();
  state.split.normal.copy(state.split.baseNormal);
  syncSplitSliders();
}

function syncSplitSliders() {
  const posEl = $('#splitPos'), rotEl = $('#splitRot'), sizeEl = $('#splitSize');
  if (!posEl) return;
  $('#splitPosVal').textContent = '0.0 mm';
  $('#splitRotVal').textContent = '0°';
  $('#splitSizeVal').textContent = state.split.size.toFixed(0) + ' mm';
  posEl.value = '0';
  rotEl.value = '0';
  sizeEl.value = String(Math.min(120, Math.max(4, Math.round(state.split.size))));
}

/* 当前这对如果已经生成过，先回退到原始几何，避免在旧孔上继续操作。
   若它不在栈顶，必须把后面的组一起回退，否则会出现“零件被恢复、后面组的销钉还在”的幽灵状态。 */
function restoreCurrentPair() {
  if (!state.a || !state.b) return false;
  const idx = state.history.findIndex(h => h.a === state.a && h.b === state.b);
  if (idx < 0) return false;
  const extra = state.history.length - 1 - idx;
  while (state.history.length > idx) restoreGroup(state.history.pop());
  state.lastPegs = state.history.length ? state.history[state.history.length - 1].positions : [];
  clearGenRings();
  if (extra > 0) toast(`为保证一致，已连同后面的 ${extra} 组一起回退`);
  state.info = analyzeContact(state.a, state.b);
  state.overlap = state.info ? measureOverlap(state.a, state.b) : null;
  renderInterfaceInfo();
  updateHistoryUI();
  updateStats();
  return true;
}

/* ---------------------------------------------------------------- 四步向导 */
function setStep(n) {
  n = Math.max(1, Math.min(state.maxStep, n));
  if (n !== 2 && state.split.mesh) exitSplit();   // 离开第 2 步时结束切割模式，别让切面挡住预览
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
  if (n === 3) {
    if (state.exploded) setExplode(false);
    restoreCurrentPair();
    if (state.placeMode === 'manual' && state.info) focusOnInterface(1.3);
  }
  if (n === 3) updateCutPreview(); else { cutQuad.visible = false; cutEdge.visible = false; }
  if (n === 3) { updateAutoPreview(); scheduleCutPreview(80); } else { clearAutoPreview(); clearCutPreview(); }
  updateStepButtons();
  const p = $('#panel'); if (p) p.scrollTop = 0;
}

function unlockStep(n) {
  state.maxStep = Math.max(state.maxStep, n);
  document.querySelectorAll('#stepper .step').forEach(b => {
    b.disabled = +b.dataset.step > state.maxStep;
  });
}

function renderInterfaceInfo() {
  const el = $('#interfaceInfo');
  if (!el) return;
  if (!(state.a && state.b && state.info)) {
    el.innerHTML = '在 3D 视图里点一个零件，再 Shift 点与它相连的那个。';
    return;
  }
  const ov = state.overlap;
  el.innerHTML =
    `<b class="a">A ${esc(state.a.name)}</b> ↔ <b class="b">B ${esc(state.b.name)}</b><br>` +
    `接触点 ${state.info.count} · RMS ${state.info.rms.toFixed(2)} mm · 面积 ${state.info.area.toFixed(0)} mm²` +
    (ov === null ? '' : ov > 0.5
      ? `<br><span class="warn">两件互嵌 ${ov.toFixed(1)} mm³</span>：直接打印会装不进去，第 3 步会自动相减修掉。`
      : `<br><span class="good">两件无互嵌（${(ov || 0).toFixed(1)} mm³）</span>，可直接加销钉。`);
}

function updateStepButtons() {
  const ready = !!(state.a && state.b && state.info);
  const b3 = $('#btnStep3'); if (b3) b3.disabled = !ready;
  const placed = state.placeMode === 'manual' ? state.manual.length > 0 : true;
  const b4 = $('#btnStep4'); if (b4) b4.disabled = !(ready && placed);
  const bg = $('#btnGenerate'); if (bg) bg.disabled = !ready;
}

function setIsolate(on) {
  state.isolate = on;
  const keep = new Set([state.a, state.b].filter(Boolean));
  for (const p of state.parts) p.visible = !on || keep.has(p);
  for (const d of state.dowels) {
    const pair = d.userData.pair || [];
    d.visible = !on || pair.every(x => keep.has(x));
  }
  const cb = $('#isolateBox');
  if (cb) cb.checked = on;
  const btn = $('#btnIsolate');
  if (btn) btn.classList.toggle('on', on);
}

function sectionNormal() {
  const { u, v, normal } = state.info;
  const pts = (state.lastPegs && state.lastPegs.length) ? state.lastPegs : null;
  if (!pts || pts.length < 2) return u.clone();
  const c = pts[0];
  let su = 0, sv = 0;
  for (const p of pts) {
    const d = p.clone().sub(c);
    su = Math.max(su, Math.abs(d.dot(u)));
    sv = Math.max(sv, Math.abs(d.dot(v)));
  }
  return (sv >= su ? u.clone() : v.clone()).normalize();
}

function setSection(on) {
  if (on && state.exploded) setExplode(false);
  state.section = on;
  const targets = [...state.parts, ...state.dowels, ...state.markers, ...state.genRings,
    ...state.cutPreviewMeshes, ...state.autoRings, ghost];
  for (const o of targets) {
    if (!o.material) continue;
    o.material.clippingPlanes = on ? [clipPlane] : null;
    o.material.side = on ? THREE.DoubleSide : THREE.FrontSide;
    o.material.needsUpdate = true;
  }
  if (on && state.info) {
    const nrm = sectionNormal();
    const c = state.info.center.clone();
    clipPlane.normal.copy(nrm);
    clipPlane.constant = -nrm.dot(c);
    // 相机站在剖面正面，稍微带一点侧向，避免完全正视显得平
    const box = new THREE.Box3();
    for (const o of [state.a, state.b, ...state.dowels]) if (o && o.visible) box.expandByObject(o);
    if (!box.isEmpty()) {
      const bc = box.getCenter(new THREE.Vector3());
      const r = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 4);
      const dist = r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.3;
      const dir = nrm.clone().multiplyScalar(-0.85)
        .addScaledVector(state.info.normal, 0.42)
        .addScaledVector(state.info.v, 0.22).normalize();
      controls.target.copy(bc);
      camera.position.copy(bc).addScaledVector(dir, dist);
      camera.updateProjectionMatrix();
      controls.update();
    }
  }
  const btn = $('#btnSection');
  if (btn) btn.classList.toggle('on', on);
}

async function analyze() {
  if (!state.a || !state.b) return;
  const token = ++state.analyzeToken;
  const selA = state.a, selB = state.b;
  setLoading(true, '检测接触面…');
  await new Promise(r => setTimeout(r, 20));
  try {
    const info = analyzeContact(selA, selB);
    if (token !== state.analyzeToken || state.a !== selA || state.b !== selB) return;
    if (!info) throw new Error('两件之间没有接触面：请确认它们在装配位置、表面贴合（缝隙 < 0.8 mm）');
    state.info = info;
    state.overlap = measureOverlap(selA, selB);
    $('#selectionHud').classList.remove('hidden');
    $('#selectionHud').innerHTML =
      `<b class="a">A ${esc(state.a.name)}</b> ↔ <b class="b">B ${esc(state.b.name)}</b><br>` +
      `接触点 <b>${info.count}</b> · 平面度 RMS <b>${info.rms.toFixed(2)} mm</b> · 面积 <b>${info.area.toFixed(0)} mm²</b>` +
      (info.rms > 0.25 ? ' · 曲面接口（已按平均法线处理）' : '') +
      (state.overlap > 0.5 ? `<br><span style="color:#ffb4b0">两件互嵌 ${state.overlap.toFixed(1)} mm³，需在第 3 步勾选“消除互嵌”</span>` : '');
    renderInterfaceInfo();
    unlockStep(3);
    updateStepButtons();
    if (state.placeMode === 'manual') focusOnInterface();
    updateFitNote();
    updateStats();
    updateAutoPreview();
    scheduleCutPreview();
  } catch (e) {
    if (token !== state.analyzeToken || state.a !== selA || state.b !== selB) return;
    state.info = null;
    updateStepButtons();
    $('#selectionHud').classList.remove('hidden');
    $('#selectionHud').innerHTML = `<b class="a">A</b> ↔ <b class="b">B</b><br><span style="color:#ffb4b0">${esc(e.message)}</span>`;
    toast(e.message, 'err');
  } finally {
    if (token === state.analyzeToken) setLoading(false);
  }
}

function getParams() {
  const num = (sel, dflt) => {
    const el = $(sel);
    const v = el ? parseFloat(el.value) : NaN;
    return Number.isFinite(v) ? v : dflt;
  };
  return {
    type: document.querySelector('#typeGroup button.on').dataset.type,
    style: $('#style').value,
    shape: $('#shape').value,
    depth: Math.max(0.5, num('#depth', 4)),
    depthTol: Math.max(0, num('#depthTol', 0)),
    size: Math.max(0.8, num('#size', 2)),
    sizeTol: Math.max(0, num('#sizeTol', 0)),
    count: 1,
    centered: false,
    clearInterference: $('#clearFit') ? $('#clearFit').checked : true,
    clearance: Math.min(1, Math.max(0, num('#clearance', 0.2))),
    carveSide: $('#carveSide') ? $('#carveSide').value : 'B',
    cutMode: state.cutMode,
    cutSize: Math.max(3, num('#cutSize', 16)),
    cutTiltU: num('#cutTiltU', 0),
    cutTiltV: num('#cutTiltV', 0),
    cutOffset: num('#cutOffset', 0),
  };
}

async function doGenerate() {
  if (state.busy || !state.a || !state.b || !state.info) return;
  state.busy = true;
  $('#btnGenerate').disabled = true;
  setLoading(true, '生成销钉与销孔…');
  await new Promise(r => setTimeout(r, 30));
  const t0 = performance.now();
  try {
    const params = getParams();
    if (state.placeMode === 'manual') {
      if (!state.manual.length) throw new Error('手动模式下请先在接口上点几根销钉');
      params.positions = state.manual.map(q => q.clone());
      params.count = state.manual.length;
    }
    const keepIsolate = state.isolate;
    const prevIdx = state.history.findIndex(h => h.a === state.a && h.b === state.b);
    const prev = prevIdx >= 0 ? state.history[prevIdx] : null;

    // 同一对已经做过 → 先回退旧结果，避免在旧孔上重复挖
    if (restoreCurrentPair() && !state.info) {
      throw new Error('回退旧结果后检测不到接触面，请重新选一次关节');
    }

    resetView();
    const res = generate(state.a, state.b, state.info, params);
    const oldA = state.a.geometry, oldB = state.b.geometry;
    state.a.geometry = res.geoA;
    state.b.geometry = res.geoB;

    const added = [];
    res.dowelGeos.forEach((g, i) => {
      const d = new THREE.Mesh(g, matDowel.clone());
      d.name = `销钉 ${i + 1}`;
      d.userData.isDowel = true;
      d.userData.pair = [state.a, state.b];
      scene.add(d);
      state.dowels.push(d);
      added.push(d);
    });

    state.history.push({ a: state.a, b: state.b, oldA, oldB, dowels: added,
                         params, positions: res.positions });
    state.lastPegs = res.positions;
    addGenRings(res);
    showResult(res, params, performance.now() - t0);
    $('#btnExport').disabled = false;
    $('#btnExportFbx').disabled = false;
    $('#btnUndo').disabled = false;
    $('#btnGenerate').disabled = true;
    $('#btnNextJoint').classList.remove('hidden');
    $('#viewTools').classList.remove('hidden');
    setPlaceMode('auto');
    setIsolate(true);
    setXray(true);
    setExplode(true);
    focusOnInterface(1.3);
    clearAutoPreview();
    clearCutPreview();
    updateHistoryUI();
    $('#selectionHud').innerHTML =
      `<b class="a">A ${esc(state.a.name)}</b> ↔ <b class="b">B ${esc(state.b.name)}</b><br>` +
      `接触点 <b>${state.info.count}</b> · 平面度 RMS <b>${state.info.rms.toFixed(2)} mm</b> · 面积 <b>${state.info.area.toFixed(0)} mm²</b><br>` +
      (res.cutApplied
        ? `<span style="color:#9fe0ff">已平面切割 ${res.cutArea} mm² · 间隙 ${res.clearance} mm</span>`
        : res.overlapBefore > 0.5
          ? `<span style="color:#8ee6a8">已消除互嵌 ${res.overlapBefore.toFixed(1)} mm³ · 间隙 ${res.clearance} mm</span>`
          : `<span style="color:#8ee6a8">接口贴合</span>`);
    toast(`第 ${state.history.length} 组完成：${res.count} 根销钉`, 'ok');
  } catch (e) {
    console.error(e);
    // 生成前已经回退了旧结果；失败时用上一组参数重建，避免“改个参数就丢结果”
    if (prev && state.a && state.b && state.info) {
      try {
        const rparams = { ...prev.params, positions: prev.positions };
        const rres = generate(state.a, state.b, state.info, rparams);
        const oldA = state.a.geometry, oldB = state.b.geometry;
        state.a.geometry = rres.geoA;
        state.b.geometry = rres.geoB;
        const added = [];
        rres.dowelGeos.forEach((g, i) => {
          const d = new THREE.Mesh(g, matDowel.clone());
          d.name = `销钉 ${i + 1}`;
          d.userData.isDowel = true;
          d.userData.pair = [state.a, state.b];
          scene.add(d);
          state.dowels.push(d);
          added.push(d);
        });
        state.history.push({ a: state.a, b: state.b, oldA, oldB, dowels: added,
          params: rparams, positions: rres.positions });
        state.lastPegs = rres.positions;
        addGenRings(rres);
        updateHistoryUI();
        showResult(rres, rparams, 0);
        toast('这次生成失败，已恢复到上一次的结果', 'err');
        $('#btnGenerate').disabled = false;
        return;
      } catch (e2) {
        console.error('回退上一次结果也失败', e2);
      }
    }
    toast(e.message || '生成失败', 'err');
    $('#btnGenerate').disabled = false;
  } finally {
    state.busy = false;
    setLoading(false);
  }
}

function gapText(g) {
  if (Math.abs(g) < 0.25) return '贴合';
  return g > 0 ? `有缝 ${g.toFixed(2)} mm` : `互穿 ${Math.abs(g).toFixed(2)} mm`;
}

function showResult(res, params, ms) {
  const trisA = res.geoA.index.count / 3;
  const trisB = res.geoB.index.count / 3;
  const card = $('#resultCard');
  card.classList.remove('hidden');
  $('#resultBadge').textContent = `第 ${state.history.length} 组`;
  const typeName = { plug: '插销', dowel: '销钉' }[params.type] || '销钉';
  const shapeName = { circle: '圆', square: '方', hex: '六边', triangle: '三角' }[params.shape];
  const styleName = { prism: '棱柱', frustum: '锥台' }[params.style];
  $('#resultBody').innerHTML = `
    <div><span class="k">结构</span> <span class="v">${typeName} · ${styleName} · ${shapeName}</span></div>
    <div><span class="k">销钉</span> <span class="v">Ø${params.size} × ${res.count} 根</span></div>
    <div><span class="k">孔径</span> <span class="v">Ø${(params.size + params.sizeTol).toFixed(2)}（销径 + ${params.sizeTol}）</span></div>
    ${res.stats && res.stats.length ? `<div><span class="k">孔深</span> <span class="v">A ${res.stats.map(s2 => s2.holeA.toFixed(1)).join(' / ')} · B ${res.stats.map(s2 => s2.holeB.toFixed(1)).join(' / ')} mm</span></div>
    <div><span class="k">销长</span> <span class="v">${res.stats.map(s2 => s2.pegLen.toFixed(1)).join(' / ')} mm</span></div>
    <div><span class="k">接口</span> <span class="v">${res.stats.map(s2 => gapText(s2.gap)).join(' / ')}</span></div>` : ''}
    <div><span class="k">A</span> <span class="v">${esc(state.a.name)} · ${fmtTris(trisA)}面</span></div>
    <div><span class="k">B</span> <span class="v">${esc(state.b.name)} · ${fmtTris(trisB)}面</span></div>
    ${res.dowelGeos.length ? `<div><span class="k">独立销钉</span> <span class="v">本组 ${res.dowelGeos.length} 个 · 累计 ${state.dowels.length} 个</span></div>` : ''}

    ${res.stats && res.stats.some(s2 => s2.limited) ? `<div class="bad">部分位置材料不够深，孔深已自动收到材料允许值。</div>` : ''}
    ${res.cutApplied ? `<div class="ok">平面切割：两边已切成平面（约 ${res.cutArea} mm²），留 ${res.clearance} mm 间隙。</div>` : ''}
    ${!res.cutApplied && res.overlapBefore > 0.5 ? `<div class="ok">已消除互嵌 ${res.overlapBefore.toFixed(1)} mm³（${res.clearance} mm 间隙），切面现在能对插。</div>` : ''}
    <div><span class="k">进度</span> <span class="v">已完成 ${state.history.length} 组 / 共 ${state.history.reduce((s, h) => s + h.positions.length, 0)} 根</span></div>
    <div><span class="k">耗时</span> <span class="v">${(ms / 1000).toFixed(2)} s</span></div>
    <div class="ok">网格已闭合；视图已分离显示，点右上「合拢」恢复。</div>`;
  setTimeout(() => { const p = $('#panel'); if (p) p.scrollTop = p.scrollHeight; }, 80);
}

/* ---------------------------------------------------------------- 撤销 / 导出 */
function restoreGroup(h) {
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
}

$('#btnUndo').addEventListener('click', () => {
  const h = state.history.pop();
  if (!h) return;
  restoreGroup(h);
  state.lastPegs = state.history.length ? state.history[state.history.length - 1].positions : [];
  resetView();
  $('#resultCard').classList.add('hidden');
  $('#btnNextJoint').classList.add('hidden');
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
    `<div class="history-row"><span>${i + 1}. ${esc(h.a.name)} ↔ ${esc(h.b.name)}</span><b>${h.positions.length} 根</b></div>`
  ).join('');
  $('#btnUndo').disabled = state.history.length === 0;
  $('#btnExport').disabled = state.history.length === 0;
  $('#btnExportFbx').disabled = state.history.length === 0;
  const b3 = $('#btnExport3mf'); if (b3) b3.disabled = state.history.length === 0;
  const ec = $('#exportCard');
  if (ec) ec.classList.toggle('hidden', state.history.length === 0);
}

async function buildFBX() {
  const scope = ($('#exportScope') && $('#exportScope').value) || 'all';
  const exportParts = (scope === 'changed') ? changedParts() : state.parts;
  const root = new THREE.Group();
  root.name = 'DowelResult';
  for (const p of exportParts) {
    const m = new THREE.Mesh(p.geometry, p.material.clone());
    m.name = p.name;
    root.add(m);
  }
  for (const d of state.dowels) {
    const m = new THREE.Mesh(d.geometry, d.material.clone());
    m.name = d.name.replace(/\s+/g, '_');
    root.add(m);
  }
  const bytes = new FBXExporter().parseSync(root, {
    axisUp: 'Z', axisForward: 'Y', unitScale: 100,
  });
  return new Blob([bytes], { type: 'application/octet-stream' });
}

function meshToSTL(mesh) {
  const geo = mesh.geometry;
  const pos = geo.attributes.position.array;
  const idx = geo.index.array;
  const triCount = idx.length / 3;
  const buffer = new ArrayBuffer(84 + triCount * 50);
  const dv = new DataView(buffer);
  dv.setUint32(80, triCount, true);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), n = new THREE.Vector3();
  let off = 84;
  for (let i = 0; i < triCount; i++) {
    a.fromArray(pos, idx[i * 3] * 3);
    b.fromArray(pos, idx[i * 3 + 1] * 3);
    c.fromArray(pos, idx[i * 3 + 2] * 3);
    ab.subVectors(b, a); ac.subVectors(c, a); n.crossVectors(ab, ac).normalize();
    dv.setFloat32(off, n.x, true); dv.setFloat32(off + 4, n.y, true); dv.setFloat32(off + 8, n.z, true);
    dv.setFloat32(off + 12, a.x, true); dv.setFloat32(off + 16, a.y, true); dv.setFloat32(off + 20, a.z, true);
    dv.setFloat32(off + 24, b.x, true); dv.setFloat32(off + 28, b.y, true); dv.setFloat32(off + 32, b.z, true);
    dv.setFloat32(off + 36, c.x, true); dv.setFloat32(off + 40, c.y, true); dv.setFloat32(off + 44, c.z, true);
    dv.setUint16(off + 48, 0, true);
    off += 50;
  }
  return buffer;
}

function safeName(s) {
  return s.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
}

async function buildZip() {
  const zip = new JSZip();
  const folder = zip.folder('parts');
  const manifest = { app: 'Dowel Studio', date: new Date().toISOString(), params: getParams(), parts: [], dowels: [] };
  const scope = ($('#exportScope') && $('#exportScope').value) || 'all';
  const exportParts = (scope === 'changed') ? changedParts() : state.parts;
  for (const p of exportParts) {
    const name = safeName(p.name) + '.stl';
    folder.file(name, meshToSTL(p));
    manifest.parts.push({ name: p.name, file: name, tris: p.geometry.index.count / 3 });
  }
  state.dowels.forEach((d, i) => {
    const name = `dowel_${i + 1}.stl`;
    folder.file(name, meshToSTL(d));
    manifest.dowels.push({ file: name });
  });
  if (state.info) manifest.interface = { points: state.info.count, rms: state.info.rms, area: state.info.area };
  zip.file('report.json', JSON.stringify(manifest, null, 2));
  return await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
}

$('#btnExportFbx').addEventListener('click', async () => {
  if (!state.parts.length) return;
  setLoading(true, '生成 FBX…');
  await new Promise(r => setTimeout(r, 30));
  try {
    const blob = await buildFBX();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'dowel_result.fbx';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('已导出 FBX（零件分开、原位）', 'ok');
  } catch (e) {
    console.error(e);
    toast('导出 FBX 失败：' + e.message, 'err');
  } finally {
    setLoading(false);
  }
});

$('#btnExport3mf').addEventListener('click', async () => {
  if (!state.parts.length) return;
  setLoading(true, '打包 3MF…');
  await new Promise(r => setTimeout(r, 30));
  try {
    const scope = ($('#exportScope') && $('#exportScope').value) || 'all';
    const list = (scope === 'changed') ? changedParts() : state.parts;
    const parts = list.map(p => ({ name: p.name, geometry: p.geometry }));
    state.dowels.forEach((d, i) => parts.push({ name: `dowel_${i + 1}`, geometry: d.geometry }));
    const tris = parts.reduce((s2, p) => s2 + p.geometry.index.count / 3, 0);
    if (tris > 1200000) {
      toast(`这次要写 ${(tris / 1e6).toFixed(1)}M 面，文件会很大；切片软件可能吃不消，建议导出范围选「仅修改的零件」`, 'err');
      await new Promise(r => setTimeout(r, 600));
    }
    const { blob } = await build3MF(parts, state.palette, (m) => setLoading(true, m), {
      assembly: $('#exportAssembly') ? $('#exportAssembly').checked : true,
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'dowel_result.3mf';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('已导出 3MF（保留颜色）', 'ok');
  } catch (e) {
    console.error(e);
    toast('导出 3MF 失败：' + e.message, 'err');
  } finally {
    setLoading(false);
  }
});

$('#btnExport').addEventListener('click', async () => {
  if (!state.parts.length) return;
  setLoading(true, '打包 STL…');
  try {
    const blob = await buildZip();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'dowel_result.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast('已导出 ZIP（STL + report.json）', 'ok');
  } catch (e) {
    console.error(e);
    toast('导出失败：' + e.message, 'err');
  } finally {
    setLoading(false);
  }
});

/* ---------------------------------------------------------------- 交互绑定 */
$('#btnPick').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', (e) => {
  loadFiles(Array.from(e.target.files));
  e.target.value = '';
});

const dropCard = $('#dropCard');
['dragenter', 'dragover'].forEach(t => dropCard.addEventListener(t, (e) => {
  e.preventDefault(); dropCard.classList.add('hot');
}));
['dragleave', 'drop'].forEach(t => dropCard.addEventListener(t, (e) => {
  e.preventDefault(); dropCard.classList.remove('hot');
}));
dropCard.addEventListener('drop', (e) => {
  e.preventDefault();
  loadFiles(Array.from(e.dataTransfer.files));
});

let dragDepth = 0;
// 左右键不再承担选择语义，顺手把浏览器右键菜单挡掉（输入框保留，方便粘贴）
document.addEventListener('contextmenu', (e) => {
  if (e.target.closest && e.target.closest('input, textarea, select')) return;
  if (e.target.closest && e.target.closest('#app')) e.preventDefault();
});
window.addEventListener('dragenter', (e) => {
  e.preventDefault(); dragDepth++; $('#dropOverlay').classList.remove('hidden');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragleave', (e) => {
  dragDepth--; if (dragDepth <= 0) { dragDepth = 0; $('#dropOverlay').classList.add('hidden'); }
});
window.addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; $('#dropOverlay').classList.add('hidden');
  if (e.dataTransfer.files.length) loadFiles(Array.from(e.dataTransfer.files));
});

function applyCutMode(mode) {
  state.cutMode = mode;
  document.querySelectorAll('#cutGroup button').forEach(b => b.classList.toggle('on', b.dataset.cut === mode));
  $('#cutPanel').classList.toggle('hidden', mode !== 'plane');
  const cf = $('#clearFit');
  if (cf) {
    cf.disabled = mode === 'plane';
    const lab = cf.closest('label');
    if (lab) lab.style.opacity = mode === 'plane' ? '.45' : '1';
  }
  updateCutPreview();
  refreshMarkers();
  scheduleAutoPreview();
  scheduleCutPreview();
}
document.querySelectorAll('#cutGroup button').forEach(btn => {
  btn.addEventListener('click', () => {
    applyCutMode(btn.dataset.cut);
    if (state.cutMode === 'plane') toast('平面切割：两边会变成平面，可用滑块微调');
  });
});
['#cutSize', '#cutTiltU', '#cutTiltV', '#cutOffset'].forEach(sel => {
  const el = $(sel);
  if (!el) return;
  el.addEventListener('input', () => {
    $('#cutSizeVal').textContent = $('#cutSize').value + ' mm';
    $('#cutTiltUVal').textContent = $('#cutTiltU').value + '°';
    $('#cutTiltVVal').textContent = $('#cutTiltV').value + '°';
    $('#cutOffsetVal').textContent = parseFloat($('#cutOffset').value).toFixed(1) + ' mm';
  updateCutPreview();
  refreshMarkers();
  scheduleAutoPreview();
  scheduleCutPreview();
});
});

document.querySelectorAll('#placeGroup button').forEach(btn => {
  btn.addEventListener('click', () => setPlaceMode(btn.dataset.place));
});
$('#btnClearManual').addEventListener('click', () => { clearManual(); toast('已清空手动销钉'); });
$('#btnExplode').addEventListener('click', () => setExplode(!state.exploded));
$('#btnXray').addEventListener('click', () => setXray(!state.xray));
$('#btnSection').addEventListener('click', () => {
  setSection(!state.section);
  toast(state.section ? '剖面：转动视角看销钉插到哪' : '已退出剖面');
});
$('#btnIsolate').addEventListener('click', () => {
  setIsolate(!state.isolate);
  toast(state.isolate ? '只显示 A / B' : '显示全部零件');
});
$('#isolateBox').addEventListener('change', (e) => setIsolate(e.target.checked));

document.querySelectorAll('#typeGroup button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#typeGroup button').forEach(b => b.classList.remove('on'));
    btn.classList.add('on');
    updateParamNote(btn.dataset.type);
    scheduleAutoPreview();
  });
});

function updateFitNote() {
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

function updateParamNote(type) {
  const notes = {
    plug: '插销：销长在 B 上，只给 A 挖孔；适合只改一侧的场合。',
    dowel: '销钉：两件各挖一个盲孔，另生成独立销钉（推荐，销钉可卧打）。',
  };
  $('#paramNote').textContent = notes[type] || notes.dowel;
}
updateParamNote('dowel');
['#size', '#sizeTol', '#depth', '#depthTol'].forEach(sel => {
  $(sel).addEventListener('input', () => { updateFitNote(); refreshMarkers(); scheduleAutoPreview(); });
});
['#shape', '#style'].forEach(sel => {
  $(sel).addEventListener('change', () => { refreshMarkers(); scheduleAutoPreview(); });
});

$('#clearFit')?.addEventListener('change', () => scheduleCutPreview());
$('#carveSide')?.addEventListener('change', () => scheduleCutPreview());
$('#clearance')?.addEventListener('input', () => scheduleCutPreview());
$('#cutPrevBox')?.addEventListener('change', (e) => {
  if (e.target.checked) scheduleCutPreview(60);
  else clearCutPreview();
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
}

document.querySelectorAll('#gizmoMode button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#gizmoMode button').forEach(b => b.classList.remove('on'));
    btn.classList.add('on');
    transform.setMode(btn.dataset.mode);
    transform.setSpace('local');
    transform.showX = true; transform.showY = true; transform.showZ = true;
  });
});
$('#btnSplitStart').addEventListener('click', () => {
  const mesh = state.a || (state.parts.length === 1 ? state.parts[0] : null);
  if (!mesh) { toast('先在 3D 里点一个要切开的零件', 'err'); return; }
  setStep(2);
  enterSplit(mesh);
});
$('#btnSplitOk').addEventListener('click', confirmSplit);
$('#btnLasso').addEventListener('click', startLasso);
$('#splitPos').addEventListener('input', (e) => {
  if (!state.split.mesh) return;
  const d = parseFloat(e.target.value) || 0;
  $('#splitPosVal').textContent = d.toFixed(1) + ' mm';
  splitPlane.position.copy(state.split.basePos).addScaledVector(state.split.baseNormal, d);
  syncSplit();
});
$('#splitRot').addEventListener('input', (e) => {
  if (!state.split.mesh) return;
  const deg = parseFloat(e.target.value) || 0;
  $('#splitRotVal').textContent = deg + '°';
  splitPlane.quaternion.copy(state.split.baseQuat);
  splitPlane.rotateX(THREE.MathUtils.degToRad(deg));
  syncSplit();
});
$('#splitSize').addEventListener('input', (e) => {
  if (!state.split.mesh) return;
  const v = parseFloat(e.target.value) || 20;
  $('#splitSizeVal').textContent = v + ' mm';
  splitPlane.scale.set(v, v, 1);
  syncSplit();
});
$('#btnSplitCancel').addEventListener('click', () => { exitSplit(); toast('已取消切割'); });
$('#btnSplitFlip').addEventListener('click', () => {
  if (!state.split.mesh) return;
  splitPlane.rotateY(Math.PI);
  syncSplit();
});

document.querySelectorAll('#stepper .step').forEach(btn => {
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
  unlockStep(4);
  setStep(4);
});
$('#btnNextJoint').addEventListener('click', () => {
  state.a = null;
  state.b = null;
  afterSelection();
  setStep(2);
  frameModel();
  $('#btnNextJoint').classList.add('hidden');
  toast('选下一对零件，继续加销钉');
});
function buildPlan() {
  if (!(state.a && state.b && state.info)) return null;
  const params = getParams();
  return {
    app: 'Dowel Studio', savedAt: new Date().toISOString(),
    a: state.a.name, b: state.b.name,
    params,
    interface: { points: state.info.count, rms: +state.info.rms.toFixed(3), area: +state.info.area.toFixed(1) },
    mode: state.placeMode,
    positions: state.placeMode === 'manual'
      ? state.manual.map(p => p.toArray().map(v => +v.toFixed(3)))
      : [state.info.center.toArray().map(v => +v.toFixed(3))],
  };
}

$('#btnSavePlan').addEventListener('click', () => {
  const plan = buildPlan();
  if (!plan) { toast('先选好两个零件', 'err'); return; }
  const blob = new Blob([JSON.stringify(plan, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `dowel_plan_${safeName(plan.a)}_${safeName(plan.b)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast(`布点已保存：${plan.positions.length} 根`, 'ok');
});

$('#btnAnalyze').addEventListener('click', () => {
  if (state.a && state.b) analyze();
  else toast('先选两个零件：点一个，Shift 点另一个', 'err');
});
$('#btnGenerate').addEventListener('click', doGenerate);

function updateStats() {
  const tris = totalTris();
  $('#stats').innerHTML = `${state.parts.length} 件 · ${fmtTris(tris)}面` +
    (state.dowels.length ? ` · ${state.dowels.length} 销` : '');
}

/* ---------------------------------------------------------------- 初始化 */
(async () => {
  try {
    await initManifold();
    $('#fileInfo').textContent = '就绪 · 拖入模型开始';
  } catch (e) {
    console.error(e);
    toast('几何内核加载失败：' + e.message, 'err');
  }
})();

// 测试接口
window.__dowel = {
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
  setIsolate,
  setStep,
  unlockStep,
  get stepInfo() { return { step: state.step, max: state.maxStep }; },
  get overlap() { return state.overlap; },
  setCut: applyCutMode,
  enterSplit, exitSplit, confirmSplit,
  startLasso, finishLasso,
  camera,
  findVisiblePoint(name) {
    const p = state.parts.find(x => x.name === name);
    if (!p) return null;
    const r = canvas.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    const v = new THREE.Vector2();
    for (let gy = 0.15; gy <= 0.85; gy += 0.1) {
      for (let gx = 0.15; gx <= 0.85; gx += 0.1) {
        const cx = r.left + r.width * gx, cy = r.top + r.height * gy;
        v.set((gx * 2 - 1), -(gy * 2 - 1));
        ray.setFromCamera(v, camera);
        const hits = ray.intersectObjects(state.parts, false).filter(h => h.object.visible);
        if (hits.length && hits[0].object === p) return { x: cx, y: cy };
      }
    }
    return null;
  },
  screenOfPart(name) {
    const p = state.parts.find(x => x.name === name);
    if (!p) return null;
    const box = new THREE.Box3().setFromObject(p);
    const c = box.getCenter(new THREE.Vector3()).project(camera);
    const r = canvas.getBoundingClientRect();
    return { x: (c.x * 0.5 + 0.5) * r.width + r.left, y: (-c.y * 0.5 + 0.5) * r.height + r.top };
  },
  get lassoState() { return { active: lasso.active, pts: lasso.pts.length }; },
  get cameraDir() {
    const d = new THREE.Vector3();
    camera.getWorldDirection(d);
    return d.toArray().map(v => +v.toFixed(4));
  },
  get gizmoState() {
    return {
      space: transform.space, mode: transform.mode, enabled: transform.enabled,
      showX: transform.showX, showY: transform.showY, showZ: transform.showZ,
      controls: controls.enabled,
    };
  },
  get autoPreview() {
    return {
      visible: ghost.visible,
      pos: ghost.position.toArray().map(v => +v.toFixed(2)),
      scale: ghost.scale.toArray().map(v => +v.toFixed(3)),
      color: '#' + ghost.material.color.getHexString(),
      note: ($('#autoPreviewNote') && $('#autoPreviewNote').textContent) || '',
    };
  },
  get cutPreview() {
    return {
      meshes: state.cutPreviewMeshes.length,
      legend: ($('#cutLegend') && $('#cutLegend').textContent) || '',
      visible: !!($('#cutLegend') && !$('#cutLegend').classList.contains('hidden')),
    };
  },
  measureCurrentOverlap() {
    if (!state.a || !state.b) return null;
    return measureOverlap(state.a, state.b);
  },
  async debugExport3mf(assembly = true, filename = 'debug_export.3mf') {
    const list = state.parts.map(p => ({ name: p.name, geometry: p.geometry }));
    state.dowels.forEach((d, i) => list.push({ name: `dowel_${i + 1}`, geometry: d.geometry }));
    const res = await build3MF(list, state.palette, () => {}, { assembly });
    const url = URL.createObjectURL(res.blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return { size: res.blob.size, objects: res.objects, assembly: res.assembly, paint: res.paint };
  },
  async debugBuild3mf(assembly = true) {
    const list = state.parts.map(p => ({ name: p.name, geometry: p.geometry }));
    state.dowels.forEach((d, i) => list.push({ name: `dowel_${i + 1}`, geometry: d.geometry }));
    const res = await build3MF(list, state.palette, () => {}, { assembly });
    const zip = await JSZip.loadAsync(await res.blob.arrayBuffer());
    const xml = await zip.file('3D/3dmodel.model').async('string');
    const ms = zip.file('Metadata/model_settings.config')
      ? await zip.file('Metadata/model_settings.config').async('string') : '';
    return {
      size: res.blob.size, paint: res.paint, objects: res.objects,
      assembly: res.assembly, palette: res.palette,
      counts: {
        paint: (xml.match(/paint_color=/g) || []).length,
        base: (xml.match(/<base /g) || []).length,
        components: (xml.match(/<component /g) || []).length,
        items: (xml.match(/<item /g) || []).length,
        p1: (xml.match(/ p1="/g) || []).length,
      },
      head: xml.slice(0, 220),
      msHead: ms.slice(0, 320),
    };
  },
  lassoSelect(poly) {
    if (!state.split.mesh) { toast('先进入整件切割', 'err'); return; }
    lasso.pts = poly.map(p => ({ x: p[0], y: p[1] }));
    finishLasso();
  },
  get splitInfo() {
    return state.split.mesh ? {
      mesh: state.split.mesh.name,
      normal: state.split.normal.toArray().map(v => +v.toFixed(3)),
      point: state.split.point.toArray().map(v => +v.toFixed(2)),
      size: +state.split.size.toFixed(1),
    } : null;
  },
  moveSplitAlongNormal(d) {
    if (!state.split.mesh) return;
    splitPlane.position.addScaledVector(state.split.normal, d);
    syncSplit();
  },
  splitHandleScreen(offset = 10) {
    if (!state.split.mesh) return null;
    const r = canvas.getBoundingClientRect();
    const toS = (v) => {
      const p = v.clone().project(camera);
      return { x: (p.x * 0.5 + 0.5) * r.width + r.left, y: (-p.y * 0.5 + 0.5) * r.height + r.top };
    };
    return {
      center: toS(splitPlane.position.clone()),
      tip: toS(splitPlane.position.clone().addScaledVector(state.split.normal, offset)),
    };
  },
  rotateSplit(axis, deg) {
    if (!state.split.mesh) return;
    splitPlane.rotateOnAxis(new THREE.Vector3(...axis).normalize(), THREE.MathUtils.degToRad(deg));
    syncSplit();
  },
  scaleSplit(v) {
    if (!state.split.mesh) return;
    splitPlane.scale.set(v, v, 1);
    syncSplit();
  },
  setCutParam(k, v) {
    const el = $('#' + k);
    if (el) { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }
  },
  setSection,
  planAtUV(du, dv) {
    const { center, u, v } = state.info;
    return planAt(center.clone().addScaledVector(u, du).addScaledVector(v, dv));
  },
  get hoverInfo() { return { mode: state.placeMode, ghost: ghost.visible, hover: !!state.hoverPoint, isolate: state.isolate, xray: state.xray, visible: state.parts.filter(p => p.visible).length }; },
  selectByName(name, asB = false) {
    const p = state.parts.find(x => x.name === name);
    if (!p) return false;
    if (asB) selectB(p); else selectA(p);
    return true;
  },
  generate: doGenerate,
  loadFiles,
  params: getParams,
  buildZip,
  buildFBX,
  async build3MFBlob() {
    const parts = changedParts().map(p => ({ name: p.name, geometry: p.geometry }));
    state.dowels.forEach((d, i) => parts.push({ name: `dowel_${i + 1}`, geometry: d.geometry }));
    const out = await build3MF(parts, state.palette, () => {});
    return out.blob;
  },
  buildPlan,
};
