# PinCraft 3D · 卯钉工坊

> **v1.2.3** ｜ Three.js + manifold-3d (WASM) ｜ 纯本地浏览器运行，模型不上传任何服务器

纯前端运行的 3D 打印模型**智能切割、保色切平底面、全程扫掠可装配让位与多色销钉**工具。

![浅色模式主界面](docs/images/home-light.png)

## v1.2.3 更新亮点

- **Bambu Studio 原生 3MF 无弹窗直出**：导入 Bambu Studio 原生 3MF 时自动保留原 `BambuStudio` 版本头与完整 `Metadata/project_settings.config`，切割/切平底面/加销钉导出后原样写回 + 保留 `paint_color` 与 `model_settings.config`，在 Bambu Studio 打开**免弹出「简化颜色 / 耗材匹配」向导**；GLB / FBX / 非 Bambu 3MF 继续走标准 `<m:colorgroup>` 精确 RGB 导出。

## v1.2.2 更新亮点

- **优化多尾分叉等复杂切口布点与双侧孔深平衡**：自动布点优先寻找双侧都更厚的实心区（避开 V 形分叉薄谷）；`evaluatePinAt` 新增双侧孔深自动平衡（杜绝 1.3mm vs 10.2mm 严重不均）并优化大直径底壁余量（`Ø10mm` 仅保留 1.0mm 实心底壁）。
- **修复已打孔后退回第 2 步改参数误报「间距过大」**：检测到当前切口已打孔时，自动显示提示与一键「↩ 撤销本次打孔并按新参数重调」，停留在第 2 步直接以新尺寸预览。

## v1.2.0 更新亮点

- **修复导出 3MF 在 Bambu Studio / OrcaSlicer 中配色错乱**：统一改用标准 3MF Materials Extension `<m:colorgroup id="1">` 与逐面 `pid="1" p1="c" p2="c" p3="c"` 精确 RGB 索引编码；移除会与非 Bambu `Application` 冲突的裸 `paint_color`；无色销钉自动复用既有中性色槽（不额外增加 AMS 槽位）。
- **修复切口法向颠倒导致的装配伪阻挡报错**：新增 `orientContactInfoForPair` 强制保证接触法向由 `A` 指向 `B`（拔出方向恒拉离主体），消除切下肢体后误报「装配检测到阻挡」的问题。
- **优化自动销钉尺寸（更粗壮易打印、100% 防穿模）**：以 150mm 高度为基准放大单销占比（约占截面直径 55%，上限 Ø14mm / 单侧深 18mm），支持非对称孔深充分利用厚侧壁厚；外圈防穿模检测升级为 12 点周向 + 轴向端面实测，底壁恒留 ≥1.0mm 安全余量。

## v1.1.0 更新亮点

- **新增「切平底面 / 保色自由切片」**（对齐 Bambu / Orca / Snapmaker Orca 操作逻辑）：支持精确 `Z` 位置输入与滑块、拖拽移动、自由旋转与水平复位；上下半部分各自支持 `保持 / 放热床 (Z=0) / 翻转`，零锯缝封底并完整保留 GLB 贴图色与 3MF `paint_color`。
- **修复导出 3MF 逐面涂色沿中线错乱 Bug**：为 `MeshBVH` 启用 `indirect: true`，避免原地重排 `geo.index` 破坏 `faceMaskId` 映射；补齐 `model_settings.config` 装配体 `<part>` 信息。

## 核心能力

### 1. 两大独立工作流（三步向导，互不干扰）
- **AI 预分件装配**：`1 选零件 A/B` → `2 布点与参数` → `3 让位与导出`
  - **分层扫掠包络让位**（`buildSweptChannelTool`）：按宿主件接触深度分层投影并沿插入轴拉通至出口，彻底清除球窝、唇边等内部倒扣，解决「布尔减完了还是装不进去」痛点。
  - **多步实体直线装入校验**（`verifyAssembly`）：生成后用真实 Manifold 实体求交检验全程无干涉通过。
  - 默认灰白选件高亮（A 红 / B 蓝，透明件关闭 `depthWrite` 不遮挡内部销钉），可随时切换原色、透视、隔离、爆炸视图。
- **单体模型切割**：`1 切开模型` → `2 切口布点` → `3 打孔与导出`
  - **划线切**（默认）：屏幕横划一刀穿过手腕/脚踝即定切面，无需拧 3D 旋转轴。
  - **画圈切**：支持多笔绘制与右键旋转补画背面，PCA + Kåsa 圆拟合自动补全。
  - **摆刀**：支持移动/旋转坐标轴、水平切、单轮廓贴形 / 局部圆盘 / 零锯缝整件切平。
  - **切平底面 / 自由切片**：对齐切片软件操作，一键切平不平整底面并自动贴合热床 `Z=0`。
  - **单轮廓贴形切刀**：仅锁定目标闭合轮廓并按邻近间距自动收紧外扩值，绝不误切紧邻的躯干、胡须或翅膀；支持连续拆件并自动登记切口清单。

### 2. 全格式真彩色保留
- 支持导入：`.stl`、`.3mf`、`.glb` / `.gltf`、`.fbx`、`.obj`。
- **GLB / FBX / OBJ**：自动将 UV 贴图（`material.map`）与材质色烘焙到顶点色，布尔/切割后通过 BVH 最近面完整搬运。
- **3MF**：同时支持 Bambu/Orca `paint_color` 位流、`<basematerials>`、`<m:colorgroup>` 与 `p:path` 外部对象，自动过滤支撑/辅助体。
- **导出**：多色 3MF（无现成色板时自动量化顶点色，不再变全灰）及分件二进制 STL ZIP；支持独立销钉自动平放热床旁侧。

### 3. 自适应防穿模销钉
- 进入第 2 步自动结合**接口等效半径**与**沿轴真实壁厚**（动态射线射程）匹配销钉直径、单侧孔深与打印公差（小模型用小销，巨型模型用大销）。
- 8 点外围 + 孔底剩壁实测防穿壁崩边，实时展示剩余壁厚与 `防穿模 ✓` 标识。
- 销钉预览启用 `depthTest: false` + 亮绿实体 + 深色描边 + 青色定位光环，任何视角清晰可见；支持自动/手动接触面布点。

![深色模式主界面](docs/images/home-dark.png)

## 快速开始

### 方式一：源码运行
```bash
npm install
npm run dev
```

### 方式二：Windows 一键启动
双击 `启动工具.bat`（需已安装 Node.js 18+ 与依赖）。

### 构建与测试
```bash
npm run build   # 生产构建至 dist/
npm test        # 运行核心几何与格式自动化测试（50 项）
```

## 目录结构

```text
src/
  core/
    manifoldEngine.js   # manifold-3d WASM 封装与 GeoScope 资源管理
    assemblySolver.js   # 接触面识别、分层扫掠让位、多步装配校验
    pinGenerator.js     # 共轴打孔/销钉加工、自适应防穿模尺寸匹配
    smartCutter.js      # 屏幕划线切、表面画圈拟合、单轮廓锁定
    stlCutter.js        # 贴形切刀、零锯缝整切、实时截面、销钉平放
    colorSystem.js      # 贴图烘焙、BVH 搬色、色板量化
    paintCodec.js       # Bambu/Orca paint_color 位流编解码
  io/
    modelLoader.js      # 多格式导入与单位归一
    threemfParser.js    # 3MF 解析（paint_color / basematerials / colorgroup / p:path）
    modelExporter.js    # 多色 3MF 与分件 STL ZIP 导出
  ui/
    viewport.js         # Three.js 视口、划线/画圈手势、穿透高亮预览
    sectionCanvas.js    # 2D 实时截面预览
  main.js               # 双独立流程三步向导主控
  styles.css            # 浅色/深色主题样式
tests/
  run_tests.mjs         # 自动化测试套件
```
