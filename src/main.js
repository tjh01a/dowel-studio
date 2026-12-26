import * as THREE from 'three';
import { initManifold, bvhOf } from './core/manifoldEngine.js';
import { evaluatePinAt, computeAutoPinSize } from './core/pinGenerator.js';
import { loadModelFiles } from './io/modelLoader.js';
import { export3MF, exportBinarySTL, exportPartsZip } from './io/modelExporter.js';
import {
  analyzeContact,
  generateJointAssembly,
  previewJointPins,
} from './core/assemblySolver.js';
import {
  computeLiveCrossSection,
  cutMeshAndJoinery,
  layoutDowelsBesideModel,
  previewContourCut,
  computeAllCutContoursWorld,
  sliceByPlaneKeepOptions,
  orientContactInfoForPair,
} from './core/stlCutter.js';
import {
  fitCutterFromRing,
  planeFromScreenLine,
} from './core/smartCutter.js';
import { Viewport3D } from './ui/viewport.js';
import { SectionCanvas2D } from './ui/sectionCanvas.js';

const $ = (id) => document.getElementById(id);

const state = {
  step: 1,              // 1: 选关节/切割 | 2: 布点与参数 | 3: 生成与导出
  submode: 'joint',     // 'joint' | 'cut'
  srcName: 'model',
  palette: [],
  bambuSource: null,
  parts: [],            // THREE.Mesh[]
  dowels: [],           // THREE.Mesh[]
  partA: null,
  partB: null,
  contactInfo: null,
  flipDirection: false,

  // 布点与销钉参数
  placeMode: 'auto',    // 'auto' | 'manual'
  manualPositions: [],  // THREE.Vector3[]
  pinType: 'dowel',     // 'dowel' | 'plug' | 'none'
  pinShape: 'circle',   // 'circle' | 'square' | 'hex' | 'triangle' | 'd_shape'
  pinStyle: 'prism',    // 'prism' | 'frustum'
  pinCount: 1,
  pinSizeLockedByUser: false,
  jointMachined: false,
  lastPreviewPlans: [],

  // 单体切割（三模式：line 一刀划线 | ring 表面画圈 | gizmo 精确摆刀）
  cutTarget: null,
  cutTool: 'line',      // 'line' | 'ring' | 'gizmo'
  ringStrokes: [],      // { mesh, pts[], normals[] }[]
  cutQueue: [],         // 连续切出的待加销钉关节 [{ label, meshA, meshB }]
  cutter: {
    active: false,
    baseCenter: new THREE.Vector3(),
    baseNormal: new THREE.Vector3(0, 0, 1),
    center: new THREE.Vector3(),
    normal: new THREE.Vector3(0, 0, 1),
    tiltAxis: new THREE.Vector3(1, 0, 0),
    offsetMm: 0,
    tiltDeg: 0,
    radius: 25,
    localOnly: true,
    contourFit: true,
    selectMode: 'line', // 'line' | 'ring' | 'center'
    segA: null,
    segB: null,
    kerf: 0.05,
  },
  lastCutPreview: null,

  // 视图状态
  xray: false,
  exploded: false,
  showOriginalColor: false,
  isolateAB: false,
  undoStack: [],
  busy: false,
};

let viewport = null;
let sectionCanvas = null;

function toast(msg, type = 'info') {
  const box = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

function setLoading(show, title = '正在处理...', desc = '') {
  $('loading-overlay').classList.toggle('hidden', !show);
  $('loading-title').textContent = title;
  $('loading-desc').textContent = desc;
  state.busy = show;
}

function nextFrame() {
  return new Promise((r) => setTimeout(r, 28));
}

function getPinParams() {
  return {
    pinType: state.pinType,
    pinShape: state.pinShape,
    pinStyle: state.pinStyle,
    pinDiameter: parseFloat($('inp-pin-diam').value) || 3.0,
    sizeTol: parseFloat($('inp-pin-tol').value) || 0.2,
    pinDepth: parseFloat($('inp-pin-depth').value) || 4.0,
    depthTol: parseFloat($('inp-depth-tol').value) || 0.1,
    pinCount: state.pinCount,
    // Freshly cut pairs already have flush mating faces -> only drill blind holes + pins
    carveMode: state.submode === 'cut' ? 'none' : $('sel-carve-mode').value,
    carveSide: $('sel-carve-side').value,
    clearance: parseFloat($('inp-clearance').value) || 0.2,
    flipDirection: state.flipDirection,
    manualPositions: state.placeMode === 'manual' ? state.manualPositions : [],
  };
}

function createPartMaterial(geo, role = 'normal') {
  const hasColor = !!geo.attributes?.color;
  const useVertexColor = hasColor && state.showOriginalColor && role === 'normal';
  const dimUnselected = state.submode === 'joint' && role === 'normal' && (state.partA || state.partB) && !state.showOriginalColor;

  let baseColor = 0xc5cdd8;
  if (role === 'A') baseColor = 0xdc2626;
  else if (role === 'B') baseColor = 0x2563eb;
  else if (useVertexColor) baseColor = 0xffffff;
  else if (dimUnselected) baseColor = 0x9aa4b2;

  const isTransparent = state.xray || dimUnselected;
  const opacity = state.xray ? 0.42 : (dimUnselected ? 0.48 : 1.0);

  return new THREE.MeshStandardMaterial({
    color: baseColor,
    vertexColors: useVertexColor,
    roughness: role === 'normal' ? 0.54 : 0.42,
    metalness: 0.04,
    transparent: isTransparent,
    opacity,
    depthWrite: !isTransparent, // critical: transparent X-ray shells must NOT occlude internal ghost pins!
    side: THREE.DoubleSide,
  });
}

function createDowelMaterial() {
  return new THREE.MeshStandardMaterial({
    color: 0x16a34a,
    roughness: 0.35,
    metalness: 0.1,
  });
}

function createPartMesh(name, geometry) {
  const mesh = new THREE.Mesh(geometry, createPartMaterial(geometry, 'normal'));
  mesh.name = name;
  return mesh;
}

function refreshPartMaterials() {
  const isolating = state.isolateAB && (state.partA || state.partB);
  for (const m of state.parts) {
    let role = 'normal';
    if (state.submode === 'joint' || state.step >= 2) {
      if (m === state.partA) role = 'A';
      else if (m === state.partB) role = 'B';
    }
    if (isolating) {
      m.visible = (m === state.partA || m === state.partB);
    } else if (m.userData.manualHidden !== true) {
      m.visible = true;
    }
    m.material?.dispose();
    m.material = createPartMaterial(m.geometry, role);
  }
  $('btn-view-color').classList.toggle('active', state.showOriginalColor);
  $('btn-view-xray').classList.toggle('active', state.xray);
  $('btn-view-isolate').classList.toggle('active', state.isolateAB);
  $('btn-view-explode').classList.toggle('active', state.exploded);
}

function applyExplodeView() {
  if (!state.parts.length) return;
  const box = new THREE.Box3();
  for (const m of state.parts) {
    m.geometry.computeBoundingBox();
    box.union(m.geometry.boundingBox);
  }
  const globalCenter = box.getCenter(new THREE.Vector3());

  for (const m of state.parts) {
    if (!state.exploded) {
      m.position.set(0, 0, 0);
      continue;
    }
    const c = m.geometry.boundingBox.getCenter(new THREE.Vector3());
    const dir = c.sub(globalCenter);
    if (dir.lengthSq() < 1e-4) dir.set(0, 0, 1);
    dir.normalize();
    m.position.copy(dir.multiplyScalar(22));
  }
}

function updateJointBadge() {
  const badge = $('joint-badge');
  if (!state.partA || !state.partB || !state.contactInfo) {
    badge.classList.add('hidden');
    return;
  }
  const info = state.contactInfo;
  badge.classList.remove('hidden');
  badge.innerHTML =
    `<span class="tag-a">${state.partA.name}</span> ↔ <span class="tag-b">${state.partB.name}</span> · ` +
    `${info.count} 触点 · 面积 ${info.area.toFixed(0)} mm²`;
}

function updateDirectionArrow() {
  if (!state.contactInfo || (state.step === 1 && state.submode === 'cut')) {
    viewport.clearDirectionArrow();
    return;
  }
  const side = $('sel-carve-side').value;
  const dir = (side === 'B' ? state.contactInfo.normal.clone().negate() : state.contactInfo.normal.clone()).normalize();
  if (state.flipDirection) dir.negate();
  viewport.showDirectionArrow(state.contactInfo.center, dir, Math.max(22, state.contactInfo.hullRadius * 1.2));
}

function syncStepButtonsForCurrentWorkflow() {
  const isCut = state.submode === 'cut';
  $('step-lbl-1').textContent = isCut ? '切开模型' : '选零件 A/B';
  $('step-lbl-2').textContent = isCut ? '切口布点' : '布点与参数';
  $('step-lbl-3').textContent = isCut ? '打孔与导出' : '让位与导出';
  $('joint-advanced-card').classList.toggle('hidden', isCut);
  if (!$('btn-run-joint').disabled) {
    $('btn-run-joint').textContent = isCut ? '一键打孔生成销钉' : '一键扫掠让位并加销钉';
  }
}

function canAdvanceFromStep1() {
  if (state.submode === 'cut') return state.cutQueue.length > 0;
  return !!(state.partA && state.partB && state.contactInfo);
}

function getSceneHeightMm() {
  if (!state.parts.length) return 150;
  const box = new THREE.Box3();
  for (const m of state.parts) {
    m.geometry.computeBoundingBox();
    if (m.geometry.boundingBox && !m.geometry.boundingBox.isEmpty()) {
      box.union(m.geometry.boundingBox);
    }
  }
  if (box.isEmpty()) return 150;
  const sz = box.getSize(new THREE.Vector3());
  return Math.max(sz.z, Math.max(sz.x, sz.y) * 0.6, 10);
}

function hasPendingUnmachinedWork() {
  if (state.partA && state.partB && state.contactInfo && !state.jointMachined) {
    if (state.pinType !== 'none' || state.submode === 'joint') return true;
  }
  if (state.submode === 'cut' && state.pinType !== 'none') {
    const pendingCut = state.cutQueue.some(
      (q) => !q.machined && state.parts.includes(q.meshA) && state.parts.includes(q.meshB),
    );
    if (pendingCut) return true;
  }
  return false;
}

function refreshExportButtonLabels() {
  const topBtn = $('btn-export-top');
  const mfBtn = $('btn-export-3mf');
  if (!topBtn || !mfBtn) return;
  if (hasPendingUnmachinedWork()) {
    topBtn.textContent = '↓ 打孔并导出 3MF';
    mfBtn.textContent = '自动打孔并导出多色 3MF（推荐）';
  } else if (state.dowels.length > 0) {
    topBtn.textContent = `↓ 导出 3MF (${state.dowels.length}销)`;
    mfBtn.textContent = `导出多色 3MF（含 ${state.dowels.length} 根销钉）`;
  } else {
    topBtn.textContent = '↓ 导出 3MF';
    mfBtn.textContent = '导出多色 3MF（推荐）';
  }
}

function openCutPairForPins(item) {
  if (!item || !state.parts.includes(item.meshA) || !state.parts.includes(item.meshB)) return;
  state.partA = item.meshA;
  state.partB = item.meshB;
  const rawInfo = item.cutInfo || analyzeContact(item.meshA, item.meshB, 1.2);
  state.contactInfo = rawInfo ? orientContactInfoForPair(state.partA, state.partB, rawInfo) : null;
  state.manualPositions = [];
  state.flipDirection = false;
  state.pinSizeLockedByUser = false;
  state.jointMachined = !!item.machined;
  $('lbl-manual-count').textContent = '0';
  $('lbl-part-a').textContent = state.partA.name;
  $('lbl-part-b').textContent = state.partB.name;
  $('joint-result').classList.add('hidden');
  $('btn-run-joint').disabled = !!item.machined;
  $('btn-run-joint').textContent = item.machined ? '已完成 ✓（撤销可重做）' : '一键打孔生成销钉';
  if (state.contactInfo) {
    goToStep(2);
  } else {
    toast('未识别到该切口接触面', 'warn');
  }
}

/* ==================== 三步向导状态切换 ==================== */
function goToStep(stepNum) {
  const hasJoint = !!(state.partA && state.partB && state.contactInfo);
  const canStep2 = state.submode === 'cut' ? (hasJoint || state.cutQueue.length > 0) : hasJoint;
  if (stepNum >= 2 && !canStep2) return;
  if (stepNum >= 2 && !hasJoint && state.submode === 'cut' && state.cutQueue.length > 0) {
    const nextItem = state.cutQueue.find((q) => !q.machined) || state.cutQueue[state.cutQueue.length - 1];
    openCutPairForPins(nextItem);
    return;
  }
  if (
    stepNum === 3 &&
    !state.jointMachined &&
    state.pinType !== 'none' &&
    state.placeMode === 'manual' &&
    state.manualPositions.length === 0
  ) {
    toast('当前为「手动放置」且已放 0 根销钉：请先在切口左键点击放置（绿色实心表示已放），或切回「自动」', 'warn');
    return;
  }

  state.step = stepNum;
  syncStepButtonsForCurrentWorkflow();
  for (let i = 1; i <= 3; i++) {
    $(`step-panel-${i}`).classList.toggle('hidden', i !== stepNum);
    const pill = $(`step-btn-${i}`);
    pill.classList.toggle('active', i === stepNum);
    pill.classList.toggle('done', i < stepNum);
    pill.disabled = i >= 2 && !canStep2;
  }

  const prevBtn = $('btn-prev-step');
  const nextBtn = $('btn-next-step');

  if (stepNum === 1) {
    prevBtn.classList.add('hidden');
    nextBtn.classList.remove('hidden');
    nextBtn.textContent = state.submode === 'cut' ? '下一步：切口布点' : '下一步：布点与参数';
    nextBtn.disabled = !canAdvanceFromStep1();
    viewport.clearGhostPins();
    viewport.clearHoverPin();
    if (state.submode === 'cut') {
      syncCutGestureMode();
    } else {
      viewport.setGestureMode('orbit');
      viewport.hideCutter();
    }
  } else if (stepNum === 2) {
    prevBtn.classList.remove('hidden');
    nextBtn.classList.remove('hidden');
    nextBtn.textContent = '下一步：生成与导出';
    nextBtn.disabled = false;
    viewport.setGestureMode('orbit');
    viewport.hideCutter();
    viewport.clearContourLoop();
    viewport.clearRingStrokes();
    viewport.clearPendingCutOff();
    // Auto-enable Isolate A/B + X-ray in Step 2 so user clearly sees the pin inside the joint!
    if (state.exploded) {
      state.exploded = false;
      applyExplodeView();
    }
    state.isolateAB = true;
    state.xray = true;
    if (!state.pinSizeLockedByUser) applyAutoPinSize(false);
    refreshPinPreview();
  } else if (stepNum === 3) {
    prevBtn.classList.remove('hidden');
    nextBtn.classList.add('hidden');
    viewport.setGestureMode('orbit');
    viewport.hideCutter();
    viewport.clearHoverPin();
  }

  updateDirectionArrow();
  updateJointBadge();
  refreshPartMaterials();
  refreshPartsListUI();
}

function setSubmode(submode) {
  state.submode = submode;
  $('submode-joint').classList.toggle('active', submode === 'joint');
  $('submode-cut').classList.toggle('active', submode === 'cut');
  $('subpanel-joint').classList.toggle('hidden', submode !== 'joint');
  $('subpanel-cut').classList.toggle('hidden', submode !== 'cut');

  if (submode === 'joint') {
    state.showOriginalColor = false;
    viewport.setGestureMode('orbit');
    viewport.hideCutter();
    viewport.clearContourLoop();
    viewport.clearRingStrokes();
    viewport.clearPendingCutOff();
    updateDirectionArrow();
  } else {
    if (state.exploded) {
      state.exploded = false;
      applyExplodeView();
    }
    state.showOriginalColor = true;
    state.isolateAB = false;
    viewport.clearDirectionArrow();
    viewport.clearGhostPins();
    if (!state.cutTarget && state.parts.length) state.cutTarget = state.parts[0];
    setCutTool(state.cutTool);
  }
  refreshPartMaterials();
  refreshPartsListUI();
}

function syncCutGestureMode() {
  if (state.step !== 1 || state.submode !== 'cut') {
    viewport.setGestureMode('orbit');
    viewport.hideCutter();
    return;
  }
  if (state.cutTool === 'line') {
    viewport.setGestureMode('line', state.cutTarget);
    viewport.hideCutter();
  } else if (state.cutTool === 'ring') {
    viewport.setGestureMode('ring', state.cutTarget);
    viewport.hideCutter();
  } else if (state.cutTool === 'slice') {
    viewport.setGestureMode('orbit');
    initSlicePlaneForTarget();
  } else {
    viewport.setGestureMode('orbit');
    if (state.cutter.active) {
      viewport.showCutter(state.cutter.center, state.cutter.normal, state.cutter.radius);
    }
  }
}

function setCutTool(tool) {
  state.cutTool = tool;
  ['line', 'ring', 'gizmo', 'slice'].forEach((t) => {
    $(`cut-tool-${t}`).classList.toggle('active', t === tool);
    $(`cut-panel-${t}`).classList.toggle('hidden', t !== tool);
  });
  const isSlice = tool === 'slice';
  $('section-canvas').classList.toggle('hidden', isSlice);
  $('lbl-section-stats').parentElement.classList.toggle('hidden', isSlice);
  $('btn-exec-cut').classList.toggle('hidden', isSlice);
  resetCurrentCutPreview();
  syncCutGestureMode();
}

function initSlicePlaneForTarget() {
  const target = state.cutTarget || state.parts[0];
  if (!target) return;
  state.cutTarget = target;
  target.geometry.computeBoundingBox();
  const bb = target.geometry.boundingBox;
  const sz = bb.getSize(new THREE.Vector3());
  const ctr = bb.getCenter(new THREE.Vector3());
  const defaultZ = +(bb.min.z + Math.min(1.8, Math.max(0.2, sz.z * 0.05))).toFixed(2);
  const planeSize = Math.max(sz.x, sz.y, 40) * 1.35;

  $('slice-part-size').textContent = `${target.name} · ${sz.x.toFixed(1)} × ${sz.y.toFixed(1)} × ${sz.z.toFixed(1)} mm`;
  const rng = $('rng-slice-z');
  rng.min = bb.min.z.toFixed(2);
  rng.max = bb.max.z.toFixed(2);
  rng.value = String(defaultZ);
  $('inp-slice-z').value = String(defaultZ);

  state.cutter.active = true;
  state.cutter.localOnly = false;
  state.cutter.center.set(ctr.x, ctr.y, defaultZ);
  state.cutter.normal.set(0, 0, 1);
  state.cutter.sliceSize = planeSize;

  viewport.setGizmoMode('translate');
  $('btn-slice-move').classList.add('active');
  $('btn-slice-rot').classList.remove('active');
  viewport.showSlicePlane(state.cutter.center, state.cutter.normal, planeSize, true);
  updateSlicePreview();
}

function updateSlicePreview() {
  if (!state.cutTarget || !state.cutter.active || state.cutTool !== 'slice') return;
  const info = computeAllCutContoursWorld(
    state.cutTarget.geometry,
    state.cutter.center,
    state.cutter.normal,
  );
  if (info.valid) {
    viewport.showMultiContourLoops(info.worldLoops, 0x38bdf8);
    $('slice-preview-status').textContent =
      `已检测到 ${info.loopCount} 个切口轮廓 · 截面积 ${info.totalArea} mm²（零锯缝保色）`;
    $('btn-exec-slice').disabled = false;
  } else {
    viewport.clearContourLoop();
    $('slice-preview-status').textContent = '⚠️ 当前平面未穿过模型实体，请调整 Z 高度';
    $('btn-exec-slice').disabled = true;
  }
}

async function execSlicePlane() {
  if (!state.cutTarget || !state.cutter.active || state.busy) return;
  const keepUpper = $('chk-slice-keep-upper').checked;
  const keepLower = $('chk-slice-keep-lower').checked;
  const upperToBed = $('chk-slice-bed-upper').checked;
  const lowerToBed = $('chk-slice-bed-lower').checked;
  const flipUpper = $('chk-slice-flip-upper').checked;
  const flipLower = $('chk-slice-flip-lower').checked;

  if (!keepUpper && !keepLower) {
    toast('请至少勾选保留「上半部分」或「下半部分」之一', 'warn');
    return;
  }
  if (state.exploded) {
    state.exploded = false;
    applyExplodeView();
    refreshPartMaterials();
  }

  setLoading(true, '正在执行零锯缝保色切片...', '保留 GLB 贴图 / 3MF 逐面涂色');
  await nextFrame();
  let pushed = false;
  try {
    pushUndoSnapshot();
    pushed = true;
    const target = state.cutTarget;
    const res = sliceByPlaneKeepOptions(
      target,
      { center: state.cutter.center.clone(), normal: state.cutter.normal.clone() },
      { keepUpper, keepLower, upperToBed, lowerToBed, flipUpper, flipLower },
    );

    const idx = state.parts.indexOf(target);
    viewport.partsGroup.remove(target);
    const baseName = target.name;
    target.geometry.dispose();
    target.material.dispose();

    const added = [];
    let upperMesh = null;
    let lowerMesh = null;
    if (res.upperGeo) {
      upperMesh = createPartMesh(keepLower ? `${baseName}_上` : baseName, res.upperGeo);
      added.push(upperMesh);
    }
    if (res.lowerGeo) {
      lowerMesh = createPartMesh(keepUpper ? `${baseName}_下` : `${baseName}_底`, res.lowerGeo);
      added.push(lowerMesh);
    }
    state.parts.splice(idx, 1, ...added);
    added.forEach((m) => viewport.partsGroup.add(m));

    if (upperMesh && lowerMesh && !upperToBed && !lowerToBed && !flipUpper && !flipLower) {
      const cutNum = state.cutQueue.length + 1;
      state.cutQueue.push({
        label: `切片${cutNum}：${upperMesh.name} ↔ ${lowerMesh.name}`,
        meshA: upperMesh,
        meshB: lowerMesh,
        machined: false,
      });
      renderCutQueueUI();
    }

    state.cutTarget = upperMesh || lowerMesh;
    state.showOriginalColor = true;
    viewport.clearContourLoop();
    viewport.hideCutter();
    refreshPartMaterials();
    refreshPartsListUI();
    initSlicePlaneForTarget();

    const desc = keepUpper && !keepLower
      ? `✅ 底面已切平并贴合热床（已去底 ${res.volLower} mm³，颜色 100% 保留）！可直接导出 3MF。`
      : keepLower && !keepUpper
        ? `✅ 已保留下半部分（颜色 100% 保留）！`
        : `✅ 已保色切分为上下两件（上 ${res.volUpper} / 下 ${res.volLower} mm³）！`;
    toast(desc);
  } catch (e) {
    if (pushed) popUnusedUndoSnapshot();
    console.error(e);
    toast(`切片失败：${e?.message || e}`, 'error');
  } finally {
    setLoading(false);
  }
}

function resetCurrentCutPreview() {
  state.cutter.active = false;
  state.cutter.offsetMm = 0;
  state.cutter.tiltDeg = 0;
  state.ringStrokes = [];
  state.lastCutPreview = null;
  $('rng-cut-offset').value = '0';
  $('val-cut-offset').textContent = '0.0';
  $('rng-cut-tilt').value = '0';
  $('val-cut-tilt').textContent = '0';
  $('lbl-ring-cov').textContent = '未绘制';
  $('cut-adjust-box').classList.add('hidden');
  $('btn-exec-cut').disabled = true;
  $('lbl-section-stats').textContent = '划线 / 画圈 / 点选后显示截面';
  viewport.clearContourLoop();
  viewport.clearRingStrokes();
  viewport.clearPendingCutOff();
  viewport.hideCutter();
  sectionCanvas.update({ section: null, discRadius: state.cutter.radius, localOnly: true });
}

function renderCutQueueUI() {
  const box = $('cut-queue-box');
  const list = $('cut-queue-list');
  const validQueue = state.cutQueue.filter((q) => state.parts.includes(q.meshA) && state.parts.includes(q.meshB));
  state.cutQueue = validQueue;
  $('lbl-queue-count').textContent = String(validQueue.length);
  box.classList.toggle('hidden', validQueue.length === 0);
  list.innerHTML = '';
  for (const item of validQueue) {
    const row = document.createElement('div');
    row.className = 'part-item';
    const name = document.createElement('span');
    name.className = 'part-name';
    name.textContent = item.label;
    const go = document.createElement('button');
    go.className = 'mini-btn';
    go.textContent = item.machined ? '已加销钉 ✓' : '加销钉 →';
    go.onclick = () => openCutPairForPins(item);
    row.append(name, go);
    list.appendChild(row);
  }
  if (state.step === 1 && state.submode === 'cut') {
    const ready = validQueue.length > 0;
    $('btn-next-step').disabled = !ready;
    $('step-btn-2').disabled = !ready;
    $('step-btn-3').disabled = !ready;
  }
  refreshExportButtonLabels();
}

function applyAutoPinSize(notify = false) {
  if (!state.partA || !state.partB || !state.contactInfo) return;
  const side = $('sel-carve-side').value;
  const axis = (side === 'B'
    ? state.contactInfo.normal.clone().negate()
    : state.contactInfo.normal.clone()).normalize();
  if (state.flipDirection) axis.negate();
  const fit = computeAutoPinSize(
    state.partA.geometry,
    state.partB.geometry,
    state.contactInfo,
    axis,
    state.pinCount,
    { modelHeightMm: getSceneHeightMm() },
  );
  $('inp-pin-diam').value = String(fit.pinDiameter);
  $('inp-pin-depth').value = String(fit.pinDepth);
  $('inp-pin-tol').value = String(fit.sizeTol);
  $('inp-depth-tol').value = String(fit.depthTol);
  state.pinSizeLockedByUser = false;
  if (notify) {
    toast(`按 ${fit.modelHeightMm}mm 高度基准匹配：Ø${fit.pinDiameter}mm / 深${fit.pinDepth}mm（剩壁 A ${fit.remainA} / B ${fit.remainB} mm）`);
  }
}

function undoCurrentJointAndStayStep2() {
  if (!state.undoStack.length || state.busy) return;
  const partAName = state.partA?.name || '';
  const partBName = state.partB?.name || '';
  const savedInfo = state.contactInfo;
  const savedSubmode = state.submode;
  const savedPlaceMode = state.placeMode;
  const savedPinCount = state.pinCount;
  const savedLocked = state.pinSizeLockedByUser;

  undoLastAction();

  // Re-bind the restored undrilled A/B parts and stay in Step 2 with user's edited parameters intact
  const nextA = state.parts.find((m) => m.name === partAName) || null;
  const nextB = state.parts.find((m) => m.name === partBName) || null;
  if (nextA && nextB) {
    state.submode = savedSubmode;
    state.partA = nextA;
    state.partB = nextB;
    const rawInfo = savedInfo || analyzeContact(nextA, nextB, 1.2);
    state.contactInfo = rawInfo ? orientContactInfoForPair(nextA, nextB, rawInfo) : null;
    state.placeMode = savedPlaceMode;
    state.pinCount = savedPinCount;
    state.pinSizeLockedByUser = savedLocked;
    state.jointMachined = false;
    $('lbl-part-a').textContent = nextA.name;
    $('lbl-part-b').textContent = nextB.name;
    $('joint-result').classList.add('hidden');
    $('btn-run-joint').disabled = false;
    $('btn-run-joint').textContent = savedSubmode === 'cut' ? '一键打孔生成销钉' : '一键扫掠让位并加销钉';
    // Restore cutQueue mesh references after undo recreated mesh instances
    for (const q of state.cutQueue) {
      if (q.meshA?.name === partAName) q.meshA = nextA;
      if (q.meshB?.name === partBName) q.meshB = nextB;
      if (q.meshA === nextA && q.meshB === nextB) q.machined = false;
    }
    renderCutQueueUI();
    goToStep(2);
    toast('已撤销本次打孔，现可按新尺寸直接预览并重新生成');
  }
}

/* ==================== 实时销钉预览（第 2 步） ==================== */
function refreshPinPreview() {
  const card = $('pin-live-card');
  if (!state.partA || !state.partB || !state.contactInfo) {
    viewport.clearGhostPins();
    return;
  }

  if (state.jointMachined) {
    viewport.clearGhostPins();
    state.lastPreviewPlans = [];
    card.classList.add('warn');
    card.innerHTML =
      'ℹ️ 当前切口<b>已完成打孔</b>，直接改参数会命中已有销孔。<br>' +
      '如需修改直径/深度或重新布点，请先撤销本次打孔：' +
      '<button id="btn-undo-remachine" class="mini-btn" style="margin-top:6px;width:100%;padding:6px 8px;">↩ 撤销本次打孔并按新参数重调</button>';
    const btn = $('btn-undo-remachine');
    if (btn) btn.onclick = undoCurrentJointAndStayStep2;
    return;
  }

  const params = getPinParams();
  $('pin-params-block').classList.toggle('hidden', params.pinType === 'none');
  if (params.pinType === 'none') {
    viewport.clearGhostPins();
    state.lastPreviewPlans = [];
    card.classList.remove('warn');
    card.innerHTML = '仅执行扫掠让位，不生成销钉。';
    return;
  }

  const holeD = (params.pinDiameter + params.sizeTol).toFixed(2);
  const sideGap = (params.sizeTol * 0.5).toFixed(2);
  const wantHole = (params.pinDepth + params.depthTol).toFixed(2);

  if (state.placeMode === 'manual' && !state.manualPositions.length) {
    viewport.clearGhostPins();
    state.lastPreviewPlans = [];
    card.classList.add('warn');
    card.innerHTML =
      `销钉 Ø${params.pinDiameter.toFixed(1)} → 孔 Ø${holeD}（单边 ${sideGap} mm）· 孔深 ${wantHole} mm<br>` +
      `<b>⚠️ 已放 0 根（黄色虚线仅为瞄准预览）：请在切口左键点击放置（出现绿色实心销钉），或切回「自动」</b>`;
    return;
  }

  try {
    const res = previewJointPins(state.partA, state.partB, state.contactInfo, params);
    state.lastPreviewPlans = res.plans;
    viewport.showGhostPins(res.plans, params.pinShape);

    if (!res.plans.length) {
      card.classList.add('warn');
      card.innerHTML = `⚠️ 当前位置放不下销钉：${res.rejected[0] || '壁厚不足或离边缘过近'}<br>请减小销径/深度，或切换「手动放置」选更厚区域。`;
    } else {
      card.classList.remove('warn');
      const p0 = res.plans[0];
      const safeTag = p0.remainA >= 0.8 && p0.remainB >= 0.8 ? '防穿模 ✓' : '壁较薄!';
      const balHint = p0.balanced || p0.shallow
        ? `<br><span style="color:var(--text-muted);font-size:11px;">已自动平衡双侧孔深（${p0.thinSide} 侧此处壁薄，想更深可切「手动放置」点厚处或减小销径）</span>`
        : '';
      card.innerHTML =
        `销钉 <b>Ø${params.pinDiameter.toFixed(1)}</b> → 孔 Ø${holeD}（单边 ${sideGap} mm）<br>` +
        `实测 <b>${res.plans.length}</b> 根：孔深 A <b>${p0.holeA.toFixed(1)}</b> / B <b>${p0.holeB.toFixed(1)}</b> · 销长 <b>${p0.pegLen.toFixed(1)}</b> mm<br>` +
        `剩余壁厚：A <b>${p0.remainA}</b> / B <b>${p0.remainB}</b> mm · ${safeTag}${balHint}`;
    }
  } catch (e) {
    viewport.clearGhostPins();
    card.classList.add('warn');
    card.textContent = `预览失败：${e?.message || e}`;
  }
}

/* ==================== 选关节 A / B ==================== */
function selectJointPart(mesh, slot) {
  if (slot === 'A') {
    state.partA = mesh;
    if (state.partB === mesh) state.partB = null;
  } else {
    state.partB = mesh;
    if (state.partA === mesh) state.partA = null;
  }

  $('lbl-part-a').textContent = state.partA ? state.partA.name : '未选择';
  $('lbl-part-b').textContent = state.partB ? state.partB.name : '未选择';
  state.flipDirection = false;
  state.manualPositions = [];
  state.pinSizeLockedByUser = false;
  state.jointMachined = false;
  $('lbl-manual-count').textContent = '0';
  viewport.clearRemovedOverlay();
  viewport.clearGhostPins();
  $('joint-result').classList.add('hidden');
  $('btn-run-joint').disabled = false;
  $('btn-run-joint').textContent = '一键扫掠让位并加销钉';

  const summary = $('contact-summary');
  if (state.partA && state.partB) {
    const info = analyzeContact(state.partA, state.partB, 1.2);
    state.contactInfo = info;
    if (info) {
      summary.classList.remove('hidden');
      summary.innerHTML = `✅ 检测到接触面（${info.count} 触点 · ${info.area.toFixed(0)} mm²），点击下方「下一步」布点`;
      $('btn-next-step').disabled = false;
      $('step-btn-2').disabled = false;
      $('step-btn-3').disabled = false;
      updateDirectionArrow();
    } else {
      summary.classList.remove('hidden');
      summary.innerHTML = '⚠️ 这两件未检测到接触，请选择相邻关节零件';
      $('btn-next-step').disabled = true;
      $('step-btn-2').disabled = true;
      $('step-btn-3').disabled = true;
      viewport.clearDirectionArrow();
    }
  } else {
    state.contactInfo = null;
    summary.classList.add('hidden');
    $('btn-next-step').disabled = true;
    $('step-btn-2').disabled = true;
    $('step-btn-3').disabled = true;
    viewport.clearDirectionArrow();
  }

  updateJointBadge();
  refreshPartMaterials();
  refreshPartsListUI();
}

/* ==================== 零件清单 UI ==================== */
function refreshPartsListUI() {
  const listEl = $('parts-list');
  const totalCount = state.parts.length + state.dowels.length;
  $('lbl-part-count').textContent = String(totalCount);

  const hasParts = state.parts.length > 0;
  $('empty-hero').classList.toggle('hidden', hasParts);
  $('workflow-card').classList.toggle('hidden', !hasParts);
  $('entry-card').classList.toggle('hidden', !hasParts);
  $('parts-card').classList.toggle('hidden', !hasParts);
  $('btn-export-top').disabled = !hasParts;
  $('btn-export-3mf').disabled = !hasParts;
  $('btn-export-zip').disabled = !hasParts;
  $('btn-undo').disabled = state.undoStack.length === 0;
  refreshExportButtonLabels();

  if (!hasParts) {
    listEl.innerHTML = '';
    $('bottom-stats').classList.add('hidden');
    return;
  }

  let totalTris = 0;
  const allBox = new THREE.Box3();
  for (const m of state.parts) {
    totalTris += m.geometry.index ? Math.floor(m.geometry.index.count / 3) : Math.floor(m.geometry.attributes.position.count / 3);
    m.geometry.computeBoundingBox();
    allBox.union(m.geometry.boundingBox);
  }
  const sz = allBox.getSize(new THREE.Vector3());
  const trisText = totalTris >= 10000 ? `${(totalTris / 10000).toFixed(1)} 万面` : `${totalTris} 面`;
  $('bottom-stats').classList.remove('hidden');
  $('bottom-stats').textContent = `${state.parts.length} 件 · ${state.dowels.length} 销 · ${trisText} · ${sz.x.toFixed(0)}×${sz.y.toFixed(0)}×${sz.z.toFixed(0)}mm`;

  listEl.innerHTML = '';
  for (const mesh of state.parts) {
    const item = document.createElement('div');
    let cls = 'part-item';
    if (mesh === state.partA) cls += ' active-a';
    if (mesh === state.partB) cls += ' active-b';
    item.className = cls;

    const nameSpan = document.createElement('span');
    nameSpan.className = 'part-name';
    nameSpan.textContent = mesh.name;
    nameSpan.title = mesh.name;
    item.appendChild(nameSpan);

    const btns = document.createElement('div');
    btns.className = 'part-btns';

    if (state.submode === 'joint') {
      const btnA = document.createElement('button');
      btnA.className = 'mini-btn';
      btnA.textContent = '设A';
      btnA.onclick = () => selectJointPart(mesh, 'A');
      const btnB = document.createElement('button');
      btnB.className = 'mini-btn';
      btnB.textContent = '设B';
      btnB.onclick = () => selectJointPart(mesh, 'B');
      btns.append(btnA, btnB);
    } else {
      const btnCut = document.createElement('button');
      btnCut.className = 'mini-btn';
      btnCut.textContent = mesh === state.cutTarget ? '切割中' : '切此件';
      btnCut.onclick = () => {
        state.cutTarget = mesh;
        refreshPartsListUI();
        updateLiveSection();
      };
      btns.append(btnCut);
    }

    const btnVis = document.createElement('button');
    btnVis.className = 'mini-btn';
    btnVis.textContent = mesh.visible ? '隐' : '显';
    btnVis.onclick = () => {
      mesh.visible = !mesh.visible;
      mesh.userData.manualHidden = !mesh.visible;
      btnVis.textContent = mesh.visible ? '隐' : '显';
    };
    btns.append(btnVis);
    item.appendChild(btns);
    listEl.appendChild(item);
  }

  for (const dMesh of state.dowels) {
    const item = document.createElement('div');
    item.className = 'part-item';
    item.innerHTML = `<span class="part-name">🔩 ${dMesh.name}</span>`;
    const btnStl = document.createElement('button');
    btnStl.className = 'mini-btn';
    btnStl.textContent = 'STL';
    btnStl.onclick = () => downloadBytes(exportBinarySTL(dMesh.geometry), `${dMesh.name}.stl`);
    item.appendChild(btnStl);
    listEl.appendChild(item);
  }
}

/* ==================== 撤销 / 清理 ==================== */
function cloneGeometrySafe(geo) {
  // Temporarily detach userData so Three.js doesn't JSON.stringify 2M-face Uint32Arrays!
  const ud = geo.userData || {};
  geo.userData = {};
  const cloned = geo.clone();
  geo.userData = ud;

  const nextUd = { ...ud };
  if (ud.faceMaskId) nextUd.faceMaskId = new Uint32Array(ud.faceMaskId);
  if (ud.maskTable) nextUd.maskTable = ud.maskTable.slice();
  if (ud.faceFilament) nextUd.faceFilament = new Uint8Array(ud.faceFilament);
  cloned.userData = nextUd;
  return cloned;
}

function pushUndoSnapshot() {
  state.undoStack.push({
    parts: state.parts.map((m) => ({ name: m.name, geometry: cloneGeometrySafe(m.geometry) })),
    dowels: state.dowels.map((m) => ({ name: m.name, geometry: cloneGeometrySafe(m.geometry) })),
  });
  if (state.undoStack.length > 8) {
    const old = state.undoStack.shift();
    old.parts.forEach((p) => p.geometry.dispose());
    old.dowels.forEach((d) => d.geometry.dispose());
  }
}

function popUnusedUndoSnapshot() {
  const snap = state.undoStack.pop();
  if (!snap) return;
  snap.parts.forEach((p) => p.geometry.dispose());
  snap.dowels.forEach((d) => d.geometry.dispose());
}

function undoLastAction() {
  if (!state.undoStack.length || state.busy) return;
  const snap = state.undoStack.pop();
  clearSceneMeshes();
  for (const p of snap.parts) {
    const mesh = createPartMesh(p.name, p.geometry);
    state.parts.push(mesh);
    viewport.partsGroup.add(mesh);
  }
  for (const d of snap.dowels) {
    const mesh = new THREE.Mesh(d.geometry, createDowelMaterial());
    mesh.name = d.name;
    state.dowels.push(mesh);
    viewport.dowelsGroup.add(mesh);
  }
  state.partA = null;
  state.partB = null;
  state.contactInfo = null;
  state.jointMachined = false;
  state.cutQueue.forEach((q) => { q.machined = false; });
  state.cutTarget = state.parts[0] || null;
  viewport.clearDirectionArrow();
  viewport.clearRemovedOverlay();
  viewport.clearGhostPins();
  resetCurrentCutPreview();
  renderCutQueueUI();
  $('btn-run-joint').disabled = false;
  $('btn-run-joint').textContent = '一键扫掠让位并加销钉';
  goToStep(1);
  toast('已撤销上一步操作');
}

function clearSceneMeshes() {
  for (const m of state.parts) {
    viewport.partsGroup.remove(m);
    m.geometry?.dispose();
    m.material?.dispose();
  }
  for (const m of state.dowels) {
    viewport.dowelsGroup.remove(m);
    m.geometry?.dispose();
    m.material?.dispose();
  }
  state.parts = [];
  state.dowels = [];
}

/* ==================== 导入模型 ==================== */
async function handleFilesImport(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length || state.busy) return;
  setLoading(true, '正在读取模型...', files[0].name);
  await nextFrame();
  try {
    const targetHeightMm = $('chk-scale-150').checked ? 150 : null;
    const res = await loadModelFiles(files, (msg) => {
      $('loading-desc').textContent = msg;
    }, { targetHeightMm });

    if (!res.parts.length) {
      const reasons = res.diagnostics.map((d) => `${d.name}: ${d.reason}`).join('；');
      throw new Error(reasons || '未读取到有效模型');
    }

    clearSceneMeshes();
    state.undoStack = [];
    state.cutQueue = [];
    state.jointMachined = false;
    renderCutQueueUI();
    state.partA = null;
    state.partB = null;
    state.contactInfo = null;
    state.manualPositions = [];
    resetCurrentCutPreview();
    state.isolateAB = false;
    state.xray = false;
    state.exploded = false;
    viewport.hideCutter();
    viewport.clearDirectionArrow();
    viewport.clearRemovedOverlay();
    viewport.clearGhostPins();

    state.srcName = files[0].name.replace(/\.[^.]+$/, '');
    state.palette = res.palette || [];
    state.bambuSource = res.bambuSource || null;

    for (const p of res.parts) {
      const mesh = createPartMesh(p.name, p.geometry);
      state.parts.push(mesh);
      viewport.partsGroup.add(mesh);
    }

    viewport.frameParts(state.parts);
    state.cutTarget = state.parts[0];
    $('file-pill').textContent = `${files[0].name} · ${state.parts.length} 件`;

    const scaleNote = res.scaledToHeightMm ? `（已按总高统一缩放到 ${res.scaledToHeightMm}mm）` : '';
    if (state.parts.length >= 2) {
      setSubmode('joint');
      toast(`已导入 ${state.parts.length} 个零件${scaleNote}，左键选 A 件、Shift+左键选 B 件`);
    } else {
      setSubmode('cut');
      toast(`已导入单体模型${scaleNote}，直接划线或画圈切开模型`);
    }
    goToStep(1);
  } catch (e) {
    console.error(e);
    toast(`导入失败：${e?.message || e}`, 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== 单体切割（一刀划线 / 表面画圈 / 精确摆刀 + 连续拆件） ==================== */
function applyCutAdjustments() {
  if (!state.cutter.active) return;
  const q = new THREE.Quaternion().setFromAxisAngle(
    state.cutter.tiltAxis,
    THREE.MathUtils.degToRad(state.cutter.tiltDeg || 0),
  );
  state.cutter.normal.copy(state.cutter.baseNormal).applyQuaternion(q).normalize();
  state.cutter.center.copy(state.cutter.baseCenter).addScaledVector(state.cutter.normal, state.cutter.offsetMm || 0);
}

function updateLiveSection(computeSolid = false) {
  if (!state.cutTarget || !state.cutter.active) return;

  const isWhole = state.cutTool === 'gizmo' && $('sel-cut-scope').value === 'whole';
  const contourFit = state.cutTool !== 'gizmo' || $('sel-cut-scope').value === 'contour';
  state.cutter.localOnly = !isWhole;
  state.cutter.contourFit = contourFit;

  const prev = previewContourCut(
    state.cutTarget,
    {
      center: state.cutter.center,
      normal: state.cutter.normal,
      radius: state.cutter.radius,
      localOnly: state.cutter.localOnly,
      contourFit: state.cutter.contourFit,
      selectMode: state.cutter.selectMode,
      segA: state.cutter.segA,
      segB: state.cutter.segB,
      kerf: parseFloat($('inp-cut-kerf').value) || 0.05,
    },
    { computeSolid },
  );

  state.lastCutPreview = prev;
  $('cut-adjust-box').classList.remove('hidden');

  if (!prev.valid) {
    viewport.clearContourLoop();
    viewport.clearPendingCutOff();
    $('lbl-section-stats').textContent = prev.reason || '未形成有效闭合截面';
    $('cut-preview-status').textContent = `⚠️ ${prev.reason || '请重画或微调位置'}`;
    $('btn-exec-cut').disabled = true;
    sectionCanvas.update({ section: null, discRadius: state.cutter.radius, localOnly: state.cutter.localOnly });
    return;
  }

  // Highlight ONLY the locked target contour in bright orange 3D line
  viewport.showContourLoop(prev.targetWorldPts, 0xf97316);

  sectionCanvas.update({
    section: prev.section,
    discRadius: state.cutter.radius,
    localOnly: state.cutter.localOnly,
    pinDiameter: parseFloat($('inp-pin-diam').value) || 3.0,
    targetIndex: prev.targetIndex,
    centroid2D: prev.centroid2D,
  });

  const avoidTip = prev.avoidedCount > 0 ? ` · 已避开旁侧 ${prev.avoidedCount} 个轮廓` : '';
  $('lbl-section-stats').textContent = `锁定截面积 ${prev.area} mm²${avoidTip}`;

  let statusHtml = contourFit
    ? `✅ 已锁定 1 个贴形轮廓（外扩 ${prev.safeOffset} mm）${avoidTip}`
    : (isWhole ? '整件切平（零锯缝）' : `局部圆盘半径 ${state.cutter.radius} mm`);

  if (computeSolid) {
    if (prev.separated && prev.pendingGeo) {
      viewport.showPendingCutOff(prev.pendingGeo);
      const cm3 = (prev.pendingVol / 1000).toFixed(2);
      statusHtml += `<br><b>🟠 预计切下：${prev.pendingVol} mm³ (${cm3} cm³)</b>`;
    } else if (prev.separated === false) {
      viewport.clearPendingCutOff();
      statusHtml += `<br>⚠️ ${prev.reason}`;
    }
  } else {
    viewport.clearPendingCutOff();
  }

  $('cut-preview-status').innerHTML = statusHtml;
  $('btn-exec-cut').disabled = false;
}

async function previewSolidCutOff() {
  if (!state.cutTarget || !state.cutter.active || state.busy) return;
  setLoading(true, '正在预览切下部位...', '计算贴形切刀分离结果');
  await nextFrame();
  try {
    updateLiveSection(true);
  } finally {
    setLoading(false);
  }
}

async function execSingleCut() {
  if (!state.cutTarget || !state.cutter.active || state.busy) return;
  if (state.exploded) {
    state.exploded = false;
    applyExplodeView();
    refreshPartMaterials();
  }
  setLoading(true, '正在切开模型...', '贴形流形分割 + 保留全部颜色');
  await nextFrame();
  let pushed = false;
  try {
    pushUndoSnapshot();
    pushed = true;
    const target = state.cutTarget;
    const res = cutMeshAndJoinery(
      target,
      {
        center: state.cutter.center.clone(),
        normal: state.cutter.normal.clone(),
        radius: state.cutter.radius,
        localOnly: state.cutter.localOnly,
        contourFit: state.cutter.contourFit,
        selectMode: state.cutter.selectMode,
        segA: state.cutter.segA,
        segB: state.cutter.segB,
        kerf: parseFloat($('inp-cut-kerf').value) || 0.05,
      },
      { pinType: 'none' },
    );

    const idx = state.parts.indexOf(target);
    viewport.partsGroup.remove(target);
    const baseName = target.name;
    target.geometry.dispose();
    target.material.dispose();

    const cutNum = state.cutQueue.length + 1;
    const bodyIsA = res.volA >= res.volB;
    const bodyName = bodyIsA ? baseName : `${baseName}_切块${cutNum}`;
    const limbName = bodyIsA ? `${baseName}_切块${cutNum}` : baseName;

    const meshA = createPartMesh(bodyName, res.geoA);
    const meshB = createPartMesh(limbName, res.geoB);
    state.parts.splice(idx, 1, meshA, meshB);
    viewport.partsGroup.add(meshA, meshB);

    const bodyMesh = bodyIsA ? meshA : meshB;
    const limbMesh = bodyIsA ? meshB : meshA;

    // Auto-queue this cut pair with its EXACT saved cutInfo oriented from limbMesh (A) -> bodyMesh (B)
    state.cutQueue.push({
      label: `切口${cutNum}：${limbMesh.name} ↔ ${bodyMesh.name}`,
      meshA: limbMesh,
      meshB: bodyMesh,
      cutInfo: orientContactInfoForPair(limbMesh, bodyMesh, res.cutInfo),
      machined: false,
    });
    renderCutQueueUI();

    state.cutTarget = bodyMesh;
    resetCurrentCutPreview();
    syncCutGestureMode();
    refreshPartMaterials();
    refreshPartsListUI();

    const avoidMsg = res.avoidedCount > 0 ? `（已避开 ${res.avoidedCount} 处邻近部位）` : '';
    toast(`✅ 已切下 ${limbMesh.name}${avoidMsg}，可继续切下一处或直接点「下一步：切口布点」！`);
  } catch (e) {
    if (pushed) popUnusedUndoSnapshot();
    console.error(e);
    toast(`切割失败：${e?.message || e}`, 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== 第 3 步：执行扫掠让位 + 共轴加销钉 ==================== */
async function runJointMachining() {
  if (!state.partA || !state.partB || !state.contactInfo || state.busy) return false;
  if (state.pinType !== 'none' && state.placeMode === 'manual' && state.manualPositions.length === 0) {
    toast('当前为「手动放置」且已放 0 根销钉：请先在切口左键放置销钉，或切回「自动」', 'warn');
    return false;
  }
  if (state.exploded) {
    state.exploded = false;
    applyExplodeView();
    refreshPartMaterials();
  }
  setLoading(true, '正在执行打孔与销钉生成...', '共轴打孔 + 销孔零碰撞校验 + 装配实测');
  await nextFrame();
  let pushed = false;
  try {
    pushUndoSnapshot();
    pushed = true;
    const params = {
      ...getPinParams(),
      wantRemovedPreview: true,
    };

    const res = generateJointAssembly(state.partA, state.partB, state.contactInfo, params);

    state.partA.geometry.dispose();
    state.partA.geometry = res.geoA;
    state.partB.geometry.dispose();
    state.partB.geometry = res.geoB;

    viewport.clearGhostPins();
    viewport.clearHoverPin();

    for (const dGeo of res.dowelGeos) {
      const dMesh = new THREE.Mesh(dGeo, createDowelMaterial());
      dMesh.name = `销钉_${state.dowels.length + 1}`;
      state.dowels.push(dMesh);
      viewport.dowelsGroup.add(dMesh);
    }

    if (res.removedPreviewGeo) {
      viewport.showRemovedOverlay(res.removedPreviewGeo);
    }

    state.jointMachined = true;
    for (const q of state.cutQueue) {
      if ((q.meshA === state.partA && q.meshB === state.partB) || (q.meshA === state.partB && q.meshB === state.partA)) {
        q.machined = true;
      }
    }

    const resBox = $('joint-result');
    resBox.classList.remove('hidden', 'pass', 'warn');
    resBox.classList.add(res.verify.ok ? 'pass' : 'warn');
    const pinDesc = res.pinStats.length
      ? `${res.pinStats.length} 根（Ø${res.pinStats[0].diameter}mm · 长${res.pinStats[0].pinLen}mm）`
      : '0 根';
    resBox.innerHTML =
      `<b>${res.verify.ok ? '✅ 全程直线装入实测通过' : '⚠️ 装配检测到阻挡'}</b><br>` +
      `${res.verify.reason}<br>` +
      `让位切削：${res.carvedVol} mm³ (${res.carvedPct}%) · 生成销钉：${pinDesc}`;

    $('btn-run-joint').disabled = true;
    $('btn-run-joint').textContent = '已完成 ✓（撤销可重做）';
    renderCutQueueUI();
    refreshPartMaterials();
    refreshPartsListUI();
    toast(
      res.verify.ok
        ? `加工完成：已打孔并生成 ${res.pinStats.length} 根销钉，装配实测通过！`
        : '已生成销钉，但存在装配阻挡，请检查方向',
      res.verify.ok ? 'info' : 'warn',
    );
    return true;
  } catch (e) {
    if (pushed) popUnusedUndoSnapshot();
    console.error(e);
    toast(`加工失败：${e?.message || e}`, 'error');
    return false;
  } finally {
    setLoading(false);
  }
}

/**
 * Guard export so users can never accidentally export freshly-cut or configured joints with 0 pins/holes.
 * Automatically executes pin drilling & generation before exporting when pending joints exist.
 */
async function ensurePinsBeforeExport() {
  // 1) Active configured joint not machined yet
  if (state.partA && state.partB && state.contactInfo && !state.jointMachined) {
    if (state.pinType !== 'none' || state.submode === 'joint') {
      if (state.pinType !== 'none' && state.placeMode === 'manual' && state.manualPositions.length === 0) {
        toast('当前为「手动放置」且已放 0 根销钉：请先在切口左键点击放置销钉，或切回「自动布点」再导出', 'warn');
        if (state.step !== 2) goToStep(2);
        return false;
      }
      const ok = await runJointMachining();
      if (!ok) return false;
    }
  }

  // 2) Cut mode: any remaining un-machined cuts in cutQueue
  if (state.submode === 'cut' && state.pinType !== 'none') {
    const pending = state.cutQueue.filter(
      (q) => !q.machined && state.parts.includes(q.meshA) && state.parts.includes(q.meshB),
    );
    for (const item of pending) {
      state.partA = item.meshA;
      state.partB = item.meshB;
      const rawInfo = item.cutInfo || analyzeContact(item.meshA, item.meshB, 1.2);
  state.contactInfo = rawInfo ? orientContactInfoForPair(state.partA, state.partB, rawInfo) : null;
      if (!state.contactInfo) continue;
      state.jointMachined = false;
      state.flipDirection = false;
      state.manualPositions = [];
      state.placeMode = 'auto';
      $('place-auto').classList.add('active');
      $('place-manual').classList.remove('active');
      $('manual-bar').classList.add('hidden');
      $('auto-count-row').classList.remove('hidden');
      applyAutoPinSize(false);
      const ok = await runJointMachining();
      if (!ok) {
        goToStep(2);
        return false;
      }
    }
  }

  return true;
}

/* ==================== 导出 ==================== */
function downloadBytes(uint8Array, filename) {
  const blob = new Blob([uint8Array], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function collectExportParts() {
  const out = state.parts.map((m) => ({ name: m.name, geometry: m.geometry }));
  if (state.dowels.length) {
    if ($('chk-lay-pins').checked) {
      const box = new THREE.Box3();
      for (const m of state.parts) {
        m.geometry.computeBoundingBox();
        box.union(m.geometry.boundingBox);
      }
      const laid = layoutDowelsBesideModel(state.dowels.map((d) => d.geometry), box);
      laid.forEach((geo, i) => out.push({ name: state.dowels[i].name, geometry: geo }));
    } else {
      state.dowels.forEach((d) => out.push({ name: d.name, geometry: d.geometry }));
    }
  }
  return out;
}

async function handleExport3MF() {
  if (!state.parts.length || state.busy) return;
  const ready = await ensurePinsBeforeExport();
  if (!ready) return;
  setLoading(true, '正在导出多色 3MF...', '保留模型全部颜色与零件树');
  await nextFrame();
  try {
    const bytes = await export3MF(collectExportParts(), {
      paletteHex: state.palette,
      bambuSource: state.bambuSource,
      assembly: true,
      onProgress: (m) => { $('loading-desc').textContent = m; },
    });
    downloadBytes(bytes, `${state.srcName}+销钉版.3mf`);
    toast(`多色 3MF 导出成功（含 ${state.parts.length} 件、${state.dowels.length} 根独立销钉）！`);
  } catch (e) {
    toast(`导出失败：${e?.message || e}`, 'error');
  } finally {
    setLoading(false);
  }
}

async function handleExportZip() {
  if (!state.parts.length || state.busy) return;
  const ready = await ensurePinsBeforeExport();
  if (!ready) return;
  setLoading(true, '正在打包分件 STL...', '');
  await nextFrame();
  try {
    const bytes = await exportPartsZip(collectExportParts(), {
      tool: 'PinCraft 3D',
      partCount: state.parts.length,
      dowelCount: state.dowels.length,
    });
    downloadBytes(bytes, `${state.srcName}+销钉版_STL.zip`);
    toast(`分件 STL ZIP 导出成功（含 ${state.parts.length} 件、${state.dowels.length} 根独立销钉）！`);
  } catch (e) {
    toast(`导出失败：${e?.message || e}`, 'error');
  } finally {
    setLoading(false);
  }
}

/* ==================== 启动与事件绑定 ==================== */
async function boot() {
  setLoading(true, '正在初始化实体引擎...', '加载 manifold-3d WASM');
  try {
    await initManifold('./manifold.wasm');
  } catch (e) {
    toast(`WASM 初始化失败：${e?.message || e}`, 'error');
  } finally {
    setLoading(false);
  }

  const intersectContactPlane = (ray) => {
    if (!state.contactInfo || !state.partA || !state.partB) return null;
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
      state.contactInfo.normal,
      state.contactInfo.center,
    );
    const hitPt = new THREE.Vector3();
    return ray.intersectPlane(plane, hitPt) ? hitPt : null;
  };

  const evaluateManualPoint = (ray) => {
    const pt = intersectContactPlane(ray);
    if (!pt) return { ok: false, reason: '未命中关节接触面' };
    const params = getPinParams();
    const extractDir = (params.carveSide === 'B'
      ? state.contactInfo.normal.clone().negate()
      : state.contactInfo.normal.clone()).normalize();
    if (params.flipDirection) extractDir.negate();
    const ev = evaluatePinAt(bvhOf(state.partA), bvhOf(state.partB), pt, extractDir, params);
    return { ...ev, pt };
  };

  viewport = new Viewport3D($('viewport'), {
    preferPlaneClick: () => state.step === 2 && state.placeMode === 'manual',
    onMeshClick: ({ mesh, point, normal, shiftKey, ray }) => {
      // 第 2 步手动布点模式：射线直接与接触面求交（穿透透明外壳，精准落在接口上）
      if (state.step === 2 && state.placeMode === 'manual') {
        const res = evaluateManualPoint(ray);
        if (!res.ok) {
          toast(`此处放不下销钉：${res.reason}`, 'warn');
          return;
        }
        state.manualPositions.push(res.pt.clone());
        $('lbl-manual-count').textContent = String(state.manualPositions.length);
        refreshPinPreview();
        return;
      }

      // 第 1 步单体精确摆刀模式：点击模型放置切面
      if (state.step === 1 && state.submode === 'cut' && state.cutTool === 'gizmo') {
        state.cutTarget = mesh;
        state.cutter.active = true;
        state.cutter.baseCenter.copy(point);
        const cutN = Math.abs(normal.z) < 0.5 ? new THREE.Vector3(0, 0, 1) : normal.clone();
        state.cutter.baseNormal.copy(cutN);
        state.cutter.tiltAxis.copy(Math.abs(cutN.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0));
        state.cutter.offsetMm = 0;
        state.cutter.tiltDeg = 0;
        state.cutter.selectMode = 'center';
        state.cutter.segA = null;
        state.cutter.segB = null;
        applyCutAdjustments();
        viewport.showCutter(state.cutter.center, state.cutter.normal, state.cutter.radius);
        refreshPartsListUI();
        updateLiveSection(false);
        return;
      }

      // 第 1 步预分件模式：左键选 A，Shift+左键选 B
      if (state.step === 1 && state.submode === 'joint') {
        if (shiftKey || (state.partA && mesh !== state.partA && !state.partB)) {
          selectJointPart(mesh, 'B');
        } else {
          selectJointPart(mesh, 'A');
        }
      }
    },
    onPlaneClick: (ray) => {
      if (state.step === 2 && state.placeMode === 'manual') {
        const res = evaluateManualPoint(ray);
        if (!res.ok) {
          toast(`此处放不下销钉：${res.reason}`, 'warn');
          return;
        }
        state.manualPositions.push(res.pt.clone());
        $('lbl-manual-count').textContent = String(state.manualPositions.length);
        refreshPinPreview();
      }
    },
    onPointerRay: (ray) => {
      if (state.step !== 2 || state.placeMode !== 'manual' || state.pinType === 'none') {
        viewport.clearHoverPin();
        return;
      }
      const res = evaluateManualPoint(ray);
      if (res.ok) viewport.showHoverPin(res, state.pinShape);
      else viewport.clearHoverPin();
    },
    onRightClick: () => {
      if (state.step === 2 && state.placeMode === 'manual' && state.manualPositions.length) {
        state.manualPositions.pop();
        $('lbl-manual-count').textContent = String(state.manualPositions.length);
        refreshPinPreview();
      }
    },
    onCutterChanged: ({ center, normal }) => {
      state.cutter.baseCenter.copy(center);
      state.cutter.baseNormal.copy(normal);
      state.cutter.center.copy(center);
      state.cutter.normal.copy(normal);
      if (state.cutTool === 'slice') {
        $('inp-slice-z').value = center.z.toFixed(2);
        $('rng-slice-z').value = center.z.toFixed(2);
        updateSlicePreview();
        return;
      }
      state.cutter.offsetMm = 0;
      state.cutter.tiltDeg = 0;
      $('rng-cut-offset').value = '0';
      $('val-cut-offset').textContent = '0.0';
      $('rng-cut-tilt').value = '0';
      $('val-cut-tilt').textContent = '0';
      updateLiveSection(false);
    },
    onLineCut: ({ ok, reason, pStart3D, pEnd3D, camDir, targetMesh }) => {
      if (!ok) {
        toast(reason || '划线未穿过模型', 'warn');
        return;
      }
      const res = planeFromScreenLine(pStart3D, pEnd3D, camDir);
      if (!res) {
        toast('划线太短，请横穿手腕/脚踝划长一点', 'warn');
        return;
      }
      if (targetMesh) state.cutTarget = targetMesh;
      state.cutter.active = true;
      state.cutter.baseCenter.copy(res.center);
      state.cutter.baseNormal.copy(res.normal);
      state.cutter.tiltAxis.copy(camDir);
      state.cutter.offsetMm = 0;
      state.cutter.tiltDeg = 0;
      state.cutter.radius = Math.max(10, Math.min(90, Math.max(res.radius * 1.4, 24)));
      state.cutter.localOnly = true;
      state.cutter.contourFit = true;
      state.cutter.selectMode = 'line';
      state.cutter.segA = res.segA;
      state.cutter.segB = res.segB;
      $('rng-cut-offset').value = '0';
      $('val-cut-offset').textContent = '0.0';
      $('rng-cut-tilt').value = '0';
      $('val-cut-tilt').textContent = '0';
      applyCutAdjustments();
      const tris = state.cutTarget.geometry.index
        ? state.cutTarget.geometry.index.count / 3
        : state.cutTarget.geometry.attributes.position.count / 3;
      // Instant solid highlight for small/medium meshes (<=150k tris); fast contour preview for huge meshes
      updateLiveSection(tris <= 150000);
      refreshPartsListUI();
    },
    onRingStrokeUpdate: (activeStroke) => {
      viewport.showRingStrokes([...state.ringStrokes, activeStroke], null);
    },
    onRingStrokeEnd: (stroke) => {
      state.ringStrokes.push(stroke);
      if (stroke.mesh) state.cutTarget = stroke.mesh;
      const allPts = state.ringStrokes.flatMap((s) => s.pts);
      const allNrm = state.ringStrokes.flatMap((s) => s.normals);
      const camDir = new THREE.Vector3();
      viewport.camera.getWorldDirection(camDir);
      const fit = fitCutterFromRing(allPts, allNrm, { camDir });
      if (!fit.ok) {
        viewport.showRingStrokes(state.ringStrokes, null);
        $('lbl-ring-cov').textContent = `已画 ${allPts.length} 点（继续补画）`;
        return;
      }
      viewport.showRingStrokes(state.ringStrokes, fit.circlePts);
      $('lbl-ring-cov').textContent = `覆盖 ${fit.coverage}°${fit.closed ? ' · 已闭合' : ' · 已自动补全'}`;
      state.cutter.active = true;
      state.cutter.baseCenter.copy(fit.center);
      state.cutter.baseNormal.copy(fit.normal);
      state.cutter.tiltAxis.copy(fit.u);
      state.cutter.offsetMm = 0;
      state.cutter.tiltDeg = 0;
      state.cutter.radius = Math.max(8, Math.min(100, fit.radius * 1.4));
      state.cutter.localOnly = true;
      state.cutter.contourFit = true;
      state.cutter.selectMode = 'ring';
      state.cutter.segA = null;
      state.cutter.segB = null;
      applyCutAdjustments();
      const tris = state.cutTarget.geometry.index
        ? state.cutTarget.geometry.index.count / 3
        : state.cutTarget.geometry.attributes.position.count / 3;
      updateLiveSection(tris <= 150000);
      refreshPartsListUI();
    },
  });

  sectionCanvas = new SectionCanvas2D($('section-canvas'));

  // 主题切换（默认浅色）
  const applyTheme = (theme) => {
    const isDark = theme === 'dark';
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    $('btn-theme').textContent = isDark ? '☀️' : '🌙';
    viewport.setTheme(isDark ? 'dark' : 'light');
    sectionCanvas.render();
    try { localStorage.setItem('pincraft-theme', isDark ? 'dark' : 'light'); } catch {}
  };
  const savedTheme = (() => { try { return localStorage.getItem('pincraft-theme'); } catch { return null; } })();
  applyTheme(savedTheme || 'light');
  $('btn-theme').onclick = () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  };

  // 导入与拖拽
  $('btn-import').onclick = () => $('file-input').click();
  $('btn-hero-import').onclick = () => $('file-input').click();
  $('file-input').onchange = (e) => {
    const picked = Array.from(e.target.files || []);
    e.target.value = '';
    handleFilesImport(picked);
  };

  const dz = $('drop-zone');
  dz.addEventListener('dragover', (e) => { e.preventDefault(); $('drop-overlay').classList.remove('hidden'); });
  dz.addEventListener('dragleave', (e) => { if (e.target === dz) $('drop-overlay').classList.add('hidden'); });
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    $('drop-overlay').classList.add('hidden');
    handleFilesImport(Array.from(e.dataTransfer.files || []));
  });

  // 三步导航
  $('step-btn-1').onclick = () => goToStep(1);
  $('step-btn-2').onclick = () => goToStep(2);
  $('step-btn-3').onclick = () => goToStep(3);
  $('btn-prev-step').onclick = () => goToStep(Math.max(1, state.step - 1));
  $('btn-next-step').onclick = () => goToStep(Math.min(3, state.step + 1));

  // 独立双流程切换：切换时严格隔离另一流程的临时状态，避免交叉 Bug
  $('submode-joint').onclick = () => {
    resetCurrentCutPreview();
    setSubmode('joint');
    goToStep(1);
  };
  $('submode-cut').onclick = () => {
    state.partA = null;
    state.partB = null;
    state.contactInfo = null;
    state.manualPositions = [];
    $('lbl-part-a').textContent = '未选择';
    $('lbl-part-b').textContent = '未选择';
    $('contact-summary').classList.add('hidden');
    viewport.clearDirectionArrow();
    viewport.clearGhostPins();
    viewport.clearHoverPin();
    setSubmode('cut');
    goToStep(1);
  };
  $('cut-tool-line').onclick = () => setCutTool('line');
  $('cut-tool-ring').onclick = () => setCutTool('ring');
  $('cut-tool-gizmo').onclick = () => setCutTool('gizmo');
  $('cut-tool-slice').onclick = () => setCutTool('slice');

  // 切片软件风格：自由切片 / 切平底面控件
  const applySliceZ = (zVal) => {
    const z = parseFloat(zVal);
    if (!Number.isFinite(z) || !state.cutter.active) return;
    state.cutter.center.z = z;
    $('inp-slice-z').value = z.toFixed(2);
    $('rng-slice-z').value = z.toFixed(2);
    viewport.showSlicePlane(state.cutter.center, state.cutter.normal, state.cutter.sliceSize || 200, true);
    updateSlicePreview();
  };
  $('rng-slice-z').oninput = (e) => applySliceZ(e.target.value);
  $('inp-slice-z').onchange = (e) => applySliceZ(e.target.value);
  $('btn-slice-reset-z').onclick = initSlicePlaneForTarget;
  $('btn-slice-move').onclick = () => {
    viewport.setGizmoMode('translate');
    $('btn-slice-move').classList.add('active');
    $('btn-slice-rot').classList.remove('active');
  };
  $('btn-slice-rot').onclick = () => {
    viewport.setGizmoMode('rotate');
    $('btn-slice-rot').classList.add('active');
    $('btn-slice-move').classList.remove('active');
  };
  $('btn-slice-flat').onclick = () => {
    if (!state.cutter.active) return;
    state.cutter.normal.set(0, 0, 1);
    viewport.showSlicePlane(state.cutter.center, state.cutter.normal, state.cutter.sliceSize || 200, true);
    updateSlicePreview();
  };
  $('btn-exec-slice').onclick = execSlicePlane;

  $('btn-ring-undo').onclick = () => {
    if (!state.ringStrokes.length) return;
    state.ringStrokes.pop();
    if (!state.ringStrokes.length) {
      resetCurrentCutPreview();
      return;
    }
    const allPts = state.ringStrokes.flatMap((s) => s.pts);
    const allNrm = state.ringStrokes.flatMap((s) => s.normals);
    const camDir = new THREE.Vector3();
    viewport.camera.getWorldDirection(camDir);
    const fit = fitCutterFromRing(allPts, allNrm, { camDir });
    if (fit.ok) {
      viewport.showRingStrokes(state.ringStrokes, fit.circlePts);
      $('lbl-ring-cov').textContent = `覆盖 ${fit.coverage}°`;
      state.cutter.baseCenter.copy(fit.center);
      state.cutter.baseNormal.copy(fit.normal);
      applyCutAdjustments();
      updateLiveSection(false);
    } else {
      viewport.showRingStrokes(state.ringStrokes, null);
      $('lbl-ring-cov').textContent = '继续补画';
    }
  };
  $('btn-ring-clear').onclick = resetCurrentCutPreview;
  $('btn-clear-cut').onclick = resetCurrentCutPreview;
  $('btn-preview-solid').onclick = previewSolidCutOff;

  $('rng-cut-offset').oninput = () => {
    state.cutter.offsetMm = parseFloat($('rng-cut-offset').value) || 0;
    $('val-cut-offset').textContent = state.cutter.offsetMm.toFixed(1);
    applyCutAdjustments();
    if (state.cutTool === 'gizmo' && state.cutter.active) {
      viewport.showCutter(state.cutter.center, state.cutter.normal, state.cutter.radius);
    }
    updateLiveSection(false);
  };
  $('rng-cut-tilt').oninput = () => {
    state.cutter.tiltDeg = parseFloat($('rng-cut-tilt').value) || 0;
    $('val-cut-tilt').textContent = String(state.cutter.tiltDeg);
    applyCutAdjustments();
    if (state.cutTool === 'gizmo' && state.cutter.active) {
      viewport.showCutter(state.cutter.center, state.cutter.normal, state.cutter.radius);
    }
    updateLiveSection(false);
  };

  $('btn-gizmo-move').onclick = () => {
    viewport.setGizmoMode('translate');
    $('btn-gizmo-move').classList.add('active');
    $('btn-gizmo-rot').classList.remove('active');
  };
  $('btn-gizmo-rot').onclick = () => {
    viewport.setGizmoMode('rotate');
    $('btn-gizmo-rot').classList.add('active');
    $('btn-gizmo-move').classList.remove('active');
  };
  $('btn-snap-z').onclick = () => {
    if (!state.cutter.active) return;
    state.cutter.baseNormal.set(0, 0, 1);
    state.cutter.tiltDeg = 0;
    $('rng-cut-tilt').value = '0';
    $('val-cut-tilt').textContent = '0';
    applyCutAdjustments();
    viewport.showCutter(state.cutter.center, state.cutter.normal, state.cutter.radius);
    updateLiveSection(false);
  };
  $('sel-cut-scope').onchange = () => {
    const scope = $('sel-cut-scope').value;
    state.cutter.localOnly = scope !== 'whole';
    state.cutter.contourFit = scope === 'contour';
    $('row-cut-radius').classList.toggle('hidden', scope === 'whole');
    updateLiveSection(false);
  };
  $('rng-cut-radius').oninput = () => {
    const r = parseFloat($('rng-cut-radius').value) || 25;
    state.cutter.radius = r;
    $('val-cut-radius').textContent = String(r);
    if (state.cutter.active && state.cutTool === 'gizmo') viewport.setCutterRadius(r);
    updateLiveSection(false);
  };
  $('btn-exec-cut').onclick = execSingleCut;

  // 第 2 步布点与参数
  $('place-auto').onclick = () => {
    state.placeMode = 'auto';
    $('place-auto').classList.add('active');
    $('place-manual').classList.remove('active');
    $('manual-bar').classList.add('hidden');
    $('auto-count-row').classList.remove('hidden');
    viewport.clearHoverPin();
    refreshPinPreview();
  };
  $('place-manual').onclick = () => {
    state.placeMode = 'manual';
    $('place-manual').classList.add('active');
    $('place-auto').classList.remove('active');
    $('manual-bar').classList.remove('hidden');
    $('auto-count-row').classList.add('hidden');
    refreshPinPreview();
  };
  $('btn-clear-manual').onclick = () => {
    state.manualPositions = [];
    $('lbl-manual-count').textContent = '0';
    refreshPinPreview();
  };

  document.querySelectorAll('.count-btn').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.count-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.pinCount = parseInt(btn.dataset.count, 10) || 1;
      if (!state.pinSizeLockedByUser && state.step === 2) applyAutoPinSize(false);
      refreshPinPreview();
    };
  });
  document.querySelectorAll('.type-btn').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.type-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.pinType = btn.dataset.type;
      refreshPinPreview();
      refreshExportButtonLabels();
    };
  });
  document.querySelectorAll('.shape-btn').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.shape-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.pinShape = btn.dataset.shape;
      refreshPinPreview();
    };
  });
  document.querySelectorAll('.style-btn').forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll('.style-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.pinStyle = btn.dataset.style;
      refreshPinPreview();
    };
  });

  ['inp-pin-diam', 'inp-pin-tol', 'inp-pin-depth', 'inp-depth-tol'].forEach((id) => {
    $(id).onchange = () => {
      state.pinSizeLockedByUser = true;
      if (state.step === 2) refreshPinPreview();
    };
  });
  ['sel-carve-mode', 'sel-carve-side', 'inp-clearance'].forEach((id) => {
    $(id).onchange = () => {
      updateDirectionArrow();
      if (state.step === 2) refreshPinPreview();
    };
  });
  $('btn-auto-pin-size').onclick = () => {
    applyAutoPinSize(true);
    refreshPinPreview();
  };
  $('btn-flip-dir').onclick = () => {
    state.flipDirection = !state.flipDirection;
    updateDirectionArrow();
    if (state.step === 2) refreshPinPreview();
  };

  // 第 3 步生成与导出
  $('btn-run-joint').onclick = runJointMachining;
  $('btn-export-top').onclick = handleExport3MF;
  $('btn-export-3mf').onclick = handleExport3MF;
  $('btn-export-zip').onclick = handleExportZip;
  $('btn-next-joint').onclick = () => {
    state.partA = null;
    state.partB = null;
    state.contactInfo = null;
    state.manualPositions = [];
    state.pinSizeLockedByUser = false;
    state.jointMachined = false;
    state.isolateAB = false;
    state.xray = false;
    viewport.clearDirectionArrow();
    viewport.clearRemovedOverlay();
    viewport.clearGhostPins();
    viewport.clearHoverPin();
    $('lbl-part-a').textContent = '未选择';
    $('lbl-part-b').textContent = '未选择';
    $('contact-summary').classList.add('hidden');
    $('joint-result').classList.add('hidden');
    $('btn-run-joint').disabled = false;
    $('btn-run-joint').textContent = state.submode === 'cut' ? '一键打孔生成销钉' : '一键扫掠让位并加销钉';
    goToStep(1);
  };

  // 右侧视图工具条 + 撤销
  $('btn-undo').onclick = undoLastAction;
  $('btn-view-color').onclick = () => {
    state.showOriginalColor = !state.showOriginalColor;
    refreshPartMaterials();
  };
  $('btn-view-xray').onclick = () => {
    state.xray = !state.xray;
    refreshPartMaterials();
  };
  $('btn-view-isolate').onclick = () => {
    state.isolateAB = !state.isolateAB;
    refreshPartMaterials();
  };
  $('btn-view-explode').onclick = () => {
    state.exploded = !state.exploded;
    applyExplodeView();
    refreshPartMaterials();
  };
  $('btn-view-reset').onclick = () => viewport.frameParts(state.parts);
}

boot();
