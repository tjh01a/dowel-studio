# 开发日志

> 从最初 Orca 源码调研，到 Blender 插件，再到网页版 v1.1.0 的逐版记录。
> 每条都保留了当时的实测数字和 bug 根因，改代码前值得先扫一遍。

## 2026-12-05（v1.3.1：大模型卡顿热修）

**用户报障**：「功能更新后特别特别卡，几乎不能用」——截图里是 **199.9 万面**的模型。

- **根因**：v1.3.0 的「确认前预览」在 `enterSplit()` 和每次手柄拖动后都会跑。200 万面实测：`geoToManifold` 1.8 s、`previewSplit` 2.8 s、`cutOutline` 1.4 s，全部**同步阻塞主线程**；旧的 `heavy` 阈值 150 万面只跳过了预览网格生成，布尔照跑。
- **分级预览**：新增 `SPLIT_AUTO_PREVIEW_LIMIT = 600000`。60 万面以下保持完整自动预览；以上直接跳过布尔，状态行提示「模型有 N 面，自动预览已关闭」，并显示「点此计算一次预览」按钮（带 loading）。
- **Manifold 缓存**：新增 `manifoldOf(geometry)` / `clearManifoldCache()`，单条缓存按 geometry 对象复用。Manifold 布尔都返回新对象、不改输入，复用安全；`clearModel()` 时释放。实测 200 万面缓存后 `previewSplit` **2.9 s → 1.4 s**、`cutOutline` **1.4 s → 0.14 s**。
- **归组快路径**：`partitionComps` 里只有两块实体且质心分列两侧时，不再做两次全模型 `intersect` 判 `touched`（这种情况必然都切到了）。72 万面手动预览 **9.4 s → 6.4 s**，缓存后 **6.5 s → 3.4 s**。
- **圈选降级**：大模型圈选时跳过 `refineCutterBySection()`（两次 `cutOutline` ≈ 2.9 s），改为把半径放大 1.4 倍兜底；「贴合当前部位」按钮仍可显式计算。
- **实测 72 万面（`test_big_perf.mjs` 12/12）**：进入切割 **13 ms**（原来会卡 ~3 s）、连续 12 次拖动 **7 ms**、手动预览可用且能判定切断。
- **版本**：v1.3.1，发行包同名；README / DEVLOG / 计划书已同步。

## 2026-12-04（v1.3.0：整件切割与圈选全面重写）

**用户报障**：「我明明只做了这个关节的切割，但是现实是整个模型都切开了。整件切割特别是圈选基本属于不可用不好用的状态，圈选自动生成的切面很差、位置也不对。」

- **根因（一句话）**：`splitSolid` 用的是 `splitByPlane` —— **无限半空间**。界面上的蓝色方片只是示意，`size` 参数从头到尾没传给几何内核。所以圈一个关节，平面照样横穿躯干、另一条手臂和腿。不是参数没调好，是设计缺陷。
- **无限平面 → 有限切刀**：新增 `splitLocal(mesh, cutter)`，切刀 = 位置 + 法线 + **作用半径 R** + 锯缝厚度 + 形状，几何上是薄圆柱/薄方片。`man.split(cutter)` 一次拿到「被锯掉的材料」和「剩下的材料」，切刀外的材料**一动不动**。半径拉到包围盒对角线时与 v1.2.1 的 `splitSolid` 数学等价（L4 断言体积一致），旧函数保留作回归基线。
- **连通块归组**：`rest.decompose()` 后按「被切到的实体块按质心所在侧；没被切到的跟随主体；一侧为空退化为「主体 vs 其余」；碎屑并入主体」归成 A/B。圈肩膀切手臂的结果是「躯干+手臂根」vs「切下的手臂」，符合直觉。
- **踩坑①：`touched` 判定恒为 false**。切完之后各连通块与切刀天然不相交，直接用 `comp ∩ cut` 判「有没有被切到」永远为 0。改成用**加厚 0.05 mm** 的切刀去判。
- **踩坑②：负体积空腔壳**。切刀没切断材料时（例如半径 3 切半径 5 的圆柱），`decompose()` 会多返回一个负体积的内部空腔壳，它不是零件。现在按体积符号区分实体/空腔，空腔挂回包含它的实体块；「只开槽」时用整个 `rest` 出几何，不能只取某个连通块，否则空腔会丢。
- **布尔失败回退**：薄片 subtract 在大模型上偶尔返回 `NotManifold`，回退用「半空间 trim + 长圆柱 subtract」拼出等价 `rest`，L11 断言两条路径体积与连通块数一致。
- **圈选定面**：最小包围圆（迭代收缩）+ 圈心射线落点（落空用 BVH 最近点兜底）+ 圈内 61 点采样（1 圆心 + 3 环 × 20，BVH 加速）做 PCA。细长比 ≥1.5 判「横切肢体」（法线 = 主轴），其余退回 v1.2.1 的「平行屏幕」。**贴面（扁平）不再作为默认** —— 实测圈到一块平面时切面平行于表面几乎总是用户不想要的，改成手动选项。
- **踩坑③：采样只落在朝向相机的半边**。用采样点定圆心会往观察者偏、半径偏小，实测圈手臂时圆心偏了 3.3 mm，方向对了却切不断。新增 `refineCutterBySection()`：取切面与模型的真实交线（裁到 2×R0 邻域，避免把远处的躯干算进来）反推圆心和半径，两轮收敛。实测圆心从 `(38.8, -0.5, 13.3)` 修正到 `(38.84, 0, 10)` —— 正好落在手臂轴线上，半径 7.5→6.26，一刀切断。
- **切前预览**：`previewSplit()` 150 ms debounce + token 失效 + 大模型（>150 万面）降级只算统计；红色高亮 = 将被锯掉的材料，橙色线框笼 = 作用范围，黄色线 = `cutOutline()` 求出的实际切面交线。状态行直接写「切成几件 / A 侧 / B 侧 / 锯缝体积」。没切断时给「加大范围 / 保留为开槽 / 取消」三按钮。
- **撤销切割**：`state.splitHistory` 记录被替换的原零件，支持撤销；换模型时统一释放。实测撤销后零件数、名字恢复。
- **实测（T 形关节件 `testdata/joint_T.stl`）**：圈手臂 → 自动判 limb，法线 `(0.998, -0.04, 0.056)` ≈ X；切后 `joint_T_A` 942 面（躯干+头+手臂根，22.31 cm³）/`joint_T_B` 236 面（手臂末段，0.71 cm³）；躯干体积完全不变；接口自动检测到 72 个接触点、面积 79 mm²、0 互嵌，可直接加销钉。
- **测试**：新增 `test_split_local.mjs` **92 项几何断言**（含 T 形件只切手臂、U 形件三块归组、空腔壳、碎屑、颜色掩码、回退等价、20 万面性能 336 ms、截面修正）；`test_split_local_ui.mjs` **49 项 E2E**；重写 `test_lasso.mjs` **26 项圈选语义**。原有 231 项几何断言全绿。
- **已知未修（沿用 v1.2.x）**：颜色接缝跳色（用户明确先记录不修）；孔口边缘厚度未校验；平面切割窗口小于互嵌区会留残余互嵌；套筒类接口 PCA 退化；250 万面导出峰值内存约 1 GB。
- **修既有测试期望**：`test_audit_e2e.mjs` 的「平面切割后销钉数合理」原先断言 ≥2，但 `placePegs` 从 v1.2 起就设计为「默认只在接触面圆心布 1 根」（放不下才向外找）；在 v1.2.1 原代码上重跑同样是 56/1，确认是测试期望过时而非应用缺陷。改为 ≥1 后完整 E2E **57/57**。

## 2026-12-04（v1.2.0：自动预览、切削高亮、3MF 兼容）

- **3MF 坐标系**：`threemf.js` 以前完全不读 `<model unit>` 和 `<build><item transform>`，靠"包围盒 >5000 就 ×0.01"猜。实测源文件 `多色吸血魔兽.3mf` 的 item transform 是 **X 0.011974 / Y 0.013307 / Z 0.013329**（三轴不同），所以导入成 167.29×88.2×150.05，真实应为 **200.32×117.37×200.00**。现在按 unit + 矩阵逐轴换算，`loadFiles` 不再做包围盒猜测（仅 FBX/GLB 兜底）。
- **3MF 装配**：导出从"25 个 build item"改成"25 个 components + 1 个装配根 + 1 个 item"，并写 `Metadata/model_settings.config`。快造（Orca 系）不会再把每个零件回正到原点叠成一团。
- **颜色**：源文件是逐面 `paint_color`（2,133,590 面，11,505 种掩码），导出以前只写 `basematerials + p1`，拓竹识别成单色。现在解析时把掩码字符串 intern 成表、逐面存 id；`transferColors` 在布尔后把最近面的掩码一起搬过去；导出原样写回 `paint_color`，无掩码的销钉追加中性灰 `#B8B8B8` 并在 model_settings 里指定耗材。
- **往返实测**：源文件 → 导出 → 回读，25 件、2,133,590 个涂色面、11,505 种掩码 **逐键完全一致**，包围盒不变；布尔后再导出仍有 2,133,649 个涂色面（新增 59 个面由最近面继承）。
- **自动布点预览**：新增 `updateAutoPreview()`，与 `generate()` 共用 `placePegs/planPeg`；实测预览位置与接触面中心偏差 <0.1 mm，改直径实时更新，生成后自动隐藏。
- **切削高亮**：`previewCarve()` 返回被减掉的体积（互嵌：`目标件 ∩ 外扩后的另一件`；平面：两侧 cutter ∩ 各自零件），主线程外异步渲染成半透明网格。实测刻 B 117.4 mm³、刻 A 78.9 mm³，平面 A 56.1 / B 63.3 mm³。
- **踩坑**：`paint_color` 不是"每面一个耗材号"，Bambu 自带样例里单个三角形可以带几千字符的掩码（三角内细分编码），所以只能**原样往返**，不能自己重新编码；v0.9 的闪退就是自己编掩码导致的。

### 同日代码审查修复（三个子代理交叉审查）

- **v1.2.1 追加**：切面手柄恢复红/绿/蓝三轴（之前只显示法线一根）；圈选改为“按画圈时正对的视角定方向、按圈的屏幕直径 ×1.08 定大小”，不再对圈内表面做 PCA（那会把竖圈拟合成横切面）；幽灵销钉 `renderOrder=1500`，不再被红色切削高亮盖住。

- **刻 A 方向反了**：`clearanceTool` 永远沿 +n 平移，刻 A 时工具（B）被推离 A。实测 part_11↔part_2 刻 A 后仍残留 14.14 mm³ 互嵌，却显示"已消除"。加方向参数后残留 **0**。
- **插销（plug）不可用**：销长算成 `aEnd-(aB-0.7)` 恒为负，且 B 还被挖了孔，必抛 `InvalidConstruction`。改成只在 A 挖孔、销从 aEnd 长到 `aB+0.7`；实测生成成功、互嵌 0、销长为正。
- **射线重复命中**：`bvh.raycast` 在三角剖分公共边上会返回两个同距离命中，`tA=0` 被判"太薄"。`hitsFrom` 现在按 1e-3 去重。
- **3MF 掩码判定**：`parseMesh` 无条件返回 `maskId`，导致所有 3MF 都被当成 paint_color 模型，标准 `basematerials` 导出变单色。改成只在真有 `paint_color` 时返回；标准 3MF 恢复 `basematerials + p1`（实测 color_test.3mf 4 色、86,226 面 p1）。
- **3MF 底色**：`buildGeometry` 记录 `baseExtruder`，导出时没有涂色的面/零件按对象 extruder 上色，不再用"第一个涂色面的耗材号"冒充整件。
- **3MF 解析健壮性**：`<object\n`、`<vertex y= x= z=>` 乱序、三层 components 现在都能读；顶点/三角形先用快正则，数量不匹配再走 `parseAttrs` 兜底。
- **weld**：1µm 量化会把相近点合并成退化三角形（实测 6 个），改成精确坐标去重 + 退化面过滤。
- **布尔后掩码**：新面（孔壁/切面）不再整条复制长的细分掩码，只保留所属耗材号；掩码表改为拷贝，避免多个零件共享同一数组。
- **状态清理**：`clearModel` 现在会退出切割、取消圈选、清定时器/预览/标记/材质/history 旧几何；进第 3 步自动退出切割；切削预览的异步结果加了 token + 状态复检；零件名进 innerHTML 前统一转义。
- **已知未修**（下个版本处理）：孔口边缘厚度未单独校验（斜面可能穿底）；平面切割窗口小于互嵌区时会留下残余互嵌；套筒/轴类接口的 PCA 法线可能退化；250 万面全量导出峰值内存约 1 GB。

## 2026-12-02

## 手办模型「加销钉」功能可行性调研

- 需求：在已拆好的 26 件手办（约 25 万面、328×185×294mm、PLA/FDM）上，为手臂与身体接口新增可插入销钉，不重切原接口。
- 调研结论（已核实 OrcaSlicer v2.5.3 源码）：
  - `CutConnectorMode::Auto` 仍为 WIP，入口被注释（GLGizmoCut.cpp:2460–2463），Orca 的连接件只能手动放置，不存在“自动排布”。
  - 关键模块：`CutUtils.cpp`（perform_with_plane:316、apply_tolerance:25、process_connector_cut:100）、`Model.hpp`（CutConnectorType:262、CutConnector:320、CutInfo:857）、`GLGizmoCut.cpp`（get_connector_mesh:4104、apply_cut_connectors:4138、add_connector:3914、put_connectors_on_cut_plane:503、is_outside_of_cut_contour:3257）、`TriangleMeshSlicer.cpp`（cut_mesh:2462）。
  - Orca 的 Dowel 策略是“两侧盲孔 + 独立销钉”，不是公母一体；销钉高度在应用前 ×2（GLGizmoCut.cpp:3525）。
  - Orca/Bambu 均为 AGPL-3.0，代码不可直接搬进闭源产品。
- 推荐方案：Python 内核（trimesh + manifold3d）+ Blender 插件交互；不 fork Orca。默认“两孔 + 独立销”，单边间隙 FDM 0.15–0.2mm。
- 交付物：`deliverables/已拆件手办加销钉_可行性调研与实施计划书.docx`（含 2 张示意图，生成脚本 `deliverables/build_doc.py`、`deliverables/assets/make_figs.py`）。
- 待用户确认：零件是否在装配位、接口是平面还是曲面、自用还是分发、FDM 还是光固化。

## 加销钉工具 v0.1 实测（同日）

- 用 Blender 5.3 无头模式实现 `deliverables/dowel/dowel_tool.py`：接触检测 → PCA 拟合接口 → 候选点（孔底/壁厚/侧向间隙校验）→ 最远点采样布销 → 布尔挖孔/长销 → STL 导出 + 多视角预览。
- 测试模型 `hZm-Vyft11gS4Csri1dbK.fbx`：15 件、2,537,652 面、装配位、mm。肩部接口 part_11↔part_2：421 接触点、RMS 0.476mm、面积 103mm²、法线≈+X。
- 上臂接口处仅 6.4mm 厚，销钉取 d2.2×L4、单边间隙 0.15；两根销中心距 4mm。输出双孔+独立销与公母一体两版，均 watertight。
- 全模型减面：13 件降到 5 万面/件，加两件 8 万面，共 817,052 面（-68%），39MB。
- 关键结论：AI 拆件接口是曲面且两件间有约 1mm 原始缝隙；销钉能定位但不能消缝，需要 `--close-gap` 平移。销径受接触面大小限制。
- 交付：`deliverables/dowel/`（工具、README、out_dowel/out_peg/out_final、剖面图）、`已拆件加销钉_工具与实测_v0.1.zip`。

## 一键加销钉 v0.2（Blender 侧边栏工具）

- 位置：`deliverables/dowel/addon/`；核心在 `dowel_addon/__init__.py`（单文件插件）。
- 交互：3D 视图 N 面板 →「销钉」标签 → 选中两件（最后点的是 B）→「一键加销钉」；另有「检测接口」「交换 A/B」「导入模型」「恢复原件」。
- 参数：d、单侧深 L、单边间隙、数量、模式（DOWEL 双孔+独立销 / PEG 公母一体）、保留原件（备份到 Dowel_Backup）、减面目标。
- 实现：接触检测 → PCA 平面 → 凸包内候选点（孔底奇偶法、孔底壁厚、侧向壁厚校验）→ 最远点采样 → EXACT 布尔；带 UNDO 标记。
- 无头测试（Blender 5.3，FBX part_11+part_2）：一键出 2 根 d2.2×L4，A/B 均 watertight、0 非流形边，备份 2 个对象；插件用临时配置安装测试通过。
- 启动：`启动销钉工具.bat`（可拖 FBX）→ `bootstrap.py` 注册插件并导入；也可安装 `dowel_addon.zip`。
- 交付：`一键加销钉_工具包_v0.2.zip`、`dowel_addon.zip`、`README_工具.md`。

## v0.2.1：导出 FBX

- 面板新增「④ 导出」：范围 全部可见/仅选中，`dowel.export_fbx` 调 `bpy.ops.export_scene.fbx`（use_visible / use_selection，object_types=MESH，FBX_SCALE_NONE，1 单位=1mm）。
- 默认文件名取上次导入的 FBX 名 + `_with_dowels.fbx`，存回原目录；隐藏的 Dowel_Backup 不会被导出。
- 回读验证：17 个对象（15 件 + 2 销），整体 167.29×94.40×150.04 mm，与原始一致。
- 版本升到 v0.2.1，包名 `一键加销钉_工具包_v0.2.1.zip`。

## 网页版 v0.3（脱离 Blender）

- 目录 `deliverables/web/`：three.js + three-mesh-bvh + manifold-3d(WASM) + esbuild，纯前端布尔，模型不上传。
- 功能：拖入 STL/3MF/OBJ/GLB/FBX（多选）→ 3D 点选 A/B（Shift）→ 参数对齐 Bambu/Orca（类型 插销/销钉/按扣β/螺纹β、样式 棱柱/锥台、形状 圆/方/六边/三角、深度/大小+公差、数量、几何中心）→ 一键生成 → 导出 ZIP（STL+report.json）。
- 关键修复：STL 无索引需补 index；FBX 由 three 加载后是 ×100 + Y-up，需 +90°X 并归一化到 mm；Manifold.status() 返回字符串 'NoError'；Manifold.Mesh.merge() 原地修改返回 boolean；销钉方向必须沿 -n 从 B 伸向 A。
- 实测（Edge 156 无头）：FBX 15 件 2,537,652 面加载 3.2s；肩部 part_11↔part_2 接触 304 点 RMS 0.45 面积 102mm²；生成 2 根 Ø2.2×4 约 0.6s；ZIP 3.6MB 含两件 STL + 销钉 + report.json；四种类型/多种形状均无报错。
- 交付：`一键加销钉_网页版_v0.3.zip`（1.97MB，dist + serve.py + 启动 bat + README + 截图）、`README_网页版.md`。
- 未做：在线发布（按 sites 技能需用户明确同意）；单文件 file:// 版（当前需本地静态服务器/Python）。

## 网页版 v0.3.1：手动悬停放置 + 生成后可见

- 手动布点：面板「布点方式」切手动 → 视角自动 focusOnInterface（dist≈0.32×模型半径）→ 鼠标与接口平面求交（ray-plane，非网格拾取）→ 绿色=在接触凸包内可放、红色=超出 → 点击放置、右键删最近、清空。
- 生成后：自动 setExplode(true)（沿 -n 移开 A，距离 clamp 8–18mm）+ focusOnInterface，直接看到黄色销钉；右上「合拢 / 透视」切换。
- 关键修复：悬停不能用网格拾取再投影（会落到接触区外），必须用平面求交；结果卡片滚动用 panel.scrollTop=scrollHeight（scrollIntoView 在 flex 容器里不生效）；bundle 加 ?v=031 防缓存。
- 实测：完整 FBX 15 件，hover ghost=true，手动放 2 根 → 生成 2 根、exploded=true，截图 `shots/09_fbx_hover.png`、`10_fbx_manual_result.png`。
- 交付：`一键加销钉_网页版_v0.3.1.zip`（3.45MB）。

## 网页版 v0.3.2：导出 FBX（零件分开、原位）

- 用 `@comfyorg/fbx-exporter-three` 的 `FBXExporter.parseSync(group, {axisUp:'Z', axisForward:'Y', unitScale:100})`，二进制 FBX。
- 关键：three r187 已移除自带 FBXExporter；该第三方包可用，preset 'blender' 会 100× 缩放 + Y-up，必须自定义 Z-up/Y-forward/100 才能 1:1 回读。
- 验证：网页导出 pair FBX → Blender 回读 4 个对象（part_11/part_2/销钉_1/销钉_2），包围盒与原始位置完全一致；整件 15 件导出 96.7MB / 5.35s，两件 4.3MB / 0.38s。
- UI：顶栏「导出 FBX」为主按钮，保留「导出 ZIP」（逐件 STL）；导出范围复用“全部/仅修改两件”。
- 交付：`一键加销钉_网页版_v0.3.2.zip`（3.98MB）。

## 网页版 v0.3.3：多关节 + 全局透视 + 圆柱标记

- 多关节：`state.history` 栈，每次生成 push {a,b,oldA,oldB,dowels,params,positions}；点新零件时 selectA 会清空 B；「已加销钉」列表显示每组；撤销按组回退（恢复几何、删该组 dowels）；导出 changed 用 changedParts() 取所有改过的件。
- 手动模式：进入即 setXray(true)（全局透视，A/B 0.45、其他 0.16），focusOnInterface；已放置点由小球改为黄色半透明圆柱（CylinderGeometry，depthTest false），和最终销钉同形。
- 测试：FBX 连续做肘 part_14↔part_13（1 根）+ 肩 part_14↔part_2（2 根），history=2、dowels=3、changed=[part_14,part_13,part_2]、FBX 6.2MB；撤销第二组后 history=1、dowels=1。
- 线上已发布 v0.3.2（https://wbapp-mgjbcquo1xu2wviga9hzed.apps.workbuddy.host/?sharecode=ICP2DQMQSS），v0.3.3 尚未同步（需用户确认后重新发布）。
- 交付：`一键加销钉_网页版_v0.3.3.zip`（5.61MB）。

## 网页版 v0.4.0：修「A 件没孔」+ 公差语义 + 放置时隔离 + 剖面

- **根因**：接口平面（A 顶点 PCA）与 A 的真实表面并不重合（诊断 sA≈0.65、sB≈0.45、tA≈7、tB≈20，肩部两件实际互穿 ~1.1mm）。旧代码从平面 ±0.3 起挖固定深度，销钉整根落在空气里 → A 无孔。
- **修法**：`probeAxis()` 从 p±FAR 反向打射线测两侧真实表面 aA/aB 与材料厚度 tA/tB；`planPeg()` 给出每根销的 holeA/holeB/len（len = 孔深和 + 实际间隙 - 2×clear）；孔从表面外 0.6mm 起挖，销钉按 aEnd..bEnd 定长。placePegs 也用同一套校验。
- 注意：three-mesh-bvh 的 `raycast(ray, side)` 从内部打会漏掉近表面，必须从外侧反向打。
- **公差语义**：孔 = 销径 + 间隙（Ø2.0 + 0.2 → 孔 Ø2.2，单边 0.1），界面 `#fitNote` 实时显示。
- **交互**：手动模式自动 `setIsolate(true)+setXray(true)`；生成后 isolate + xray + explode + 孔口圆环（A 蓝 / B 橙，圆环 parent 到零件上才会跟着分离移动）；新增「剖面」按钮（沿销钉排布方向切、先合拢、相机正对剖面）、「只看 A+B」；分离距离改为按 A/B 包围盒。
- 结果卡新增 孔径/孔深 A·B/销长/接口间隙；导出仍为 FBX（零件分开原位）或 ZIP（逐件 STL）。
- 实测（FBX 15 件）：肩 2 根 Ø2 孔深 4.1/4.1 销长 7.8；肘 1 根；共 3 根、2 组；FBX 7.9MB、ZIP 6.6MB。A 体积减少 31mm³ 与 πr²h 理论值一致 → 两侧都有孔。
- 交付：`一键加销钉_网页版_v0.4.0.zip`（3.11MB）。线上仍是 v0.3.2，待用户确认后再重新发布。

## 网页版 v0.5.0：四步向导 + 预览跟随形状 + 自动单点 + 全程透视

- **四步向导**：`state.step/maxStep` + `setStep()/unlockStep()/updateStepButtons()`；卡片用 `data-for` 只显示当前步；stepper 与 HUD 同步；步骤可点回（≤maxStep）。
  - ① 导入 → 解锁 ②；② 选中 A/B 且 analyze 成功 → 解锁 ③；③ 布点就绪 → 点「下一步」时 `unlockStep(4)` 再 `setStep(4)`；④ 完成后「继续下一个关节」回 ②（保留 history + frameModel）。
  - 第 ③ 步有「保存布点」→ `buildPlan()` 导出 JSON（零件名/参数/接口/positions）。
- **全程透视**：`state.xrayPref` 默认 true，载入后 `setXray(pref)`；`resetView()` 不再强制关闭，改为恢复偏好；无选中时其它件 0.3、有选中时 A/B 0.5、其它 0.14。
- **预览跟随形状**：`previewGeo(shape,style)` 缓存 CylinderGeometry(1,1,1,SEGS[shape])，`placeCylinder` 每次换几何；ghost/marker 材质加 flatShading。原来固定 24 段圆柱是「六边不生效」的原因。
- **自动布点单点**：`placePegs` 直接取 `info.center`，无效则 0.4→10mm 螺旋找最近有效点，最后 hull 内兜底；不再按 count 布多根。
- **布尔健壮性**：`generate` 里逐孔 `sub(Ah, maker)`，maker(0)=原形状、maker(1)=绕轴旋转半格、maker(2)=32 段圆孔；任一成功即用，失败跳过该位置而不是整单抛错。修复三角/六边 `InvalidConstruction`。
- **类型只剩 插销/销钉**（按扣/螺纹 UI 与说明移除）。
- 实测：part_2↔part_14 三角/六边/方/圆 全部通过（此前三角必失败）；自动=1 根在中心；两关节 2 组 2 根；导出 FBX 5.9MB / ZIP 4.9MB。
- 交付：`一键加销钉_网页版_v0.5.0.zip`（3.9MB）。线上仍是 v0.3.2，等用户确认再发布。

## 网页版 v0.6.0：消除互嵌 + 修 probeAxis 符号 bug

- **互嵌是真实问题**：肩 part_11↔part_2 互嵌 93.5mm³（手臂体积 7.5%），右肩 74.5，肘 29.9。两件重叠区都有材料 → 打印后撞在一起装不到底。
- **修复**：`B' = B − clearanceTool(A, c)`；clearanceTool = 以接触中心缩放 (1+c/R) + 沿法线平移 c（两次变换，毫秒级）。实测修复后互嵌 0mm³，表面最小距离 0.04mm、p10 0.22mm（c=0.2）。
- 为什么不用 `Manifold.minkowskiSum`：精确偏移要 130 秒；26 方向平移并集理论上 2ms，但在 generate 里实测 10s（未定位，疑 wasm 堆状态），故放弃。
- **关键 bug 修复**：`probeAxis` 中 B 侧命中坐标写成 `FAR - d`，正确应为 `d - FAR`（符号反了）。后果：所有 gap 值符号错、销钉短 1–1.5mm。修复后 gap 由 -1.09 变为 +0.22，销长 6.9→8.2。
- UI：第 2 步显示互嵌体积（红色警告）；第 3 步「消除互嵌」+ 间隙 0.2 + 刻 B/A；结果卡显示「已消除互嵌 X mm³」；导出 FBX/ZIP 移到左侧「导出」卡片，顶栏只留撤销。
- 实测（FBX 15 件）：生成 0.7s，销长 8.2，接口贴合；四步流程与回退正常。
- 交付：`一键加销钉_网页版_v0.6.0.zip`（3.2MB）。线上仍 v0.3.2。

## 网页版 v0.7.0：平面切割模式（附加功能）

- 需求：用一个**小平面**把两件在接口处切平（两边都是平面 + 销钉），可微调大小/角度/位置；作为「保留原形」之外的附加模式。
- 实现：`planeCutter()` = `Manifold.cube([W,W,D],true).transform(makeBasis(u,v,n)+center)` 再用 `trimByPlane` 取半空间；A 减去 +n 侧，B 减去 -n 侧（B 的平面再退 clearance）。只在方柱范围内生效，所以是「局部小平面」而不是整件切断。
- `cutNormal(info, params)` 支持绕 u/v 倾斜（±35°）；探孔、销钉方向、幽灵预览都用这个法线。
- UI：第 3 步「切面」二选一；平面模式显示四个滑块（大小 6–60mm、左右/上下倾斜 ±35°、前后位置 ±5mm）+ 3D 蓝色半透明方框预览（`cutQuad`+`cutEdge`，depthTest false）。
- 与「消除互嵌」互斥：切面模式下 clearFit 置灰且 generate 里跳过 carve。
- 数值验证（切面 20mm、c=0.2）：A 柱内 0 顶点越界、721 点在平面；B 0 越界、555 点在平面；两面差 0.2mm。生成 0.6s。
- 交付：`一键加销钉_网页版_v0.7.0.zip`（4.14MB）。

## 网页版 v0.8.0：代码审查 + 自动测试

- 新增测试：`test_audit_geom.mjs`（231 项，3 关节 × 4 形状 × 2 模式 + 边界 + 封闭性/体积校验）、`test_audit_e2e.mjs`（57 项，四步流程/撤销/多关节/手动/切面/导出/错误路径/重载复位）。
- 修复：
  1. 同一对关节重复生成失败 → `restoreCurrentPair()` 生成前回退旧组并重新 analyze。
  2. 生成后进第 3 步手动放不下（exploded 未合拢）→ 进第 3 步/切手动时 setExplode(false)。
  3. `holesA/holesB` 构造两次 → 删除，只留布尔用的那份。
  4. 布尔单侧失败会留“有销无孔” → 两侧都成功才生成销钉，kept 驱动 stats/positions。
  5. `clearModel` 未复位 step/maxStep/cutMode/overlap/lastPegs 等 → 全量复位。
  6. 手动放置可点到接触面外 → 加 hull 校验，与悬停一致。
- 清理：删除 `carveInterference`、`buildSnapPeg`、`buildThreadPeg`、snap/thread 分支；FAR 400→1200。
- 测试坑：three-mesh-bvh 输出按索引判边才正确（按坐标焊接会把圆柱接缝判成非流形）；不同截面销钉体积期望值要用 2/2.598/1.299 系数。
- 交付：`一键加销钉_网页版_v0.8.0.zip`（2.66MB）。线上仍 v0.3.2。

## 网页版 v0.9.0：彩色 3MF（保留颜色）

- **关键发现**：Bambu/Orca 3MF 的颜色不是标准 `basematerials`，而是逐面 `paint_color="<hex 掩码>"`（`4`/`8`/`0C`/`1C`），色表在 `Metadata/project_settings.config` 的 `filament_colour`。解码：取字符串最右非零 nibble 的最低位 → 耗材序号。
- 不能用的方案：three 的 `3MFLoader`（DOMParser）在 240MB/252万面 会爆内存。自写 `src/threemf.js` 扫描器：**3.1 秒**解析完 252 万面。
- 布尔传色：`transferColors()` 用 MeshBVH 对每个输出三角面重心找最近原面取色，输出非索引几何；10 万面约 0.35s。
- 导出：`src/export3mf.js` 写 `paint_color` + `project_settings.config`；销钉无颜色时追加中性灰 `#B8B8B8`。
- **踩坑**：`geometry.index` 是 BufferAttribute，`geo.index[i]` 取不到值（NaN），必须 `geo.index.array[i]`；这导致导出全变成同一色。
- 渲染：彩色模型用 `vertexColors`，A/B 选中改用极弱 emissive（否则红会变紫）；加 ACES tone mapping + 降光照强度，颜色才不发白。
- 实测：`colored_pair.3mf`（红手臂+深灰躯干）切割后 A=217,31,26、B=42,46,56 不变；导出回读一致。
- **重要**：用户的 `多色吸血魔兽.3mf` 25 个零件之间**没有接触面**（最近 25 对都测不到 0.8mm 内贴合），"选两个关节"走不通 → 需要功能二（整件切面切割）。
- 交付：`一键加销钉_网页版_v0.9.0.zip`（1.53MB）、`计划书_彩色3MF与单体切割.md`。功能二未实现。

## 网页版 v1.0.0：整件切割（可交互切面）

- **更正之前的错误结论**：`多色吸血魔兽.3mf` 的零件其实贴合（表面距离 6.42 模型单位；模型高 15005 → 换算 0.064mm）。之前测不到接触是因为**在单位缩放前**用 0.8 容差（相当于 0.008%）。缩放后 `object_1` 等能正常检测接口（163 点/172mm²）。
- `splitSolid(mesh, n, point, c)`：`splitByPlane(n, d-c)` 取下半、`splitByPlane(n, d+c)` 取上半 → 中间正好 c 间隙；带颜色时对两半各做 `transferColors`。注意 splitByPlane 返回的 4 个实例要各自只 delete 一次（重复 delete 抛 "Manifold instance already deleted"）。
- 交互：`TransformControls`（three 的 `getHelper()` 加到场景），切面用 PlaneGeometry 网格；移动只开 Z 轴，旋转三环，缩放改 scale → 尺寸；`objectChange` → `syncSplit()` 读回 normal/point/size。
- 流程：第 2 步「整件切割」→ 进入切割模式（半透明 0.62）→ 确认 → 替换原零件为 `_A`/`_B` 两个新零件 → 自动 analyze → 解锁第 3 步。
- 实测：part_11 8.1万面切 0.3s，接触 307 点/136mm²；彩色 arm_red 切开两半仍 217,31,26；25 件模型切一个变 26 件，其余不受影响；原 57 项 E2E 仍全过。
- 交付：`一键加销钉_网页版_v1.0.0.zip`（2.67MB）。

## 网页版 v1.1.0：圈选切面 + 左右键选择 + 修 3MF 导出崩溃

- **3MF 导出崩溃根因**：旧实现写的是 Orca 私有 `paint_color`（值还是自己编的掩码），Bambu/Orca 打开直接 OOM/闪退。改成**标准 `basematerials` + 逐面 `pid/p1`**（`p1` 单写，`pid` 由对象继承），XML 改紧凑写法 + 3 位小数 → 全模型 31.8MB（压缩后），回读颜色一致。
- **解析器 bug**：`pos = e + 10` 跳过一个字符，`</object>` 是 9 字符，紧凑 XML 下每两个对象漏一个（25 个只读到 13 个）。改 `e + 9`。
- 还踩到：Python 写 `\b` 进 JS 正则变成退格符（0x08），`/p1=/` 永远不匹配 → 用 `/ p1="([0-9]+)"/` 避开转义。
- **圈选切面**：覆盖层 canvas 画路径 → 屏幕坐标多边形 → 采样目标网格顶点投影做点在多边形内判定 → 对选中点做 PCA，最小特征向量作切面法线 → 放到切面对象上。60k 采样点，几百毫秒。
- **切面滑块**：沿法线位置 / 旋转（绕切面局部 X）/ 大小，和手柄并存；进切割时记录 basePos/baseNormal/baseQuat。
- **左右键选择**：左键 A、右键 B，再点同一个取消（A 取消时连带清 B）；列表行也支持右键；B 需要先有 A，否则提示。
- 测试：`test_lasso.mjs` 验证左右键、圈选、滑块、确认切割；原 57 项 E2E 全过（修了一处因新选择语义导致的断言）。
- 交付：`一键加销钉_网页版_v1.1.0.zip`（2.15MB）。
