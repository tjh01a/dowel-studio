import io

# ---------------- index.html ----------------
p = 'index.html'
s = io.open(p, encoding='utf-8').read()

anchor = """      <div class="field">
        <label class="check"><input type="checkbox" id="clearFit" checked /> 消除互嵌（切面能真正对插）</label>"""
add = """      <div class="field">
        <label>切面</label>
        <div class="segmented two" id="cutGroup">
          <button data-cut="none" class="on">保留原形</button>
          <button data-cut="plane">平面切割</button>
        </div>
      </div>

      <div id="cutPanel" class="hidden">
        <div class="field">
          <label>切面大小 <em id="cutSizeVal">16 mm</em></label>
          <input type="range" id="cutSize" min="6" max="60" step="1" value="16" />
        </div>
        <div class="field two">
          <div>
            <label>左右倾斜 <em id="cutTiltUVal">0°</em></label>
            <input type="range" id="cutTiltU" min="-35" max="35" step="1" value="0" />
          </div>
          <div>
            <label>上下倾斜 <em id="cutTiltVVal">0°</em></label>
            <input type="range" id="cutTiltV" min="-35" max="35" step="1" value="0" />
          </div>
        </div>
        <div class="field">
          <label>前后位置 <em id="cutOffsetVal">0.0 mm</em></label>
          <input type="range" id="cutOffset" min="-5" max="5" step="0.1" value="0" />
        </div>
        <div class="note" style="margin-top:0">蓝框是切面：两边都会被切成平面，再打销钉孔。切面调大＝切得更平，调小＝只切接口这一块。</div>
      </div>

      <div class="field">
        <label class="check"><input type="checkbox" id="clearFit" checked /> 消除互嵌（切面能真正对插）</label>"""
assert anchor in s
s = s.replace(anchor, add, 1)
io.open(p, 'w', encoding='utf-8').write(s)

# ---------------- main.js ----------------
p = 'src/main.js'
s = io.open(p, encoding='utf-8').read()

s = s.replace(
  "import { initManifold, analyzeContact, generate, insidePoly, distToPoly, planPeg, bvhOf, measureOverlap } from './geom.js';",
  "import { initManifold, analyzeContact, generate, insidePoly, distToPoly, planPeg, bvhOf, measureOverlap, cutNormal } from './geom.js';")

# state
s = s.replace("  xrayPref: true,", "  xrayPref: true,\n  cutMode: 'none',")

# params
s = s.replace("""    carveSide: $('#carveSide') ? $('#carveSide').value : 'B',""",
"""    carveSide: $('#carveSide') ? $('#carveSide').value : 'B',
    cutMode: state.cutMode,
    cutSize: parseFloat($('#cutSize') ? $('#cutSize').value : 16) || 16,
    cutTiltU: parseFloat($('#cutTiltU') ? $('#cutTiltU').value : 0) || 0,
    cutTiltV: parseFloat($('#cutTiltV') ? $('#cutTiltV').value : 0) || 0,
    cutOffset: parseFloat($('#cutOffset') ? $('#cutOffset').value : 0) || 0,""")

# 预览面
s = s.replace("""const markerMat = new THREE.MeshBasicMaterial({""",
"""const cutQuad = new THREE.Mesh(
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

const markerMat = new THREE.MeshBasicMaterial({""")

# planAt 用切面法线
s = s.replace("""function planAt(p) {
  if (!state.info || !state.a || !state.b) return null;
  const params = getParams();
  return planPeg(bvhOf(state.a), bvhOf(state.b), p, state.info.normal, params);
}""",
"""function planAt(p) {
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
}""")

# 幽灵/标记方向也用切面法线
s = s.replace("""  const params = getParams();
  const n = state.info.normal;
  const plan = planAt(p);""",
"""  const params = getParams();
  const n = cutNormal(state.info, params);
  const plan = planAt(p);""")

s = s.replace("""  const params = getParams();
  const n = state.info.normal;

  const m = new THREE.Mesh(previewGeo(params.shape, params.style), markerMat.clone());""",
"""  const params = getParams();
  const n = cutNormal(state.info, params);

  const m = new THREE.Mesh(previewGeo(params.shape, params.style), markerMat.clone());""")

# 显示/隐藏切面面板 + 更新数值
s = s.replace("""document.querySelectorAll('#placeGroup button').forEach(btn => {""",
"""document.querySelectorAll('#cutGroup button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#cutGroup button').forEach(b => b.classList.remove('on'));
    btn.classList.add('on');
    state.cutMode = btn.dataset.cut;
    $('#cutPanel').classList.toggle('hidden', state.cutMode !== 'plane');
    if (state.cutMode === 'plane') {
      // 平面切割自带配合面，互嵌开关交给切面处理
      toast('平面切割：两边会变成平面，可用下面三个滑块微调');
    }
    updateCutPreview();
    refreshMarkers();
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
  });
});

document.querySelectorAll('#placeGroup button').forEach(btn => {""")

# 进入第 3 步 / 选择变化时刷新预览
s = s.replace("""  if (n === 3 && state.placeMode === 'manual' && state.info) focusOnInterface(1.3);""",
"""  if (n === 3 && state.placeMode === 'manual' && state.info) focusOnInterface(1.3);
  if (n === 3) updateCutPreview(); else { cutQuad.visible = false; cutEdge.visible = false; }""")

# 结果卡片
s = s.replace("""    ${res.overlapBefore > 0.5 ? `<div class="ok">已消除互嵌 ${res.overlapBefore.toFixed(1)} mm³（${res.clearance} mm 间隙），切面现在能对插。</div>` : ''}""",
"""    ${res.cutApplied ? `<div class="ok">平面切割：两边已切成平面（约 ${res.cutArea} mm²），留 ${res.clearance} mm 间隙。</div>` : ''}
    ${!res.cutApplied && res.overlapBefore > 0.5 ? `<div class="ok">已消除互嵌 ${res.overlapBefore.toFixed(1)} mm³（${res.clearance} mm 间隙），切面现在能对插。</div>` : ''}""")

# 测试接口
s = s.replace("""  get overlap() { return state.overlap; },""",
"""  get overlap() { return state.overlap; },
  setCut(mode) {
    state.cutMode = mode;
    document.querySelectorAll('#cutGroup button').forEach(b => b.classList.toggle('on', b.dataset.cut === mode));
    $('#cutPanel').classList.toggle('hidden', mode !== 'plane');
    updateCutPreview();
  },
  setCutParam(k, v) {
    const el = $('#' + k);
    if (el) { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }
  },""")

io.open(p, 'w', encoding='utf-8').write(s)
print('ui ok')
