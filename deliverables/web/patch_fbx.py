# -*- coding: utf-8 -*-
import io

p = 'src/main.js'
s = io.open(p, encoding='utf-8').read()

s = s.replace("import JSZip from 'jszip';",
              "import JSZip from 'jszip';\nimport { FBXExporter } from '@comfyorg/fbx-exporter-three';")

# 构建 FBX
anchor = """function meshToSTL(mesh) {"""
add = """async function buildFBX() {
  const scope = ($('#exportScope') && $('#exportScope').value) || 'all';
  const exportParts = (scope === 'changed' && state.undo)
    ? [state.undo.a, state.undo.b] : state.parts;
  const root = new THREE.Group();
  root.name = 'DowelResult';
  for (const p of exportParts) {
    const m = new THREE.Mesh(p.geometry, p.material.clone());
    m.name = p.name;
    root.add(m);
  }
  for (const d of state.dowels) {
    const m = new THREE.Mesh(d.geometry, d.material.clone());
    m.name = d.name.replace(/\\s+/g, '_');
    root.add(m);
  }
  const bytes = new FBXExporter().parseSync(root, {
    axisUp: 'Z', axisForward: 'Y', unitScale: 100,
  });
  return new Blob([bytes], { type: 'application/octet-stream' });
}

function meshToSTL(mesh) {"""
assert anchor in s
s = s.replace(anchor, add, 1)

# 导出按钮逻辑
anchor2 = """$('#btnExport').addEventListener('click', async () => {"""
add2 = """$('#btnExportFbx').addEventListener('click', async () => {
  if (!state.parts.length) return;
  setLoading(true, '生成 FBX…');
  await new Promise(r => setTimeout(r, 30));
  try {
    const blob = await buildFBX();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'dowel_result.fbx';
    a.click();
    URL.revokeObjectURL(url);
    toast('已导出 FBX（零件分开、原位）', 'ok');
  } catch (e) {
    console.error(e);
    toast('导出 FBX 失败：' + e.message, 'err');
  } finally {
    setLoading(false);
  }
});

$('#btnExport').addEventListener('click', async () => {"""
assert anchor2 in s
s = s.replace(anchor2, add2, 1)

# 按钮状态
s = s.replace("""    $('#btnExport').disabled = false;
    $('#btnUndo').disabled = false;""", """    $('#btnExport').disabled = false;
    $('#btnExportFbx').disabled = false;
    $('#btnUndo').disabled = false;""")

s = s.replace("""  $('#btnUndo').disabled = true;
  $('#btnExport').disabled = true;""", """  $('#btnUndo').disabled = true;
  $('#btnExport').disabled = true;
  $('#btnExportFbx').disabled = true;""")

# 测试接口
s = s.replace("""  params: getParams,
  buildZip,""", """  params: getParams,
  buildZip,
  buildFBX,""")

io.open(p, 'w', encoding='utf-8').write(s)
print('fbx patched')
