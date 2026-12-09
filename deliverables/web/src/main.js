import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import JSZip from 'jszip';
import { FBXExporter } from '@comfyorg/fbx-exporter-three';
import { build3MF } from './export3mf.js';
import { parseFiles } from './loaders.js';
/* v2.14 阶段 4：纯函数层抽出（颜色 / 字符串 / 下载），模块内不得依赖 UI 状态 */
import { COL_A, COL_A_EM, COL_B, COL_B_EM, COL_CUT } from './core/colors.js';
import { badgeHtml, roleLabel, roleName } from './ui/semantic.js';
import { exportStem as stemOf, safeName, fmtTris } from './core/text.js';
import { saveBlob } from './io/download.js';
import { createState, resetModelFields } from './workflow/state.js';
import { createRefresher } from './workflow/refresh.js';
/* v2.17 阶段 4 第三刀：布点模块 —— 决策与话术先搬出去，渲染留在 main.js */
import { previewPlanOf } from './pins/propose.js';
import { previewNote } from './pins/notes.js';
/* v2.18 阶段 4 第三刀：切割模块 —— 手势几何与采纳阈值，渲染与相机留在 main.js */
import { minEnclosingCircle, thinStrokes, verticalNormal, pickSign } from './cutting/gesture.js';
import { acceptSectionRadius, acceptRefinedRadius, adoptSectionNormal, suggestGrowRadius } from './cutting/decide.js';
/* v2.22 阶段 5 第三刀：键盘焦点与读屏播报 —— 浮层把 Tab 圈住，提示发一个声音 */
import { trapFocus } from './ui/focus.js';
import { announce } from './ui/live.js';
/* v2.19 阶段 4 第三刀：历史模块 —— 撤销只做决策，释放仍在 main.js（见 workflow/joints.js 开头的 C3） */
import { makeJoint, totalPegs, lastPositions, findPairIndex, rollbackPair,
  recordsTouching, planRestore, snapshotGeometries, changedParts as jointChangedParts,
  dowelsFor as jointDowelsFor, historyRowsHTML } from './workflow/joints.js';
/* v2.24 阶段 6 第一刀：关节清单 —— history 翻译成「人看的一张表」，状态/汇总只在这里算 */
import { nextJointId, statusFromResult, stampJoint, jointRows, jointSummary,
  summaryLine, sortRows, toggleDisabled, plainParams, JOINT_STATUS_TEXT } from './workflow/joint_list.js';
/* v2.25 阶段 6 第二刀：多位置自动布点 —— 贪心最远点，间距不够就说原因 */
/* v2.26 阶段 6 第三刀：项目会话 —— 只存关节与参数，几何重放；恢复一律标待重算 */
import { SESSION_KEY, MAX_CHARS, snapshotSession, parseSession, sessionFits,
  restoreJoints } from './workflow/session.js';
/* v2.20 阶段 5 第一刀：动效契约 —— 时长与缓动的唯一真源，reduced-motion 在这里判 */
import { enter } from './ui/motion.js';
import { runJoint } from './boolean/client.js';
import { initManifold, analyzeContact, interfaceFromPlane, geoToManifold, NotSolidError, insidePoly, distToPoly, planPeg, planPegAt, planPegOnSurface, planPegOnCutPlane, placePegsOnCutPlane, probeCutPlane, straddleOk, localNormalAt, placePegs, bvhOf, measureOverlap, cutNormal, splitLocal, previewSplit, cutOutline, shapeAxes, fitCutterToPoints, refineCutterBySection, refineCutterFromSection, planeSegments, sectionContours, clearManifoldCache, KERF_MIN, cutterFromRing, ringCirclePoints, outlineStats, sectionContourCount, probeAxis, carveStraightWall, carveByNeed, assemblyCheck, autoCutSize, plugSilhouette } from './geom.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/* 主状态：字段清单、初始值与换模型时的复位都在 workflow/state.js（v2.15 阶段 4 第二刀） */
const state = createState();

/* 界面刷新契约（v2.16）：改完 state 不要直接挨个调 updateXxx()，标脏再统一 flush。
 * 「标了谁、按什么顺序刷」在 workflow/refresh.js 里写死，顺序不再靠记。
 * 这里只负责把刷新项接到真实函数上 —— 键名必须与 REFRESH_ORDER 一致，拼错立即报错。 */
const refresh = createRefresher({
  colors: updateColors,
  markers: refreshMarkers,
  parts: renderParts,
  slots: renderSlots,
  multiFit: renderMultiFit,
  stats: updateStats,
  interface: renderInterfaceInfo,
  assembly: updateAssemblyNote,
  manual: updateManualUI,
  history: updateHistoryUI,
  splitUndo: updateSplitUndoButton,
  stepButtons: updateStepButtons,
});

/* ---------------------------------------------------------------- 本机偏好 */
const PREF_KEY = 'dowel.ui.prefs';
const prefs = Object.assign(
  { guideClosed: false, advOpen: false, exportScope: 'all', xray: true, panelCollapsed: false },
  (() => { try { return JSON.parse(localStorage.getItem(PREF_KEY) || '{}'); } catch (e) { return {}; } })()
);
function savePrefs() {
  try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch (e) { /* 隐私模式忽略 */ }
}
state.xrayPref = true;   // 每次导入默认透视，便于看到内部接口

/* ---------------------------------------------------------------- 场景 */
const canvas = $('#c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
/* 像素比自适应：默认 1.5，重负载降到 1.0，流畅时缓慢回升（滞回，避免抖动） */
let dprCap = Math.min(window.devicePixelRatio || 1, 1.5);
renderer.setPixelRatio(dprCap);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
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

scene.add(new THREE.HemisphereLight(0xffffff, 0xb9c2cd, 0.95));
const key = new THREE.DirectionalLight(0xffffff, 1.15);
key.position.set(1, -1.2, 1.6);
scene.add(key);
const fill = new THREE.DirectionalLight(0xffffff, 0.35);
fill.position.set(-1, 0.8, -0.6);
scene.add(fill);

const baseMat = new THREE.MeshStandardMaterial({ color: 0x9aa4b2, roughness: 0.82, metalness: 0.06 });
/* A 红 / B 蓝 / 切割琥珀：语义冻结，真源在 core/colors.js（v2.14 抽出） */
const matDowel = new THREE.MeshStandardMaterial({ color: 0xf2c14e, roughness: 0.5, metalness: 0.2 });

let grid = null;
const clipPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);

// 手动布点：预览销钉 + 已放置标记
const ghost = new THREE.Mesh(
  new THREE.CylinderGeometry(1, 1, 1, 24),
  new THREE.MeshBasicMaterial({ color: 0xF2C14E, transparent: true, opacity: 0.85, depthTest: false, flatShading: true })
);
ghost.visible = false;
ghost.renderOrder = 1500;   // 必须压在切削高亮（900）和孔环（1002）上面，否则会被红色体积盖住
scene.add(ghost);

const SEGS = { circle: 32, square: 4, hex: 6, triangle: 3 };
const prevGeoCache = new Map();
function previewGeo(shape, style, plug = false) {
  const key = shape + '|' + style + '|' + plug;
  let g = prevGeoCache.get(key);
  if (!g) {
    const seg = SEGS[shape] || 32;
    const profile = plug
      ? [[style === 'frustum' ? 0.72 : 1, -0.5], [1, 0.5]]
      : style === 'frustum' ? [[0.78, -0.5], [1, 0], [0.78, 0.5]]
        : [[0.72, -0.5], [1, -0.45], [1, 0.45], [0.72, 0.5]];
    const points = [[0, -0.5], ...profile, [0, 0.5]].map(([r, z]) => new THREE.Vector2(r, z));
    g = new THREE.LatheGeometry(points, seg, Math.PI / 2).rotateX(Math.PI / 2);
    prevGeoCache.set(key, g);
  }
  return g;
}
/* 切刀：圆盘（可拖动的手柄对象）+ 白色边环 + 作用范围笼 + 切面交线 + 红色锯缝预览 */
const splitDisc = new THREE.Mesh(
  new THREE.CircleGeometry(1, 72),
  new THREE.MeshBasicMaterial({ color: COL_CUT, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthTest: false })
);
splitDisc.visible = false;
splitDisc.renderOrder = 994;
scene.add(splitDisc);

const circlePts = [];
for (let i = 0; i < 72; i++) {
  const a = i / 72 * Math.PI * 2;
  circlePts.push(new THREE.Vector3(Math.cos(a), Math.sin(a), 0));
}
const splitRing = new THREE.LineLoop(
  new THREE.BufferGeometry().setFromPoints(circlePts),
  new THREE.LineBasicMaterial({ color: COL_CUT, transparent: true, opacity: 0.95, depthTest: false })
);
splitRing.visible = false;
splitRing.renderOrder = 996;
scene.add(splitRing);

// 作用范围笼：沿法线方向的一根圆柱线框，直观表达「只有这根柱子里的材料会被锯」
const zoneGeo = new THREE.CylinderGeometry(1, 1, 2, 16, 1, true);
zoneGeo.rotateX(Math.PI / 2);   // 轴向改成 Z（= 切面法线）
const splitZone = new THREE.LineSegments(
  new THREE.EdgesGeometry(zoneGeo),
  new THREE.LineBasicMaterial({ color: 0x9aa3af, transparent: true, opacity: 0.7, depthTest: false })
);
splitZone.visible = false;
splitZone.renderOrder = 993;
scene.add(splitZone);

/* 切面形状：圆 / 正方形 / 六边形。
   正方形按「半宽 = 半径」画（角落在 ±1），与几何层用立方体切刀一致；
   圆与六边形按外接圆半径 1 画，也与几何层的圆柱一致。 */
function shapePolygon(shape) {
  const pts = [];
  if (shape === 'square') {
    const k = 1;
    pts.push([k, k], [-k, k], [-k, -k], [k, -k]);
  } else if (shape === 'hex') {
    for (let i = 0; i < 6; i++) {
      const a = Math.PI / 6 + i * Math.PI / 3;   // 平顶，切出来像扳手那种六边形
      pts.push([Math.cos(a), Math.sin(a)]);
    }
  } else {
    for (let i = 0; i < 72; i++) {
      const a = i / 72 * Math.PI * 2;
      pts.push([Math.cos(a), Math.sin(a)]);
    }
  }
  return pts;
}

function shapeDiscGeometry(shape) {
  const pts = shapePolygon(shape);
  const pos = [0, 0, 0];
  const idx = [];
  for (const p of pts) pos.push(p[0], p[1], 0);
  for (let i = 0; i < pts.length; i++) idx.push(0, 1 + i, 1 + (i + 1) % pts.length);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  return g;
}

function shapeZoneGeometry(shape) {
  let g;
  if (shape === 'square') g = new THREE.BoxGeometry(2, 2, 2);
  else if (shape === 'hex') g = new THREE.CylinderGeometry(1, 1, 2, 6, 1, true);
  else g = new THREE.CylinderGeometry(1, 1, 2, 16, 1, true);
  g.rotateX(Math.PI / 2);   // 轴向改成 Z（= 切面法线）
  const e = new THREE.EdgesGeometry(g);
  g.dispose();
  return e;
}

/* 切换形状时同步改三处：切面片、边环、作用范围笼 */
function updateCutShapeVisuals() {
  const shape = state.split.shape || 'disc';
  if (splitDisc.geometry) splitDisc.geometry.dispose();
  splitDisc.geometry = shapeDiscGeometry(shape);
  const pts = shapePolygon(shape).map(p => new THREE.Vector3(p[0], p[1], 0));
  if (splitRing.geometry) splitRing.geometry.dispose();
  splitRing.geometry = new THREE.BufferGeometry().setFromPoints(pts);
  if (splitZone.geometry) splitZone.geometry.dispose();
  splitZone.geometry = shapeZoneGeometry(shape);
  invalidate();
}

const splitOutline = new THREE.LineSegments(
  new THREE.BufferGeometry(),
  new THREE.LineBasicMaterial({ color: COL_CUT, transparent: true, opacity: 1, depthTest: false })
);
splitOutline.visible = false;
splitOutline.renderOrder = 998;
scene.add(splitOutline);

const kerfMat = new THREE.MeshBasicMaterial({
  color: COL_CUT, transparent: true, opacity: 0.95, depthTest: false, side: THREE.DoubleSide,
});

const transform = new TransformControls(camera, renderer.domElement);
transform.setSize(1.15);
// 局部坐标：移动箭头沿切面法线（前后），旋转圆环绕切面自身两轴
transform.setSpace('local');
transform.addEventListener('dragging-changed', (e) => { controls.enabled = !e.value; invalidate(); });
transform.addEventListener('objectChange', () => {
  touchCutter();
  if (transform.mode === 'scale') adoptScaleRadius();
  syncSplit();
  invalidate();
});
transform.addEventListener('mouseUp', () => rebaseSplit());
controls.addEventListener('change', invalidate);
scene.add(transform.getHelper());

const cutQuad = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.MeshBasicMaterial({ color: COL_CUT, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthTest: false })
);
cutQuad.visible = false;
cutQuad.renderOrder = 995;
scene.add(cutQuad);
const cutEdge = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)),
  new THREE.LineBasicMaterial({ color: COL_CUT, transparent: true, opacity: 0.9, depthTest: false })
);
cutEdge.visible = false;
cutEdge.renderOrder = 996;
scene.add(cutEdge);

const markerMat = new THREE.MeshBasicMaterial({
  color: 0xf2c14e, transparent: true, opacity: 0.38, depthTest: false, flatShading: true });
const ringGeo = new THREE.RingGeometry(0.92, 1.12, 40);

/* 按需渲染：只有场景/相机真的变了才画一帧。
   任何输入事件都置脏（拖动、滚轮、键盘），异步任务完成后显式 invalidate()。 */
let needsRender = true;
let frameCounter = 0;
let perfSamples = 0, perfTime = 0, dprCooldown = 0, lastFrameAt = 0;
function invalidate() { needsRender = true; }
['pointerdown', 'pointermove', 'wheel', 'keydown'].forEach((t) =>
  window.addEventListener(t, invalidate, { passive: true }));

function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (w === 0 || h === 0) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  invalidate();
}
window.addEventListener('resize', resize);

function animate() {
  requestAnimationFrame(animate);
  const moved = controls.update();
  if (!moved && !needsRender) return;
  needsRender = false;
  const t0 = performance.now();
  renderer.render(scene, camera);
  frameCounter++;
  const dt = performance.now() - t0;
  lastFrameAt = t0;

  /* 自适应像素比：连续高帧时间 → 降到 1.0；持续流畅且有富余 → 回升一档 */
  if (dt > 0.01) {
    perfTime += dt; perfSamples++;
    if (perfSamples >= 45) {
      const avg = perfTime / perfSamples;
      perfSamples = 0; perfTime = 0;
      if (dprCooldown > 0) dprCooldown--;
      else if (avg > 24 && dprCap > 1.0) {
        dprCap = 1.0; renderer.setPixelRatio(dprCap); resize(); dprCooldown = 6;
      } else if (avg < 12 && dprCap < Math.min(window.devicePixelRatio || 1, 1.5)) {
        dprCap = Math.min(dprCap + 0.25, Math.min(window.devicePixelRatio || 1, 1.5));
        renderer.setPixelRatio(dprCap); resize(); dprCooldown = 6;
      }
    }
  }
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
  /* v2.22：toast 只负责「看得见」，声音统一从常驻的播报区发（它在 display:none 时不进无障碍树） */
  announce(msg, { urgent: type === 'err' });
}

/* progress: null = 不确定进度；0–1 = 百分比 */
function setLoading(on, text = '处理中…', progress = null) {
  $('#loading').classList.toggle('hidden', !on);
  $('#loadingText').textContent = text;
  const bar = $('#loadBar');
  if (bar) {
    if (progress == null) {
      bar.classList.add('indeterminate');
      bar.style.width = '';
    } else {
      bar.classList.remove('indeterminate');
      bar.style.width = Math.round(Math.max(0, Math.min(1, progress)) * 100) + '%';
    }
  }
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
  clearManifoldCache();   // 释放大模型缓存的 Manifold（200 万面约占数百 MB）
  for (const r of [...state.markers, ...state.rings, ...state.genRings]) {
    if (r.parent) r.parent.remove(r);
    if (r.material) r.material.dispose();
  }
  /* 换模型：先由 joints 算出「所有快照几何」（A/B 的旧几何 + 一起让位零件的旧几何，已去重），
     再统一释放。v2.19 之前这里只放了 oldA/oldB，漏了 extras[].oldGeo —— 每做一次
     「多件一起让位」就在显存里多留一份零件几何，换模型也不回收。 */
  for (const g of snapshotGeometries(state.history)) g.dispose();
  // 切割撤销栈里保存着被替换掉的原零件几何，换模型时一起释放
  for (const rec of state.splitHistory) {
    if (rec.prev && rec.prev.geometry) rec.prev.geometry.dispose();
    if (rec.prev && rec.prev.material) rec.prev.material.dispose();
  }
  updateSplitUndoButton();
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
  /* 上面已经把旧几何全部 dispose 干净，现在才清字段。
     字段清单与初始值在 workflow/state.js，别再往这里散落字段赋值 */
  resetModelFields(state);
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
  const ii = $('#interfaceInfo');
  if (ii) { ii.className = 'fit-note'; ii.textContent = '在 3D 视图里点一个零件，再 Shift 点与它相连的那个。'; }
  const bs = $('#btnSection'); if (bs) bs.classList.remove('on');
  const be = $('#btnExplode'); if (be) be.classList.remove('on');
  const bx = $('#btnXray'); if (bx) bx.classList.remove('on');
  const bi = $('#btnIsolate'); if (bi) bi.classList.remove('on');
  setFoot('step1');
  renderSlots();
  $('#welcomeCard')?.classList.remove('hidden');
  $('#tipsCard')?.classList.remove('hidden');
  $('#dropCard')?.classList.remove('hidden');
  $('#modelSummary')?.classList.add('hidden');
  const et = $('#btnExportTop'); if (et) et.disabled = true;
  closeDrawer();
  updateHistoryUI();
  invalidate();
  if (grid) { scene.remove(grid); grid.geometry.dispose(); grid.material.dispose(); grid = null; }
}

async function loadFiles(files) {
  if (!files || !files.length || state.busy) return;
  state.busy = true;
  setLoading(true, '读取模型…', 0);
  try {
    const parts = await parseFiles(files, (msg, p) => {
      $('#loadingText').textContent = msg;
      setLoading(true, msg, typeof p === 'number' ? p : null);
    });
    /* v2.13：解析结论要落到界面上。失败的文件不能只是「拖进去没反应」。 */
    const diag = parts.diagnostics || [];
    const failed = diag.filter(d => !d.ok);
    const failText = failed.map(d => `${d.name}：${d.reason}`).slice(0, 3).join('；');
    if (!parts.length) throw new Error(failed.length ? `没能读到模型 —— ${failText}` : '没有读到可用的网格');
    clearModel();
    state.palette = parts.palette || [];
    for (const p of parts) addPart(p);
    frameModel();
    const scaleNote = parts.scaleFactor && parts.scaleFactor !== 1
      ? ` · 单位×${parts.scaleFactor}` : '';
    const fname = files.length > 1 ? `${files[0].name} 等 ${files.length} 个文件` : files[0].name;
    state.srcName = files[0].name;      // 导出时用「原名 + 销钉版」命名
    const skipNote = failed.length ? ` · 跳过 ${failed.length} 个` : '';
    $('#fileInfo').textContent = `${fname} · ${parts.length} 件 · ${fmtTris(totalTris())}面${scaleNote}${skipNote}`;
    $('#fileInfo').title = failed.length ? failed.map(d => `${d.name}：${d.reason}`).join('\n') : '';
    $('#partCount').textContent = String(parts.length);
    refresh.mark(['parts', 'stats']);
    refresh.flush();
    updateModelSummary(files, parts, scaleNote);
    $('#viewTools').classList.remove('hidden');
    $('#welcomeCard')?.classList.add('hidden');
    $('#tipsCard')?.classList.add('hidden');
    setXray(state.xrayPref);
    unlockStep(2);
    setStep(2);
    invalidate();
    /* v2.26：本机存过同一个文件的会话，就把关节挂回清单（待重算，不假装算过） */
    autoRestoreSession();
    if (failed.length) {
      toast(`已加载 ${parts.length} 个零件，跳过 ${failed.length} 个 —— ${failText}`, 'err');
    } else {
      toast(`已加载 ${parts.length} 个零件 · 现在点两个相连的零件`, 'ok');
    }
  } catch (e) {
    console.error(e);
    toast(e.message || '加载失败', 'err');
  } finally {
    state.busy = false;
    setLoading(false);
  }
}

function updateModelSummary(files, parts, scaleNote = '') {
  const box = new THREE.Box3();
  for (const p of parts) {
    if (!p.geometry.boundingBox) p.geometry.computeBoundingBox();
    box.union(p.geometry.boundingBox);
  }
  const size = box.isEmpty() ? new THREE.Vector3() : box.getSize(new THREE.Vector3());
  const set = (id, v) => { const el = $('#' + id); if (el) el.textContent = v; };
  set('modelName', files.length > 1 ? `${files[0].name} 等 ${files.length} 个` : files[0].name);
  set('modelParts', `${parts.length} 个`);
  set('modelTris', `${fmtTris(totalTris())} 面${scaleNote}`);
  set('modelBox', `${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)} mm`);
  $('#dropCard')?.classList.add('hidden');
  $('#modelSummary')?.classList.remove('hidden');
}

function totalTris() {
  return state.parts.reduce((s, p) => {
    const g = p.geometry;
    return s + (g.index ? g.index.count : g.attributes.position.count) / 3;
  }, 0);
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
  grid = new THREE.GridHelper(s, 20, 0xd5dae1, 0xe3e7ec);
  grid.rotation.x = Math.PI / 2;
  grid.material.transparent = true;
  grid.material.opacity = 0.6;
  grid.position.set(center.x, center.y, box.min.z - radius * 0.02);
  scene.add(grid);
  invalidate();
}

/* ---------------------------------------------------------------- 零件列表 */
const PART_ROW_H = 32;
let partListWired = false;

function partRowHTML(p, i) {
  const tag = p === state.a ? 'A' : p === state.b ? 'B' : String(i + 1);
  const tris = p.geometry.index ? p.geometry.index.count / 3 : 0;
  const cls = 'part-row' + (p === state.a ? ' a' : p === state.b ? ' b' : '');
  return `<div class="${cls}" data-index="${i}">
    <span class="part-tag">${tag}</span>
    <span class="part-name" title="${esc(p.name)}">${esc(p.name)}</span>
    <span class="part-tris">${fmtTris(tris)}</span>
  </div>`;
}

function wirePartList() {
  if (partListWired) return;
  partListWired = true;
  const list = $('#partList');
  if (!list) return;
  // 事件委托：100+ 零件时也不给每一行挂监听
  list.addEventListener('click', (ev) => {
    const row = ev.target.closest('.part-row');
    if (!row) return;
    if (state.step !== 2) { toast('先回到第 2 步再换关节', 'err'); return; }
    const p = state.parts[+row.dataset.index];
    if (!p) return;
    if (ev.shiftKey) selectB(p); else selectA(p);
  });
  list.addEventListener('contextmenu', (ev) => ev.preventDefault());
  list.addEventListener('scroll', () => {
    if (state.parts.length > 60) renderVirtualRows();
  }, { passive: true });
}

function renderParts() {
  const list = $('#partList');
  if (!list) return;
  wirePartList();
  list.classList.toggle('short', state.parts.length <= 12);
  if (!state.parts.length) {
    list.classList.remove('virtual');
    list.innerHTML = '<div class="empty">还没有零件</div>';
    renderSlots();
    return;
  }
  if (state.parts.length > 60) {
    list.classList.add('virtual');
    list.innerHTML = '<div class="part-vinner"></div>';
    renderVirtualRows();
  } else {
    list.classList.remove('virtual');
    list.innerHTML = state.parts.map((p, i) => partRowHTML(p, i)).join('');
  }
  renderSlots();
}

function renderVirtualRows() {
  const list = $('#partList');
  const inner = list && list.querySelector('.part-vinner');
  if (!inner) return;
  const n = state.parts.length;
  inner.style.height = n * PART_ROW_H + 'px';
  const viewH = list.clientHeight || 300;
  const start = Math.max(0, Math.floor(list.scrollTop / PART_ROW_H) - 8);
  const end = Math.min(n, Math.ceil((list.scrollTop + viewH) / PART_ROW_H) + 8);
  let html = '';
  for (let i = start; i < end; i++) {
    html += partRowHTML(state.parts[i], i)
      .replace('class="part-row', `style="position:absolute;left:0;right:0;top:${i * PART_ROW_H}px" class="part-row`);
  }
  inner.innerHTML = html;
}

/* A / B 选择槽 */
function renderSlots() {
  const fill = (slotId, btnId, part, label, meta) => {
    const slot = $('#' + slotId);
    if (!slot) return;
    const nameEl = slot.querySelector('.slot-name');
    const metaEl = slot.querySelector('.slot-meta');
    const btn = $('#' + btnId);
    const filled = !!part;
    slot.classList.toggle('filled', filled);
    slot.classList.toggle('a-filled', filled && slotId === 'slotA');
    slot.classList.toggle('b-filled', filled && slotId === 'slotB');
    if (nameEl) nameEl.textContent = filled ? part.name : label;
    if (metaEl) {
      const tris = part && part.geometry.index ? part.geometry.index.count / 3 : 0;
      metaEl.textContent = filled ? `${fmtTris(tris)} 面` : meta;
    }
    if (btn) btn.classList.toggle('hidden', !filled);
  };
  fill('slotA', 'btnClearA', state.a, '点击模型选择 A', '挖孔件 · 左键点击');
  fill('slotB', 'btnClearB', state.b, 'Shift + 点击选择 B', '配合件 · 与 A 贴合');
}

function updateColors() {
  for (const p of state.parts) {
    const m = p.material;
    const vc = !!p.geometry.attributes.color;
    const isA = p === state.a, isB = p === state.b;
    // 选中 A/B 时关闭顶点色，整件显示纯红/纯蓝；取消后恢复模型原色
    m.vertexColors = vc && !(isA || isB);
    if (isA) {
      m.color.setHex(COL_A);
      m.emissive.setHex(COL_A_EM);
    } else if (isB) {
      m.color.setHex(COL_B);
      m.emissive.setHex(COL_B_EM);
    } else {
      m.color.setHex(vc ? 0xffffff : 0x9aa4b2);
      m.emissive.setHex(0x000000);
    }
    m.needsUpdate = true;
  }
  syncSelTags();               // v2.23：选中件的头顶挂 A / B 字母贴片（不只靠颜色区分）
  invalidate();
}

/* ---------------------------------------------------------------- v2.23 选中件的字母贴片
 * 只靠红/蓝区分 A 和 B，对色弱用户等于没有信息。选中时在件头顶挂一张画着字母的贴片：
 * 颜色 + 字母 + 位置三处都在说「这是哪一件」。贴片跟零件绑在一起（记 userData.part），
 * 换选、清空、换模型时自然重算，不做额外清理路径。 */
const selTags = { a: null, b: null };
function makeLetterSprite(letter, hex) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const g = cv.getContext('2d');
  g.fillStyle = '#' + hex.toString(16).padStart(6, '0');
  g.beginPath();
  g.arc(64, 64, 60, 0, Math.PI * 2);
  g.fill();
  g.lineWidth = 8;
  g.strokeStyle = 'rgba(255,255,255,.92)';
  g.stroke();
  g.fillStyle = '#fff';
  g.font = 'bold 76px system-ui, -apple-system, "Segoe UI", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(letter, 64, 70);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, transparent: true, depthTest: false, depthWrite: false,
  }));
  sp.renderOrder = 999;         // 永远压在最前面，被挡住也看得到
  sp.userData.isSelTag = true;
  sp.userData.letter = letter;
  return sp;
}
function dropSelTag(role) {
  const sp = selTags[role];
  if (!sp) return;
  if (sp.parent) sp.parent.remove(sp);
  if (sp.material) {
    if (sp.material.map) sp.material.map.dispose();
    sp.material.dispose();
  }
  selTags[role] = null;
}
/* 一件的世界包围盒中心与「高」（最长边），算贴片位置用 */
function partFrame(part) {
  if (!part || !part.geometry) return null;
  part.updateMatrixWorld(true);
  if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
  const bb = part.geometry.boundingBox;
  const c = bb.getCenter(new THREE.Vector3());
  part.localToWorld(c);
  const size = bb.getSize(new THREE.Vector3());
  return { center: c, tall: Math.max(size.x, size.y, size.z) || 20 };
}
/* 找这件「朝相机那一面」的一个点当锚点。
 * 为什么不是包围盒顶上：A/B 是嵌在一起的两件，扣件经常整个缩在另一件的壳里，
 * 包围盒顶部落到屏幕上就是别人的表面（去年那次「A 的字母标在 B 的胸口」就是这么来的）。
 * 取离相机最近的顶点，字母就落在这件自己露出来的那块表面附近。 */
function visibleAnchor(part) {
  const pos = part.geometry.attributes && part.geometry.attributes.position;
  if (!pos || !pos.count) return null;
  const step = Math.max(1, Math.floor(pos.count / 4000));   // 大网格抽稀，5 万面也只算 4000 个点
  const v = new THREE.Vector3();
  let best = null, bestD = Infinity;
  for (let i = 0; i < pos.count; i += step) {
    v.fromBufferAttribute(pos, i);
    part.localToWorld(v);
    const d = v.distanceToSquared(camera.position);
    if (d < bestD) { bestD = d; best = v.clone(); }
  }
  return best;
}
function syncSelTags() {
  const want = { a: state.a, b: state.b };
  const frames = { a: partFrame(want.a), b: partFrame(want.b) };
  const toCam = new THREE.Vector3();
  for (const k of ['a', 'b']) {
    const part = want[k];
    const cur = selTags[k];
    if (cur && cur.userData.part === part) continue;   // 没换件就不动，省一次贴图重建
    dropSelTag(k);
    const fr = frames[k];
    if (!part || !fr) continue;
    let sp;
    try {
      const anchor = visibleAnchor(part) || fr.center.clone().add(new THREE.Vector3(0, fr.tall * 0.62, 0));
      sp = makeLetterSprite(k === 'a' ? 'A' : 'B', k === 'a' ? COL_A : COL_B);
      /* 沿视线往相机方向轻轻抬一点，避免正好贴在面上被 z-fighting 闪 */
      toCam.subVectors(camera.position, anchor).normalize();
      sp.position.copy(anchor).addScaledVector(toCam, fr.tall * 0.08);
      sp.scale.setScalar(Math.max(2.2, fr.tall * 0.14));
      sp.userData.part = part;
      scene.add(sp);
    } catch (e) {
      console.warn('字母贴片放置失败：' + e.message);
      if (sp) { if (sp.material.map) sp.material.map.dispose(); sp.material.dispose(); }
      continue;
    }
    selTags[k] = sp;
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
  refresh.mark(['colors', 'parts', 'multiFit', 'stats']);
  refresh.flush();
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
  // v2.4 表面画圈：左键只用来画，不参与选零件 / 放销钉
  if (ring.active) {
    if (e.button === 0 && !ring.leftRotate) { e.preventDefault(); ringBeginStroke(e); }
    return;
  }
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

/* 把一个点吸附到真实配合面上。
   拟合接触平面在弯接口（卡箍 / 套筒 / 球窝）上会穿过空腔，直接用平面上的点打销钉，
   销钉就会落在离光标好几毫米的地方、或者干脆躺在配合面里。
   这里先找 A、B 两侧最近的表面点：两点贴在一起（≤1.5 mm）就取中点当锚点；
   否则退到最近的真实接触点；都没有就说明这里根本不在配合面上。 */
function snapToInterface(p, maxDist = 2.5) {
  if (!state.a || !state.b) return null;
  const bvhA = bvhOf(state.a), bvhB = bvhOf(state.b);
  const ta = {}, tb = {};
  const ha = bvhA.closestPointToPoint(p, ta), hb = bvhB.closestPointToPoint(p, tb);
  if (ha && hb) {
    const pa = ta.point.clone(), pb = tb.point.clone();
    if (pa.distanceTo(pb) <= 1.5 && Math.min(ha.distance, hb.distance) <= maxDist) {
      return { p: pa.add(pb).multiplyScalar(0.5), from: 'surface', gap: pa.distanceTo(pb) };
    }
  }
  let best = null, bestD = maxDist;
  for (const q of (state.info && state.info.pts) || []) {
    const dd = q.distanceTo(p);
    if (dd < bestD) { bestD = dd; best = q; }
  }
  if (best) return { p: best.clone(), from: 'contact', gap: 0 };
  return null;
}

function nearestContactDist(p) {
  let bestD = Infinity;
  for (const q of (state.info && state.info.pts) || []) bestD = Math.min(bestD, q.distanceTo(p));
  return bestD;
}

function planAt(p) {
  if (!state.info || !state.a || !state.b) return null;
  const params = getParams();
  const bvhA = bvhOf(state.a), bvhB = bvhOf(state.b);
  /* 平面切割模式：切完之后配合面就是切面，销钉必须沿切面法线。
     手动的落点也投到切面上（生成时同样会投），预览就不会和结果打架。 */
  if (state.cutMode === 'plane') {
    const n = cutNormal(state.info, params);
    const cp = state.info.center.clone().addScaledVector(state.info.normal, params.cutOffset || 0);
    const dd = cp.dot(n);
    const q = p.clone().addScaledVector(n, dd - p.dot(n));
    const pl = planPegOnCutPlane(bvhA, bvhB, q, n, params);
    if (!pl.ok) return { ok: false, anchor: q, reason: pl.reason || '这个切面上打不进去' };
    pl.anchor = q;
    pl.nudged = q.distanceTo(p);
    return pl;
  }
  const fallback = cutNormal(state.info, params);
  /* ① 先在光标处找真实配合面；光标正好落在空腔里（弯接口的中间）就退到最近的接触点。
        8 mm 以内都算「点在这一片接口上」—— 用户点的是这一片，不是某一个坐标。 */
  let snap = snapToInterface(p, 2.5);
  if (!snap) {
    const q = nearestContactWithin(p, 8);
    if (!q) {
      const d = nearestContactDist(p);
      return {
        ok: false, anchor: p.clone(),
        reason: Number.isFinite(d)
          ? `这里不在配合面上（最近的配合点还有 ${d.toFixed(1)} mm）`
          : '这里不在配合面上',
      };
    }
    snap = { p: q.clone(), from: 'contact' };
  }
  const here = planPegOnSurface(bvhA, bvhB, snap.p, params, { fallback });
  if (here.ok && here.deep) { here.anchor = snap.p; here.nudged = snap.p.distanceTo(p); return here; }
  /* ② 这一处打不深（B 件太薄 / 局部有洞）：在周围 4 mm 内找一根两侧都咬得住的。
        弯接口上「点到的位置」和「好位置」常常差两三毫米，
        用户要的是「我点的地方附近给我一根好销钉」，不是一句「放不下」或一根 0.6 mm 的浅孔。 */
  const near = [];
  for (const q of state.info.pts || []) {
    const dd = q.distanceTo(snap.p);
    if (dd <= 6) near.push({ q, dd });
  }
  near.sort((a, b) => a.dd - b.dd);
  for (const { q } of near.slice(0, 120)) {
    const pl = planPegOnSurface(bvhA, bvhB, q, params, { fallback, stage: 1 });
    if (!pl.ok || !pl.deep) continue;
    pl.anchor = q.clone();
    pl.nudged = pl.anchor.distanceTo(p);
    return pl;
  }
  /* ③ 附近也没有够深的：就地把那根浅的给出去，界面上会明说「咬得浅」 */
  if (here.ok) { here.anchor = snap.p; here.nudged = snap.p.distanceTo(p); here.shallow = true; return here; }
  here.anchor = snap.p;
  here.reason = '这一片都放不下：' + (here.reason || '接触面太小');
  return here;
}

function nearestContactWithin(p, maxDist) {
  let best = null, bestD = maxDist;
  for (const q of (state.info && state.info.pts) || []) {
    const dd = q.distanceTo(p);
    if (dd < bestD) { bestD = dd; best = q; }
  }
  return best;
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
  const pp = params || getParams();
  const plug = pp.type === 'plug';
  const end = plug ? plan.probe.aB + Math.min(0.7, plan.probe.tB / 2) : plan.bEnd;
  mesh.geometry = previewGeo(pp.shape, pp.style, plug);
  mesh.position.copy(p).addScaledVector(n, (plan.aEnd + end) / 2);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  mesh.scale.set(radius, radius, end - plan.aEnd);
}

canvas.addEventListener('pointermove', (e) => {
  if (ring.active) { if (ring.drawing) ringAddPoint(e); return; }
  // 自动模式的幽灵销钉由 updateAutoPreview 负责；指针一进画布就把 visible 置 false
  // 会让「接触面中心」的预览(金色销钉)闪一下就没了，所以这里直接不碰它
  // 自动模式的幽灵销钉由 updateAutoPreview 管；指针一进画布就把它置为不可见，
  // 会让「接触面中心」的金色销钉闪一下就消失（而提示行还在），所以这里直接不碰它
  if (state.placeMode !== 'manual') return;
  if (state.step !== 3 || !state.info || state.busy || state.exploded || e.buttons) {
    ghost.visible = false;
    state.hoverPoint = null;
    return;
  }
  const p = planePointAt(e);
  if (!p) { ghost.visible = false; state.hoverPoint = null; state.hoverReason = '指针不在接口平面上'; return; }
  const uv = hullUV(p);
  const inside = insidePoly(uv.x, uv.y, state.info.hull);
  const near = distToPoly(uv.x, uv.y, state.info.hull);
  if (!inside && near > 2.5) {
    ghost.visible = false; state.hoverPoint = null;
    state.hoverReason = '离接触面太远';
    canvas.style.cursor = 'not-allowed';
    return;
  }
  const params = getParams();
  const plan = planAt(p);
  if (!plan || !plan.ok) {
    ghost.visible = false;
    state.hoverPoint = null;
    state.hoverReason = (plan && plan.reason) || '这里放不下';
    canvas.style.cursor = 'not-allowed';
    return;
  }
  const anchor = plan.anchor || p;
  placeCylinder(ghost, plan, params.size / 2, plan.axis, anchor, params);
  /* 绿 = 两侧都咬得住；琥珀 = 能放但有一侧太薄（孔很浅）；红 = 贴着凸包边 */
  ghost.material.color.set(plan.shallow ? 0xF2C14E : (inside ? 0x3fb950 : 0xf85149));
  ghost.visible = true;
  /* 贴在凸包边外 2.5 mm 以内也认（红胶囊 = 靠边，但能放），
     以前这种情况 hoverPoint 是空的，点下去毫无反应。
     注意 hoverPoint 存的是**吸附后的真实配合点**，不是鼠标和拟合平面的交点 —— 
     弯接口上这两者能差 5~12 mm，销钉就画到光标外面去了。 */
  state.hoverPoint = anchor;
  state.hoverReason = '';
  plan._size = params.size; plan._depth = params.depth;
  state.hoverPlan = plan;
  canvas.style.cursor = 'crosshair';
});

canvas.addEventListener('pointermove', (e) => {
  if (!lasso.drawing) return;
  const r = canvas.getBoundingClientRect();
  lasso.pts.push({ x: e.clientX - r.left, y: e.clientY - r.top });
  drawLassoPath();
});
canvas.addEventListener('pointerup', (e) => {
  if (ring.active) { if (ring.drawing) ringEndStroke(); return; }
  if (lasso.drawing) { finishLasso(); return; }
  if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
  if (state.busy) return;
  if (e.button !== 0) return;   // 只有左键参与选零件 / 放置，右键不再改状态
  if (state.step === 3 && state.placeMode === 'manual') {
    if (state.hoverPoint) addManualPeg(state.hoverPoint);
    else toast('这个位置放不下：' + (state.hoverReason || '把鼠标停稳在接触面上再点'), 'err');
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
  // v2.4 画圈模式：右键用来转模型，必须吞掉菜单，且不再承担「取消」
  if (ring.active) { e.preventDefault(); return; }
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
    const inside = insidePoly(uv.x, uv.y, state.info.hull);
    const near = distToPoly(uv.x, uv.y, state.info.hull);
    /* 允许贴着凸包边上放（和悬停预览的 2.5 mm 容差一致），
       以前一点到边外就说「在接触面之外」，而绿色预览明明还亮着 */
    if (!inside && near > 2.5) {
      toast('这个位置离接触面太远，往里挪一点', 'err');
      return;
    }
  }
  const params = getParams();
  /* 预览就是落点：悬停时已经算好的那根方案直接拿来用，
     不重新探测 —— 否则「点下去」和「看到的绿胶囊」可能不是同一根（位置差 1~2 mm、孔深也不一样）。 */
  let plan = null;
  const hp = state.hoverPlan;
  if (hp && hp.ok && state.hoverPoint && state.hoverPoint.distanceTo(p) < 1e-6 &&
      Math.abs((hp._size ?? -1) - params.size) < 1e-6 &&
      Math.abs((hp._depth ?? -1) - params.depth) < 1e-6) {
    plan = hp;
  } else {
    plan = planAt(p);
  }
  if (!plan || !plan.ok) { toast('这个位置放不下：' + (plan ? plan.reason : '无法探测表面'), 'err'); return; }
  const anchor = plan.anchor || p;
  const n = plan.axis || cutNormal(state.info, params);

  const m = new THREE.Mesh(previewGeo(params.shape, params.style), markerMat.clone());
  placeCylinder(m, plan, params.size / 2, n, anchor, params);
  m.renderOrder = 1001;
  scene.add(m);
  state.markers.push(m);

  // 孔口圆环：两侧各一个，标出孔的位置和大小
  for (const [sp, col] of [[plan.probe.sA, COL_A], [plan.probe.sB, COL_B]]) {
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
      color: col, transparent: true, opacity: 0.9, depthTest: false, side: THREE.DoubleSide }));
    ring.position.copy(sp).addScaledVector(n, 0.08);
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    ring.scale.setScalar(plan.hr);
    ring.renderOrder = 1002;
    const host = (col === COL_A) ? state.a : state.b;
    (host || scene).add(ring);
    state.rings.push(ring);
  }

  state.manual.push(anchor.clone());
  state.plans.push(plan);
  updateManualUI();
  updateStepButtons();
  toast(`已放第 ${state.manual.length} 根 · 孔深 A ${plan.holeA.toFixed(1)} / B ${plan.holeB.toFixed(1)} · 销长 ${plan.len.toFixed(1)} mm` +
    (plan.nudged > 0.05 ? `（已挪到最近的可用位置 ${plan.nudged.toFixed(1)} mm）` : '') +
    (plan.shallow
      ? ` · 这一处${plan.holeA < plan.holeB ? 'A' : 'B'}件太薄，销钉只咬 ${Math.min(plan.holeA, plan.holeB).toFixed(1)} mm，建议往旁边挪一点`
      : ''));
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
  /* v2.25：自动根数只对自动模式有意义，手动模式藏起来（手动是点几根算几根） */
  const acr = $('#autoCountRow');
  if (acr) acr.classList.toggle('hidden', mode !== 'auto');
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
  const dist = r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.5;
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
  const be = $('#btnExplode'); if (be) be.classList.remove('on');
  const bx = $('#btnXray'); if (bx) bx.classList.remove('on');
  invalidate();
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
    $('#btnExplode').classList.remove('on');
    invalidate();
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
  $('#btnExplode').classList.add('on');
  invalidate();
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
    invalidate();
    return;
  }
  const hasSel = !!(state.a || state.b);
  for (const p of state.parts) {
    const sel = (p === state.a || p === state.b);
    p.material.transparent = true;
    p.material.opacity = sel ? 0.88 : (hasSel ? 0.12 : 0.9);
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
  invalidate();
}

/* 侧栏收起（v2.20 阶段 5）
   360 px 的侧栏在 1280 宽的屏上占 28%，而这个工具的主体是 3D 模型 —— 收起以后画布拿回那一块。
   收起用「列宽归零」而不是 display:none：#panel 自带 overflow:hidden，归零就干净地消失，
   而 display:none 会把焦点留在一个看不见的按钮上，键盘用户按 Tab 会掉进空气里。
   画布只在 window.resize 与 DPR 变化时自适应，侧栏一收一展不改窗口尺寸 ——
   所以这里必须手动 resize 一次，否则会看到被拉伸的画面（这一刀最容易漏的一行）。 */
/* v2.21：≤1024 px 时侧栏不占列，改成一盖在画布上的抽屉（形态见 style.css 的同一条媒体查询）。
   判定只在这一个地方，别在别处再写一遍 1024 —— 两处阈值迟早会不一致。 */
const mqNarrow = (typeof window.matchMedia === 'function') ? window.matchMedia('(max-width: 1024px)') : null;
const isNarrow = () => !!(mqNarrow && mqNarrow.matches);

/* 用户有没有真的存过「面板收起」这个偏好。存过就听他的，没存过窄屏默认收起（画布优先）。 */
let panelPrefSet = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
    return typeof raw.panelCollapsed === 'boolean';
  } catch (e) { return false; }
})();
function startsCollapsed() {
  if (panelPrefSet) return prefs.panelCollapsed === true;
  return isNarrow();
}

/* 按钮的文案 / 图标跟着状态走。文案**不随断点变**：宽屏叫「侧栏」、窄屏叫「抽屉」听着聪明，
   但跨断点时状态没变、形态变了，文案就会过期（还得挂 resize 去补救）。同一个东西就叫「面板」。 */
function syncPanelButton() {
  const btn = $('#btnPanelToggle');
  if (!btn) return;
  const on = !!state.panelCollapsed;
  const label = on ? '展开面板' : '收起面板';
  btn.setAttribute('aria-expanded', on ? 'false' : 'true');
  btn.setAttribute('aria-label', label);
  btn.dataset.tip = label + ' · Ctrl+B';
  const use = $('#panelToggleIcon use');
  if (use) use.setAttribute('href', on ? '#i-chevron-right' : '#i-chevron-left');
}

/* 跨断点：从窄屏回到宽屏时，若用户从没表过态，就把面板放回来。
   窄屏默认收起是为了把画布让出来，宽屏没有这个必要 —— 否则「手机上打开、换到电脑上看」
   会得到一个空荡荡的右半边，还得自己找那个箭头。 */
if (mqNarrow) {
  const onNarrowChange = (e) => {
    if (!e.matches && !panelPrefSet) setPanelCollapsed(false, { silent: true });
  };
  if (typeof mqNarrow.addEventListener === 'function') mqNarrow.addEventListener('change', onNarrowChange);
  else if (typeof mqNarrow.addListener === 'function') mqNarrow.addListener(onNarrowChange);
}

/* v2.22：浮层的焦点圈。同一时刻只允许一个 —— 抽屉叠抽屉的话，两个 keydown 监听会互相抢 Tab。
   打开新浮层前先把别的收掉（见 openDrawer / openKeys / setPanelCollapsed）。 */
let panelTrap = null, drawerTrap = null, keysTrap = null;
function releaseTrap(which) {
  if (which === 'panel' && panelTrap) { panelTrap(false); panelTrap = null; }
  if (which === 'drawer' && drawerTrap) { drawerTrap(); drawerTrap = null; }
  if (which === 'keys' && keysTrap) { keysTrap(); keysTrap = null; }
}
/** 窄屏抽屉打开时把 Tab 圈在面板里。跨断点重算时不抢焦点（moveFocus:false）。 */
function syncPanelTrap(opts = {}) {
  releaseTrap('panel');
  if (!isNarrow() || state.panelCollapsed || opts.skip) return;
  panelTrap = trapFocus($('#panel'), { moveFocus: opts.moveFocus !== false });
}

/** 收起（on=true）/ 展开侧栏。窄屏下同一次调用就是「关掉抽屉 / 打开抽屉」。 */
function setPanelCollapsed(on, opts = {}) {
  const app = $('#app');
  if (!app) return;
  /* 窄屏上打开面板时先关掉别的浮层：一层就够，两层会互相抢 Tab、也让 Esc 不知道先关谁 */
  if (!on && isNarrow()) { releaseTrap('drawer'); releaseTrap('keys'); closeDrawer(); closeKeys(); }
  state.panelCollapsed = !!on;
  app.classList.toggle('panel-collapsed', !!on);
  syncPanelButton();
  const btn = $('#btnPanelToggle');
  if (!opts.silent) { panelPrefSet = true; prefs.panelCollapsed = !!on; savePrefs(); }
  /* 窄屏关掉抽屉时把焦点还给开关：否则焦点留在已经滑出屏幕的面板里，
     键盘用户按 Tab 会「掉进空气」，读屏还在念看不见的按钮。 */
  if (on && !opts.silent && isNarrow() && btn) {
    try { btn.focus({ preventScroll: true }); } catch (e) { btn.focus(); }
  }
  /* 打开（窄屏）→ 圈住 Tab；收起 → 放开。恢复上次状态（silent）时不抢焦点。 */
  syncPanelTrap({ skip: !!opts.silent, moveFocus: !opts.silent });
  resize();
  resizeLasso();
  invalidate();
}
function togglePanel() { setPanelCollapsed(!state.panelCollapsed); }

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
  for (const st of res.stats) {
    const n = st.axis ? new THREE.Vector3().fromArray(st.axis) : state.info.normal;
    const p = new THREE.Vector3().fromArray(st.pos);
    for (const [a, col] of [[st.aA, COL_A], [st.aB, COL_B]]) {
      const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
        color: col, transparent: true, opacity: 0.85, depthTest: false, side: THREE.DoubleSide }));
      ring.position.copy(p).addScaledVector(n, a + 0.06);
      ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      ring.scale.setScalar(st.hr);
      ring.renderOrder = 1002;
      const host = (col === COL_A) ? state.a : state.b;
      (host || scene).add(ring);
      state.genRings.push(ring);
    }
  }
}

/* ---------------------------------------------------------------- 自动布点预览 */
/* 自动模式不点生成也能看到：幽灵销钉 + 两侧孔口圆环 + 一行说明。
   与 generate() 走同一套 placePegs / planPeg，保证预览位置=生成位置。 */
let pinPreviewJob = null;
function clearAutoPreview() {
  pinPreviewJob?.abort();
  ghost.visible = false;
  state.autoPlan = null;
  state.autoPlans = [];
  for (const r of state.autoRings) {
    if (r.parent) r.parent.remove(r);
    r.material.dispose();
  }
  state.autoRings = [];
  for (const m of state.autoMeshes) {
    if (m.parent) m.parent.remove(m);
    m.material.dispose();
  }
  state.autoMeshes = [];
  const el = $('#autoPreviewNote');
  if (el) { el.textContent = ''; el.className = 'fit-note hidden'; }
}

/* ---------------- 多位置自动方案（v2.25） ----------------
 * 单根方案（pins/propose.js）已经在照顾「中心正好落在空腔上」这类情况，
 * 这里不重写那套判断，只是把候选点抽稀后各探一次，再把「打得了的点」交给
 * 贪心最远点（pins/spread.js）挑位置 —— 预览与生成走同一个函数，不会各说一个位置。 */
function autoCount() {
  const el = $('#autoCount');
  const n = el ? parseInt(el.value, 10) : 1;
  return Number.isFinite(n) ? Math.max(1, Math.min(4, n)) : 1;
}

async function renderMultiAuto(params) {
  clearAutoPreview();
  const el = $('#autoPreviewNote');
  const job = new AbortController();
  pinPreviewJob = job;
  if (el) { el.className = 'fit-note'; el.textContent = '正在修好的接口上试放销钉…'; }
  let mp;
  try {
    mp = await runJoint('pins', state.a, state.b, state.info, { ...params, count: autoCount() }, job.signal);
  } catch (e) {
    if (!job.signal.aborted && el) { el.className = 'fit-note bad'; el.textContent = e.message; }
    return;
  }
  if (job.signal.aborted || state.step !== 3 || state.busy || state.placeMode !== 'auto') return;
  if (!mp.plans.length) {
    if (el) { el.className = 'fit-note bad'; el.textContent = mp.reason; }
    return;
  }
  state.autoPlans = mp.plans;
  const ax0 = cutNormal(state.info, params);
  for (const pl of mp.plans) {
    const ax = pl.axis || ax0;
    const m = new THREE.Mesh(previewGeo(params.shape, params.style), ghost.material.clone());
    m.material.color.set(0xF2C14E);
    m.material.opacity = 0.75;
    m.material.clippingPlanes = state.section ? [clipPlane] : null;
    placeCylinder(m, pl, params.size / 2, ax, pl.anchor, params);
    m.renderOrder = 1001;
    scene.add(m);
    state.autoMeshes.push(m);
    const ringPos = [[pl.probe.sA, COL_A]];
    if (params.type !== 'plug') ringPos.push([pl.probe.sB, COL_B]);
    for (const [pos, col] of ringPos) {
      if (!pos) continue;
      const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
        color: col, transparent: true, opacity: 0.8, depthTest: false, side: THREE.DoubleSide }));
      ring.material.clippingPlanes = state.section ? [clipPlane] : null;
      ring.position.copy(pos).addScaledVector(ax, 0.06);
      ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), ax);
      ring.scale.setScalar(pl.hr);
      ring.renderOrder = 1002;
      scene.add(ring);
      state.autoRings.push(ring);
    }
  }
  if (el) {
    const short = mp.reason
      ? `<span style="color:var(--warn)">${esc(mp.reason)}</span>` : '';
    el.className = 'fit-note ok';
    el.innerHTML = `自动方案 <b>${mp.plans.length} 根</b>` +
      (mp.minDist ? ` · 最小间距 <b>${mp.minDist} mm</b>` : '') +
      ` · 在 ${mp.candidates} 个可打点里挑的` +
      (short ? `<br>${short}` : '') +
      `<br><span style="opacity:.75">点「生成」就照这几根来；想挪位置切到手动。</span>`;
  }
}

function scheduleAutoPreview() {
  pinPreviewJob?.abort();
  clearTimeout(state.autoPreviewTimer);
  state.autoPreviewTimer = setTimeout(() => updateAutoPreview(), 120);
}

/* v2.10：直壁让位的现场提示 —— 这对零件现在能不能「直线扣进去」
   （只看直线：把插件的每个点沿抽出方向往外抽，路径上不能有被削那件的实体） */
function updateAssemblyNote() {
  const el = $('#assemblyNote');
  if (!el) return;
  if (state.carveMode !== 'wall' || !state.a || !state.b || !state.info) {
    el.className = 'note';
    el.textContent = '按需打通：先只削互插那层，真扣不进去才把入口拉直。';
    refreshHudFit();
    return;
  }
  try {
    const params = getParams();
    const n = cutNormal(state.info, params);
    const side = $('#carveSide') && $('#carveSide').value === 'A' ? 'A' : 'B';
    const d = (side === 'B' ? n.clone().negate() : n.clone());
    if (state.wallFlip) d.negate();
    const host = side === 'B' ? state.b : state.a;   // 被削的那件
    const plug = side === 'B' ? state.a : state.b;   // 插进去的那件
    const r = assemblyCheck(host, plug, d);
    state.assemble = r;
    const ov = state.overlap ? Math.abs(state.overlap) : 0;
    const insideN = r.inside || 0;
    const st = r.status || (r.ok === true ? 'pass' : (r.ok === false ? 'blocked' : 'unknown'));
    if (st === 'unknown') {
      el.className = 'fit-note warn';
      el.innerHTML = `<b>这次没算准</b>（${esc(r.reason || '原因不明')}）—— 会只削掉互插那层，<b>不会</b>贸然把入口打通。`;
    } else if (st === 'pass' && !insideN) {
      el.className = 'fit-note good';
      el.innerHTML = `这对零件<b>本来就能直线扣进去</b>（表面抽了 ${r.checked} 个点全通）—— 按需打通只会削掉互插那薄薄一层，不会把入口拉直。`;
    } else if (st === 'pass') {
      el.className = 'fit-note good';
      el.innerHTML = `有 <b>${insideN} 个点</b>压在里面（互插 ${ov.toFixed(1)} mm³），但入口够宽 —— 贴形削掉这层就能装，<b>不用打通</b>。`;
    } else {
      el.className = 'fit-note warn';
      const why = ov > 0.5
        ? `两件互插 <b>${ov.toFixed(1)} mm³</b>（贴形会削掉），另外还有 ${r.blocked} 个点是真被挡住`
        : `<b>${r.blocked} 处真被挡住</b>（最远只能走 ${r.reach.toFixed(1)} mm）—— 就是「里面大、口子小」的倒扣`;
      el.innerHTML = `现在这样分开打印：${why}。点「生成」会先把互插削掉，只有这几处挡路的才拉直打通。` +
        `<br><span style="opacity:.7">表面抽样 ${r.checked} 个点 · 只验直线插入</span>`;
    }
  } catch (e) {
    el.className = 'note';
    el.textContent = '这条方向检查失败：' + (e.message || e);
  }
  refreshHudFit();
}

/* v2.27.1：把「能不能扣进去」直接挂到画布顶部那条信息上。
   以前这个结论只写在高级选项里，人在第 3 步不一定翻开；默认走按需打通之后，
   这个结论应当在布点时就看得见。 */
function refreshHudFit() {
  const el = $('#hudFit');
  if (!el) return;
  const r = state.assemble;
  if (state.carveMode !== 'wall' || !r || !state.a || !state.b) { el.innerHTML = ''; return; }
  const st = r.status || (r.ok === true ? 'pass' : (r.ok === false ? 'blocked' : 'unknown'));
  if (st === 'unknown') {
    el.innerHTML = '<span class="warn">装配没算准</span>';
  } else if (st === 'pass') {
    el.innerHTML = '<span class="ok">能直线扣进去</span>';
  } else {
    const reach = typeof r.reach === 'number' ? r.reach.toFixed(1) : '?';
    el.innerHTML = `<span class="warn">有倒扣：最远只进 ${reach} mm</span>`;
  }
}

async function updateAutoPreview() {
  clearTimeout(state.autoPreviewTimer);
  state.autoPreviewTimer = null;
  const token = ++state.autoPreviewToken;
  const el = $('#autoPreviewNote');
  updateAssemblyNote();

  if (state.step !== 3 || state.placeMode !== 'auto' || !state.a || !state.b ||
      !state.info || state.busy || state.split.mesh) {
    clearAutoPreview();
    return;
  }

  try {
    const params = getParams();
    /* v2.25：要 2 根及以上走多位置方案；单根方案保持原样（它是调得最细的一条路） */
    if (autoCount() > 1) { renderMultiAuto(params); return; }
    clearAutoPreview();
    const job = new AbortController();
    pinPreviewJob = job;
    if (el) { el.className = 'fit-note'; el.textContent = '正在修好的接口上试放销钉…'; }
    const result = await runJoint('pins', state.a, state.b, state.info, params, job.signal);
    if (token !== state.autoPreviewToken || job.signal.aborted || state.step !== 3 || state.busy) return;
    const plan = result.plans[0], point = plan.anchor, n = plan.axis;
    const moved = point.distanceTo(state.info.center);
    const off = false;
    const dec = { n, plan, point, moved, off, planeMode: params.cutMode === 'plane',
      edge: moved < 0.01 ? 'center' : 'contact' };
    ghost.material.color.set(plan.ok ? (off ? 0xF85149 : 0xF2C14E) : 0xF85149);
    ghost.material.opacity = 0.85;
    if (plan.ok) {
      // 插销只在 B 上长销、A 挖孔；销钉是两孔 + 独立销
      placeCylinder(ghost, plan, params.size / 2, plan.axis || n, point, params);
      ghost.visible = true;
      const ax = plan.axis || n;
      /* 记下预览的这一根，生成时直接照它来 —— 预览和生成必须是同一个位置、同一根轴向 */
      state.autoPlan = previewPlanOf(dec, params);
      const ringPos = [[plan.probe.sA, COL_A]];
      if (params.type !== 'plug') ringPos.push([plan.probe.sB, COL_B]);
      for (const [pos, col] of ringPos) {
        if (!pos) continue;
        const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
          color: col, transparent: true, opacity: 0.8, depthTest: false, side: THREE.DoubleSide }));
        ring.material.clippingPlanes = state.section ? [clipPlane] : null;
        ring.position.copy(pos).addScaledVector(ax, 0.06);
        ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), ax);
        ring.scale.setScalar(plan.hr);
        ring.renderOrder = 1002;
        scene.add(ring);
        state.autoRings.push(ring);
      }
    } else {
      /* 放不下就不画「假销钉」——以前这里会画一根红色圆柱，用户以为已经布上了 */
      ghost.visible = false;
    }
    const note = previewNote(dec, {
      params,
      clearFit: !!($('#clearFit') && $('#clearFit').checked),
      cutMode: state.cutMode,
    });
    if (el) { el.className = note.cls; el.innerHTML = note.html; }
  } catch (e) {
    if (e.name === 'AbortError' || token !== state.autoPreviewToken) return;
    console.error(e);
    if (el) { el.className = 'fit-note warn'; el.textContent = '预览失败：' + e.message; }
  }
}

function disposeCutPreviewMeshes() {
  for (const m of state.cutPreviewMeshes) {
    scene.remove(m);
    m.geometry.dispose();
    m.material.dispose();
  }
  state.cutPreviewMeshes = [];
}

let previewJob = null;

function clearCutPreview() {
  previewJob?.abort();
  clearTimeout(state.cutPreviewTimer);
  state.cutPreviewTimer = null;
  state.cutPreviewToken++;          // 让已经排队的异步计算作废
  disposeCutPreviewMeshes();
  const lg = $('#cutLegend');
  if (lg) { lg.classList.add('hidden'); lg.innerHTML = ''; }
}

function scheduleCutPreview(delay = 220) {
  previewJob?.abort();
  state.cutPreviewToken++;
  clearTimeout(state.cutPreviewTimer);
  state.cutPreviewTimer = setTimeout(updateCutPreview3D, delay);
}

function updateCutPreview3D() {
  previewJob?.abort();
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

  state.cutPreviewTimer = setTimeout(async () => {
    if (token !== state.cutPreviewToken) return;
    const valid = state.step === 3 && state.a === previewA && state.b === previewB &&
      state.info === previewInfo && !state.split.mesh && !(box && !box.checked);
    if (!valid) { if (legend) { legend.classList.add('hidden'); legend.innerHTML = ''; } return; }
    let res;
    try {
      previewJob = new AbortController();
      res = await runJoint('preview', previewA, previewB, previewInfo, getParams(), previewJob.signal);
    } catch (e) {
      if (token !== state.cutPreviewToken || e.name === 'AbortError') return;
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
      /* 切削预览用「被削那一方」的颜色：蓝色减去红色 → 被削下来那层画成蓝色。
         v2.27.1 修正：按需打通那条路原来写成反色（kind A 画蓝），与贴形预览、
         与图例文字「B 件被削」都对不上，用户会以为削错了件。 */
      const color = res.mode === 'carve'
        ? (res.side === 'B' ? COL_B : COL_A)
        : (it.kind === 'A' ? COL_A : COL_B);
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
        const isB = res.side === 'B';
        const label = isB ? '蓝色减去红色' : '红色减去蓝色';
        const rk = isB ? 'b' : 'a';              // 被削的那一方
        const other = isB ? 'a' : 'b';
        legend.innerHTML = `${badgeHtml(rk)}<b class="${rk}">${label}</b>：` +
          `${roleLabel(rk)}被削 <b>${res.volume.toFixed(1)} mm³</b>，${roleLabel(other)}保持原形`;
      } else if (res.mode === 'wall') {
        const isB = res.side === 'B';
        const rk = isB ? 'b' : 'a';
        const pct = res.removedPct != null ? `（占这件 ${res.removedPct.toFixed(1)}%）` : '';
        const tail = res.stage === 'shape'
          ? '只削互插那层，入口没拉直'
          : res.stage === 'unknown' ? '装配检查未完成，仅削互插层' : '入口已拉直打通';
        legend.innerHTML = `${badgeHtml(rk)}<b class="${rk}">${roleName(rk)}</b>被削 ` +
          `<b>${res.volume.toFixed(1)} mm³</b>${pct} · ${tail} · 间隙 ${(getParams().clearance || 0).toFixed(2)} mm`;
      } else {
        const va = res.items.filter(it => it.kind === 'A').reduce((s, it) => s + it.volume, 0);
        const vb = res.items.filter(it => it.kind === 'B').reduce((s, it) => s + it.volume, 0);
        legend.innerHTML = `${badgeHtml('a')}<b class="a">${roleLabel('a')}</b>被削 <b>${va.toFixed(1)} mm³</b>` +
          `　${badgeHtml('b')}<b class="b">${roleLabel('b')}</b>被削 <b>${vb.toFixed(1)} mm³</b>` +
          `　间隙 ${(getParams().clearance || 0).toFixed(2)} mm`;
      }
    }
  }, 40);
}

/* ---------------------------------------------------------------- 整件切割（v1.3 局部切刀） */
function setSplitView(on) {
  for (const p of state.parts) {
    p.material.transparent = on;
    p.material.opacity = on ? 0.62 : 1;
    p.material.depthWrite = !on;
    p.material.needsUpdate = true;
  }
}

function cutterOf() {
  const s = state.split;
  return {
    point: s.point.clone(),
    normal: s.normal.clone().normalize(),
    radius: s.radius,
    kerf: s.kerf,
    shape: s.shape,
  };
}

function placeCutterVisuals() {
  const s = state.split;
  splitRing.position.copy(splitDisc.position);
  splitRing.quaternion.copy(splitDisc.quaternion);
  splitRing.scale.setScalar(s.radius);
  splitZone.position.copy(splitDisc.position);
  splitZone.quaternion.copy(splitDisc.quaternion);
  splitZone.scale.set(s.radius, s.radius, Math.max(s.radius * 0.6, 6));
}

/* 切刀整体显隐（切盘 + 圆环 + 作用范围 + 手柄）。
   进切割时不摆出来，否则一刀切面直接糊在模型上、还挡住圈选；
   圈选期间也要收起，等圈完/手动摆出来再显示。 */
function setCutterVisible(on) {
  const s = state.split;
  if (!s.mesh) return;
  const v = !!on;
  s.cutterShown = v;
  splitDisc.visible = v;
  splitRing.visible = v;
  splitZone.visible = v;
  if (!v) {
    splitOutline.visible = false;
    clearSplitPreview();
    transform.detach();
    transform.enabled = false;
  } else {
    transform.attach(splitDisc);
    transform.enabled = true;
  }
  updateFineVisibility();
  invalidate();
}

/* 「微调」「结果」两块只在切刀摆出来后出现：画圈期间藏着，界面就只剩画圈该看的。
   刚进自定义切刀时结果块也不出现（还没动过刀，自动预览的「没切断」会吓人）。 */
function updateFineVisibility() {
  const s = state.split;
  // 画圈期间（ring.active）只留画圈该看的两块，微调/结果/确认先不出现
  const on = !!(s.mesh && s.cutterShown && !ring.active);
  const fine = $('#splitFine');
  if (fine) fine.classList.toggle('hidden', !on);
  const res = $('#splitResult');
  if (res) res.classList.toggle('hidden', !on || !!s.quiet);
  const act = $('#splitActions');
  if (act) act.classList.toggle('hidden', !on);
}

/* 用户真正动过刀了：解除安静态，让预览与结果行恢复 */
function touchCutter() {
  const s = state.split;
  if (!s.quiet) return;
  s.quiet = false;
  updateFineVisibility();
}

/* 缩放手柄拖出来的半径：三轴手柄只取 X/Y（切面内两轴），Z 一律复位 */
function adoptScaleRadius() {
  const s = state.split;
  if (!s.mesh) return;
  touchCutter();
  const cur = Math.max(splitDisc.scale.x, splitDisc.scale.y);
  if (!isFinite(cur) || cur <= 0) return;
  const v = Math.max(2, Math.min(120, cur));
  if (Math.abs(v - s.radius) < 1e-4) return;
  s.radius = v;
  s.mode = 'local';
  const rEl = $('#splitRadius');
  if (rEl) { rEl.max = String(Math.max(20, Math.ceil(s.diag))); rEl.value = String(v); }
  const rv = $('#splitRadiusVal');
  if (rv) rv.textContent = v.toFixed(1) + ' mm';
  const chk = $('#chkWholeCut');
  if (chk) chk.checked = false;
  document.querySelectorAll('#splitMode button').forEach(b => b.classList.toggle('on', b.dataset.mode === 'local'));
}

function syncSplit() {
  if (!state.split.mesh) return;
  const s = state.split;
  const n = new THREE.Vector3(0, 0, 1).applyQuaternion(splitDisc.quaternion).normalize();
  s.normal.copy(n);
  s.point.copy(splitDisc.position);
  s.size = s.radius * 2;
  splitDisc.scale.set(s.radius, s.radius, 1);
  placeCutterVisuals();

  const box = new THREE.Box3().setFromObject(s.mesh);
  const c = box.getCenter(new THREE.Vector3());
  const half = box.getSize(new THREE.Vector3()).length() * 0.5;
  const dist = s.point.clone().sub(c).dot(n);
  const info = $('#splitInfo');
  if (info) {
    if (!s.cutterShown) {
      info.innerHTML = '<b>切刀还没摆出来</b> · 先在下面选一种切法';
    } else {
      const where = Math.abs(dist) < 0.5 ? '正中' : (dist > 0 ? `偏 B 侧 ${dist.toFixed(1)} mm` : `偏 A 侧 ${(-dist).toFixed(1)} mm`);
      info.innerHTML =
        `位置 <b>${where}</b> · 宽度 <b>${(s.radius * 2).toFixed(1)}</b> mm · 锯缝 <b>${s.kerf.toFixed(2)}</b>` +
        (Math.abs(dist) > half ? ' <span class="warn">· 已在模型外</span>' : '');
    }
  }
  if (s.cutterShown) { if (!s.quiet) scheduleSplitPreview(); } else clearSplitPreview();
}

function applyCutter(point, normal, radius, opts = {}) {
  const s = state.split;
  if (!s.mesh) return;
  touchCutter();
  if (!s.cutterShown) setCutterVisible(true);   // 明确在调切刀 → 直接摆出来
  if (point) splitDisc.position.copy(point);
  if (normal) {
    splitDisc.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal.clone().normalize());
  }
  if (radius != null) s.radius = Math.max(1, radius);
  splitDisc.scale.set(s.radius, s.radius, 1);
  syncSplit();
  if (opts.rebase !== false) rebaseSplit();
}

/* 把当前切面记成滑块 / 微调的基准，并复位位置与旋转滑块 */
function rebaseSplit() {
  if (!state.split.mesh) return;
  const s = state.split;
  s.basePos = splitDisc.position.clone();
  s.baseNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(splitDisc.quaternion).normalize();
  s.baseQuat = splitDisc.quaternion.clone();
  s.normal.copy(s.baseNormal);
  syncSplitSliders();
}

function syncSplitSliders() {
  const s = state.split;
  const posEl = $('#splitPos'), rotEl = $('#splitRot');
  if (!posEl) return;
  $('#splitPosVal').textContent = '0.0 mm';
  $('#splitRotVal').textContent = '0°';
  posEl.value = '0';
  rotEl.value = '0';
  const rEl = $('#splitRadius');
  if (rEl) {
    rEl.max = String(Math.max(20, Math.ceil(s.diag)));
    rEl.value = String(s.radius);
    $('#splitRadiusVal').textContent = s.radius.toFixed(1) + ' mm';
  }
  const kEl = $('#splitKerf');
  if (kEl) {
    kEl.value = String(s.kerf);
    $('#splitKerfVal').textContent = s.kerf.toFixed(2) + ' mm';
  }
}

/* ---------------------------------------------------------------- 切削预览 */
/* 199.9 万面模型实测：单次 geoToManifold ~1.8 s、previewSplit ~2.8 s、cutOutline ~1.4 s，
   且全部同步阻塞主线程。所以大模型不再自动算布尔预览，只在手动点击时算一次。 */
const SPLIT_AUTO_PREVIEW_LIMIT = 600000;
const SPLIT_KERF_GEO_LIMIT = 150000;

function previewTriCount() {
  const g = state.split.mesh && state.split.mesh.geometry;
  if (!g) return 0;
  return g.index ? g.index.count / 3 : g.attributes.position.count / 3;
}

function clearSplitPreviewMeshes() {
  for (const m of state.splitPreviewMeshes) {
    scene.remove(m);
    if (m.geometry) m.geometry.dispose();
  }
  state.splitPreviewMeshes = [];
  splitOutline.visible = false;
  if (splitOutline.geometry) splitOutline.geometry.dispose();
  splitOutline.geometry = new THREE.BufferGeometry();
}

function clearSplitPreview() {
  clearTimeout(state.splitPreviewTimer);
  state.splitPreviewTimer = null;
  ++state.splitPreviewToken;
  clearSplitPreviewMeshes();
  const st = $('#splitStatus');
  if (st) { st.textContent = ''; st.className = 'fit-note'; }
  const slot = $('#splitSlotBox');
  if (slot) slot.classList.add('hidden');
  const manual = $('#btnSplitPreview');
  if (manual) manual.classList.add('hidden');
  state.splitPreview = null;
}

function scheduleSplitPreview() {
  if (!state.split.mesh) return;
  // v2.4 画圈模式：预览由 runRingPreview 接管（要额外给出「将被切下」的那一块）
  if (ring.active) { clearSplitPreview(); return; }
  if (!state.split.cutterShown) { clearSplitPreview(); return; }
  if (previewTriCount() > SPLIT_AUTO_PREVIEW_LIMIT) {
    // 大模型：不排队，直接给出"可手动计算"的提示，避免主线程被反复卡住
    clearTimeout(state.splitPreviewTimer);
    state.splitPreviewTimer = null;
    state.splitPreview = { ok: true, skipped: true, tri: previewTriCount() };
    renderSplitStatus(state.splitPreview);
    return;
  }
  clearTimeout(state.splitPreviewTimer);
  state.splitPreviewTimer = setTimeout(() => runSplitPreview(false), 200);
}

function runSplitPreview(force = false) {
  const s = state.split;
  if (!s.mesh) return;
  if (!s.cutterShown) { clearSplitPreview(); return; }
  const token = ++state.splitPreviewToken;
  const mesh = s.mesh;
  const cutter = cutterOf();
  const tri = previewTriCount();
  clearSplitPreviewMeshes();
  if (tri > SPLIT_AUTO_PREVIEW_LIMIT && !force) {
    state.splitPreview = { ok: true, skipped: true, tri };
    renderSplitStatus(state.splitPreview);
    return;
  }
  const withGeo = tri <= SPLIT_KERF_GEO_LIMIT;
  let pv, outline;
  try {
    pv = previewSplit(mesh, cutter, { kerfGeo: withGeo });
    outline = (pv.ok && withGeo) ? cutOutline(mesh, cutter) : new Float32Array(0);
  } catch (e) {
    pv = { ok: false, error: e.message || String(e), stats: null };
    outline = new Float32Array(0);
  }
  if (token !== state.splitPreviewToken || state.split.mesh !== mesh) {
    if (pv && pv.kerf && pv.kerf.geo) pv.kerf.geo.dispose();
    return;
  }
  applySplitPreview(pv, outline);
}

function applySplitPreview(pv, outline) {
  state.splitPreview = pv;
  if (pv.kerf && pv.kerf.geo) {
    const m = new THREE.Mesh(pv.kerf.geo, kerfMat);
    m.renderOrder = 900;
    m.userData.isSplitPreview = true;
    scene.add(m);
    state.splitPreviewMeshes.push(m);
  }
  if (outline && outline.length) {
    if (splitOutline.geometry) splitOutline.geometry.dispose();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(outline, 3));
    splitOutline.geometry = g;
    splitOutline.visible = true;
  } else {
    splitOutline.visible = false;
  }
  renderSplitStatus(pv);
}

function renderSplitStatus(pv) {
  const manual = $('#btnSplitPreview');
  if (manual) manual.classList.toggle('hidden', !pv.skipped);
  const st = $('#splitStatus'), slot = $('#splitSlotBox');
  if (!st) return;
  if (pv.skipped) {
    st.className = 'fit-note warn';
    st.innerHTML = `模型有 <b>${fmtTris(pv.tri)}</b> 面，自动预览已关闭以保证流畅。<br>` +
      `可以拖手柄摆好切面后点「计算预览」，或直接「确认切割」（结果会在确认时算出）。`;
    if (slot) slot.classList.add('hidden');
    return;
  }
  if (!pv.ok) {
    st.className = 'fit-note warn';
    st.textContent = pv.error || '预览失败';
    if (slot) slot.classList.add('hidden');
    return;
  }
  const cm3 = v => (v / 1000).toFixed(2) + ' cm³';
  const stats = pv.stats || {};
  let html = `${badgeHtml('cut')}将被锯掉 <b>${pv.kerfVolume.toFixed(1)} mm³</b>`;
  if (pv.separated) {
    st.className = 'fit-note good';
    html += `<br>结果：切成 <b>${stats.solidCount}</b> 件　` +
      `${badgeHtml('a')}${roleName('a')}侧 <b>${cm3(pv.volA)}</b>　` +
      `${badgeHtml('b')}${roleName('b')}侧 <b>${cm3(pv.volB)}</b>`;
    if (stats.groupMode === 'main-vs-rest') {
      html += `<br><span class="warn">按位置分不出两侧，已按「主体 / 其余」归组</span>`;
    }
    if (stats.debris) html += `<br>有 ${stats.debris} 块碎屑已并回主体`;
    if (slot) slot.classList.add('hidden');
  } else {
    st.className = 'fit-note warn';
    html += `<br><span class="warn">没有切断：只开了一道 ${state.split.kerf.toFixed(2)} mm 的槽，模型仍是一个整体</span>`;
    if (stats.cavityCount) html += `<br>切刀没把材料完全分开，试试「加大范围」或「贴合当前部位」`;
    if (slot) slot.classList.remove('hidden');
  }
  st.innerHTML = html;
}

/* ---------------------------------------------------------------- 进入 / 退出 */
/* ---------------------------------------------------------------- 两种切法 */
/* v2.5：进「整件切割」先让用户选一条路——
   custom：像建模软件那样 移动/旋转/缩放 摆切面，形状可选 圆/正方形/六边形；
   ring  ：画一圈 → 用这一圈定切面 → 微调 → 确认切割，其余全隐藏。 */
function setNo(sel, t) { const el = $(sel); if (el) el.textContent = t; }

function resetSplitFlowUI() {
  state.split.flow = null;
  $('#splitPick')?.classList.remove('hidden');
  $('#splitCustom')?.classList.add('hidden');
  $('#splitRingBox')?.classList.add('hidden');
  updateFineVisibility();
  updateRingStatus();
}

function setSplitFlow(flow) {
  const s = state.split;
  if (!s.mesh) return;
  s.flow = flow === 'ring' ? 'ring' : 'custom';
  $('#splitPick')?.classList.add('hidden');
  $('#splitCustom')?.classList.toggle('hidden', s.flow !== 'custom');
  $('#splitRingBox')?.classList.toggle('hidden', s.flow !== 'ring');
  if (s.flow === 'custom') {
    setNo('#noGizmo', '1'); setNo('#noFine', '2'); setNo('#noOk', '3');
    if (ring.active) endRing(false);
    if (lasso.active || lasso.drawing) cancelLasso(true);
    clearCutOff();
    // 小模型：刚摆好刀先不自动算预览（一进来就报「没切断」会吓人），等用户动一下再算
    // 大模型：本来就不自动算，反而要把「自动预览已关闭、可手动计算」提前说清楚
    s.quiet = previewTriCount() <= SPLIT_AUTO_PREVIEW_LIMIT;
    setCutterVisible(true);
    syncSplit();
    rebaseSplit();
    if (s.quiet) clearSplitPreview();   // 安静态：把自动预览残留的结果行清掉
    toast('拖箭头移动、拖圆环旋转、拖方块缩放；形状在「微调」里换');
  } else {
    setNo('#noRing', '1'); setNo('#noDone', '2'); setNo('#noFine', '3'); setNo('#noOk', '4');
    s.quiet = false;
    setCutterVisible(false);
    clearCutOff();
    updateRingStatus();
    toast('点「开始画圈」，围着要切的地方画一圈');
  }
  invalidate();
}

function backToPick() {
  const s = state.split;
  if (!s.mesh) return;
  if (ring.active) endRing(false);
  if (lasso.active || lasso.drawing) cancelLasso(true);
  setCutterVisible(false);
  resetSplitFlowUI();
  invalidate();
}

function setCutShape(shape) {
  const s = state.split;
  if (!s.mesh) return;
  touchCutter();
  s.shape = (shape === 'square' || shape === 'hex') ? shape : 'disc';
  document.querySelectorAll('#cutShape button').forEach(b => b.classList.toggle('on', b.dataset.shape === s.shape));
  const sq = $('#splitSquare');
  if (sq) sq.checked = s.shape === 'square';
  updateCutShapeVisuals();
  if (!s.cutterShown) setCutterVisible(true);
  syncSplit();
}

function enterSplit(mesh) {
  if (!mesh) { toast('先点一个零件', 'err'); return; }
  const box = new THREE.Box3().setFromObject(mesh);
  const c = box.getCenter(new THREE.Vector3());
  const sz = box.getSize(new THREE.Vector3());
  const s = state.split;
  s.diag = Math.max(8, sz.length());
  s.mode = 'local';
  s.kerf = 0.2;
  s.shape = 'disc';
  // 默认就够小：不会一进来就把整个模型切开
  s.radius = Math.max(4, Math.min(Math.min(sz.x, sz.y, sz.z) * 0.6, 30));

  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  const n = dir.clone().negate().normalize();

  splitDisc.position.copy(c);
  splitDisc.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  splitDisc.scale.set(s.radius, s.radius, 1);
  // 切盘/圆环/手柄先不显示：一进切割就把切面糊在模型上会挡视线，
  // 也让「圈选」无处下笔。等圈选完成或点「手动摆切刀」再摆出来。

  s.mesh = mesh;
  s.normal.copy(n);
  s.point.copy(c);
  s.size = s.radius * 2;

  transform.attach(splitDisc);
  transform.setMode('translate');
  transform.setSpace('local');   // Z 轴 = 切面法线（前后）；X/Y 在切面内平移
  transform.showX = true; transform.showY = true; transform.showZ = true;
  transform.enabled = true;

  document.querySelectorAll('#gizmoMode button').forEach(b => b.classList.toggle('on', b.dataset.mode === 'translate'));
  document.querySelectorAll('#splitMode button').forEach(b => b.classList.toggle('on', b.dataset.mode === s.mode));
  const sq = $('#splitSquare');
  if (sq) sq.checked = s.shape === 'square';
  const oEl = $('#splitOrient');
  if (oEl) oEl.value = s.orient;
  updateCutShapeVisuals();
  document.querySelectorAll('#cutShape button').forEach(b => b.classList.toggle('on', b.dataset.shape === s.shape));
  const rEl0 = $('#splitRadius');
  if (rEl0) rEl0.max = String(Math.max(20, Math.ceil(s.diag)));
  const wholeChk = $('#chkWholeCut');
  if (wholeChk) wholeChk.checked = false;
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
  placeCutterVisuals();
  rebaseSplit();
  setCutterVisible(false);
  syncSplit();
  resizeLasso();
  updateSplitUndoButton();
  resetSplitFlowUI();
  setFoot('split');
  invalidate();
  setTimeout(() => $('#splitPanel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  toast('先选一种切法：自己摆切刀，或者在模型上画一圈');
}

function exitSplit() {
  if (ring.active) endRing(false);
  if (lasso.active || lasso.drawing) cancelLasso(true);
  clearSplitPreview();
  clearCutOff();
  setSplitView(false);
  state.split.mesh = null;
  state.split.cutterShown = false;
  splitDisc.visible = false;
  splitRing.visible = false;
  splitZone.visible = false;
  splitOutline.visible = false;
  transform.detach();
  transform.enabled = false;
  controls.enabled = true;
  $('#splitPanel').classList.add('hidden');
  setFoot('step' + state.step);
  renderParts();
  invalidate();
}

function updateSplitUndoButton() {
  const b = $('#btnSplitUndo');
  if (b) b.disabled = !state.splitHistory.length;
}

/* 「贴合当前部位」：按切面处的实际截面求刚好能切断的圆心与半径 */
function fitCutterToPart(force = false) {
  const s = state.split;
  if (!s.mesh) return;
  ringYield();
  const n = s.normal.clone().normalize();
  const refined = refineCutterBySection(s.mesh, {
    point: s.point.clone(), normal: n, radius: 1e6, kerf: s.kerf, shape: s.shape,
  });
  if (!refined) { toast('切面没有穿过模型，先把切面挪到模型上', 'err'); return; }
  applyCutter(refined.point, refined.normal, refined.radius);
  toast(`已贴合当前部位：作用半径 ${s.radius.toFixed(1)} mm`);
}

/* 大模型手动触发的重计算：给 loading 提示，避免用户以为卡死 */
async function withHeavyLoading(label, fn) {
  if (!state.split.mesh || state.busy) return;
  state.busy = true;
  setLoading(true, label);
  await new Promise(r => setTimeout(r, 40));
  try { fn(); }
  catch (e) { console.error(e); toast(e.message || '计算失败', 'err'); }
  finally { state.busy = false; setLoading(false); }
}

function coverWholePart() {
  const s = state.split;
  if (!s.mesh) return;
  touchCutter();
  s.mode = 'whole';
  document.querySelectorAll('#splitMode button').forEach(b => b.classList.toggle('on', b.dataset.mode === 'whole'));
  const chk = $('#chkWholeCut');
  if (chk) chk.checked = true;
  setCutterVisible(true);
  applyCutter(null, null, s.diag);
  toast('已覆盖整件：一刀切到底');
}

/* ---------------------------------------------------------------- 确认 / 撤销 */
async function confirmSplit() {
  const mesh = state.split.mesh;
  if (!mesh || state.busy) return;
  ringYield();          // v2.4：画圈模式先收尾，保留它算出的切面
  const s = state.split;
  if (!s.cutterShown) {   // 还没定切面就确认，会按默认位置切一半，先拦住
    toast('先画一圈，或点「手动摆切刀」定好切面再确认', 'err');
    return;
  }
  const cutter = cutterOf();
  state.busy = true;
  setLoading(true, '切割中…');
  await new Promise(r => setTimeout(r, 30));
  try {
    // 这个零件如果已经参与过加销钉（含「一起让位」的那几件），先恢复原始几何并从 history 移除，
    // 否则切完会留下指向已移出场景零件的"幽灵记录" —— 导出时还会把切之前的旧件一起带出去。
    for (const i of recordsTouching(state.history, mesh)) {
      const [h] = state.history.splice(i, 1);
      restoreGroup(h);
    }
    afterRollback();
    clearAutoPreview();
    clearCutPreview();

    const res = splitLocal(mesh, cutter);
    const parentName = mesh.name;
    const mk = (geo, name) => {
      const m = new THREE.Mesh(geo, mesh.material.clone());
      m.name = name;
      m.userData.isPart = true;
      scene.add(m);
      state.parts.push(m);
      return m;
    };

    if (res.separated) {
      const nameA = `${parentName}_A`, nameB = `${parentName}_B`;
      scene.remove(mesh);
      state.parts = state.parts.filter(p => p !== mesh);
      const A = mk(res.geoA, nameA);
      const B = mk(res.geoB, nameB);
      state.splitHistory.push({ name: parentName, prev: mesh, next: [A, B], kind: 'split' });
      if (state.splitHistory.length > 10) {
        const old = state.splitHistory.shift();
        if (old.prev && old.prev.geometry) old.prev.geometry.dispose();
      }
      exitSplit();
      state.a = A; state.b = B;
      refresh.mark(['colors', 'parts', 'stats']);
      refresh.flush();
      setStep(2);
      await analyze({ point: cutter.point, normal: cutter.normal, radius: cutter.radius, kerf: s.kerf });
      unlockStep(3);
      updateStepButtons();
      const big = res.volA >= res.volB ? nameA : nameB;
      toast(`已切开：${nameA} / ${nameB}（主体是 ${big}），可以继续布点`);
    } else {
      // 只开了一道槽：零件数不变
      const m = mk(res.geoRest, parentName);
      m.userData = { ...mesh.userData, isPart: true };
      m.position.copy(mesh.position);
      m.quaternion.copy(mesh.quaternion);
      m.scale.copy(mesh.scale);
      scene.remove(mesh);
      state.parts = state.parts.filter(p => p !== mesh);
      if (state.a === mesh) state.a = m;
      if (state.b === mesh) state.b = m;
      state.splitHistory.push({ name: parentName, prev: mesh, next: [m], kind: 'slot' });
      exitSplit();
      refresh.mark(['colors', 'parts', 'stats']);
      refresh.flush();
      if (res.fake) {
        toast(`这一刀没把模型切断：切刀范围（作用半径 ${s.radius.toFixed(0)} mm）只盖住了一部分，只开了一道 ${s.kerf.toFixed(2)} mm 的槽。点「加大范围」或把圈画在更细的位置再试`, 'err');
      } else {
        toast(`已在 ${parentName} 上开了一道 ${s.kerf.toFixed(2)} mm 的槽（没有切断）`);
      }
    }
    updateSplitUndoButton();
  } catch (e) {
    console.error(e);
    toast(e.message || '切割失败', 'err');
  } finally {
    state.busy = false;
    setLoading(false);
  }
}

function undoSplit() {
  const rec = state.splitHistory.pop();
  if (!rec) { toast('没有可以撤销的切割', 'err'); return; }
  if (state.busy) return;
  for (const m of rec.next) {
    for (const i of recordsTouching(state.history, m)) {
      const [h] = state.history.splice(i, 1);
      restoreGroup(h);
    }
    scene.remove(m);
    state.parts = state.parts.filter(p => p !== m);
    if (m.geometry) m.geometry.dispose();
    if (m.material) m.material.dispose();
  }
  const prev = rec.prev;
  if (prev.material) prev.material.opacity = 1;
  scene.add(prev);
  if (!state.parts.includes(prev)) state.parts.push(prev);
  state.a = prev;
  state.b = null;
  state.info = null;
  state.overlap = null;
  afterRollback();
  clearAutoPreview();
  clearCutPreview();
  refresh.mark(['colors', 'parts', 'stats', 'history', 'interface', 'splitUndo']);
  refresh.flush();
  toast(`已撤销切割：${rec.name} 恢复原样`);
}

/* ---------------------------------------------------------------- 圈选定切面（v1.3 重写） */
const lassoCanvas = $('#lasso');
const lctx = lassoCanvas.getContext('2d');
const lasso = { active: false, drawing: false, pts: [], fadeToken: 0, prevShown: false };

function resizeLasso() {
  if (!lassoCanvas) return;
  const r = canvas.getBoundingClientRect();
  lassoCanvas.width = r.width;
  lassoCanvas.height = r.height;
}
window.addEventListener('resize', resizeLasso);
window.addEventListener('blur', () => {
  if (ring.active) { if (ring.drawing) ringAbortStroke(); return; }
  if (lasso.active || lasso.drawing) cancelLasso(true);
});
canvas.addEventListener('pointercancel', () => {
  if (ring.active) { if (ring.drawing) ringAbortStroke(); return; }
  if (lasso.active || lasso.drawing) cancelLasso(true);
});
window.addEventListener('keydown', (e) => {
  if (ring.active) {
    if (e.key === 'Escape') { e.preventDefault(); endRing(false); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); ringUndo(); }
    return;
  }
  if (e.key === 'Escape' && (lasso.active || lasso.drawing)) {
    e.preventDefault();
    cancelLasso();
  }
});

/* 最小包围圆已搬到 cutting/gesture.js（minEnclosingCircle），这里直接用 */

function drawLassoPath(alpha = 1, pts = lasso.pts, circ = null) {
  if (!lctx) return;
  lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
  if (pts.length < 2) return;
  lctx.save();
  lctx.globalAlpha = alpha;
  lctx.beginPath();
  lctx.moveTo(pts[0].x, pts[0].y);
  for (const p of pts) lctx.lineTo(p.x, p.y);
  lctx.strokeStyle = '#ff5d5d';
  lctx.lineWidth = 2.5;
  lctx.lineJoin = 'round';
  lctx.stroke();
  lctx.fillStyle = 'rgba(255, 93, 93, .12)';
  lctx.fill();
  const c = circ || (pts.length >= 6 ? minEnclosingCircle(pts) : null);
  if (c) {
    lctx.setLineDash([6, 5]);
    lctx.beginPath();
    lctx.arc(c.x, c.y, c.r, 0, Math.PI * 2);
    lctx.strokeStyle = '#7fdcff';
    lctx.lineWidth = 1.6;
    lctx.stroke();
    lctx.setLineDash([]);
    lctx.beginPath();
    lctx.moveTo(c.x - 7, c.y); lctx.lineTo(c.x + 7, c.y);
    lctx.moveTo(c.x, c.y - 7); lctx.lineTo(c.x, c.y + 7);
    lctx.strokeStyle = '#ffffff';
    lctx.lineWidth = 1.6;
    lctx.stroke();
  }
  lctx.restore();
}

function fadeLasso(pts, circ) {
  const token = ++lasso.fadeToken;
  const t0 = performance.now();
  const dur = 620;
  const step = () => {
    if (token !== lasso.fadeToken) return;
    const k = Math.min(1, (performance.now() - t0) / dur);
    drawLassoPath(1 - k, pts, circ);
    if (k < 1) requestAnimationFrame(step);
    else lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
  };
  requestAnimationFrame(step);
}

function startLasso() {
  if (!state.split.mesh) { toast('先进入整件切割', 'err'); return; }
  lasso.active = true;
  lasso.pts = [];
  lasso.prevShown = state.split.cutterShown;
  setCutterVisible(false);    // 切盘和手柄会挡住要画的那一块，圈选期间先收起
  ++lasso.fadeToken;
  lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
  canvas.style.cursor = 'crosshair';
  controls.enabled = false;   // 圈选期间锁住相机，否则左键拖动会同时转动模型
  toast('在模型上画一圈（围住要切的位置），松手生成切面；Esc 或右键取消');
}

function cancelLasso(silent = false) {
  if (!lasso.active && !lasso.drawing) return;
  lasso.drawing = false;
  lasso.active = false;
  ++lasso.fadeToken;
  lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
  canvas.style.cursor = 'default';
  controls.enabled = true;
  if (!silent) {
    setCutterVisible(!!lasso.prevShown);   // 取消圈选：切刀恢复成进圈选前的样子
    toast('已取消圈选');
  }
}

/* 屏幕上某点对应的模型表面点（BVH 加速；圈心落在空处时用最近点兜底） */
function surfacePointAt(sx, sy, rect, mesh) {
  const ndc = new THREE.Vector2((sx / rect.width) * 2 - 1, -(sy / rect.height) * 2 + 1);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndc, camera);
  const inv = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
  const local = ray.ray.clone().applyMatrix4(inv);
  const bvh = bvhOf(mesh);
  const hit = bvh.raycastFirst(local, THREE.DoubleSide);
  if (hit) return hit.point.clone().applyMatrix4(mesh.matrixWorld);
  const box = new THREE.Box3().setFromObject(mesh);
  const c = box.getCenter(new THREE.Vector3());
  const t = Math.max(0, c.clone().sub(ray.ray.origin).dot(ray.ray.direction));
  const q = ray.ray.origin.clone().addScaledVector(ray.ray.direction, t);
  const qLocal = q.clone().applyMatrix4(inv);
  const near = bvh.closestPointToPoint(qLocal, new THREE.Vector3());
  if (!near) return null;
  if (near.distance > box.getSize(new THREE.Vector3()).length() * 0.15) return null;
  return near.point.clone().applyMatrix4(mesh.matrixWorld);
}

/* 圈内 61 点采样（1 个圆心 + 3 圈同心环 × 20），收集模型表面命中点 */
function sampleCircleHits(cx, cy, R, mesh, rect) {
  const pts = [];
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const inv = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
  const bvh = bvhOf(mesh);
  const add = (sx, sy) => {
    ndc.set((sx / rect.width) * 2 - 1, -(sy / rect.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const local = ray.ray.clone().applyMatrix4(inv);
    const hit = bvh.raycastFirst(local, THREE.DoubleSide);
    if (hit) pts.push(hit.point.clone().applyMatrix4(mesh.matrixWorld));
  };
  add(cx, cy);
  for (const f of [0.34, 0.67, 1.0]) {
    for (let k = 0; k < 20; k++) {
      const a = k / 20 * Math.PI * 2;
      add(cx + Math.cos(a) * R * f, cy + Math.sin(a) * R * f);
    }
  }
  return pts;
}

/* 竖直切面法线 / 法线符号：已搬到 cutting/gesture.js（verticalNormal / pickSign） */

function finishLasso() {
  if (!state.split.mesh) { cancelLasso(true); return; }
  lasso.drawing = false;
  lasso.active = false;
  canvas.style.cursor = 'default';
  controls.enabled = true;
  const pts = lasso.pts.slice();
  if (pts.length < 6) { lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height); return; }

  const rect = canvas.getBoundingClientRect();
  const mesh = state.split.mesh;
  const s = state.split;
  const circ = minEnclosingCircle(pts);

  const anchor = surfacePointAt(circ.x, circ.y, rect, mesh);
  if (!anchor) {
    lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
    setCutterVisible(!!lasso.prevShown);
    toast('圈没有落在模型上，把圈往模型上挪一点再试', 'err');
    return;
  }

  const camDir = new THREE.Vector3();
  camera.getWorldDirection(camDir);
  const samples = sampleCircleHits(circ.x, circ.y, circ.r, mesh, rect);
  const ax = samples.length >= 8 ? shapeAxes(samples) : null;

  let normal = null, mode = s.orient;
  if (s.orient === 'screen') {
    normal = camDir.clone().negate();
  } else if (s.orient === 'vertical') {
    normal = verticalNormal(camDir);
  } else if (s.orient === 'horizontal') {
    normal = new THREE.Vector3(0, 0, 1);
  } else if (s.orient === 'limb') {
    if (!ax) { setCutterVisible(!!lasso.prevShown); toast('圈太小或没盖住模型，判断不出走向', 'err'); return; }
    normal = pickSign(ax.axes[0], camDir);
  } else if (s.orient === 'face') {
    if (!ax) { setCutterVisible(!!lasso.prevShown); toast('圈太小或没盖住模型，判断不出朝向', 'err'); return; }
    normal = pickSign(ax.axes[2], camDir);
  } else {
    // auto：只有明确细长（圈住的是肢体/杆件）才横切，其余一律退回「平行屏幕」。
    // 贴面（扁平）不作为默认 —— 圈到一块平面时，切面平行于表面几乎总是用户不想要的。
    if (ax && ax.elong >= 1.5) { normal = pickSign(ax.axes[0], camDir); mode = 'limb'; }
    else { normal = camDir.clone().negate(); mode = 'screen'; }
  }

  let cutter;
  if (mode === 'screen') {
    const dist = camera.position.distanceTo(anchor);
    const worldPerPixel = 2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / rect.height;
    cutter = { point: anchor.clone(), normal: normal.clone(), radius: Math.max(4, circ.r * worldPerPixel * 1.08) };
  } else {
    if (samples.length < 8) { toast('圈太小或没盖住模型，已按视角定面', 'err'); mode = 'screen'; }
    cutter = samples.length >= 8
      ? fitCutterToPoints(samples, normal, anchor)
      : { point: anchor.clone(), normal: normal.clone(), radius: 6 };
    // 采样只落在朝向相机的半边，圆心会偏、半径会偏小 → 用切面真实截面修正。
    // 大模型上两次 cutOutline 约 2.9 s，圈选时跳过，用放大半径兜底。
    if (previewTriCount() <= SPLIT_AUTO_PREVIEW_LIMIT) {
      const refined = refineCutterBySection(mesh, { ...cutter, kerf: s.kerf, shape: s.shape });
      if (refined) cutter = refined;
    } else {
      cutter.radius *= 1.4;
    }
  }

  s.mode = 'local';
  document.querySelectorAll('#splitMode button').forEach(b => b.classList.toggle('on', b.dataset.mode === 'local'));
  applyCutter(cutter.point, cutter.normal, cutter.radius);
  fadeLasso(pts, circ);
  state.lassoNote = { mode, samples: samples.length, radius: cutter.radius, elong: ax ? ax.elong : null, flat: ax ? ax.flat : null };

  const label = { limb: '横切肢体', face: '贴合该面', screen: '平行屏幕', vertical: '竖直', horizontal: '水平' }[mode] || mode;
  const tip = mode === 'screen' && s.orient === 'auto'
    ? '（没能判断走向，可在下拉里改成「横切肢体」）' : '';
  toast(`已按圈选定面：${label} · 作用半径 ${cutter.radius.toFixed(1)} mm${tip}`);
}

/* ================================================================ v2.4 表面画圈切割（表面环切）
   与上面的「屏幕圆圈选」完全独立：旧的 lasso 对象、startLasso/finishLasso/cancelLasso、
   lassoSelect 钩子一行未改，老测试照旧通过。
   新流程：沿模型表面画圈（可分多笔，笔与笔之间解锁相机）→ 笔迹投影到表面 →
   拟合平面 + 圆 → 切刀 → 立刻显示「将被切下」的那一块。 */

const RING_MIN_STEP_PX = 5;      // 指针每移动 5px 才记一个点
const RING_MAX_POINTS = 400;     // 整圈点数上限（超出抽稀）
const RING_OFFSET = 0.15;        // 3D 圈线沿法线外推，防 z-fighting

const ring = {
  active: false,
  drawing: false,
  strokes: [],            // 已完成的笔：[{ pts:[{sx,sy,p,n}] }]
  cur: null,              // 正在画的一笔
  fit: null,              // cutterFromRing 的结果
  closed: false,
  coverage: 0,
  status: 'empty',
  diag: null,             // 校验 / 预览结果，供状态行与测试读取
  cutOff: null,           // { side, volume }
  token: 0,
  timer: null,
  prevShown: false,       // 进画圈前切刀是否显示（取消时恢复）
  leftRotate: false,      // 「左键改为转模型」
  hideCutOff: false,      // 「隐藏将被切下的部分」
  savedMouseButtons: null,
};

/* ---- 场景对象：3D 圈线 / 起终点标记 / 将被切下的那一块 ---- */
const ringMatSolid = new LineMaterial({ color: COL_A, linewidth: 3, depthTest: true, transparent: true, opacity: 1 });
const ringMatInferred = new LineMaterial({
  color: COL_CUT, linewidth: 2, dashed: true, dashSize: 1.4, gapSize: 1.1,
  depthTest: false, transparent: true, opacity: 0.6,
});
const ringLineSolid = new LineSegments2(new LineSegmentsGeometry(), ringMatSolid);
const ringLineInferred = new LineSegments2(new LineSegmentsGeometry(), ringMatInferred);
ringLineSolid.frustumCulled = ringLineInferred.frustumCulled = false;
ringLineSolid.renderOrder = 997;
ringLineInferred.renderOrder = 999;
ringLineSolid.visible = ringLineInferred.visible = false;
scene.add(ringLineSolid, ringLineInferred);

function ringDotTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.beginPath(); g.arc(32, 32, 26, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const ringDotTex = ringDotTexture();
const ringDotStart = new THREE.Sprite(new THREE.SpriteMaterial({ map: ringDotTex, color: COL_A, depthTest: false, transparent: true }));
const ringDotEnd = new THREE.Sprite(new THREE.SpriteMaterial({ map: ringDotTex, color: COL_CUT, depthTest: false, transparent: true }));
ringDotStart.renderOrder = 1000; ringDotEnd.renderOrder = 1000;
ringDotStart.visible = ringDotEnd.visible = false;
scene.add(ringDotStart, ringDotEnd);

const cutOffMat = new THREE.MeshBasicMaterial({
  color: COL_CUT, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide,
});
const cutOffMesh = new THREE.Mesh(new THREE.BufferGeometry(), cutOffMat);
cutOffMesh.renderOrder = 901;
cutOffMesh.visible = false;
scene.add(cutOffMesh);

function clearCutOff() {
  if (cutOffMesh.geometry) cutOffMesh.geometry.dispose();
  cutOffMesh.geometry = new THREE.BufferGeometry();
  cutOffMesh.visible = false;
  ring.cutOff = null;
}
function setCutOff(geo, side, volSmall) {
  if (cutOffMesh.geometry) cutOffMesh.geometry.dispose();
  if (!geo || ring.hideCutOff) {
    cutOffMesh.geometry = new THREE.BufferGeometry();
    cutOffMesh.visible = false;
    ring.cutOff = null;
    if (geo) geo.dispose();
    return;
  }
  cutOffMesh.geometry = geo;
  cutOffMesh.visible = true;
  ring.cutOff = { side, volume: volSmall };
}

/* ---- 表面投影：屏幕点 → 模型表面世界点 + 朝外的法线 ---- */
function surfaceHitAt(sx, sy, rect, mesh) {
  const ndc = new THREE.Vector2((sx / rect.width) * 2 - 1, -(sy / rect.height) * 2 + 1);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndc, camera);
  const inv = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
  const local = ray.ray.clone().applyMatrix4(inv);
  const bvh = bvhOf(mesh);
  const hit = bvh.raycastFirst(local, THREE.DoubleSide);
  if (!hit) return null;
  const p = hit.point.clone().applyMatrix4(mesh.matrixWorld);
  const n = new THREE.Vector3(0, 0, 1);
  if (hit.face && hit.face.normal) {
    n.copy(hit.face.normal)
      .applyMatrix3(new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld))
      .normalize();
  }
  if (n.dot(ray.ray.direction) > 0) n.negate();   // 必须是朝外的法线
  return { p, n };
}

/* ---- 相机按键：左键留给画笔，右键转模型 ---- */
function ringApplyMouseButtons() {
  if (!ring.savedMouseButtons) ring.savedMouseButtons = { ...controls.mouseButtons };
  if (ring.leftRotate) {
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
  } else {
    controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
  }
}
function ringRestoreMouseButtons() {
  if (ring.savedMouseButtons) controls.mouseButtons = ring.savedMouseButtons;
  ring.savedMouseButtons = null;
}

/* ---- 3D 圈线渲染 ---- */
function ringSetLine(line, positions, dashed = false) {
  if (line.geometry) line.geometry.dispose();
  line.geometry = new LineSegmentsGeometry();
  if (positions.length >= 6) {
    line.geometry.setPositions(positions);
    line.visible = true;
    if (dashed) line.computeLineDistances();
  } else {
    line.visible = false;
  }
}
function ringFirstPoint() {
  for (const st of ring.strokes) for (const q of st.pts) if (q.p) return q.p;
  return null;
}
function ringLastPoint() {
  for (let i = ring.strokes.length - 1; i >= 0; i--) {
    const pts = ring.strokes[i].pts;
    for (let j = pts.length - 1; j >= 0; j--) if (pts[j].p) return pts[j].p;
  }
  return null;
}
function ringRenderLines() {
  const pos = [];
  for (const st of ring.strokes) {
    for (let i = 1; i < st.pts.length; i++) {
      const a = st.pts[i - 1], b = st.pts[i];
      if (!a.p || !b.p) continue;
      pos.push(
        a.p.x + a.n.x * RING_OFFSET, a.p.y + a.n.y * RING_OFFSET, a.p.z + a.n.z * RING_OFFSET,
        b.p.x + b.n.x * RING_OFFSET, b.p.y + b.n.y * RING_OFFSET, b.p.z + b.n.z * RING_OFFSET,
      );
    }
  }
  ringSetLine(ringLineSolid, pos, false);

  const f = ring.fit;
  const sec = ring.section;   // v2.4.2：虚线补全按「修正后的真实截面」画，跟实际要切的一致
  if (f && f.ok && ring.coverage < 359) {
    const cp = sec ? sec.point : f.point;
    const cn = sec ? sec.normal : f.normal;
    const cr = sec ? sec.radius : f.ringRadius;
    const circ = ringCirclePoints(cp, cn, cr, 96);
    const ip = [];
    for (let i = 1; i < circ.length; i++) ip.push(circ[i - 1].x, circ[i - 1].y, circ[i - 1].z, circ[i].x, circ[i].y, circ[i].z);
    const dash = Math.max(0.4, cr * 0.14);
    ringMatInferred.dashSize = dash;
    ringMatInferred.gapSize = dash * 0.8;
    ringSetLine(ringLineInferred, ip, true);
  } else {
    ringSetLine(ringLineInferred, [], true);
  }

  // 起终点标记（屏幕尺寸固定约 11px）
  const first = ringFirstPoint(), last = ringLastPoint();
  const place = (sp, pt) => {
    if (!pt) { sp.visible = false; return; }
    const d = camera.position.distanceTo(pt);
    const wpp = 2 * d * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.max(1, canvas.clientHeight);
    sp.position.copy(pt);
    sp.scale.set(wpp * 11, wpp * 11, 1);
    sp.visible = true;
  };
  place(ringDotStart, first);
  place(ringDotEnd, last && last !== first ? last : null);
  invalidate();
}

/* ---- 收集所有有效表面点 ---- */
function ringAllPoints() {
  const pts = [], nrm = [];
  for (const st of ring.strokes) for (const q of st.pts) if (q.p) { pts.push(q.p); nrm.push(q.n); }
  return { pts, nrm };
}
/* 点数超限时等距抽稀（保留首尾）—— 算法在 cutting/gesture.js 的 thinStrokes 里 */
function ringThin() {
  const total = ring.strokes.reduce((n, st) => n + st.pts.length, 0);
  if (total <= RING_MAX_POINTS) return;
  ring.strokes = thinStrokes(ring.strokes, RING_MAX_POINTS);
}

/* ---- 一笔的开始 / 追加 / 结束 ---- */
function ringBeginStroke(e) {
  const r = canvas.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  const hit = surfaceHitAt(sx, sy, r, state.split.mesh);
  ring.drawing = true;
  ring.cur = { pts: [{ sx, sy, p: hit ? hit.p : null, n: hit ? hit.n : null }] };
  controls.enabled = false;                       // 只在这一笔期间锁相机
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
  lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
  invalidate();
}
function ringAddPoint(e) {
  if (!ring.cur) return;
  const r = canvas.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  const last = ring.cur.pts[ring.cur.pts.length - 1];
  const ds = Math.hypot(sx - last.sx, sy - last.sy);
  if (ds < RING_MIN_STEP_PX) return;
  const hit = surfaceHitAt(sx, sy, r, state.split.mesh);
  if (hit && last.p) {
    // 跳变保护：从一个零件跳到另一个零件 / 背面时丢弃该点
    const wpp = 2 * camera.position.distanceTo(last.p) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.max(1, r.height);
    if (hit.p.distanceTo(last.p) > 3 * ds * wpp) {
      ring.cur.pts.push({ sx, sy, p: null, n: null });
      ringDrawCurrentStroke();
      return;
    }
  }
  ring.cur.pts.push({ sx, sy, p: hit ? hit.p : null, n: hit ? hit.n : null });
  ringDrawCurrentStroke();
}
function ringDrawCurrentStroke() {
  lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
  if (!ring.cur || ring.cur.pts.length < 2) return;
  lctx.save();
  lctx.lineWidth = 2.5;
  lctx.lineJoin = 'round';
  lctx.strokeStyle = 'rgba(229,72,77,.95)';
  lctx.beginPath();
  ring.cur.pts.forEach((q, i) => { if (i === 0) lctx.moveTo(q.sx, q.sy); else lctx.lineTo(q.sx, q.sy); });
  lctx.stroke();
  lctx.restore();
}
function ringEndStroke() {
  if (!ring.drawing) return;
  ring.drawing = false;
  controls.enabled = true;                        // 松手立刻解锁相机
  const cur = ring.cur;
  ring.cur = null;
  lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
  if (cur && cur.pts.length >= 2) {
    ring.strokes.push(cur);
    ringThin();
  }
  recomputeRing(true);
}
function ringAbortStroke() {
  ring.drawing = false;
  ring.cur = null;
  controls.enabled = true;
  lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
  invalidate();
}
function ringUndo() {
  if (!ring.active) return;
  if (ring.drawing) { ringAbortStroke(); return; }
  if (!ring.strokes.length) return;
  ring.strokes.pop();
  recomputeRing(true);
  toast('已撤销上一笔');
}
function ringClear() {
  if (!ring.active) return;
  ringAbortStroke();
  ring.strokes = [];
  recomputeRing(true);
  toast('已清空，可以重画');
}

/* 把切刀摆到画圈算出的位置；画圈期间不挂手柄，避免和画笔抢鼠标 */
function ringApplyCutter(point, normal, radius) {
  const s = state.split;
  if (!s.mesh) return;
  if (!s.cutterShown) setCutterVisible(true);
  splitDisc.position.copy(point);
  splitDisc.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal.clone().normalize());
  s.radius = Math.max(1, radius);
  splitDisc.scale.set(s.radius, s.radius, 1);
  syncSplit();
  rebaseSplit();
  transform.detach();
  transform.enabled = false;
}

/* Tier 1：切面与模型的交线是否完整落在圆盘内、是否同时穿过多个部位 */
function ringCheckSection(point, normal, radius) {
  const s = state.split;
  const out = { tier: 1 };
  try {
    const base = { point, normal, kerf: s.kerf, shape: s.shape };
    const sec = cutOutline(s.mesh, { ...base, radius: radius * 1.02 });
    if (!sec.length) { out.outOfModel = true; return out; }
    const st1 = outlineStats(sec, point, normal);
    const sec2 = cutOutline(s.mesh, { ...base, radius: radius * 1.3 });
    const st2 = outlineStats(sec2, point, normal);
    out.maxR = st1.maxR;
    out.length = st1.length;
    out.maxR2 = st2.maxR;
    out.sectionBigger = st2.maxR > radius || st2.length > st1.length * 1.08;
    out.contours = sectionContourCount(sec, { minLen: Math.max(1, st1.length * 0.05) });
    out.multiPart = !out.sectionBigger && out.contours > 1;
  } catch (e) {
    out.error = e.message || String(e);
  }
  return out;
}

/* ---- 核心：拟合 → 切刀 → 校验 → 预览 ---- */
function recomputeRing(withPreview) {
  clearTimeout(ring.timer);
  ring.timer = null;
  const s = state.split;
  ring.diag = null;
  if (!s.mesh || !ring.strokes.length) {
    ring.fit = null; ring.closed = false; ring.coverage = 0; ring.status = 'empty';
    ring.section = null;
    setCutterVisible(false);
    clearCutOff();
    ringRenderLines();
    updateRingStatus(); updateRingCoach();
    return;
  }
  const { pts, nrm } = ringAllPoints();
  const camDir = new THREE.Vector3();
  camera.getWorldDirection(camDir);
  const fit = cutterFromRing(pts, nrm, { camDir, first: ringFirstPoint(), last: ringLastPoint() });
  ring.fit = fit;
  ring.coverage = fit.coverage;
  ring.closed = fit.closed;
  ringRenderLines();

  if (!fit.ok) {
    ring.status = pts.length < 8 ? 'few' : 'no-direction';
    ring.section = null;
    setCutterVisible(false);
    clearCutOff();
    updateRingStatus(); updateRingCoach();
    return;
  }

  const tri = previewTriCount();
  const big = tri > SPLIT_AUTO_PREVIEW_LIMIT;
  let point = fit.point.clone(), normal = fit.normal.clone(), radius = fit.radius;
  let chk = null, refineNote = null;

  // v2.4.2：先按「这一刀的真实截面」把圆心与半径修正一遍。
  // 画圈只能碰到朝向相机的那半圈，直接按笔迹求圆会偏心 + 半径偏小，
  // 一百多万面的模型上尤其明显（实测手臂：半径 8.1 mm、偏 23 mm，切出来就是歪的）。
  const anchor = fit.plane && fit.plane.centroid ? fit.plane.centroid : null;
  const avgN = fit.plane && fit.plane.avgNormal ? fit.plane.avgNormal : null;
  let sec = null;
  try {
    sec = refineCutterFromSection(s.mesh, { point, normal, radius, kerf: s.kerf },
      { anchor, search: true, ringRadius: fit.ringRadius, avgNormal: avgN });
  } catch (e) { sec = null; }
  ring.section = sec;
  if (acceptSectionRadius(sec && sec.radius, radius)) {
    point = sec.point.clone();
    radius = sec.radius;
    if (adoptSectionNormal(sec.normal, normal)) normal = sec.normal.clone();   // 斜着切的按截面扳正
  } else if (sec) {
    refineNote = 'section-rejected';
  }

  if (big) {
    // 大模型：截面信息已经够用，省掉 Manifold 求交那一步
    if (sec) chk = { tier: 1, contours: sec.contours, multiPart: false, sectionBigger: false, maxR: sec.sectionR, fromSection: true };
  } else {
    // 用切面真实截面修正圆心与半径；采纳阈值防止把躯干算进来
    try {
      const ref = refineCutterBySection(s.mesh, { point, normal, radius, kerf: s.kerf, shape: s.shape },
        { grow: 1.15, pad: 0.5, minR: 2, passes: 2 });
      if (ref && acceptRefinedRadius(ref.radius, radius, fit.ringRadius)) {
        point = ref.point.clone(); normal = ref.normal.clone(); radius = ref.radius;
      } else if (ref) {
        refineNote = 'refine-rejected';
      }
    } catch (e) { /* 修正失败就用画圈本身的结果 */ }
    chk = ringCheckSection(point, normal, radius);
  }
  ringApplyCutter(point, normal, radius);
  ring.diag = { tier: chk ? 1 : 0, chk, big, tri, refineNote, section: sec };
  ring.status = 'partial';
  ringRenderLines();     // 虚线补全要跟修正后的切口对齐
  updateRingStatus(); updateRingCoach();
  if (withPreview) scheduleRingPreview();
}

/* Tier 2：小模型才自动算「会被切下哪一块」 */
function scheduleRingPreview() {
  clearTimeout(ring.timer);
  ring.timer = setTimeout(() => runRingPreview(false), 300);
}
function runRingPreview(force = false) {
  const s = state.split;
  if (!s.mesh || !ring.active || !ring.fit || !ring.fit.ok) return;
  const tri = previewTriCount();
  if (tri > SPLIT_AUTO_PREVIEW_LIMIT && !force) {
    ring.diag = { tier: 0, big: true, tri, section: ring.section || null };
    clearCutOff();
    updateRingStatus();
    return;
  }
  const token = ++ring.token;
  const mesh = s.mesh;
  const withGeo = tri <= SPLIT_KERF_GEO_LIMIT;
  let cutter = cutterOf();
  let pv = null, outline = new Float32Array(0), grown = false;
  const run = () => {
    pv = previewSplit(mesh, cutter, { kerfGeo: withGeo, wantSideGeo: !ring.hideCutOff });
    outline = withGeo ? cutOutline(mesh, cutter) : new Float32Array(0);
  };
  try {
    run();
    /* 没切断 + 截面比圆盘大 → 自动加大一次范围（规则在 cutting/decide.js） */
    const chk = ring.diag && ring.diag.chk;
    const nr = suggestGrowRadius({
      preview: pv, check: chk, ringRadius: ring.fit.ringRadius, currentRadius: cutter.radius,
    });
    if (nr != null) {
      if (pv.kerf && pv.kerf.geo) pv.kerf.geo.dispose();
      if (pv.geoSmall) pv.geoSmall.dispose();
      ringApplyCutter(ring.fit.point, ring.fit.normal, nr);
      cutter = cutterOf();
      grown = true;
      run();
    }
  } catch (e) {
    pv = { ok: false, error: e.message || String(e), stats: null };
    outline = new Float32Array(0);
  }
  if (token !== ring.token || state.split.mesh !== mesh) {
    if (pv && pv.kerf && pv.kerf.geo) pv.kerf.geo.dispose();
    if (pv && pv.geoSmall) pv.geoSmall.dispose();
    return;
  }
  applySplitPreview(pv, outline);
  setCutOff(pv.geoSmall || null, pv.sideSmall || null,
    pv.volA != null && pv.volB != null ? Math.min(pv.volA, pv.volB) : null);
  ring.diag = { tier: 2, chk: ring.diag && ring.diag.chk, big: false, tri, pv, grown };
  updateRingStatus(); updateRingCoach();
  invalidate();
}

/* ---- 状态行与引导条（大白话，不出现术语） ---- */
function updateRingCoach() {
  const el = $('#ringCoach');
  if (!el) return;
  el.classList.toggle('hidden', !ring.active);
  const step = !ring.strokes.length ? 1 : ((ring.coverage < 300 && !ring.closed) ? 2 : 3);
  el.querySelectorAll('[data-ring-step]').forEach(n => {
    const k = +n.dataset.ringStep;
    n.classList.toggle('on', k === step);
    n.classList.toggle('done', k < step);
  });
  const hint = $('#ringHint');
  if (hint) {
    let t = '';
    if (!ring.strokes.length) t = '左键在模型上画 · 右键拖动转模型 · 滚轮缩放 · Esc 取消';
    else if (ring.closed) t = '圈已闭合';
    else if (ring.coverage < 120) t = '只画一段也行，工具会按模型截面补全；也可以转到背面再补几笔';
    else t = '已按模型截面补全，可以直接用这一圈，或再补几笔';
    hint.textContent = t;
  }
}
function updateRingStatus() {
  const el = $('#ringStatus');
  if (!el) return;
  const f = ring.fit, d = ring.diag || {};
  const chk = d.chk || {};
  const pv = d.pv;
  const fmtV = (v) => (v == null ? '—' : (v / 1000).toFixed(1) + ' cm³');
  let cls = 'fit-note plain', html = '';
  const cov = Math.round(ring.coverage);

  if (!ring.strokes.length) {
    html = '在要切的地方，<b>围着模型画一圈</b>（分几笔画也行，<b>只画前面一段也可以</b>）。画不到背面就<b>右键拖动转模型</b>再补几笔';
  } else if (!f || !f.ok) {
    cls = 'fit-note warn';
    html = ring.status === 'no-direction'
      ? '这一笔太短，判断不出「一圈」。<b>围着部位画一整圈</b>，或点「撤销上一笔」重画'
      : `才画了一小段（覆盖 <b>${cov}°</b>）。<b>继续补几笔</b>，或转动模型把背面补上`;
  } else if (chk.outOfModel) {
    cls = 'fit-note warn';
    html = '切面跑到了<b>模型外面</b>。点「撤销上一笔」重画，或点「贴合当前部位」';
  } else if (chk.multiPart) {
    cls = 'fit-note warn';
    html = `这一刀同时切到了<b>别的部位</b>（切面穿过了 ${chk.contours} 处）。把圈往手臂方向挪一点，或点「撤销上一笔」`;
  } else if (d.big) {
    const sec = d.section;
    const secOk = sec && sec.closed;
    cls = secOk ? 'fit-note good' : 'fit-note warn';
    html = (sec
      ? (secOk
        ? `已按模型截面定好切口 · 范围约 <b>${state.split.radius.toFixed(1)} mm</b>`
        : `这个位置像是<b>接缝或边缘</b>，切下来可能不完整（范围 ${state.split.radius.toFixed(1)} mm）。把圈往旁边挪一点更稳`)
      : '已先定好切面') +
      `<br>模型较大（<b>${fmtTris(previewTriCount())}</b> 面），点「计算预览」看会切下哪一块，或直接「确认切割」`;
  } else if (pv && pv.ok && pv.separated) {
    cls = 'fit-note good';
    html = `这一刀会切下：较小的一侧 约 <b>${fmtV(Math.min(pv.volA, pv.volB))}</b>；另一侧 约 <b>${fmtV(Math.max(pv.volA, pv.volB))}</b>` +
      (d.grown ? '<br>（已自动加大范围）' : '');
  } else if (pv && pv.ok && !pv.separated) {
    cls = 'fit-note warn';
    html = pv.fake
      ? `这一刀<b>没切断</b>：切刀范围（作用半径 ${state.split.radius.toFixed(0)} mm）只盖住了一部分。点「加大范围」，或把圈画在<b>更细</b>的位置`
      : '这一刀<b>没切断</b>，只开了一条槽。把圈画在<b>更细</b>的位置，或点「加大范围」';
  } else if (pv && !pv.ok) {
    cls = 'fit-note warn';
    html = '这一刀算不出来：' + esc(pv.error || '未知原因') + '。点「撤销上一笔」重画';
  } else if (f.warnings.includes('method-line')) {
    cls = 'fit-note warn';
    html = '这一笔太短、判断不出「一圈」，已按<b>「沿画的线切一刀」</b>处理。想切一圈请围着部位画一整圈';
  } else if (ring.closed || cov >= 300) {
    cls = 'fit-note good';
    html = `圈已闭合 · 这一刀的范围约 <b>${state.split.radius.toFixed(1)} mm</b>`;
  } else if (cov < 120) {
    cls = 'fit-note warn';
    html = `才画了一小段（覆盖 <b>${cov}°</b>）。<b>继续补几笔</b>，或转动模型把背面补上`;
  } else {
    html = `已按模型截面补全 · 这一刀的范围约 <b>${state.split.radius.toFixed(1)} mm</b>` +
      (f.confidence === 'low' ? '<br>圈画得比较短，判断可能不准；补画几笔会更准' : '');
  }
  el.className = cls;
  el.innerHTML = html;

  const show = (id, on) => { const b = $('#' + id); if (b) b.classList.toggle('hidden', !on); };
  show('btnRingUndo', ring.active && ring.strokes.length > 0);
  show('btnRingClear', ring.active && ring.strokes.length > 0);
  show('btnRingDone', ring.active && !!(f && f.ok));
  show('btnRingCancel', ring.active);
  show('btnRingCalc', ring.active && !!d.big);
  show('ringBanner', ring.active);
  show('ringDoneBox', ring.active);
  show('btnRing', !ring.active);
  const banner = $('#ringBanner');
  if (banner && ring.active) {
    banner.textContent = ring.strokes.length
      ? `正在画圈 · 已画 ${ring.strokes.length} 笔（覆盖 ${Math.round(ring.coverage)}°）`
      : '正在画圈 · 在模型上围着要切的地方画一圈';
  }
  const main = $('#btnRing');
  if (main) main.classList.remove('on');
}

/* 其它切割操作（手动摆切刀 / 滑块 / 翻转 / 确认 / 旧圈选）先让画圈模式收尾 */
function ringYield() { if (ring.active) endRing(true); }

/* ---- 进入 / 退出 ---- */
function startRing() {
  const s = state.split;
  if (!s.mesh) { toast('先点「整件切割」', 'err'); return; }
  if (lasso.active || lasso.drawing) cancelLasso(true);
  ring.active = true;
  ring.drawing = false;
  ring.strokes = [];
  ring.cur = null;
  ring.fit = null;
  ring.closed = false;
  ring.coverage = 0;
  ring.status = 'empty';
  ring.diag = null;
  ring.token++;
  ring.prevShown = !!s.cutterShown;
  ringApplyMouseButtons();
  controls.enabled = true;
  document.body.classList.add('ring-on');   // 提示条让位给画布上方的引导条
  setCutterVisible(false);          // 先收起，别挡画笔
  clearCutOff();
  ringRenderLines();
  updateRingCoach(); updateRingStatus();
  const panel = $('#splitPanel');
  if (panel) panel.scrollIntoView({ block: 'nearest' });
  /* 不弹提示：画布上方的三步引导 + 面板状态行已经说清楚了，弹条会盖住引导条 */
  invalidate();
}
function endRing(keep = true) {
  if (!ring.active) return;
  clearTimeout(ring.timer);
  ring.timer = null;
  ringAbortStroke();
  ring.active = false;
  ring.token++;
  document.body.classList.remove('ring-on');
  ringRestoreMouseButtons();
  controls.enabled = true;
  const has = keep && ring.fit && ring.fit.ok && ring.strokes.length > 0;
  if (has) {
    setCutterVisible(true);         // 保留切刀 + 手柄，进入常规流程
    syncSplit();
    toast('已按画的一圈定好切面，可以「确认切割」或继续微调');
  } else {
    clearCutOff();
    setCutterVisible(ring.prevShown);
    if (ring.prevShown) syncSplit();
    if (!keep) toast('已取消画圈');
  }
  ringLineSolid.visible = false;
  ringLineInferred.visible = false;
  ringDotStart.visible = false;
  ringDotEnd.visible = false;
  updateRingCoach(); updateRingStatus();
  invalidate();
}

/* 当前这对如果已经生成过，先回退到原始几何，避免在旧孔上继续操作。
   若它不在栈顶，必须把后面的组一起回退，否则会出现“零件被恢复、后面组的销钉还在”的幽灵状态。 */
function restoreCurrentPair() {
  if (!state.a || !state.b) return false;
  const r = rollbackPair(state.history, state.a, state.b);
  if (!r.found) return false;
  /* 它不在栈顶时，rollbackPair 已经把后面的组一起交出来了（C2：不许跳过中间） */
  for (const h of r.removed) restoreGroup(h);
  afterRollback();
  updateColors();
  if (r.extra > 0) toast(`为保证一致，已连同后面的 ${r.extra} 组一起回退`);
  state.info = analyzeContact(state.a, state.b);
  state.overlap = state.info ? measureOverlap(state.a, state.b) : null;
  renderInterfaceInfo();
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
  /* v2.20：换步骤是硬切（display:none），眼睛会「跳」一下 —— 给新卡一个 180 ms 的淡入 + 8 px 位移。
     只做进场不做退场：两张卡同时在场会让面板高度跳一下，计划书明确要求不动画高度。 */
  enter(document.querySelector(`.step-card[data-for="${n}"]`), 'step');
  /* v2.22：读屏用户看不到「哪一步亮了」，得说一声。名字直接取顶栏那份，别再维护一份。 */
  const stepLabel = document.querySelector(`#stepper .step[data-step="${n}"] span`);
  announce(`第 ${n} 步 · ${(stepLabel && stepLabel.textContent || '').trim() || '当前步骤'}`);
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
    renderMultiFit();
  }
  if (n === 3) updateCutPreview(); else { cutQuad.visible = false; cutEdge.visible = false; }
  if (n === 3) { updateAutoPreview(); scheduleCutPreview(80); } else { clearAutoPreview(); clearCutPreview(); }
  updateStepButtons();
  setFoot('step' + n);
  const p = $('#panelScroll'); if (p) p.scrollTop = 0;
  document.querySelectorAll('#hud .hud-step').forEach((el, i) => {
    el.classList.toggle('on', i === n - 1);
    el.classList.toggle('done', i < n - 1);
  });
  const wc = $('#welcomeCard');
  if (wc) wc.classList.toggle('hidden', n !== 1 || state.parts.length > 0);
  const guide = $('#guide2');
  if (guide) guide.classList.toggle('hidden', n !== 2 || prefs.guideClosed === true);
  if (n === 2 && !prefs.guideClosed) {
    const g = $('#guide2');
    if (g) g.classList.remove('hidden');
  }
  invalidate();
}

/* 吸底操作区：按步骤 / 切割模式切换 */
function setFoot(kind) {
  document.querySelectorAll('#panelFoot .foot-group').forEach((g) => {
    g.classList.toggle('hidden', g.dataset.foot !== kind);
  });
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
    el.className = 'fit-note';
    el.innerHTML = '在 3D 视图里点一个零件，再 Shift 点与它相连的那个。';
    return;
  }
  const ov = state.overlap;
  const warn = ov !== null && ov > 0.5;
  el.className = 'fit-note ' + (warn ? 'warn' : 'good');
  el.innerHTML =
    `<b class="a">A ${esc(state.a.name)}</b> ↔ <b class="b">B ${esc(state.b.name)}</b><br>` +
    `接触点 <b>${state.info.count}</b> · RMS <b>${state.info.rms.toFixed(2)} mm</b> · 面积 <b>${state.info.area.toFixed(0)} mm²</b>` +
    (warn
      ? `<br><span class="warn">两件互嵌 ${ov.toFixed(1)} mm³</span>：直接打印会装不进去，第 3 步会自动相减修掉。`
      : `<br><span class="good">两件无互嵌（${(ov || 0).toFixed(1)} mm³）</span>，可直接加销钉。`);
}

function updateStepButtons() {
  const ready = !!(state.a && state.b && state.info);
  const b3 = $('#btnStep3');
  if (b3) {
    b3.disabled = !ready;
    b3.title = ready ? '进入布点' : '先选两个相连的零件';
  }
  const placed = state.placeMode === 'manual' ? state.manual.length > 0 : true;
  const b4 = $('#btnStep4');
  if (b4) {
    b4.disabled = !(ready && placed);
    b4.title = ready && placed ? '进入加销钉' : (ready ? '先放置至少一根销钉' : '先选两个相连的零件');
  }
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
  invalidate();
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
  invalidate();
}

async function analyze(cutPlane = null) {
  if (!state.a || !state.b) return;
  const token = ++state.analyzeToken;
  const selA = state.a, selB = state.b;
  setLoading(true, '检测接触面…');
  await new Promise(r => setTimeout(r, 20));
  try {
    let info = analyzeContact(selA, selB);
    /* 刚切开的这一对：接口就是这一刀的切面。
       锯缝调大、或者模型本身有细微错位时，通用检测会判「没有接触面」，
       这时按切面直接定接口，别把人卡在第 2 步。 */
    if (!info && cutPlane) {
      info = interfaceFromPlane(selA.geometry, selB.geometry, cutPlane.point, cutPlane.normal, cutPlane.radius, Math.max(0.8, cutPlane.kerf || 0.2));
    }
    if (token !== state.analyzeToken || state.a !== selA || state.b !== selB) return;
    if (!info) throw new Error('两件之间没有接触面：请确认它们在装配位置、表面贴合（缝隙 < 0.8 mm）');
    state.info = info;
    state.overlap = measureOverlap(selA, selB);
    $('#selectionHud').classList.remove('hidden');
    $('#selectionHud').innerHTML =
      `${badgeHtml('a')}<b class="a">${esc(state.a.name)}</b> ↔ ${badgeHtml('b')}<b class="b">${esc(state.b.name)}</b> · ${info.count} 触点 · RMS ${info.rms.toFixed(2)} · ${info.area.toFixed(0)} mm²` +
      (info.fromCut ? ' · <span class="ok">按这一刀的切面</span>' : '') +
      (state.overlap > 0.5 ? ` · <span class="warn">互嵌 ${state.overlap.toFixed(1)} mm³</span>` : '') +
      ' · <span id="hudFit"></span>';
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
    $('#selectionHud').innerHTML = `${badgeHtml('a')}A ↔ ${badgeHtml('b')}B<br><span style="color:#ffb4b0">✕ ${esc(e.message)}</span>`;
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
    extras: state.multiFit ? [...state.multiFit] : [],
    cutMode: state.cutMode,
    cutSize: Math.max(3, num('#cutSize', 16)),
    cutTiltU: num('#cutTiltU', 0),
    cutTiltV: num('#cutTiltV', 0),
    cutOffset: num('#cutOffset', 0),
    carveMode: state.carveMode === 'wall' ? 'wall' : 'shape',
    wallDepth: state.wallDepth > 0 ? state.wallDepth : null,
    wallFlip: !!state.wallFlip,
  };
}

async function doGenerate() {
  if (state.busy || !state.a || !state.b || !state.info) return;
  state.busy = true;
  $('#btnGenerate').disabled = true;
  setGenDone(false);
  setLoading(true, '生成销钉与销孔…');
  await new Promise(r => setTimeout(r, 30));
  const t0 = performance.now();
  try {
    const params = getParams();
    if (state.placeMode === 'manual') {
      if (!state.manual.length) throw new Error('手动模式下请先在接口上点几根销钉');
      params.positions = state.manual.map(q => q.clone());
      /* 每根销钉的方向跟着"布点"时试出来的那根轴线走（筒状接口是径向的，
         不能一律用接口法线，否则生成出来的孔和预览不是一回事） */
      params.axes = state.plans.map(pl => (pl && pl.axis ? pl.axis.clone() : null));
      params.count = state.manual.length;
    } else {
      params.count = autoCount();
      pinPreviewJob?.abort();
    }
    clearCutPreview();
    const a = state.a, b = state.b, info = state.info;
    const targets = [a, b, ...params.extras];
    const current = targets.map(part => part.geometry);
    const prevIdx = findPairIndex(state.history, a, b);
    // Reconstruct the input references a rollback would reveal. Change the
    // scene and its undo stack only after the replacement has been computed.
    const original = new Map();
    if (prevIdx >= 0) for (const entry of state.history.slice(prevIdx).reverse()) {
      original.set(entry.a, entry.oldA);
      original.set(entry.b, entry.oldB);
      for (const e of entry.extras || []) original.set(e.part, e.oldGeo);
    }
    const source = part => ({ geometry: original.get(part) || part.geometry });
    const inputA = source(a), inputB = source(b);
    const inputInfo = prevIdx >= 0 ? analyzeContact(inputA, inputB) : info;
    if (!inputInfo) throw new Error('原件上检测不到接触面，请重新选一次关节');
    const extras = params.extras.map(source);
    const res = await runJoint('generate', inputA, inputB, inputInfo, { ...params, extras });
    if (state.a !== a || state.b !== b || state.info !== info ||
        targets.some((part, i) => part.geometry !== current[i])) {
      throw new Error('计算期间零件已更换，请重新生成');
    }
    for (const item of res.extraResults) item.part = params.extras[extras.indexOf(item.part)];
    if (prevIdx >= 0) restoreCurrentPair();
    resetView();
    const oldA = state.a.geometry, oldB = state.b.geometry;
    state.a.geometry = res.geoA;
    state.b.geometry = res.geoB;
    /* 一起让位的额外零件：换上新几何，旧几何留给撤销 */
    const extraOld = [];
    for (const r of (res.extraResults || [])) {
      if (!r || !r.geo || !r.part) continue;
      extraOld.push({ part: r.part, oldGeo: r.part.geometry });
      r.part.geometry = r.geo;
      r.part.geometry.computeBoundingBox?.();
      r.part.geometry.computeBoundingSphere?.();
    }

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

    /* v2.24：记录除了几何快照，还要带稳定 ID 与「验没验过」的结论 ——
       状态只从 res.verify 读，不在这里二次判断，免得和结果卡说法不一致。 */
    const vst = statusFromResult(res);
    const vj = makeJoint({ status: vst.status, issues: vst.issues, a: state.a, b: state.b, oldA, oldB, dowels: added,
                                   extras: extraOld,
                                   params, positions: res.positions, placeMode: state.placeMode });
    stampJoint(vj, { id: nextJointId(allJoints()), createdAt: Date.now() });
    state.history.push(vj);
    state.lastPegs = res.positions;
    state.lastRes = res;
    addGenRings(res);
    showResult(res, params, performance.now() - t0);
    $('#btnExport').disabled = false;
    $('#btnExportFbx').disabled = false;
    $('#btnUndo').disabled = false;
    $('#btnGenerate').disabled = true;
    $('#btnNextJoint').classList.remove('hidden');
    $('#viewTools').classList.remove('hidden');
    setGenDone(true);
    setPlaceMode('auto');
    setIsolate(true);
    setXray(true);
    setExplode(true);
    focusOnInterface(1.3);
    clearAutoPreview();
    clearCutPreview();
    updateColors();
    updateHistoryUI();
    $('#selectionHud').innerHTML =
      `${badgeHtml('a')}<b class="a">${esc(state.a.name)}</b> ↔ ${badgeHtml('b')}<b class="b">${esc(state.b.name)}</b><br>` +
      `接触点 <b>${state.info.count}</b> · 平面度 RMS <b>${state.info.rms.toFixed(2)} mm</b> · 面积 <b>${state.info.area.toFixed(0)} mm²</b><br>` +
      (res.cutApplied
        ? `<span style="color:var(--info)">已平面切割 ${res.cutArea} mm² · 间隙 ${res.clearance} mm</span>`
        : res.carveMode === 'wall'
          ? (res.wall && res.wall.stage === 'shape'
            ? `<span style="color:var(--ok)">只削了互插那层 ${res.carved.toFixed(1)} mm³（${(res.wall.removedPct || 0).toFixed(1)}%）· 入口不用放大 · 能扣进去</span>`
            : res.wall && res.wall.stage === 'unknown'
              ? `<span style="color:var(--warn,#D97706)">只削了互插那层 ${res.carved.toFixed(1)} mm³ · 装配检查没算准，没有贸然打通</span>`
              : `<span style="color:var(--ok)">按需打通 ${res.carved.toFixed(1)} mm³（${(res.wall && res.wall.removedPct || 0).toFixed(1)}%）· 间隙 ${res.clearance} mm</span>` +
                (res.wall && res.wall.suspect ? '<br><span style="color:var(--bad)">削得有点多，八成是让位方向选反了 —— 点「插入方向」翻回来试试</span>' : '') +
                ((res.assemble && res.assemble.status === 'blocked')
                  ? `<br><span style="color:var(--bad)">还有 ${res.assemble.blocked} 处挡着（最远只能走 ${res.assemble.reach} mm）—— 这件模型入口比最粗处还窄，得拆件或改用平面切割</span>`
                  : (res.assemble && res.assemble.status === 'pass'
                    ? '<br><span style="color:var(--ok)">入口已放开：能直线扣进去</span>'
                    : (res.assemble ? `<br><span style="color:var(--warn,#D97706)">装配检查没算准：${esc(res.assemble.reason || '原因不明')}</span>` : ''))))
          : res.overlapBefore > 0.5
            ? `<span style="color:var(--ok)">已消除互嵌 ${res.overlapBefore.toFixed(1)} mm³ · 间隙 ${res.clearance} mm</span>`
            : `<span style="color:var(--ok)">接口贴合</span>`) +
      ((res.extraResults || []).filter(r => r.removed > 0.01).length
        ? `<br><span style="color:var(--ok)">另有 ${(res.extraResults || []).filter(r => r.removed > 0.01).length} 件一起让位 ${res.extrasCarved.toFixed(1)} mm³</span>`
        : '');
    toast(`第 ${state.history.length} 组完成：${res.count} 根销钉`, 'ok');
    /* 有些模型的零件是「有洞的壳」，为了能切销钉，后台自动把洞补上了 */
    if (res.repairedHoles) {
      setTimeout(() => toast(`这件模型上有 ${res.repairedHoles} 个开口，已自动补好再切孔（外形看不出来）`, 'ok'), 400);
    }
  } catch (e) {
    console.error(e);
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

/* 「一起让位」的结果文案：成功削掉多少、哪些没交集、哪些失败 */
function extraNoteHTML(res) {
  const list = res.extraResults || [];
  if (!list.length) return '';
  const done = list.filter(r => !r.error && r.removed > 0.01);
  const empty = list.filter(r => !r.error && r.removed <= 0.01);
  const bad = list.filter(r => r.error);
  let html = '';
  if (done.length) {
    html += `<div class="result-note ok">另有 ${done.length} 个零件一起让位，共削掉 ${res.extrasCarved.toFixed(1)} mm³` +
      `（${done.map(r => esc(r.part.name)).slice(0, 3).join('、')}${done.length > 3 ? ' 等' : ''}，间隙 ${res.clearance} mm）。` +
      done.filter(r => r.pct != null).map(r => ` ${esc(r.part.name)} ${r.pct}%`).join('，') + '</div>';
    /* v2.12：逐件报告「削完还挡不挡插头件的直线路径」 */
    const stillBlocked = done.filter(r => r.pass && r.pass.status === 'blocked');
    const unknownOne = done.filter(r => r.pass && r.pass.status === 'unknown');
    if (stillBlocked.length) {
      html += `<div class="result-note bad">${stillBlocked.map(r => esc(r.part.name)).join('、')} 削完还有 ${stillBlocked[0].pass.blocked} 处挡着插头件的直线路径 —— 勾上「一起让位」但没削穿，把间隙调大或让位对象换一件试试。</div>`;
    }
    if (unknownOne.length) {
      html += `<div class="result-note">${unknownOne.map(r => esc(r.part.name)).join('、')} 没检查成（网格太碎或没有表面可抽样），这件是否挡路未确认。</div>`;
    }
  }
  if (empty.length) {
    html += `<div class="result-note">${empty.length} 个勾选的零件和这一件没有交集，已跳过。</div>`;
  }
  if (bad.length) {
    html += `<div class="result-note bad">${bad.length} 个零件让位失败：${esc(bad[0].part.name)} ${esc(bad[0].error)}</div>`;
  }
  return html;
}

function showResult(res, params, ms) {
  const trisA = res.geoA.index.count / 3;
  const trisB = res.geoB.index.count / 3;
  const card = $('#resultCard');
  card.classList.remove('hidden');
  enter(card, 'result');   // v2.20：结果卡跟着步骤卡同一个节奏淡入，别突然砸出来
  $('#resultBadge').textContent = `第 ${state.history.length} 组`;
  const typeName = { plug: '插销', dowel: '销钉' }[params.type] || '销钉';
  const shapeName = { circle: '圆', square: '方', hex: '六边', triangle: '三角' }[params.shape];
  const styleName = { prism: '棱柱', frustum: '锥台' }[params.style];
  const holeA = res.stats && res.stats.length ? res.stats.map(s2 => s2.holeA.toFixed(1)).join(' / ') : '—';
  const holeB = res.stats && res.stats.length ? res.stats.map(s2 => s2.holeB.toFixed(1)).join(' / ') : '—';
  const pegLen = res.stats && res.stats.length ? res.stats.map(s2 => s2.pegLen.toFixed(1)).join(' / ') : '—';
  $('#resultBody').innerHTML = `
    <div class="result-grid">
      <div class="metric"><div class="m-label">销钉</div><div class="m-value">Ø${Number(params.size).toFixed(2)} × ${res.count} 根</div></div>
      <div class="metric"><div class="m-label">销长</div><div class="m-value">${pegLen} mm</div></div>
    </div>
    <div class="log-line"><span class="k">孔径</span> Ø${(params.size + params.sizeTol).toFixed(2)}（销径 + ${params.sizeTol}）</div>
    ${res.stats && res.stats.length ? `<div class="log-line"><span class="k">孔深</span> A ${holeA} · B ${holeB} mm</div>
    <div class="log-line"><span class="k">接口</span> ${res.stats.map(s2 => gapText(s2.gap)).join(' / ')}</div>` : ''}
    <div class="log-line"><span class="k">结构</span> ${typeName} · ${styleName} · ${shapeName}</div>
    <div class="log-line"><span class="k">A</span> ${esc(state.a.name)} · ${fmtTris(trisA)}面</div>
    <div class="log-line"><span class="k">B</span> ${esc(state.b.name)} · ${fmtTris(trisB)}面</div>
    ${res.dowelGeos.length ? `<div class="log-line"><span class="k">独立销钉</span> 本组 ${res.dowelGeos.length} 个 · 累计 ${state.dowels.length} 个</div>` : ''}
    <div class="log-line"><span class="k">进度</span> 已完成 ${state.history.length} 组 / 共 ${totalPegs(state.history)} 根</div>
    <div class="log-line"><span class="k">耗时</span> ${(ms / 1000).toFixed(2)} s</div>

    ${res.rejected?.length ? `<div class="result-note bad">跳过 ${res.rejected.length} 个销位：${res.rejected.map(esc).join('；')}</div>` : ''}
    ${res.assemble?.status === 'blocked' ? `<div class="result-note bad">成品直线试装受阻：${esc(res.assemble.reason)}</div>` : ''}
    ${res.stats && res.stats.some(s2 => s2.limited) ? `<div class="result-note bad">部分位置材料不够深，孔深已自动收到材料允许值。</div>` : ''}
    ${res.cutApplied ? `<div class="result-note ok">平面切割：两边已切成平面（约 ${res.cutArea} mm²），留 ${res.clearance} mm 间隙。两件对贴，靠销钉定位 —— 建议 2 根以上。</div>` : ''}
    ${res.carveMode === 'wall' && res.wall && res.wall.stage === 'shape' ? `<div class="result-note ok">按需打通：这对零件<b>入口本来就够宽</b>，只削掉了互插那层 ${res.carved.toFixed(1)} mm³（占这件 ${(res.wall.removedPct || 0).toFixed(1)}%），<b>没有拉直打通</b>。</div>` : ''}
    ${res.carveMode === 'wall' && res.wall && res.wall.stage === 'unknown' ? `<div class="result-note bad">按需打通：这次<b>装配检查没算成</b>（${esc(res.wall.reason || '原因不明')}），所以只削掉了互插那层 ${res.carved.toFixed(1)} mm³，<b>没有</b>把入口拉直。先把两件选准、或换个插入方向再试。</div>` : ''}
    ${res.carveMode === 'wall' && res.wall && res.wall.stage === 'wall' ? `<div class="result-note ${res.assemble && res.assemble.status === 'blocked' ? 'bad' : 'ok'}">按需打通：互插 + 挡料一共削 ${res.carved.toFixed(1)} mm³（${(res.wall.removedPct || 0).toFixed(1)}%）${res.assemble ? (res.assemble.status === 'pass' ? '，入口和腔体一样宽 —— 分开打印能直接扣进去。' : (res.assemble.status === 'blocked' ? `，但还有 ${res.assemble.blocked} 处挡着（最远只能走 ${res.assemble.reach} mm）。这件模型的入口比最粗处还窄，靠让位补不出来：把里面的唇边切开做成一个环、或者改用「平面切割」对贴。` : `，复核没算准（${esc(res.assemble.reason || '原因不明')}）。`)) : '。'}</div>` : ''}
    ${res.verify && res.verify.notes && res.verify.notes.length ? `<div class="result-note">检查方式：${(res.assemble && res.assemble.method === 'surface-area') ? `按表面面积抽 ${res.verify.checked} 个点沿插入方向打射线` : '成品几何复核'}；${res.verify.overlapAfter != null ? `削完余下互插 ${res.verify.overlapAfter} mm³` : '互嵌复核失败'}。<br>${res.verify.notes.map(n => esc(n)).join('；')}。</div>` : ''}
    ${res.verify?.pinTravel ? `<div class="result-note">一体插销直线行程：${res.verify.pinTravel.blocked ? `${res.verify.pinTravel.blocked} 根会碰到孔壁，最先在约 ${res.verify.pinTravel.reach} mm 处受阻` : '各根插销沿选定方向均可退出对应销孔'}。</div>` : ''}
    ${res.wall && res.wall.suspect ? `<div class="result-note bad">这一刀削掉了 ${res.wall.removedPct}% 的材料 —— 多半是「让位对象」选反了：应该削凹进去的那一件（空腔件），不是凸出来的那件。</div>` : ''}
    ${!res.cutApplied && res.carveMode !== 'wall' && res.overlapBefore > 0.5 ? `<div class="result-note ok">已消除互嵌 ${res.overlapBefore.toFixed(1)} mm³（${res.clearance} mm 间隙），配合面现在能对插。</div>` : ''}
    ${extraNoteHTML(res)}
    <div class="result-note ok">网格已闭合；视图已分离显示，点右侧「分离」按钮可合拢。</div>`;
  setTimeout(() => { const p = $('#panelScroll'); if (p) p.scrollTop = p.scrollHeight; }, 80);
}

/* ---------------------------------------------------------------- 撤销 / 导出 */
/* 撤销一组时，几何到底该还哪一份、该释放哪一份，由 workflow/joints.js 的 planRestore()
   决定（身份守卫在那边，已单测）；这里只负责执行。决策与释放分开，是为了让
   「哪一份能删」这件事能脱离浏览器验证 —— 这一段错一次的代价是模型被删空。 */
function restoreGroup(h) {
  const plan = planRestore(h);
  for (const s of plan.dispose) s.geo.dispose();
  for (const [part, geo] of plan.assign) part.geometry = geo;
  h.dowels.forEach(d => {
    scene.remove(d);
    d.geometry.dispose();
    d.material.dispose();
  });
  state.dowels = state.dowels.filter(d => !h.dowels.includes(d));
}

/* 回退一组之后必须同步的三件事：金色销钉环、上次布点、历史面板。
   任何一处漏掉都会留下「看不见的幽灵」—— 几何回来了，圈还挂在空中。
   v2.19 之前 undoLast() 就漏了 clearGenRings：撤销后几个金圈飘在已经没有孔的位置上。 */
function afterRollback() {
  state.lastPegs = lastPositions(state.history);
  clearGenRings();
  refresh.mark(['history']);
  refresh.flush();
}

/* 撤销把几何换回原样了，但 state.info / state.overlap 还是按「削过的模型」算出来的。
   不重量一遍，界面会写着「两件无互嵌（0.0 mm³）」而模型其实又回到互嵌状态 ——
   用户照这个数字直接导出，拿到的还是装不进去的一对（正是 v2.9 修掉的那个坑，换了条路回来）。
   量不出来就把 info 置空、按钮置灰，不猜。 */
function resyncPairAfterRollback() {
  if (!state.a || !state.b) { state.info = null; state.overlap = null; return; }
  try {
    state.info = analyzeContact(state.a, state.b);
    state.overlap = state.info ? measureOverlap(state.a, state.b) : null;
  } catch (e) {
    console.error('撤销后重新量接触面失败', e);
    state.info = null;
    state.overlap = null;
  }
  renderInterfaceInfo();
  updateStepButtons();
}

/* 生成完成后底部切换为「上一步 / 导出」 */
function setGenDone(on) {
  const gen = $('#btnGenerate');
  const done = $('#genDoneActions');
  if (gen) gen.classList.toggle('hidden', on);
  if (done) done.classList.toggle('hidden', !on);
}

function undoLast() {
  const h = state.history.pop();
  if (!h) return false;
  restoreGroup(h);
  afterRollback();
  updateColors();
  /* v2.19：几何回到原样了，接口信息也必须跟着回到原样（以前这一步漏了，
     撤销后界面还在报削过之后的互嵌量，看起来「无互嵌」其实又嵌上了） */
  resyncPairAfterRollback();
  resetView();
  $('#resultCard').classList.add('hidden');
  $('#btnNextJoint').classList.add('hidden');
  $('#btnGenerate').disabled = !(state.a && state.b && state.info);
  setGenDone(false);
  updateStats();
  toast(`已撤销第 ${state.history.length + 1} 组`);
  return h;
}

$('#btnUndo').addEventListener('click', () => undoLast());

/* 关节清单的四个动作（事件委托：行是重渲染出来的，逐行绑会漏） */
(function bindJointList() {
  const list = $('#jointList');
  if (list) {
    list.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const row = btn.closest('.joint-row');
      const idx = row ? parseInt(row.dataset.idx, 10) : -1;
      const act = btn.dataset.act;
      if (act === 'regen') { regenerateStale(row.dataset.id); return; }
      if (act === 'drop') { dropStale(row.dataset.id); return; }
      const h = state.history[idx];
      if (!h) return;
      if (act === 'load') { loadJoint(idx); return; }
      if (act === 'undo') {
        if (idx < state.history.length - 1) {
          toast(`撤销 ${h.id || '这一组'} 会连带它之后的 ${state.history.length - 1 - idx} 组（撤销只能从最新一组往回退）`, 'warn');
        }
        undoToIndex(idx);
        return;
      }
      if (act === 'toggle') {
        const off = toggleDisabled(h);
        for (const d of (h.dowels || [])) d.visible = !off;
        toast(off ? `${h.id || '这一组'} 已禁用：不导出、不计入汇总` : `${h.id || '这一组'} 已启用`, 'ok');
        updateHistoryUI();
      }
    });
  }
  const bs = $('#btnJointSort');
  if (bs) bs.addEventListener('click', () => {
    jointSort = jointSort === 'id' ? 'name' : (jointSort === 'name' ? 'pegs' : 'id');
    renderJointList();
  });
  const sv = $('#btnJointSave');
  if (sv) sv.addEventListener('click', () => saveSessionNow());
  const rs = $('#btnJointRestore');
  if (rs) rs.addEventListener('click', () => restoreSessionNow());
  const cl = $('#btnJointClear');
  if (cl) cl.addEventListener('click', () => clearSession());
})();

/* 会话是否已经存在（第三刀会写进 workflow/session.js，先在这里判） */
function hasSavedSession() {
  try { return !!localStorage.getItem(SESSION_KEY); } catch (e) { return false; }
}

/* ---------------- 项目会话（v2.26） ----------------
 * 只存关节 + 参数；几何不存，恢复后点「重算」重放。
 * 自动保存在每次清单变化后 500 ms 落盘（节流，不是每敲一下都写 localStorage）。 */
let sessionTimer = null;

function sessionText() {
  return JSON.stringify(snapshotSession({
    srcName: state.srcName, joints: allJoints(), savedAt: Date.now(),
  }));
}

function saveSessionNow(opts = {}) {
  const silent = !!opts.silent;
  const n = state.history.length + (state.staleJoints || []).length;
  if (!n) { if (!silent) toast('还没有关节可以保存', 'err'); return false; }
  const text = sessionText();
  if (!sessionFits(text)) {
    if (!silent) toast(`会话 ${(text.length / 1024).toFixed(0)} KB，超过 ${(MAX_CHARS / 1024) | 0} KB 上限`, 'err');
    return false;
  }
  try { localStorage.setItem(SESSION_KEY, text); } catch (e) {
    if (!silent) toast('本机存储写不进去：' + (e.message || e), 'err');
    return false;
  }
  if (!silent) toast(`已存到本机：${n} 个关节（只存参数，下次重算）`, 'ok');
  const br = $('#btnJointRestore'); if (br) br.disabled = false;
  return true;
}

function scheduleSessionSave() {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => {
    if (state.history.length || (state.staleJoints || []).length) saveSessionNow({ silent: true });
  }, 500);
}

function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* 无痕模式下删不掉就算了 */ }
  state.staleJoints = [];
  toast('本机会话已清空（已算过的关节还在）');
  updateHistoryUI();
}

/* 导入模型后自动接上：只认「同一个文件名」，别的模型的会话不乱套进来 */
function autoRestoreSession() {
  if (state.history.length || (state.staleJoints || []).length) return;
  let text = null;
  try { text = localStorage.getItem(SESSION_KEY); } catch (e) { return; }
  if (!text) return;
  let sess;
  try { sess = parseSession(text); } catch (e) { return; }   // 坏会话不打扰用户，点「恢复」时才报原因
  if (sess.srcName && state.srcName && sess.srcName !== state.srcName) {
    toast(`本机存过「${sess.srcName}」的会话；要恢复别的模型的会话请点清单里的「恢复会话」`);
    return;
  }
  const r = restoreJoints(sess, state.parts.map(p => p.name));
  state.staleJoints = r.joints.filter(j => !j.missing);
  if (!state.staleJoints.length) return;
  updateHistoryUI();
  toast(`接上次继续：${state.staleJoints.length} 个关节已挂回清单，点「重算」就回来了`, 'ok');
}

function restoreSessionNow() {  let text = null;
  try { text = localStorage.getItem(SESSION_KEY); } catch (e) { text = null; }
  if (!text) { toast('本机没存过会话', 'err'); return false; }
  let sess;
  try { sess = parseSession(text); } catch (e) { toast('会话读不出来：' + (e.message || e), 'err'); return false; }
  if (!state.parts.length) {
    toast('先导入模型再恢复：会话里只有关节参数，几何要用模型重算', 'err');
    return false;
  }
  const r = restoreJoints(sess, state.parts.map(p => p.name));
  state.staleJoints = r.joints.filter(j => !j.missing);
  const miss = r.missing;
  toast(`恢复 ${state.staleJoints.length} 个关节（待重算）` +
    (miss.length ? `；这套模型里没有：${miss.slice(0, 2).join(' / ')}` : ''),
    miss.length ? 'warn' : 'ok');
  updateHistoryUI();
  return true;
}

function dropStale(id) {
  const i = (state.staleJoints || []).findIndex(j => j.id === id);
  if (i < 0) return;
  state.staleJoints.splice(i, 1);
  updateHistoryUI();
  toast(`${id} 已从清单移除`);
}

/* 恢复出来的关节：按存下来的参数重放一遍，成功才从「待重算」变成真正的 history */
async function regenerateStale(id) {
  const s = (state.staleJoints || []).find(j => j.id === id);
  if (!s) return false;
  if (state.busy) { toast('正在算别的，稍等一下'); return false; }
  const a = state.parts.find(p => p.name === s.aName);
  const b = state.parts.find(p => p.name === s.bName);
  if (!a || !b) { toast(`这套模型里找不到 ${s.aName} / ${s.bName}`, 'err'); return false; }
  state.a = a; state.b = b;
  applyJointParams(s.params);
  afterSelection();
  setStep(3);
  await doGenerate();
  if (state.history.some(h => h.a === a && h.b === b)) {
    const i = state.staleJoints.indexOf(s);
    if (i >= 0) state.staleJoints.splice(i, 1);
  }
  updateHistoryUI();
  return true;
}

/* 所有被改过的零件（含一起让位的）。导出选「仅修改的零件」时用它。
 * v2.24：禁用的关节不导出 —— 它的几何改动也就不算「被改过」。 */
function changedParts() {
  return jointChangedParts(state.history.filter(h => !h.disabled));
}

/* 导出范围选「仅修改的零件」时，只带出与这些零件相关的销钉 */
function dowelsFor(exportParts) {
  /* v2.24：禁用关节的销钉在视口里已经藏起来了，导出也不能带出去（visible=false 是唯一标记） */
  return jointDowelsFor(state.dowels.filter(d => d.visible !== false), exportParts, state.parts);
}

function updateHistoryUI() {
  const card = $('#historyCard');
  if (!card) return;
  /* v2.24：禁用（或恢复待重算）的关节不算进导出，也不再计入「几组 / 几根」 */
  const act = state.history.filter(h => !h.disabled);
  const total = totalPegs(act);
  card.classList.toggle('hidden', state.history.length === 0);
  const off = state.history.length - act.length;
  $('#historyCount').textContent = `${act.length} 组 / ${total} 根` + (off ? ` · 禁用 ${off}` : '');
  $('#historyList').innerHTML = historyRowsHTML(state.history, esc);
  $('#btnUndo').disabled = state.history.length === 0;
  const has = act.length > 0;
  $('#btnExport').disabled = !has;
  $('#btnExportFbx').disabled = !has;
  const b3 = $('#btnExport3mf'); if (b3) b3.disabled = !has;
  const ec = $('#exportCard');
  if (ec) ec.classList.toggle('hidden', !has);
  const ee = $('#exportEmpty');
  if (ee) ee.classList.toggle('hidden', has);
  const et = $('#btnExportTop');
  if (et) et.disabled = !has;
  if (!has) closeDrawer();
  renderJointList();
  /* v2.26：清单变了就排队存一次（节流 500 ms） */
  scheduleSessionSave();
}

/* ---------------- 关节清单（v2.24） ----------------
 * 排序只改显示（history 是栈，撤销必须从顶往下，不能因为点了「按名字排」就乱序回滚）。 */
let jointSort = 'id';

/* 清单里同时有「算过的」和「会话里恢复但还没算的」——汇总必须两份都算，
   否则导出前提示会漏掉待重算的那几个。 */
function allJoints() {
  return state.history.concat(state.staleJoints || []);
}

function jointRowHTML(r) {
  const issues = r.issues.length
    ? `<div class="j-issues">${r.issues.slice(0, 2).map(esc).join(' · ')}</div>` : '';
  const acts = r.stale
    ? `<button type="button" data-act="regen" title="按存下来的参数重新算这一组">重算</button>` +
      `<button type="button" data-act="drop" title="不要这一组了">移除</button>`
    : `<button type="button" data-act="load" title="把这一组的零件和参数载回来">载入</button>` +
      `<button type="button" data-act="undo" title="撤销这一组（含它之后的组）">撤销</button>` +
      `<button type="button" data-act="toggle" title="${r.disabled ? '重新启用：计入导出' : '禁用：不导出、不参与汇总'}">${r.disabled ? '启用' : '禁用'}</button>`;
  return `<div class="joint-row${r.disabled ? ' off' : ''}${r.stale ? ' stale' : ''}" data-idx="${r.idx}" data-id="${esc(r.id)}">` +
    `<span class="j-id">${esc(r.id)}</span>` +
    `<span class="j-name"><b>${esc(r.aName)}</b> ↔ <b>${esc(r.bName)}</b>` +
    `${r.extras ? ` <em class="h-sub">＋${r.extras} 件让位</em>` : ''}</span>` +
    `<span class="j-pegs">${r.pegs} 根</span>` +
    `<span class="j-badge ${r.status}">${esc(r.statusText)}</span>` +
    `<span class="j-acts">${acts}</span>${issues}</div>`;
}

function renderJointList() {
  const card = $('#jointCard');
  if (!card) return;
  const s = jointSummary(allJoints());
  card.classList.toggle('hidden', s.total === 0);
  const sum = $('#jointSummary');
  if (sum) sum.textContent = summaryLine(s);
  const list = $('#jointList');
  if (list) list.innerHTML = sortRows(jointRows(allJoints()), jointSort).map(jointRowHTML).join('');
  const bs = $('#btnJointSort');
  if (bs) bs.textContent = jointSort === 'id' ? '排序：创建' : (jointSort === 'name' ? '排序：零件名' : '排序：销钉数');
  const br = $('#btnJointRestore');
  if (br) br.disabled = !hasSavedSession();
  renderDrawerSummary(s);
}

/* 导出前汇总：未校验 / 仍互嵌 / 阻挡的都要在按「导出」之前看见，不是导出之后才知道 */
function renderDrawerSummary(s) {
  const el = $('#drawerSummary');
  if (!el) return;
  const sum = s || jointSummary(allJoints());
  if (!sum.total) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.classList.remove('hidden');
  /* 待校验 = 没有装配结论，和「装不进」「待重算」一样都不能算过关 */
  const bad = sum.blocked + sum.stale + sum.warn;
  const lines = sum.issues.slice(0, 3).map(i =>
    `<div class="ds-line"><span class="j-badge ${i.status}">${esc(JOINT_STATUS_TEXT[i.status] || '')}</span>` +
    `<span>${esc(i.id)}：${esc(i.text)}</span></div>`).join('');
  const more = sum.issues.length > 3 ? `<div class="ds-more">还有 ${sum.issues.length - 3} 条没列出</div>` : '';
  el.innerHTML = `<b>导出前先看一眼</b><div class="ds-sum">${esc(summaryLine(sum))}</div>` + lines + more +
    (bad ? `<div class="ds-warn">有 ${bad} 个关节还没验过或装不进，导出后请先打一对试装。</div>`
         : `<div class="ds-ok">这一包里每个关节都有装配结论。</div>`);
}

/* 把某一组的参数填回表单（复制设置 / 载入会话都用它） */
function applyJointParams(p) {
  if (!p) return;
  const set = (sel, v) => { const el = $(sel); if (el != null && v != null) el.value = String(v); };
  if (p.type) {
    const btn = document.querySelector(`#typeGroup button[data-type="${p.type}"]`);
    if (btn) btn.click();
  }
  set('#style', p.style);
  set('#shape', p.shape);
  set('#depth', p.depth);
  set('#size', p.size);
  set('#clearance', p.clearance);
  set('#cutSize', p.cutSize);
  const cf = $('#clearFit');
  if (cf && typeof p.clearInterference === 'boolean') cf.checked = p.clearInterference;
  if (p.carveMode && (p.carveMode === 'shape' || p.carveMode === 'wall')) state.carveMode = p.carveMode;
  /* 载入关节时把让位方式同步到界面：只改 state 不改按钮，界面会停在上一组的选择上 */
  applyCarveMode(state.carveMode);
}

/* 载入第 idx 组：选回 A/B，参数填回表单，回到第 3 步（不自动重算，免得覆盖别的组） */
function loadJoint(idx) {
  const h = state.history[idx];
  if (!h) return false;
  applyJointParams(h.params);
  if (h.a && h.b) {
    state.a = h.a; state.b = h.b;
    afterSelection();
  }
  setStep(3);
  toast(`已载入 ${h.id || '这一组'} 的参数（点「生成」会覆盖这一组）`, 'ok');
  return true;
}

/* 撤销到第 idx 组之前。栈只能从顶往下退，所以从顶上一条条退到 idx —— 复用测过的 undoLast。 */
function undoToIndex(idx) {
  let n = 0;
  while (state.history.length > idx && state.history.length) {
    if (!undoLast()) break;
    n++;
  }
  if (n > 1) toast(`已撤销 ${n} 组`);
  return n;
}


/* 导出抽屉 */
function openDrawer() {
  const d = $('#exportDrawer');
  const bd = $('#drawerBackdrop');
  if (!d || !bd) return;
  if (state.history.length === 0) { toast('先在第 4 步生成一组销钉再导出', 'err'); return; }
  renderDrawerSummary();   // v2.26：每次打开抽屉都按最新清单重算汇总
  /* v2.22：一层浮层就够。窄屏开导出抽屉时把面板和快捷键面板收掉，免得两个 Tab 圈互相抢。 */
  releaseTrap('panel');
  if (isNarrow() && !state.panelCollapsed) setPanelCollapsed(true);
  closeKeys();
  d.classList.add('open');
  bd.classList.add('show');
  releaseTrap('drawer');
  drawerTrap = trapFocus(d);
  invalidate();
}
function closeDrawer() {
  const d = $('#exportDrawer');
  const bd = $('#drawerBackdrop');
  if (!d || !bd) return;
  d.classList.remove('open');
  bd.classList.remove('show');
  releaseTrap('drawer');
}

/* 快捷键面板（v2.22 起提到模块级：别的浮层打开时要能顺手关掉它，且要圈住 Tab） */
function openKeys() {
  const k = $('#keysPanel');
  if (!k) return;
  releaseTrap('panel');
  if (isNarrow() && !state.panelCollapsed) setPanelCollapsed(true);
  closeDrawer();
  k.classList.remove('hidden');
  releaseTrap('keys');
  keysTrap = trapFocus(k);
}
function closeKeys() {
  const k = $('#keysPanel');
  if (!k) return;
  k.classList.add('hidden');
  releaseTrap('keys');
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
  for (const d of dowelsFor(exportParts)) {
    const m = new THREE.Mesh(d.geometry, d.material.clone());
    m.name = d.name.replace(/\s+/g, '_');
    root.add(m);
  }
  const bytes = new FBXExporter().parseSync(root, {
    axisUp: 'Z', axisForward: 'Y', unitScale: 100,
  });
  // root 里的材质都是为导出临时 clone 的，导出后释放，避免反复导出累积
  root.traverse(o => { if (o.isMesh && o.material && o.material.isMaterial) o.material.dispose(); });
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

/* 导出文件名 = 导入的文件原名 + 「+销钉版」，例如 吸血魔兽.fbx → 吸血魔兽+销钉版.fbx
   纯字符串规则在 core/text.js；这里只负责「没传名字就用当前导入的文件名」这个 UI 回落。 */
function exportStem(name) {
  return stemOf(name != null ? name : (state.srcName || 'model'));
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
  dowelsFor(exportParts).forEach((d, i) => {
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
    saveBlob(blob, exportStem() + '.fbx');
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
    dowelsFor(list).forEach((d, i) => parts.push({ name: `dowel_${i + 1}`, geometry: d.geometry }));
    const tris = parts.reduce((s2, p) => s2 + p.geometry.index.count / 3, 0);
    if (tris > 1200000) {
      toast(`这次要写 ${(tris / 1e6).toFixed(1)}M 面，文件会很大；切片软件可能吃不消，建议导出范围选「仅修改的零件」`, 'err');
      await new Promise(r => setTimeout(r, 600));
    }
    const { blob } = await build3MF(parts, state.palette, (m) => setLoading(true, m), {
      assembly: $('#exportAssembly') ? $('#exportAssembly').checked : true,
    });
    saveBlob(blob, exportStem() + '.3mf');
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
    saveBlob(blob, exportStem() + '.zip');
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
  /* 平面切割之后接口本来就是两面平的，不需要再让位（直壁/贴形都不生效） */
  const cg2 = $('#carveModeGroup');
  if (cg2) {
    cg2.style.opacity = mode === 'plane' ? '.45' : '1';
    cg2.querySelectorAll('button').forEach(b => { b.disabled = mode === 'plane'; });
    const wp = $('#wallPanel');
    if (wp) wp.classList.toggle('hidden', mode === 'plane' || state.carveMode !== 'wall');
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

/* v2.10 一键切平整个接口：按接触范围自动定切面大小，位置过接触中心、不倾斜 */
$('#btnAutoCut')?.addEventListener('click', () => {
  if (!state.info) { toast('先在 ② 选好 A、B 两件'); return; }
  if (state.cutMode !== 'plane') applyCutMode('plane');
  const size = autoCutSize(state.info);
  const cs = $('#cutSize');
  cs.value = String(size);
  $('#cutSizeVal').textContent = size + ' mm';
  $('#cutTiltU').value = '0'; $('#cutTiltUVal').textContent = '0°';
  $('#cutTiltV').value = '0'; $('#cutTiltVVal').textContent = '0°';
  $('#cutOffset').value = '0'; $('#cutOffsetVal').textContent = '0.0 mm';
  updateCutPreview();
  refreshMarkers();
  scheduleAutoPreview();
  scheduleCutPreview();
  toast(`切面已按接口范围自动调到 ${size} mm · 两件对贴成平面`);
});

/* v2.10 让位方式：贴形 / 直壁 */
function applyCarveMode(mode) {
  state.carveMode = mode === 'wall' ? 'wall' : 'shape';
  document.querySelectorAll('#carveModeGroup button')
    .forEach(b => b.classList.toggle('on', b.dataset.carve === state.carveMode));
  $('#wallPanel')?.classList.toggle('hidden', state.carveMode !== 'wall');
  updateAssemblyNote();
  scheduleCutPreview();
  scheduleAutoPreview();
}
document.querySelectorAll('#carveModeGroup button').forEach(btn => {
  btn.addEventListener('click', () => {
    applyCarveMode(btn.dataset.carve);
    if (state.carveMode === 'wall') toast('按需打通：先削互插，不够再拉直');
    /* 贴形只削在位重叠：倒扣（球窝 / 箍 / 唇边）削完仍然扣不进去，要提醒一句 */
    else toast('贴形只削重叠那层；如果生成后显示装不进，回来切「按需打通」', 'warn');
  });
});
$('#wallDepth')?.addEventListener('input', () => {
  const v = parseInt($('#wallDepth').value, 10) || 0;
  state.wallDepth = v;
  $('#wallDepthVal').textContent = v > 0 ? v + ' mm' : '自动';
  scheduleCutPreview();
  scheduleAutoPreview();
});
$('#btnWallFlip')?.addEventListener('click', () => {
  state.wallFlip = !state.wallFlip;
  $('#btnWallFlip').textContent = state.wallFlip
    ? '插入方向：已翻转 180°（点一下复位）'
    : '插入方向：顺着接口法线（点一下翻转）';
  updateAssemblyNote();
  scheduleCutPreview();
  scheduleAutoPreview();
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
    dowel: '销钉：两件各挖一个盲孔，另生成独立销钉（推荐）。蓝色减去红色 → 红色件被蓝色削掉一层；红色减去蓝色 → 蓝色件被红色削掉一层。',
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
/* v2.25：改自动根数立刻重排（走同一个防抖入口，不重复算） */
{
  const ac = $('#autoCount');
  if (ac) ac.addEventListener('change', () => scheduleAutoPreview());
}

$('#clearFit')?.addEventListener('change', () => { scheduleCutPreview(); scheduleAutoPreview(); });
$('#carveSide')?.addEventListener('change', () => { renderMultiFit(); scheduleCutPreview(); scheduleAutoPreview(); });
$('#clearance')?.addEventListener('input', () => { scheduleCutPreview(); scheduleAutoPreview(); });
$('#cutPrevBox')?.addEventListener('change', (e) => {
  if (e.target.checked) scheduleCutPreview(60);
  else clearCutPreview();
});
updateFitNote();

/* ---------------------------------------------------------------- 一起让位（多件联合布尔） */
/* 用户场景：手臂要装进身体，但翅膀从中间穿过去 —— 只削身体不够，翅膀也得给手臂让出空位。
   这里列出除 A/B 之外的零件，勾上就跟着「被削的那一件」一起被另一件削。 */
const MULTI_FIT_WARN_TRIS = 1200000;

function multiFitParts() {
  return state.parts.filter(p => p !== state.a && p !== state.b);
}

function multiFitTris() {
  let n = 0;
  for (const p of state.multiFit) {
    const g = p.geometry;
    n += (g.index ? g.index.count : g.attributes.position.count) / 3;
  }
  return n;
}

function updateMultiFitSum() {
  const el = $('#multiFitSum');
  if (!el) return;
  const n = state.multiFit.size;
  const tris = multiFitTris();
  el.textContent = `已勾 ${n} 件` + (n ? ` · ${fmtTris(tris)}面` : '');
  el.classList.toggle('warn', tris > MULTI_FIT_WARN_TRIS);
  el.title = tris > MULTI_FIT_WARN_TRIS ? '面数较多，布尔会慢十几秒' : '';
}

/* 鼠标停在「一起让位」的某一行 → 视图里那一件立刻亮成琥珀色，认得出是身上哪个部位 */
const COL_SPOT = 0xF5A623, COL_SPOT_EM = 0x6B4300;
let spotPart = null, spotSaved = null;

function clearPartSpot() {
  if (!spotPart) return;
  const m = spotPart.material;
  if (spotSaved) {
    m.color.setHex(spotSaved.color);
    m.emissive.setHex(spotSaved.emissive);
    m.transparent = spotSaved.transparent;
    m.opacity = spotSaved.opacity;
    m.depthWrite = spotSaved.depthWrite;
    m.vertexColors = spotSaved.vertexColors;
    m.needsUpdate = true;
  }
  spotPart = null; spotSaved = null;
  invalidate();
}

function spotPartOf(p) {
  if (spotPart === p) return;
  clearPartSpot();
  if (!p) return;
  const m = p.material;
  spotSaved = {
    color: m.color.getHex(), emissive: m.emissive.getHex(),
    transparent: m.transparent, opacity: m.opacity, depthWrite: m.depthWrite,
    vertexColors: m.vertexColors,
  };
  spotPart = p;
  /* 透视下别的零件是半透明的，这一件必须实心且亮，不然看不出来 */
  m.vertexColors = false;
  m.color.setHex(COL_SPOT);
  m.emissive.setHex(COL_SPOT_EM);
  m.transparent = false;
  m.opacity = 1;
  m.depthWrite = true;
  m.needsUpdate = true;
  invalidate();
}

function renderMultiFit() {
  clearPartSpot();
  const on = $('#multiFit') ? $('#multiFit').checked : false;
  const box = $('#multiFitBox');
  if (box) box.classList.toggle('hidden', !on);
  if (!on) return;
  const avail = multiFitParts();
  for (const p of [...state.multiFit]) if (!avail.includes(p)) state.multiFit.delete(p);

  const carved = ($('#carveSide') && $('#carveSide').value === 'A') ? state.a : state.b;
  const hint = $('#multiFitHint');
  if (hint) {
    hint.innerHTML = carved
      ? `给 <b>${carved === state.a ? 'A' : 'B'} ${esc(carved.name)}</b> 让位：勾上的零件会跟它一起被另一件削出空位。`
      : '选好 A / B 后，这里会列出其它零件。';
  }

  const list = $('#multiFitList');
  if (list) {
    if (!avail.length) {
      list.innerHTML = '<div class="multi-empty">除了 A / B 没有别的零件</div>';
    } else {
      list.innerHTML = avail.map((p, i) => {
        const g = p.geometry;
        const tris = (g.index ? g.index.count : g.attributes.position.count) / 3;
        const sel = state.multiFit.has(p);
        return `<label class="multi-row${sel ? ' on' : ''}"><input type="checkbox" data-i="${i}"${sel ? ' checked' : ''}>` +
          `<span class="t" title="${esc(p.name)}">${esc(p.name)}</span>` +
          `<span class="n">${fmtTris(tris)}面</span></label>`;
      }).join('');
    }
  }
  updateMultiFitSum();
}

$('#multiFit')?.addEventListener('change', () => renderMultiFit());
/* 悬停高亮：鼠标扫过哪一行，模型里对应的那一件就亮起来 */
$('#multiFitList')?.addEventListener('mouseover', (e) => {
  const row = e.target.closest('.multi-row');
  if (!row) return;
  const cb = row.querySelector('input[data-i]');
  if (!cb) return;
  spotPartOf(multiFitParts()[+cb.dataset.i]);
});
$('#multiFitList')?.addEventListener('mouseleave', () => clearPartSpot());
$('#multiFitList')?.addEventListener('click', (e) => {
  /* 点勾选框时列表会重绘，先收起高亮，免得记着旧材质 */
  if (e.target.closest('input[type=checkbox]')) clearPartSpot();
});
$('#multiFitList')?.addEventListener('change', (e) => {
  const cb = e.target.closest('input[type=checkbox]');
  if (!cb) return;
  const p = multiFitParts()[+cb.dataset.i];
  if (!p) return;
  if (cb.checked) state.multiFit.add(p); else state.multiFit.delete(p);
  renderMultiFit();
});
$('#btnMultiAll')?.addEventListener('click', (e) => {
  e.preventDefault();
  multiFitParts().forEach(p => state.multiFit.add(p));
  renderMultiFit();
});
$('#btnMultiNone')?.addEventListener('click', (e) => {
  e.preventDefault();
  state.multiFit.clear();
  renderMultiFit();
});

function refreshMarkers() {
  if (!state.info || !state.manual.length) return;
  const params = getParams();
  state.plans = state.manual.map(p => planAt(p));
  state.markers.forEach((m, i) => {
    const plan = state.plans[i];
    if (!plan || !plan.ok) return;
    placeCylinder(m, plan, params.size / 2, plan.axis || state.info.normal, state.manual[i], params);
  });
}

/* 两种切法的入口 */
$('#btnPickCustom')?.addEventListener('click', () => setSplitFlow('custom'));
$('#btnPickRing')?.addEventListener('click', () => setSplitFlow('ring'));
$('#btnBackPick')?.addEventListener('click', backToPick);
$('#btnBackPick2')?.addEventListener('click', backToPick);

document.querySelectorAll('#gizmoMode button').forEach(btn => {
  btn.addEventListener('click', () => {
    if (state.split.mesh && !state.split.cutterShown) { setCutterVisible(true); syncSplit(); }
    document.querySelectorAll('#gizmoMode button').forEach(b => b.classList.remove('on'));
    btn.classList.add('on');
    const mode = btn.dataset.mode || 'translate';
    transform.setMode(mode);
    transform.setSpace('local');
    transform.showX = true; transform.showY = true;
    transform.showZ = mode !== 'scale';   // 缩放只看切面内两轴，不然会拉成鸡蛋
    if (mode === 'scale') toast('拖白色小方块：往外拉刀变大，往里收刀变小');
  });
});
/* 切面形状：圆 / 正方形 / 六边形 */
document.querySelectorAll('#cutShape button').forEach(btn => {
  btn.addEventListener('click', () => setCutShape(btn.dataset.shape));
});
$('#chkWholeCut')?.addEventListener('change', (e) => {
  if (!state.split.mesh) return;
  if (e.target.checked) coverWholePart();
  else {
    state.split.mode = 'local';
    document.querySelectorAll('#splitMode button').forEach(b => b.classList.toggle('on', b.dataset.mode === 'local'));
    applyCutter(null, null, Math.max(4, Math.min(state.split.diag * 0.25, 30)));
  }
});
document.querySelectorAll('#splitMode button').forEach(btn => {
  btn.addEventListener('click', () => {
    if (!state.split.mesh) return;
    if (btn.dataset.mode === 'whole') { coverWholePart(); return; }
    document.querySelectorAll('#splitMode button').forEach(b => b.classList.toggle('on', b === btn));
    state.split.mode = 'local';
    applyCutter(null, null, Math.max(4, Math.min(state.split.diag * 0.25, 30)));
    toast('已切回局部切刀');
  });
});
$('#splitSquare').addEventListener('change', (e) => {
  if (!state.split.mesh) return;
  setCutShape(e.target.checked ? 'square' : 'disc');
});
$('#splitOrient').addEventListener('change', (e) => {
  state.split.orient = e.target.value;
  if (state.split.mesh && state.lassoNote) toast('下次圈选时生效；也可以直接拖手柄或用「旋转」调整');
});
$('#btnSplitStart').addEventListener('click', () => {
  const mesh = state.a || (state.parts.length === 1 ? state.parts[0] : null);
  if (!mesh) { toast('先在 3D 里点一个要切开的零件', 'err'); return; }
  setStep(2);
  enterSplit(mesh);
});
$('#btnSplitOk').addEventListener('click', confirmSplit);
$('#btnSplitUndo').addEventListener('click', undoSplit);
$('#btnLasso').addEventListener('click', () => { ringYield(); startLasso(); });
/* v2.4 表面画圈切割 */
$('#btnRing')?.addEventListener('click', () => { if (ring.active) endRing(true); else startRing(); });
$('#btnRingUndo')?.addEventListener('click', ringUndo);
$('#btnRingClear')?.addEventListener('click', ringClear);
$('#btnRingDone')?.addEventListener('click', () => endRing(true));
$('#btnRingCancel')?.addEventListener('click', () => endRing(false));
$('#btnRingCalc')?.addEventListener('click', () => withHeavyLoading('正在计算预览…', () => runRingPreview(true)));
$('#chkRingRotate')?.addEventListener('change', (e) => {
  ring.leftRotate = !!e.target.checked;
  if (ring.active) ringApplyMouseButtons();
});
$('#chkRingHideCutOff')?.addEventListener('change', (e) => {
  ring.hideCutOff = !!e.target.checked;
  if (ring.active) { clearCutOff(); scheduleRingPreview(); }
});
$('#btnShowCutter').addEventListener('click', () => {
  if (!state.split.mesh) return;
  ringYield();
  if (state.split.flow !== 'custom') { setSplitFlow('custom'); return; }
  setCutterVisible(true);
  syncSplit();
  toast('切刀已摆出：拖箭头移动、拖圆环旋转、拖方块缩放');
});
$('#btnSplitFit').addEventListener('click', () => withHeavyLoading('正在计算截面…', () => fitCutterToPart(true)));
$('#btnSplitPreview').addEventListener('click', () => withHeavyLoading('正在计算切面预览…', () => runSplitPreview(true)));
$('#btnSplitWhole').addEventListener('click', () => { ringYield(); coverWholePart(); });
$('#splitPos').addEventListener('input', (e) => {
  if (!state.split.mesh) return;
  ringYield();
  touchCutter();
  if (!state.split.cutterShown) setCutterVisible(true);
  const d = parseFloat(e.target.value) || 0;
  $('#splitPosVal').textContent = d.toFixed(1) + ' mm';
  splitDisc.position.copy(state.split.basePos).addScaledVector(state.split.baseNormal, d);
  syncSplit();
});
$('#splitRot').addEventListener('input', (e) => {
  if (!state.split.mesh) return;
  ringYield();
  touchCutter();
  if (!state.split.cutterShown) setCutterVisible(true);
  const deg = parseFloat(e.target.value) || 0;
  $('#splitRotVal').textContent = deg + '°';
  splitDisc.quaternion.copy(state.split.baseQuat);
  splitDisc.rotateX(THREE.MathUtils.degToRad(deg));
  syncSplit();
});
$('#splitRadius').addEventListener('input', (e) => {
  if (!state.split.mesh) return;
  ringYield();
  touchCutter();
  if (!state.split.cutterShown) setCutterVisible(true);
  const v = Math.max(1, parseFloat(e.target.value) || 10);
  state.split.radius = v;
  state.split.mode = 'local';
  $('#splitRadiusVal').textContent = v.toFixed(1) + ' mm';
  document.querySelectorAll('#splitMode button').forEach(b => b.classList.toggle('on', b.dataset.mode === 'local'));
  syncSplit();
});
$('#splitKerf').addEventListener('input', (e) => {
  if (!state.split.mesh) return;
  ringYield();
  touchCutter();
  if (!state.split.cutterShown) setCutterVisible(true);
  const v = Math.max(KERF_MIN, parseFloat(e.target.value) || 0.2);
  state.split.kerf = v;
  $('#splitKerfVal').textContent = v.toFixed(2) + ' mm';
  syncSplit();
});
$('#btnSplitGrow').addEventListener('click', () => {
  if (!state.split.mesh) return;
  ringYield();
  const s = state.split;
  applyCutter(null, null, Math.min(s.diag, s.radius * 1.5 + 2));
  toast(`作用半径加大到 ${s.radius.toFixed(1)} mm`);
});
$('#btnSplitSlot').addEventListener('click', () => { confirmSplit(); });
$('#btnSplitSlotCancel').addEventListener('click', () => { exitSplit(); toast('已取消切割'); });
$('#btnSplitCancel').addEventListener('click', () => { exitSplit(); toast('已取消切割'); });
$('#btnSplitFlip').addEventListener('click', () => {
  if (!state.split.mesh) return;
  ringYield();
  touchCutter();
  if (!state.split.cutterShown) setCutterVisible(true);
  splitDisc.rotateY(Math.PI);
  syncSplit();
  rebaseSplit();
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
  setGenDone(false);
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
  saveBlob(blob, `dowel_plan_${safeName(plan.a)}_${safeName(plan.b)}.json`);
  toast(`布点已保存：${plan.positions.length} 根`, 'ok');
});

$('#btnAnalyze').addEventListener('click', () => {
  if (state.a && state.b) analyze();
  else toast('先选两个零件：点一个，Shift 点另一个', 'err');
});
$('#btnGenerate').addEventListener('click', doGenerate);

function updateStats() {
  const tris = totalTris();
  const el = $('#stats');
  if (!el) return;
  el.textContent = `${state.parts.length} 件 · ${fmtTris(tris)}面` +
    (state.dowels.length ? ` · ${state.dowels.length} 销` : '');
  el.dataset.perf = state.perfSkipped && state.step >= 2 ? '预览已降级' : '';
}

/* ---------------------------------------------------------------- v2.0 交互 */
function initUI() {
  /* 侧栏收起（v2.20）+ 小视口抽屉（v2.21）：按钮 + 记住上次的选择。
     silent=true 表示这是「恢复上次状态」，不要再写一遍 prefs。
     窄屏首次进入默认收起（画布优先）——「从没存过偏好」才这么做，存过就听用户的。 */
  $('#btnPanelToggle')?.addEventListener('click', togglePanel);
  setPanelCollapsed(startsCollapsed(), { silent: true });
  $('#panelBackdrop')?.addEventListener('click', () => setPanelCollapsed(true));

  /* 步骤导航 */
  document.querySelectorAll('#stepper .step').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      const n = +btn.dataset.step;
      if (n === 2 && !state.parts.length) return;
      if (n === 3 && !(state.a && state.b && state.info)) { toast('先选两个相连的零件', 'err'); return; }
      if (n === 4 && state.placeMode === 'manual' && !state.manual.length) { toast('先放置至少一根销钉', 'err'); return; }
      if (n !== 2 && state.split.mesh) exitSplit();
      setStep(n);
      /* 窄屏下点了步骤就把面板打开 —— 否则换了步什么也看不见 */
      if (isNarrow() && state.panelCollapsed) setPanelCollapsed(false);
    });
  });

  /* 快捷键面板（打开/关闭提到模块级：别的浮层要打开时得能顺手关掉它） */
  const keys = $('#keysPanel');
  $('#btnKeys')?.addEventListener('click', openKeys);
  $('#btnKeysClose')?.addEventListener('click', closeKeys);
  $('#btnKeysOk')?.addEventListener('click', closeKeys);
  keys?.addEventListener('click', (e) => { if (e.target === keys) closeKeys(); });

  /* 导出抽屉 */
  $('#btnExportTop')?.addEventListener('click', openDrawer);
  $('#btnExportNow')?.addEventListener('click', openDrawer);
  $('#btnDrawerClose')?.addEventListener('click', closeDrawer);
  $('#drawerBackdrop')?.addEventListener('click', closeDrawer);

  /* 生成完成后：上一步撤销并回到布点 */
  $('#btnBackStep3')?.addEventListener('click', () => {
    const h = undoLast();
    if (!h) return;
    setStep(3);
    // 原来是手动布点：把刚才的点放回视图里，改个位置就能重生成
    const backManual = h.placeMode === 'manual' && h.positions && h.positions.length;
    clearManual();
    setPlaceMode(backManual ? 'manual' : 'auto');
    if (backManual) {
      h.positions.forEach(p => addManualPeg(p.clone()));
    }
    focusOnInterface(1.3);
    toast(backManual
      ? `已撤销，回到手动布点（${state.manual.length} 根还在）；要换关节点顶栏「2 选关节」`
      : '已撤销这一组，回到布点；要换关节点顶栏「2 选关节」');
  });

  /* 顶栏文件信息：回第 1 步换模型 */
  $('#fileInfo')?.addEventListener('click', () => {
    if (state.parts.length) { if (state.split.mesh) exitSplit(); setStep(1); }
  });
  $('#fileInfo')?.style.setProperty('cursor', 'pointer');

  /* 导入：首屏大按钮 / 换模型 */
  $('#btnPickHero')?.addEventListener('click', () => $('#fileInput').click());
  $('#btnPickAgain')?.addEventListener('click', () => $('#fileInput').click());

  /* A/B 槽清除 */
  $('#btnClearA')?.addEventListener('click', () => {
    state.a = null; state.b = null; afterSelection();
    toast('已清除 A/B');
  });
  $('#btnClearB')?.addEventListener('click', () => {
    state.b = null; afterSelection();
    toast('已清除 B');
  });

  /* 视图工具 */
  $('#btnFocus')?.addEventListener('click', () => {
    if (!(state.a && state.b && state.info)) { toast('先选两个相连的零件', 'err'); return; }
    viewFromInterface();
    toast('已聚焦接口');
  });
  $('#btnResetView')?.addEventListener('click', () => {
    resetView();
    if (state.parts.length) frameModel();
    toast('视图已重置');
  });

  /* 首次引导 */
  $('#btnGuideClose')?.addEventListener('click', () => {
    prefs.guideClosed = true; savePrefs();
    $('#guide2')?.classList.add('hidden');
  });

  /* 形状 / 样式图标分段 → 同步隐藏的原生 select（getParams 仍读它） */
  const syncGroup = (groupSel, selectId, key, onChange) => {
    const group = document.querySelector(groupSel);
    const sel = $('#' + selectId);
    if (!group || !sel) return;
    group.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-' + key + ']');
      if (!btn) return;
      group.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === btn));
      sel.value = btn.dataset[key];
      onChange && onChange(sel.value);
    });
  };
  syncGroup('#shapeGroup', 'shape', 'shape', () => {
    refreshMarkers(); updateCutPreview(); scheduleCutPreview(); scheduleAutoPreview();
  });
  syncGroup('#styleGroup', 'style', 'style', () => {
    refreshMarkers(); updateCutPreview(); scheduleCutPreview(); scheduleAutoPreview();
  });

  /* 高级区记忆 */
  const adv = $('#advBox');
  if (adv) {
    adv.open = !!prefs.advOpen;
    adv.addEventListener('toggle', () => { prefs.advOpen = adv.open; savePrefs(); });
  }

  /* 导出范围记忆 */
  const scope = $('#exportScope');
  if (scope) {
    scope.value = prefs.exportScope || 'all';
    scope.addEventListener('change', () => { prefs.exportScope = scope.value; savePrefs(); });
  }

  /* 切割面板关闭 / 吸底转发按钮 */
  $('#btnSplitClose')?.addEventListener('click', () => exitSplit());
  document.querySelectorAll('[data-forward]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = $('#' + btn.dataset.forward);
      if (target) target.click();
    });
  });

  /* 快捷键 */
  const typing = (el) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' || el.isContentEditable);
  window.addEventListener('keydown', (e) => {
    if (ring.active) return;   // v2.4 画圈模式：Esc / Ctrl+Z 由画圈自己的监听处理
    if (e.key === 'Escape') {
      if (keys && !keys.classList.contains('hidden')) { closeKeys(); return; }
      if ($('#exportDrawer')?.classList.contains('open')) { closeDrawer(); return; }
      /* v2.21：窄屏抽屉打开时，Esc 先关它（排在快捷键面板与导出抽屉之后） */
      if (isNarrow() && !state.panelCollapsed) { setPanelCollapsed(true); return; }
      return; // 圈选的 Esc 由既有监听处理
    }
    if (typing(e.target)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (!$('#btnUndo')?.disabled) $('#btnUndo')?.click();
      return;
    }
    /* v2.20：Ctrl+B 收起 / 展开侧栏。放在 typing 之后 —— 输入框里的 Ctrl+B 可能是别的意思。 */
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      togglePanel();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k >= '1' && k <= '4') {
      const b = document.querySelector(`#stepper .step[data-step="${k}"]`);
      if (b && !b.disabled) { e.preventDefault(); b.click(); }
      return;
    }
    switch (k) {
      case '?': e.preventDefault(); openKeys(); break;
      case '/': if (e.shiftKey) { e.preventDefault(); openKeys(); } break;
      case 'f': $('#btnFocus')?.click(); break;
      case '0': case 'home': e.preventDefault(); $('#btnResetView')?.click(); break;
      case 'e': $('#btnExplode')?.click(); break;
      case 'x': $('#btnXray')?.click(); break;
      case 's': $('#btnSection')?.click(); break;
      case 'i': $('#btnIsolate')?.click(); break;
      case 'g':
        if (state.split.mesh) document.querySelector('#gizmoMode button[data-mode="translate"]')?.click();
        break;
      case 'r':
        if (state.split.mesh) document.querySelector('#gizmoMode button[data-mode="rotate"]')?.click();
        break;
      case 'l':
        if (state.split.mesh) $('#btnLasso')?.click();
        break;
      case 'enter':
        if (state.split.mesh) $('#btnSplitOk')?.click();
        else if (!$('#btnGenerate')?.disabled) $('#btnGenerate')?.click();
        break;
      case 'delete': case 'backspace':
        if (state.step === 3 && state.placeMode === 'manual' && state.manual.length) {
          e.preventDefault();
          state.manual.pop();
          refreshMarkers(); updateStepButtons(); scheduleAutoPreview();
          toast('已删除最后一根手动销钉');
        }
        break;
    }
  });

  /* 首次打开：干净的第 1 步 */
  setFoot('step1');
  renderSlots();
  if (!prefs.guideClosed) $('#guide2')?.classList.remove('hidden');
}

/* ---------------------------------------------------------------- 初始化 */
(async () => {
  try {
    await initManifold();
    $('#fileInfo').textContent = '就绪 · 拖入模型开始';
    initUI();
  } catch (e) {
    console.error(e);
    toast('几何内核加载失败：' + e.message, 'err');
  }
})();

// 测试接口
window.__dowel = {
  /* v2.27：版本号由 build.mjs 从 package.json 注入；发布预检查的就是这个值 */
  version: (typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev'),
  state,
  renderer,
  invalidate,
  splitDisc,
  COLORS: { a: COL_A, b: COL_B, cut: COL_CUT },
  get frames() { return frameCounter; },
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
  /* 测试用：接口平面上偏移 (du,dv) 的点投到屏幕坐标 */
  screenAtUV(du, dv) {
    if (!state.info) return null;
    const { center, u, v } = state.info;
    const p = center.clone().addScaledVector(u, du).addScaledVector(v, dv).project(camera);
    const r = canvas.getBoundingClientRect();
    return { x: (p.x * 0.5 + 0.5) * r.width + r.left, y: (-p.y * 0.5 + 0.5) * r.height + r.top };
  },
  setPlaceMode,
  setIsolate,
  setStep,
  unlockStep,
  /* v2.6 一起让位：测试里直接按名字勾选 */
  multiFit(names) {
    const list = Array.isArray(names) ? names : [names];
    state.multiFit.clear();
    for (const n of list) {
      const p = state.parts.find(x => x.name === n);
      if (p && p !== state.a && p !== state.b) state.multiFit.add(p);
    }
    if ($('#multiFit') && !$('#multiFit').checked) $('#multiFit').checked = true;
    renderMultiFit();
    return [...state.multiFit].map(p => p.name);
  },
  get multiFitState() {
    return {
      on: $('#multiFit') ? $('#multiFit').checked : false,
      names: [...state.multiFit].map(p => p.name),
      tris: multiFitTris(),
      hint: $('#multiFitHint') ? $('#multiFitHint').textContent : '',
    };  },
  /* 悬停高亮（测试用）：spot('part_3') 亮起，spot(null) 收起 */
  spot(name) {
    const p = name ? state.parts.find(x => x.name === name) : null;
    spotPartOf(p || null);
    return spotPart ? spotPart.name : '';
  },
  get spotState() {
    if (!spotPart) return null;
    const m = spotPart.material;
    return { name: spotPart.name, color: m.color.getHex(), opacity: m.opacity, transparent: m.transparent };
  },
  /* 两件之间的互嵌体积（测试用） */  overlapOf(n1, n2) {
    const p1 = state.parts.find(x => x.name === n1), p2 = state.parts.find(x => x.name === n2);
    if (!p1 || !p2) return null;
    return measureOverlap(p1, p2);
  },
  /* 最近一次生成的结果摘要（测试用）：额外让位每件削了多少 */  get lastFit() {
    const r = state.lastRes;
    if (!r) return null;
    return {
      a: state.a ? state.a.name : '', b: state.b ? state.b.name : '',
      extrasCarved: r.extrasCarved || 0,
      extras: (r.extraResults || []).map(x => ({
        name: x.part ? x.part.name : '', removed: x.removed || 0, error: x.error || '',
      })),
      count: r.count,
      carveMode: r.carveMode || 'wall',
      carved: r.carved || 0,
      assemble: r.assemble || null,
      wall: r.wall || null,
      cutApplied: !!r.cutApplied,
      cutArea: r.cutArea || 0,
      overlapBefore: r.overlapBefore || 0,
    };
  },
  get stepInfo() { return { step: state.step, max: state.maxStep }; },
  get overlap() { return state.overlap; },
  setCut: applyCutMode,
  enterSplit, exitSplit, confirmSplit,
  startLasso, finishLasso, cancelLasso,
  /* v2.4 表面画圈 */
  startRing, endRing, ringUndo, ringClear, runRingPreview,
  /** 测试 / 截图用：把相机绕当前目标点转到指定方位角（度）、仰角（度） */
  orbitTo(azDeg, elDeg, dist) {
    const t = controls.target;
    const az = THREE.MathUtils.degToRad(azDeg), el = THREE.MathUtils.degToRad(elDeg);
    const d = dist || camera.position.distanceTo(t);
    camera.position.set(
      t.x + d * Math.cos(el) * Math.cos(az),
      t.y + d * Math.cos(el) * Math.sin(az),
      t.z + d * Math.sin(el),
    );
    controls.update();
    invalidate();
  },
  get orbitInfo() {
    const off = camera.position.clone().sub(controls.target);
    return {
      target: controls.target.toArray(),
      dist: +off.length().toFixed(3),
      az: +THREE.MathUtils.radToDeg(Math.atan2(off.y, off.x)).toFixed(2),
      el: +THREE.MathUtils.radToDeg(Math.asin(off.z / Math.max(1e-9, off.length()))).toFixed(2),
    };
  },
  /** 注入一笔（[{x,y} 画布坐标]），走与真实笔完全相同的路径 */
  ringStroke(screenPts) {
    if (!ring.active || !state.split.mesh) return false;
    const r = canvas.getBoundingClientRect();
    ring.cur = { pts: [] };
    for (const q of screenPts) {
      const hit = surfaceHitAt(q.x, q.y, r, state.split.mesh);
      ring.cur.pts.push({ sx: q.x, sy: q.y, p: hit ? hit.p : null, n: hit ? hit.n : null });
    }
    const cur = ring.cur;
    ring.cur = null;
    if (cur.pts.length >= 2) { ring.strokes.push(cur); ringThin(); }
    recomputeRing(true);
    return true;
  },
  get ringState() {
    return {
      active: ring.active, drawing: ring.drawing,
      strokes: ring.strokes.length,
      points: ringAllPoints().pts.length,
      coverage: +ring.coverage.toFixed(1),
      closed: ring.closed, status: ring.status,
      cutterShown: state.split.cutterShown,
      controlsEnabled: controls.enabled,
      mouseButtons: { ...controls.mouseButtons },
      solidVisible: ringLineSolid.visible, inferredVisible: ringLineInferred.visible,
      cutOffVisible: cutOffMesh.visible,
    };
  },
  get ringInfo() {
    const f = ring.fit;
    if (!f) return null;
    return {
      ok: f.ok, method: f.method, confidence: f.confidence,
      point: f.point ? f.point.toArray() : null,
      normal: f.normal ? f.normal.toArray() : null,
      radius: +f.radius.toFixed(3), ringRadius: +f.ringRadius.toFixed(3),
      coverage: +f.coverage.toFixed(1), roundness: +f.roundness.toFixed(4),
      closed: f.closed, warnings: f.warnings.slice(),
      diag: ring.diag ? {
        tier: ring.diag.tier, big: !!ring.diag.big, grown: !!ring.diag.grown,
        chk: ring.diag.chk || null,
        separated: ring.diag.pv ? !!ring.diag.pv.separated : null,
        error: ring.diag.pv ? ring.diag.pv.error : null,
        sideSmall: ring.diag.pv ? ring.diag.pv.sideSmall : null,
        hasGeoSmall: !!(ring.diag.pv && ring.diag.pv.geoSmall),
        volA: ring.diag.pv ? ring.diag.pv.volA : null,
        volB: ring.diag.pv ? ring.diag.pv.volB : null,
      } : null,
      cutOff: ring.cutOff,
      section: ring.section ? {
        radius: +ring.section.radius.toFixed(3),
        sectionR: +ring.section.sectionR.toFixed(3),
        offset: +ring.section.offset.toFixed(3),
        contours: ring.section.contours,
        closed: ring.section.closed,
        point: ring.section.point.toArray().map(v => +v.toFixed(3)),
        tried: ring.section.tried,
      } : null,
    };
  },
  showCutter() { setCutterVisible(true); syncSplit(); },
  hideCutter() { setCutterVisible(false); syncSplit(); },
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
      /* v2.23：图例里每个徽章带不带字母、字母是什么 —— 断言「不只靠颜色」就靠它 */
      badges: [...(($('#cutLegend') && $('#cutLegend').querySelectorAll('.cdot')) || [])]
        .map(el => el.textContent.trim()),
    };
  },
  /* v2.23：选中件的字母贴片（A/B 头顶那块），给测试与截图核对用 */
  get selTags() {
    const pick = (k) => {
      const sp = selTags[k];
      return sp ? { letter: sp.userData.letter, part: sp.userData.part && sp.userData.part.name, visible: sp.visible } : null;
    };
    return { a: pick('a'), b: pick('b'), count: scene.children.filter(o => o.userData && o.userData.isSelTag).length };
  },
  measureCurrentOverlap() {
    if (!state.a || !state.b) return null;
    return measureOverlap(state.a, state.b);
  },
  async debugExport3mf(assembly = true, filename = 'debug_export.3mf') {
    const list = state.parts.map(p => ({ name: p.name, geometry: p.geometry }));
    state.dowels.forEach((d, i) => list.push({ name: `dowel_${i + 1}`, geometry: d.geometry }));
    const res = await build3MF(list, state.palette, () => {}, { assembly });
    saveBlob(res.blob, filename);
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
      radius: +state.split.radius.toFixed(2),
      kerf: +state.split.kerf.toFixed(3),
      shape: state.split.shape,
      flow: state.split.flow,
      mode: state.split.mode,
      orient: state.split.orient,
      shown: state.split.cutterShown,
      diag: +state.split.diag.toFixed(1),
    } : null;
  },
  get splitPreviewInfo() {
    const pv = state.splitPreview;
    return pv ? {
      ok: pv.ok, error: pv.error || null, skipped: !!pv.skipped,
      tri: pv.tri || 0,
      separated: pv.separated,
      kerfVolume: +(pv.kerfVolume || 0).toFixed(3),
      volA: pv.volA, volB: pv.volB,
      groupMode: pv.groupMode,
      stats: pv.stats || null,
      comps: pv.comps || [],
      meshes: state.splitPreviewMeshes.length,
      outlineSegs: splitOutline.visible ? splitOutline.geometry.attributes.position.count / 2 : 0,
      status: ($('#splitStatus') && $('#splitStatus').textContent) || '',
      statusClass: ($('#splitStatus') && $('#splitStatus').className) || '',
      slotBoxVisible: !!($('#splitSlotBox') && !$('#splitSlotBox').classList.contains('hidden')),
    } : null;
  },
  get lassoInfo() { return state.lassoNote || null; },
  get splitUndoDepth() { return state.splitHistory.length; },
  /* v2.20 侧栏与动效（测试用） */
  get panelCollapsed() { return !!state.panelCollapsed; },
  togglePanel: () => { togglePanel(); return !!state.panelCollapsed; },
  setCutter(o) {
    if (!state.split.mesh) return false;
    const pt = o.point ? new THREE.Vector3(...o.point) : null;
    const nm = o.normal ? new THREE.Vector3(...o.normal) : null;
    if (o.kerf != null) state.split.kerf = Math.max(KERF_MIN, o.kerf);
    if (o.shape) state.split.shape = o.shape;
    if (o.orient) state.split.orient = o.orient;
    applyCutter(pt, nm, o.radius != null ? o.radius : null);
    return true;
  },
  setSplitFlow: (f) => { setSplitFlow(f); return state.split.flow; },
  exportStem,
  setCutShape: (s) => { setCutShape(s); return state.split.shape; },
  /* 只留切刀、把琥珀色锯缝预览收掉（截图 / 排查用） */
  quietPreview: () => { state.split.quiet = true; clearSplitPreview(); updateFineVisibility(); },
  get cutShapeDebug() {
    const n = (g) => (g && g.attributes && g.attributes.position ? g.attributes.position.count : -1);
    return {
      shape: state.split.shape,
      discVerts: n(splitDisc.geometry),
      ringVerts: n(splitRing.geometry),
      zoneVerts: n(splitZone.geometry),
      discScale: [+splitDisc.scale.x.toFixed(2), +splitDisc.scale.y.toFixed(2)],
      shown: state.split.cutterShown,
      fineVisible: !$('#splitFine')?.classList.contains('hidden'),
      resultVisible: !$('#splitResult')?.classList.contains('hidden'),
    };
  },
  /* 模拟「拖缩放手柄」：直接把 splitDisc 的 scale 拉大，再走同一段回读逻辑 */
  dragScale: (f) => {
    if (!state.split.mesh) return null;
    splitDisc.scale.set(state.split.radius * f, state.split.radius * f, 1);
    adoptScaleRadius();
    syncSplit();
    return +state.split.radius.toFixed(2);
  },
  undoSplit,
  moveSplitAlongNormal(d) {
    if (!state.split.mesh) return;
    if (!state.split.cutterShown) setCutterVisible(true);   // 动切刀就把它摆出来
    splitDisc.position.addScaledVector(state.split.normal, d);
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
      center: toS(splitDisc.position.clone()),
      tip: toS(splitDisc.position.clone().addScaledVector(state.split.normal, offset)),
    };
  },
  rotateSplit(axis, deg) {
    if (!state.split.mesh) return;
    splitDisc.rotateOnAxis(new THREE.Vector3(...axis).normalize(), THREE.MathUtils.degToRad(deg));
    syncSplit();
  },
  scaleSplit(v) {
    if (!state.split.mesh) return;
    state.split.radius = Math.max(1, v);
    syncSplit();
  },
  runSplitPreviewNow() {
    clearTimeout(state.splitPreviewTimer);
    runSplitPreview(true);
    return true;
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
  /* 诊断用：沿接口平面偏移一点，看轴线探测到了什么 */
  probeAtUV(du, dv) {
    if (!state.info) return null;
    const { center, u, v } = state.info;
    const p = center.clone().addScaledVector(u, du).addScaledVector(v, dv);
    const params = getParams();
    const n = cutNormal(state.info, params);
    const probe = probeAxis(bvhOf(state.a), bvhOf(state.b), p, n);
    const plan = planPeg(bvhOf(state.a), bvhOf(state.b), p, n, params);
    return {
      p: [p.x, p.y, p.z], n: [n.x, n.y, n.z],
      aA: probe.aA, aB: probe.aB, tA: probe.tA, tB: probe.tB, gap: probe.gap,
      ok: plan.ok, reason: plan.reason || '', holeA: plan.holeA, holeB: plan.holeB, len: plan.len,
      wall: Math.min(1.4, Math.max(0.9, params.size * 0.45)),
      size: params.size, depth: params.depth, sizeTol: params.sizeTol, depthTol: params.depthTol,
    };
  },
  get hoverInfo() { return { mode: state.placeMode, ghost: ghost.visible, hover: !!state.hoverPoint, isolate: state.isolate, xray: state.xray, visible: state.parts.filter(p => p.visible).length }; },
  /* 测试用：按当前 A/B 重算自动布点预览 */
  recomputeAuto() {
    updateAutoPreview();
    const el = $('#autoPreviewNote');
    return { pegs: (state.autoPegs || []).length, note: el ? el.innerText : '', hidden: el ? el.classList.contains('hidden') : null, ghost: ghost.visible };
  },
  get manualCount() { return state.manual.length; },
  /* 诊断用：把镜头怼到当前接口上 */
  frameContact(dist = 22, azDeg = 40, elDeg = 15) {
    if (!state.info) return null;
    controls.target.copy(state.info.center);
    return this.orbitTo(azDeg, elDeg, dist) || state.info.center.toArray();
  },
  /* 诊断用：在当前接触点扫一圈方向，看每个方向能打多深 */
  axisScan(du = 0, dv = 0) {
    const params = getParams();
    const bvhA = bvhOf(state.a), bvhB = bvhOf(state.b);
    const p = state.info.center.clone()
      .addScaledVector(state.info.u, du).addScaledVector(state.info.v, dv);
    const out = [];
    for (let deg = 0; deg < 360; deg += 15) {
      const r = deg * Math.PI / 180;
      const ax = state.info.u.clone().multiplyScalar(Math.cos(r))
        .addScaledVector(state.info.v, Math.sin(r)).normalize();
      const pl = planPeg(bvhA, bvhB, p, ax, params);
      out.push({
        deg,
        tA: pl.probe && pl.probe.tA != null ? +pl.probe.tA.toFixed(2) : null,
        tB: pl.probe && pl.probe.tB != null ? +pl.probe.tB.toFixed(2) : null,
        ok: pl.ok,
        holeA: pl.ok ? +pl.holeA.toFixed(2) : null,
        holeB: pl.ok ? +pl.holeB.toFixed(2) : null,
        reason: pl.reason || '',
      });
    }
    return out;
  },
  /* 诊断用：点到某一件表面的最近距离 */
  selfTest(name) {
    const part = state.parts.find(x => x.name === name);
    if (!part) return null;
    const bvh = bvhOf(part);
    const pos = part.geometry.attributes.position;
    const t = {};
    const out = [];
    for (let k = 0; k < 5; k++) {
      const i = Math.floor((pos.count - 1) * k / 4);
      const p = new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i));
      const hit = bvh.closestPointToPoint(p, t);
      out.push({ p: p.toArray().map(v => +v.toFixed(2)), d: hit ? +hit.distance.toFixed(3) : null });
    }
    bvh.geometry.computeBoundingBox();
    const bb = bvh.geometry.boundingBox;
    return { name, out, bvhBox: bb ? { min: bb.min.toArray().map(v => +v.toFixed(1)), max: bb.max.toArray().map(v => +v.toFixed(1)) } : null };
  },
  closest(name, p) {
    const part = state.parts.find(x => x.name === name);
    if (!part) return null;
    const t = new THREE.Vector3();
    const hit = bvhOf(part).closestPointToPoint(new THREE.Vector3(p[0], p[1], p[2]), t);
    const g = part.geometry;
    return {
      name, dist: hit ? +new THREE.Vector3(p[0], p[1], p[2]).distanceTo(t).toFixed(3) : null,
      sameAsA: part === state.a, sameAsB: part === state.b,
      verts: g.attributes.position.count, indexed: !!g.index,
      uuid: g.uuid.slice(0, 8),
    };
  },
  /* 诊断用：离 p 最近的那个三角面 —— 点、法线、是不是真的朝向 p
     （接口到底是平面还是筒面，就看这一圈法线朝哪儿） */
  surfaceAt(name, p) {
    const part = state.parts.find(x => x.name === name);
    if (!part) return null;
    const bvh = bvhOf(part);
    const q = new THREE.Vector3(p[0], p[1], p[2]);
    const t = {};
    const hit = bvh.closestPointToPoint(q, t);
    if (!hit) return null;
    const g = part.geometry, pos = g.attributes.position, idx = g.index;
    const vi = (i) => new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i));
    let a, b, c;
    if (idx) {
      const f = hit.faceIndex * 3;
      a = vi(idx.getX(f)); b = vi(idx.getX(f + 1)); c = vi(idx.getX(f + 2));
    } else {
      const f = hit.faceIndex * 3;
      a = vi(f); b = vi(f + 1); c = vi(f + 2);
    }
    const nrm = new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a)).normalize();
    const toP = q.clone().sub(hit.point);
    const dist = toP.length();
    return {
      name,
      point: hit.point.toArray().map(v => +v.toFixed(2)),
      normal: nrm.toArray().map(v => +v.toFixed(3)),
      dist: +dist.toFixed(3),
      facing: dist > 1e-6 ? +nrm.dot(toP.normalize()).toFixed(3) : null,
      indexed: !!idx,
    };
  },
  /* 诊断用：指定轴线上的单轴方案（不试别的方向） */
  planAtAxis(p, ax) {
    const params = getParams();
    const q = new THREE.Vector3(p[0], p[1], p[2]);
    const a = new THREE.Vector3(ax[0], ax[1], ax[2]).normalize();
    const pl = planPeg(bvhOf(state.a), bvhOf(state.b), q, a, params);
    const pr = pl.probe || {};
    return { ok: !!pl.ok, reason: pl.reason || '', aA: pr.aA, aB: pr.aB, gap: pr.gap,
      tA: pr.tA, tB: pr.tB, holeA: pl.holeA, holeB: pl.holeB, len: pl.len };
  },
  /* 诊断用：平面切割模式下切面上某点的方案（p 会先投到切面上） */
  cutPlanAt(p) {
    const params = getParams();
    const n = cutNormal(state.info, params);
    const cp = state.info.center.clone().addScaledVector(state.info.normal, params.cutOffset || 0);
    const dd = cp.dot(n);
    const q = new THREE.Vector3(p[0], p[1], p[2]);
    q.addScaledVector(n, dd - q.dot(n));
    const pl = planPegOnCutPlane(bvhOf(state.a), bvhOf(state.b), q, n, params);
    const pr = pl.probe || {};
    return { ok: !!pl.ok, reason: pl.reason || '', holeA: pl.holeA, holeB: pl.holeB, len: pl.len,
      aA: pr.aA, aB: pr.aB, tA: pr.tA, tB: pr.tB,
      p: q.toArray().map(v => +v.toFixed(2)), center: state.info.center.toArray().map(v => +v.toFixed(2)) };
  },
  /* 诊断用：切面上某点沿法线的实体区间（找「切面为什么没切进材料」） */
  cutProbe(p) {
    const params = getParams();
    const n = cutNormal(state.info, params);
    const cp = state.info.center.clone().addScaledVector(state.info.normal, params.cutOffset || 0);
    const dd = cp.dot(n);
    const q = new THREE.Vector3(p[0], p[1], p[2]);
    q.addScaledVector(n, dd - q.dot(n));
    const r = probeCutPlane(bvhOf(state.a), bvhOf(state.b), q, n);
    const f = (segs) => segs.slice(0, 6).map(([lo, hi]) => [+lo.toFixed(2), +hi.toFixed(2)]);
    const bbA = bvhOf(state.a).geometry.boundingBox;
    return { p: q.toArray().map(v => +v.toFixed(2)), n: n.toArray().map(v => +v.toFixed(3)),
      sA: f(r.sA), sB: f(r.sB), a: r.a, b: r.b,
      boxA: bbA ? [bbA.min.toArray().map(v => +v.toFixed(1)), bbA.max.toArray().map(v => +v.toFixed(1))] : null };
  },
  /* 诊断用：这对零件能不能直线扣进去（不传 side 就用界面上的设置） */
  assemblyCheck(side, flip) {
    const params = getParams();
    const n = cutNormal(state.info, params);
    const sd = side === 'A' || side === 'B' ? side : (params.carveSide === 'A' ? 'A' : 'B');
    const d = (sd === 'B' ? n.clone().negate() : n.clone());
    if (flip === undefined ? params.wallFlip : flip) d.negate();
    const host = sd === 'B' ? state.b : state.a;
    const plug = sd === 'B' ? state.a : state.b;
    const r = assemblyCheck(host, plug, d);
    return { side: sd, d: d.toArray().map(v => +v.toFixed(3)),
      status: r.status, ok: r.ok, blocked: r.blocked, inside: r.inside,
      checked: r.checked, reach: r.reach, method: r.method, reason: r.reason };
  },
  /* 诊断用：按需让位削掉多少（不落盘，只报数字和轮廓） */
  wallCarve(side, depth) {
    const params = { ...getParams(), carveMode: 'wall' };
    if (side === 'A' || side === 'B') params.carveSide = side;
    if (depth > 0) params.wallDepth = depth;
    const sd = params.carveSide === 'A' ? 'A' : 'B';
    const hostMesh = sd === 'B' ? state.b : state.a;
    const plugMesh = sd === 'B' ? state.a : state.b;
    const host = geoToManifold(hostMesh.geometry);
    const plug = geoToManifold(plugMesh.geometry);
    try {
      const before = host.volume();
      const r = carveByNeed(host, plug, plugMesh, state.info, params);
      const after = r.man.volume();
      const out = { side: sd, removed: +(before - after).toFixed(2),
        before: +before.toFixed(1), after: +after.toFixed(1),
        stage: r.stage, skipped: r.skipped, pct: r.removedPct,
        assemble: r.assemble ? { ok: r.assemble.ok, blocked: r.assemble.blocked, inside: r.assemble.inside } : null,
        s0: +r.s0.toFixed(2), s1: +r.s1.toFixed(2), rMax: +r.rMax.toFixed(2), sides: r.poly.length };
      r.man.delete(); r.pieces.forEach(m => m.delete());
      return out;
    } finally { host.delete(); plug.delete(); }
  },
  /* 诊断用：一键切平会自动给多大的切面 */
  autoCutSize() {
    return state.info ? autoCutSize(state.info) : null;
  },
  /* 诊断用：配合面在 p 处的局部法线 */
  localNormal(p) {
    const q = new THREE.Vector3(p[0], p[1], p[2]);
    const m = localNormalAt(bvhOf(state.a), bvhOf(state.b), q, state.info.normal);
    return m ? m.toArray().map(v => +v.toFixed(3)) : null;
  },
  /* 诊断用：从 p 沿 dir 打射线，取全部命中（带正负号坐标） */
  rayProbe(name, p, dir) {
    const part = state.parts.find(x => x.name === name);
    if (!part) return null;
    const bvh = bvhOf(part);
    const ray = new THREE.Ray(new THREE.Vector3(p[0], p[1], p[2]), new THREE.Vector3(dir[0], dir[1], dir[2]).normalize());
    const hits = bvh.raycast(ray, THREE.DoubleSide, 0, 5000) || [];
    hits.sort((a, b) => a.distance - b.distance);
    const g = part.geometry; g.computeBoundingBox();
    const bb = g.boundingBox;
    return {
      name, hits: hits.length, d: hits.slice(0, 6).map(h => +h.distance.toFixed(3)),
      bb: { min: bb.min.toArray().map(v => +v.toFixed(1)), max: bb.max.toArray().map(v => +v.toFixed(1)) },
      tris: g.index ? g.index.count / 3 : g.attributes.position.count / 3,
    };
  },
  /* 测试用：这件零件能不能当封闭实体参与布尔（不能的话生成必然失败） */
  testSolid(name) {
    const p = state.parts.find(x => x.name === name);
    if (!p) return null;
    try {
      const m = geoToManifold(p.geometry);
      const v = m.volume();
      m.delete();
      return { name, ok: true, volume: +v.toFixed(2) };
    } catch (e) {
      return { name, ok: false, error: e.message };
    }
  },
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
