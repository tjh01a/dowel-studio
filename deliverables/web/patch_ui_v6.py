import io

p = 'src/main.js'
s = io.open(p, encoding='utf-8').read()

# 1) import measureOverlap
s = s.replace(
  "import { initManifold, analyzeContact, generate, insidePoly, distToPoly, planPeg, bvhOf } from './geom.js';",
  "import { initManifold, analyzeContact, generate, insidePoly, distToPoly, planPeg, bvhOf, measureOverlap } from './geom.js';")

# 2) 参数
s = s.replace("""    count: 1,
    centered: false,""", """    count: 1,
    centered: false,
    clearInterference: $('#clearFit') ? $('#clearFit').checked : true,
    clearance: parseFloat($('#clearance') ? $('#clearance').value : 0.2) || 0.2,
    carveSide: $('#carveSide') ? $('#carveSide').value : 'B',""")

# 3) analyze 里测互嵌并显示
s = s.replace("""    state.info = info;
    $('#selectionHud').classList.remove('hidden');
    $('#selectionHud').innerHTML =
      `<b class="a">A ${state.a.name}</b> ↔ <b class="b">B ${state.b.name}</b><br>` +
      `接触点 <b>${info.count}</b> · 平面度 RMS <b>${info.rms.toFixed(2)} mm</b> · 面积 <b>${info.area.toFixed(0)} mm²</b>` +
      (info.rms > 0.25 ? ' · 曲面接口（已按平均法线处理）' : '');""",
"""    state.info = info;
    state.overlap = measureOverlap(state.a, state.b);
    $('#selectionHud').classList.remove('hidden');
    $('#selectionHud').innerHTML =
      `<b class="a">A ${state.a.name}</b> ↔ <b class="b">B ${state.b.name}</b><br>` +
      `接触点 <b>${info.count}</b> · 平面度 RMS <b>${info.rms.toFixed(2)} mm</b> · 面积 <b>${info.area.toFixed(0)} mm²</b>` +
      (info.rms > 0.25 ? ' · 曲面接口（已按平均法线处理）' : '') +
      (state.overlap > 0.5 ? `<br><span style="color:#ffb4b0">两件互嵌 ${state.overlap.toFixed(1)} mm³，需在第 3 步勾选“消除互嵌”</span>` : '');
    renderInterfaceInfo();""")

# 4) 第 2 步的接口信息
s = s.replace("""function updateStepButtons() {""", """function renderInterfaceInfo() {
  const el = $('#interfaceInfo');
  if (!el) return;
  if (!(state.a && state.b && state.info)) {
    el.innerHTML = '在 3D 视图里点一个零件，再 Shift 点与它相连的那个。';
    return;
  }
  const ov = state.overlap;
  el.innerHTML =
    `<b class="a">A ${state.a.name}</b> ↔ <b class="b">B ${state.b.name}</b><br>` +
    `接触点 ${state.info.count} · RMS ${state.info.rms.toFixed(2)} mm · 面积 ${state.info.area.toFixed(0)} mm²` +
    (ov === null ? '' : ov > 0.5
      ? `<br><span class="warn">两件互嵌 ${ov.toFixed(1)} mm³</span>：直接打印会装不进去，第 3 步会自动相减修掉。`
      : `<br><span class="good">两件无互嵌（${(ov || 0).toFixed(1)} mm³）</span>，可直接加销钉。`);
}

function updateStepButtons() {""")

# 5) 结果卡片里报告
s = s.replace("""    ${res.stats && res.stats.some(s2 => s2.limited) ? `<div class="bad">部分位置材料不够深，孔深已自动收到材料允许值。</div>` : ''}""",
"""    ${res.stats && res.stats.some(s2 => s2.limited) ? `<div class="bad">部分位置材料不够深，孔深已自动收到材料允许值。</div>` : ''}
    ${res.overlapBefore > 0.5 ? `<div class="ok">已消除互嵌 ${res.overlapBefore.toFixed(1)} mm³（${res.clearance} mm 间隙），切面现在能对插。</div>` : ''}""")

# 6) 生成失败时提示
s = s.replace("""    console.error(e);
    toast(e.message || '生成失败', 'err');
    $('#btnGenerate').disabled = false;""",
"""    console.error(e);
    toast(e.message || '生成失败', 'err');
    $('#btnGenerate').disabled = false;""")

# 7) 导出按钮：移到左栏后仍需可用性同步（updateHistoryUI 已处理 disabled）
# 8) 测试接口补充
s = s.replace("""  get stepInfo() { return { step: state.step, max: state.maxStep }; },""",
"""  get stepInfo() { return { step: state.step, max: state.maxStep }; },
  get overlap() { return state.overlap; },""")

io.open(p, 'w', encoding='utf-8').write(s)
print('main ok')
