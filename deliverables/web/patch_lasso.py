import io

# ---------------- index.html：圈选按钮 + 滑块 + 覆盖层 ----------------
p = 'index.html'
s = io.open(p, encoding='utf-8').read()
s = s.replace("""        <div id="splitInfo" class="fit-note"></div>
        <div class="row2">
          <button id="btnSplitFlip" class="ghost">翻转切面</button>
          <button id="btnSplitOk" class="primary">确认切割</button>
        </div>""",
"""        <div id="splitInfo" class="fit-note"></div>

        <div class="field">
          <label>沿法线位置 <em id="splitPosVal">0.0 mm</em></label>
          <input type="range" id="splitPos" min="-60" max="60" step="0.2" value="0" />
        </div>
        <div class="field two">
          <div>
            <label>旋转 <em id="splitRotVal">0°</em></label>
            <input type="range" id="splitRot" min="-90" max="90" step="1" value="0" />
          </div>
          <div>
            <label>大小 <em id="splitSizeVal">0 mm</em></label>
            <input type="range" id="splitSize" min="4" max="120" step="1" value="20" />
          </div>
        </div>

        <button id="btnLasso" class="ghost wide">圈选：在模型上画一圈定切面</button>
        <div class="row2">
          <button id="btnSplitFlip" class="ghost">翻转切面</button>
          <button id="btnSplitOk" class="primary">确认切割</button>
        </div>""")
s = s.replace("""    <canvas id="c"></canvas>""",
"""    <canvas id="c"></canvas>
    <canvas id="lasso"></canvas>""")
s = s.replace("""      <span class="hud-step"><b>2</b> 选两个关节</span>""",
"""      <span class="hud-step"><b>2</b> 左键选 A · 右键选 B</span>""")
s = s.replace('bundle.js?v=070', 'bundle.js?v=110')
io.open(p, 'w', encoding='utf-8').write(s)

# ---------------- style：覆盖层 ----------------
p = 'style.css'
s = io.open(p, encoding='utf-8').read()
s += """

/* 圈选覆盖层 */
#lasso {
  position: absolute; inset: 0;
  width: 100%; height: 100%;
  pointer-events: none;
  z-index: 9;
}
"""
io.open(p, 'w', encoding='utf-8').write(s)

# ---------------- main.js ----------------
p = 'src/main.js'
s = io.open(p, encoding='utf-8').read()

s = s.replace("import { initManifold, analyzeContact, generate, insidePoly, distToPoly, planPeg, bvhOf, measureOverlap, cutNormal, splitSolid } from './geom.js';",
              "import { initManifold, analyzeContact, generate, insidePoly, distToPoly, planPeg, bvhOf, measureOverlap, cutNormal, splitSolid, jacobiEigen3 } from './geom.js';")

# 左右键选择
s = s.replace("""  if (state.step !== 2) return;
  const hit = pickAt(e);
  if (!hit) {
    if (!e.shiftKey) { state.a = null; state.b = null; afterSelection(); }
    return;
  }
  const p = hit.object;
  if (e.shiftKey) selectB(p);
  else selectA(p);
});""",
"""  if (state.step !== 2) return;
  const hit = pickAt(e);
  const right = e.button === 2;
  if (!hit) {
    if (!right) { state.a = null; state.b = null; afterSelection(); }
    return;
  }
  if (right) selectB(hit.object);
  else selectA(hit.object);
});""")

# 右键菜单：第 2 步不弹
s = s.replace("""canvas.addEventListener('contextmenu', (e) => {
  if (state.placeMode !== 'manual' || !state.manual.length) return;""",
"""canvas.addEventListener('contextmenu', (e) => {
  if (state.step === 2) { e.preventDefault(); return; }
  if (state.placeMode !== 'manual' || !state.manual.length) return;""")

# 圈选 + 滑块
s = s.replace("""/* 当前这对如果已经生成过，先回退到原始几何，避免在旧孔上继续操作 */""",
"""/* ---------------------------------------------------------------- 圈选定切面 */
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
  toast('在模型上画一圈（围住要切的位置），松手即生成切面');
}

function finishLasso() {
  lasso.drawing = false;
  lasso.active = false;
  canvas.style.cursor = 'default';
  transform.enabled = true;
  if (lasso.pts.length < 6) { lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height); return; }

  const rect = canvas.getBoundingClientRect();
  const poly = lasso.pts.map(p => [p.x, p.y]);
  const mesh = state.split.mesh;
  const pos = mesh.geometry.attributes.position;
  const step = Math.max(1, Math.floor(pos.count / 60000));
  const v = new THREE.Vector3();
  const picked = [];

  for (let i = 0; i < pos.count; i += step) {
    v.fromBufferAttribute(pos, i);
    mesh.localToWorld(v);
    const pr = v.clone().project(camera);
    if (pr.z > 1) continue;
    const sx = (pr.x * 0.5 + 0.5) * rect.width;
    const sy = (-pr.y * 0.5 + 0.5) * rect.height;
    let inside = false;
    for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
      const [xi, yi] = poly[a], [xj, yj] = poly[b];
      if (((yi > sy) !== (yj > sy)) && (sx < (xj - xi) * (sy - yi) / (yj - yi + 1e-12) + xi)) inside = !inside;
    }
    if (inside) picked.push(v.clone());
  }

  lctx.clearRect(0, 0, lassoCanvas.width, lassoCanvas.height);
  if (picked.length < 30) { toast('圈里的模型太少，画大一点再试', 'err'); return; }

  // PCA：最小特征向量 = 切面法线
  const c = new THREE.Vector3();
  for (const p of picked) c.add(p);
  c.multiplyScalar(1 / picked.length);
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  let maxR = 0;
  for (const p of picked) {
    const dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z;
    xx += dx * dx; xy += dx * dy; xz += dx * dz;
    yy += dy * dy; yz += dy * dz; zz += dz * dz;
    maxR = Math.max(maxR, Math.hypot(dx, dy, dz));
  }
  const n0 = picked.length;
  const eig = jacobiEigen3([[xx / n0, xy / n0, xz / n0], [xy / n0, yy / n0, yz / n0], [xz / n0, yz / n0, zz / n0]]);
  const order = [0, 1, 2].sort((i, j) => eig.values[i] - eig.values[j]);
  const nrm = eig.vectors[order[0]].clone().normalize();

  splitPlane.position.copy(c);
  splitPlane.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), nrm);
  const size = Math.max(8, maxR * 2.4);
  splitPlane.scale.set(size, size, 1);
  transform.attach(splitPlane);
  syncSplit();
  syncSplitSliders();
  toast(`已按圈选生成切面（法线朝 ${nrm.toArray().map(v => v.toFixed(2)).join(', ')}）`);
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

/* 当前这对如果已经生成过，先回退到原始几何，避免在旧孔上继续操作 */""")

# 绑定圈选与滑块
s = s.replace("""$('#btnSplitOk').addEventListener('click', confirmSplit);""",
"""$('#btnSplitOk').addEventListener('click', confirmSplit);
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
});""")

# 进入切割时记录基准位姿，并重置滑块
s = s.replace("""  state.split.mesh = mesh;
  state.split.normal.copy(n);
  state.split.point.copy(c);
  state.split.size = size;""",
"""  state.split.mesh = mesh;
  state.split.normal.copy(n);
  state.split.point.copy(c);
  state.split.size = size;
  state.split.basePos = c.clone();
  state.split.baseNormal = n.clone();
  state.split.baseQuat = splitPlane.quaternion.clone();""")

s = s.replace("""  syncSplit();
  toast('拖动箭头移动切面；切到「旋转」转角度，「缩放」改大小');""",
"""  syncSplit();
  syncSplitSliders();
  resizeLasso();
  toast('拖箭头移动 / 圆环旋转 / 方块缩放，或用下面的滑块和「圈选」');""")

# 圈选时接管指针
s = s.replace("""canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });""",
"""canvas.addEventListener('pointerdown', (e) => {
  down = { x: e.clientX, y: e.clientY, t: performance.now() };
  if (lasso.active && e.button === 0) {
    lasso.drawing = true;
    const r = canvas.getBoundingClientRect();
    lasso.pts = [{ x: e.clientX - r.left, y: e.clientY - r.top }];
    drawLassoPath();
  }
});""")
s = s.replace("""canvas.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;""",
"""canvas.addEventListener('pointermove', (e) => {
  if (!lasso.drawing) return;
  const r = canvas.getBoundingClientRect();
  lasso.pts.push({ x: e.clientX - r.left, y: e.clientY - r.top });
  drawLassoPath();
});
canvas.addEventListener('pointerup', (e) => {
  if (lasso.drawing) { finishLasso(); return; }
  if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;""")

# 测试钩子
s = s.replace("""  enterSplit, exitSplit, confirmSplit,""",
"""  enterSplit, exitSplit, confirmSplit,
  startLasso, finishLasso,
  get lassoState() { return { active: lasso.active, pts: lasso.pts.length }; },
  lassoSelect(poly) {
    lasso.pts = poly.map(p => ({ x: p[0], y: p[1] }));
    finishLasso();
  },""")

io.open(p, 'w', encoding='utf-8').write(s)
print('patched')
