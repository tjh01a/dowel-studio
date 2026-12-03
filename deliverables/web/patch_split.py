import io

# ---------------- index.html ----------------
p = 'index.html'
s = io.open(p, encoding='utf-8').read()

s = s.replace("""      <button id="btnAnalyze" class="ghost wide">重新检测接口</button>
      <button id="btnStep3" class="primary wide" disabled>下一步：选择布点位置 →</button>
    </section>""",
"""      <button id="btnAnalyze" class="ghost wide">重新检测接口</button>
      <button id="btnStep3" class="primary wide" disabled>下一步：选择布点位置 →</button>

      <div class="divider"><span>或者：把一整块切开</span></div>
      <button id="btnSplitStart" class="ghost wide">整件切割（切开一个零件）</button>

      <div id="splitPanel" class="hidden">
        <div class="segmented three" id="gizmoMode">
          <button data-mode="translate" class="on">移动</button>
          <button data-mode="rotate">旋转</button>
          <button data-mode="scale">缩放</button>
        </div>
        <div id="splitInfo" class="fit-note"></div>
        <div class="row2">
          <button id="btnSplitFlip" class="ghost">翻转切面</button>
          <button id="btnSplitOk" class="primary">确认切割</button>
        </div>
        <button id="btnSplitCancel" class="ghost wide" style="margin-top:8px">取消</button>
      </div>
    </section>""")
io.open(p, 'w', encoding='utf-8').write(s)

# ---------------- style ----------------
p = 'style.css'
s = io.open(p, encoding='utf-8').read()
s += """

/* 分隔与三分段 */
.divider {
  display: flex; align-items: center; gap: 8px;
  margin: 12px 0 8px;
  color: #64748b; font-size: 10px;
}
.divider::before, .divider::after {
  content: ''; flex: 1; height: 1px; background: var(--line);
}
.segmented.three { grid-template-columns: repeat(3, 1fr); }
"""
io.open(p, 'w', encoding='utf-8').write(s)

# ---------------- main.js ----------------
p = 'src/main.js'
s = io.open(p, encoding='utf-8').read()

s = s.replace("import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';",
              "import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';\nimport { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';")
s = s.replace("import { initManifold, analyzeContact, generate, insidePoly, distToPoly, planPeg, bvhOf, measureOverlap, cutNormal } from './geom.js';",
              "import { initManifold, analyzeContact, generate, insidePoly, distToPoly, planPeg, bvhOf, measureOverlap, cutNormal, splitSolid } from './geom.js';")

s = s.replace("  cutMode: 'none',\n  palette: [],",
              "  cutMode: 'none',\n  palette: [],\n  split: { mesh: null, normal: new THREE.Vector3(1, 0, 0), point: new THREE.Vector3(), size: 20 },")

# 切面对象 + 手柄
s = s.replace("""const cutQuad = new THREE.Mesh(""",
"""const splitPlane = new THREE.Mesh(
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
transform.setSize(0.85);
transform.addEventListener('dragging-changed', (e) => { controls.enabled = !e.value; });
transform.addEventListener('objectChange', () => syncSplit());
scene.add(transform.getHelper());

const cutQuad = new THREE.Mesh(""")

# 切割模式逻辑
s = s.replace("""/* 当前这对如果已经生成过，先回退到原始几何，避免在旧孔上继续操作 */""",
"""/* ---------------------------------------------------------------- 整件切割 */
function enterSplit(mesh) {
  if (!mesh) { toast('先点一个零件', 'err'); return; }
  const box = new THREE.Box3().setFromObject(mesh);
  const c = box.getCenter(new THREE.Vector3());
  const size = Math.max(box.getSize(new THREE.Vector3()).length() * 0.75, 8);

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

  transform.attach(splitPlane);
  transform.setMode('translate');
  transform.showX = false; transform.showY = false; transform.showZ = true;
  transform.enabled = true;

  document.querySelectorAll('#gizmoMode button').forEach(b => b.classList.toggle('on', b.dataset.mode === 'translate'));
  $('#splitPanel').classList.remove('hidden');
  setIsolate(false);
  setXray(true);
  controls.target.copy(c);
  controls.update();
  syncSplit();
  toast('拖动箭头移动切面；切到「旋转」转角度，「缩放」改大小');
}

function exitSplit() {
  state.split.mesh = null;
  splitPlane.visible = false;
  splitEdge.visible = false;
  transform.detach();
  transform.enabled = false;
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
      `切完会变成两个零件（A 下 / B 上），间隙 0.2 mm。` +
      (Math.abs(dist) > half ? '<br><span class="warn">切面已经在模型外面了</span>' : '');
  }
}

async function confirmSplit() {
  const mesh = state.split.mesh;
  if (!mesh) return;
  setLoading(true, '切割中…');
  await new Promise(r => setTimeout(r, 30));
  try {
    const res = splitSolid(mesh, state.split.normal, state.split.point, 0.2);
    const mat = mesh.material.clone();
    const nameA = `${mesh.name}_A`;
    const nameB = `${mesh.name}_B`;

    scene.remove(mesh);
    state.parts = state.parts.filter(p => p !== mesh);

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
    setLoading(false);
  }
}

/* 当前这对如果已经生成过，先回退到原始几何，避免在旧孔上继续操作 */""")

# 绑定
s = s.replace("""document.querySelectorAll('#stepper .step').forEach(btn => {""",
"""document.querySelectorAll('#gizmoMode button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#gizmoMode button').forEach(b => b.classList.remove('on'));
    btn.classList.add('on');
    transform.setMode(btn.dataset.mode);
    transform.showX = true; transform.showY = true; transform.showZ = true;
    if (btn.dataset.mode === 'translate') { transform.showX = false; transform.showY = false; }
  });
});
$('#btnSplitStart').addEventListener('click', () => {
  const mesh = state.a || (state.parts.length === 1 ? state.parts[0] : null);
  if (!mesh) { toast('先在 3D 里点一个要切开的零件', 'err'); return; }
  setStep(2);
  enterSplit(mesh);
});
$('#btnSplitOk').addEventListener('click', confirmSplit);
$('#btnSplitCancel').addEventListener('click', () => { exitSplit(); toast('已取消切割'); });
$('#btnSplitFlip').addEventListener('click', () => {
  if (!state.split.mesh) return;
  splitPlane.rotateY(Math.PI);
  syncSplit();
});

document.querySelectorAll('#stepper .step').forEach(btn => {""")

# 测试钩子
s = s.replace("""  setCut: applyCutMode,""",
"""  setCut: applyCutMode,
  enterSplit, exitSplit, confirmSplit,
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
  rotateSplit(axis, deg) {
    if (!state.split.mesh) return;
    splitPlane.rotateOnAxis(new THREE.Vector3(...axis).normalize(), THREE.MathUtils.degToRad(deg));
    syncSplit();
  },
  scaleSplit(v) {
    if (!state.split.mesh) return;
    splitPlane.scale.set(v, v, 1);
    syncSplit();
  },""")

io.open(p, 'w', encoding='utf-8').write(s)
print('patched')
