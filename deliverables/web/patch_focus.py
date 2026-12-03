# -*- coding: utf-8 -*-
import io

p = 'src/main.js'
s = io.open(p, encoding='utf-8').read()

# 1) 手动模式不再误报，进入手动时聚焦接口
old = """  updateManualUI();
  if (mode === 'manual' && (!state.a || !state.b || !state.info)) {
    toast('先选好 A/B 并完成接口检测，再在接口上点击放置', 'err');
  }
}"""
new = """  updateManualUI();
  if (mode === 'manual' && state.info) focusOnInterface();
}

function focusOnInterface() {
  if (!state.info) return;
  const c = state.info.center.clone();
  const dist = Math.max(20, state.sceneRadius * 0.26);
  const dir = camera.position.clone().sub(controls.target).normalize();
  controls.target.copy(c);
  camera.position.copy(c).addScaledVector(dir, dist);
  controls.update();
}"""
assert old in s
s = s.replace(old, new, 1)

# 2) 分离距离收小
s = s.replace("const dist = Math.max(8, state.sceneRadius * 0.5);",
              "const dist = Math.max(8, Math.min(18, state.sceneRadius * 0.18));")

# 3) 生成后放大到接口
old2 = """    setPlaceMode('auto');
    setExplode(true);
    toast(`完成：${res.count} 根销钉（已分离显示）`, 'ok');"""
new2 = """    setPlaceMode('auto');
    setExplode(true);
    focusOnInterface();
    toast(`完成：${res.count} 根销钉（已放大到接口，可点「合拢」恢复）`, 'ok');"""
assert old2 in s
s = s.replace(old2, new2, 1)

io.open(p, 'w', encoding='utf-8').write(s)
print('focus patched')
