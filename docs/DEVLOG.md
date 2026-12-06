# 开发日志

> 从最初 Orca 源码调研，到 Blender 插件，再到网页版 v1.1.0 的逐版记录。
> 每条都保留了当时的实测数字和 bug 根因，改代码前值得先扫一遍。

## 2026-12-06（v2.5.0：整件切割改成「先选切法」的两条路）

**用户反馈**（5 张截图）：整件切割面板太长、什么都在一屏里，不知道怎么下手。要两条路——① 自定义切刀：像建模软件那样 移动 / 旋转 / **缩放** 摆切面（图 2 红框标了缩放），微调里能改切面形状（**圆 / 正方形 / 六边形**）；② 画圈切刀：只留 **1 画圈 → 2 用这一圈定切面 → 3 微调 → 4 确认切割**（图 5 蓝框），别的全砍。

**改法**：

- `index.html`：`#splitPanel` 重写为 `#splitPick`（两张 `.mode-card`）→ `#splitCustom`（三按钮手柄 + 位置信息）／`#splitRingBox`（1 画圈 + 2 定切面）→ `#splitFine`（形状 chips + 四个滑块 + 「一刀切到底」）→ `#splitResult` → `#splitActions`。旧控件（`#splitMode`/`#splitSquare`/`#splitOrient`/`#btnLasso`/`#btnShowCutter`/`#btnSplitWhole`）整体塞进隐藏的 `#splitLegacy`，功能与旧测试都不断。
- `main.js` 新增：`setSplitFlow(flow)`（切两块可见性 + 步骤号 1/2/3 与 1/2/3/4）、`setCutShape(shape)`、`updateCutShapeVisuals()`（切面片扇形三角化 + 边环 + 作用范围笼一起换）、`adoptScaleRadius()`（缩放模式里把 `splitDisc.scale` 回读成半径并复位成均匀缩放）、`updateFineVisibility()` 与 `touchCutter()`（画圈期间、以及刚进自定义切刀时先不显示微调/结果/确认）。
- `geom.js`：`cutterSolid` / `fallbackRest` 加 hex 分支（6 段圆柱）；`runCut`、`cutOutline` 的 shape 归一化放行 `hex`；`hasCutCap` 按形状放宽横向半径（方片角上 1.41R）；`cutOutline` 新增 `clipSegToShape`，正方形用 Liang–Barsky、六边形用 6 个半平面夹。
- 同一版还改了**导出文件名**：用户说「导出的文件命名为文件原名+销钉版，例如导入的是吸血魔兽.fbx，导出则是吸血魔兽+销钉版.fbx」。按举例的写法实现为不含「加」字的 `原名+销钉版`——`state.srcName` 在 `loadFiles()` 记住首个导入名，新增 `exportStem(name)`（掐路径前缀、去最后一个扩展名、非法字符换成 `_`、截 80 字、空则 `model`），三处下载名从 `dowel_result.*` 改成 `exportStem()` 分别拼 `.fbx` / `.3mf` / `.zip`。ZIP 内 `parts/*.stl` 仍用零件自己的名字，布点方案 `dowel_plan_*.json` 未动。

**实测（part_11.stl，8.1 万面）**：线性切割三种形状的截面积 1957.9 / 2500 / 1623.8 mm²（理论 πR²、4R²、(3√3/2)R²）；圆柱 r18 三种形状都切成两件；画圈四步走完 → 切成 2 件（0.75 / 0.49 cm³）；自定义 + 六边形 + 一刀切到底（半径 = 对角线 32.7 mm）→ 切成 2 件。

**测试**：新增 `test_shape_cut.mjs` 19 项（截面积、真切断、交线裁剪不越界）与 `test_split_flow.mjs` 72 项（两张卡片 → 两条路的面板状态机、缩放改半径、三种形状顶点数、画圈期间藏微调、六边形端到端切开）。另有 `test_export_name.mjs` 12 项（工具函数五种输入 + 真实导入 part_11.stl 后三种导出的文件名 + 中文名重导）。全量 **866 项全绿**（231 + 92 + 26 + 58 + 58 + 33 + 32 + 54 + 57 + 27 + 25 + 19 + 72 + 12 = 796 本地，57 E2E，13 大模型性能）。

**踩坑**：① 缩放不能自己乘系数——TransformControls 每帧都从按下时的 scale 重算，回读 `splitDisc.scale.x` 后必须立刻复位成 `(r, r, 1)`，否则会指数放大；② 一进自定义切刀就自动跑预览，小模型上立刻弹「这一刀没切断」，所以加了安静态（大模型反而要保留「自动预览已关闭」的提示，别一起清）；③ `cutOutline` 的裁剪半径以前一律按圆算，方片/六边形下会把不该切的线也画出来；④ 导出按钮默认 `disabled`，测试里直接点不触发，要先 `b.disabled = false` 再点。

## 2026-12-06（v2.4.2：整件切割「切得歪」「很难切」）

**用户反馈**（带 2 张截图，模型是 `各部牛.stl`，1 件 150.0 万面）：「新切割方式切割得歪歪扭扭，很难切割，也很难续上点」。

**根因**：画圈时鼠标只能碰到朝向相机的那半圈，笔迹点全堆在正面。`cutterFromRing` 按这些点做圆拟合，圆心往观察者一侧偏、半径偏小——用户那次实机是**半径 8.1 mm、圆心偏 23 mm**。半径这么小、圆心又偏，切下去的圆柱只刮到表面一层，切口自然是歪的、碎的。小模型上因为紧接着有 `refineCutterBySection` 兜着，问题不明显；**大模型（>60 万面）为了省时间直接跳过了这一步**，错的半径被原样用上——150 万面的用户模型正好踩中。

**修法**（`geom.js` 新增三个导出，`main.js` 每笔都跑一次）：

- `planeSegments(mesh, point, normal, half)`：只用已有的 BVH 把方盒范围内的三角形挑出来跟切面求交，**不碰 Manifold**。150 万面首次 320 ms（含建 BVH，画第一笔时拾取已经建好了），之后一次十几毫秒。
- `sectionContours(segs, tol)`：按端点连通性把交线分成若干圈，给出每圈的中心、最大半径、是否闭合、长短轴比与长轴方向。闭合判定用**极角覆盖 ≥ 330°**，不再数「端点必须成对」——百万面模型上顶点恰好落在切面上会把这判据搞崩。
- `refineCutterFromSection(mesh, cutter, opts)`：拿切面真实截面当切刀。挑圈时优先「罩得住笔迹重心」且质心最近的那一圈；方盒太小（截面顶到盒边）就自动扩；**截面是长椭圆就说明刀是斜的**，往长轴方向扳一点重算，最多三次，把 45° 的斜口扳到 1.5°；切口只擦过表面（不闭合）时再试 6 个「挪一点 / 转一点」的候选。
- `main.js`：`recomputeRing` 里不管模型多大都先跑这一套（大模型不再走 `radius = fit.radius * 1.15`）；`ring.diag.section`、`ringInfo.section` 暴露诊断；状态行改成「已按模型截面定好切口 · 范围约 X mm」，落在接缝上则提示「像是接缝或边缘，把圈往旁边挪一点」；引导条和空状态文案都补了「只画一段也行」。

**实测（用户自己的 各部牛.stl，150 万面）**：

| 位置 | 笔迹给的半径 | 按截面修正后 | 结果 |
| --- | --- | --- | --- |
| 左膝上方（画 34 px 一圈，实宽 5.1 mm） | 6.27 mm | **7.97 mm**（sectionR 7.15、闭合、长宽比 1.03） | 切成 2 件：下腿 14.7 万面 / 主体 135.5 万面，**675 触点 · RMS 0.23 · 119 mm²**，第 3 步布点解锁 |
| 左肩（正好在肩关节缝，最坏情况） | 5.00 mm | 5.66 mm | 仍能切开（肩甲 15.4 万面），324 触点；状态行提示这是接缝位置 |

**测试**：新增 `test_section_refine.mjs` 25 项（偏移 23 mm 的错圆能救回中心与半径、同一 STL 里有躯干时只挑手臂、切面在模型外快速返回 null、150 万面 320 ms / 复用 BVH 55 ms、45° 斜口扳到 1.5°、交线分组与闭合判定）。全量 **763 项全绿**（231 + 92 + 26 + 58 + 58 + 33 + 32 + 54 + 57 + 27 + 25 = 693 本地，57 E2E，13 大模型性能）。

**踩坑**：① 方盒一开始以「错的圆心」为中心，真实截面被切掉一半 → 截面永远不闭合；必须按「没闭合 / 顶到盒边」自动扩盒，且挑圈以笔迹重心为锚点；② `closed` 别用端点配对判；③ 截面闭合但长短轴比 1.03 时仍可能偏 15°，阈值要压到 1.02 才会继续扳。

## 2026-12-06（v2.4.1：切开之后说「没有接触面」）

**用户反馈**（带 2 张截图）：「我都一键把脚切开了为什么不行」——脚是切下来了（右下角蓝色一块），但立刻弹「两件之间没有接触面：请确认它们在装配位置、表面贴合（缝隙 < 0.8 mm）」，第 3 步布点锁死，加不了销钉。模型是 1 件 STL、149.8 万面。

- **根因一（通用接触检测撑不住大模型）**：`analyzeContact` 把 A 的顶点**等距抽 3000 个**去比到 B 的距离。切面只占整件很小一块，模型越大抽得越稀。实测 68 万面的零件切开后：A 有 201 万顶点，step=672，落在切面附近的只有 **6 个点**，`pts.length < 30` 直接返回 null。切面三角是 Manifold 重新三角化的，本来就比扫描网格稀，密度对比更悬殊。
- **修法**：改成「只在两件包围盒重叠的那一小块里取点」——先把两个包围盒各向外扩 `tol` 再求交（切开的半件本来就有锯缝，直接求交是空集），只在这个盒子里筛 A 的顶点，再逐个算到 B 的 BVH 距离；两侧各采一半（切面三角在某一侧可能很粗）。门槛从 30 降到 6（10 mm 方块切开只有 18 个点，30 会误杀小件）。实测同一切口从 6 个点变成 1804 个点（合成 45 万面方块）/ 145 个点（真机 68 万面零件），耗时 110 ms。
- **根因二（切刀范围不够时误报「已切开」）**：`partitionComps` 在「恰好两块实体、质心分列两侧」时会跳过 touched 检测（省 2 s）。模型本来就分成互不相连的几块时，切刀没切穿也会有「两块、两侧」→ 直接判 `separated: true`，然后这两块本来相隔 4 mm，自然没有接触面。真机复现：默认作用半径 30 mm 切 68 万面零件，minDist 实测 **4.06 mm**；把半径放大到 300 mm 再切，minDist **0.201 mm**（正好是锯缝）、接触面 145 点 / 783 mm²，第 3 步正常解锁。
- **修法**：新增 `hasCutCap()`——真切开的半件，切面顶点一定落在锯缝那一薄层里（|d| ≤ half+ε 且在切刀半径内）。两块里只要有一块身上没有这样的切面，就判「没切穿」：`separated: false`、`fake: true`，零件数不变（给出带一道槽的整体），提示「这一刀没把模型切断：切刀范围（作用半径 N mm）只盖住了一部分…点「加大范围」或把圈画在更细的位置」。`previewSplit` 里用同一套判据，所以预览也不会再误报「会切下」。
- **根因三（锯缝调大 > 0.8 mm）**：锯缝 1 mm 以上时两件之间有 1 mm 的缝，超过 `tol = 0.8` 的接触容差，又是「没有接触面」。新增 `interfaceFromPlane()`：刚切开的一对，接口就是这一刀的切面——按切面两侧 ±tol 内的顶点直接拟合中心 / 法线 / 面积 / 凸包，`analyze()` 在通用检测失败时用它兜底，HUD 上标「按这一刀的切面」。
- **测试**：新增 `test_contact_scale.mjs` 27 项（大件切开能认出接触面、触点远多于旧做法、远离仍报无接触、模型本来分两块不误报「已切开」、锯缝 2 mm 走切面兜底、小件不受影响）。全量 **738 项全绿**（231 几何 + 92 局部切割 + 26 圈选 + 58 切割 UI + 58 UI + 33 颜色 + 32 v2.2 + 54 画圈几何 + 57 画圈 E2E + 27 接触面 + 57 E2E + 13 大模型性能）。
- **踩坑**：① 只扩一个包围盒再求交还是空集——必须两侧都扩；② 合成测试里把带 index 的 BoxGeometry 直接拼 position 会 Not manifold，要先 `toNonIndexed()`；③ 自制的 45 万面方块切面料很密，旧做法「勉强过线」（48 点），复现不出真机那种稀疏，所以断言改成「新做法触点 ≥ 10 倍旧做法」。

## 2026-12-06（v2.4.0：表面画圈切割）

**用户反馈 4 条**（带 4 张截图）：想切肩膀怎么画都不对（面板写「偏 B 侧 81.3 mm · 半径 17.4 · 已在模型外」）；切刀落在肩上但半径只有 6.3 mm 切不断；toast 写「平行屏幕 · 没能判断走向」；换个角度才发现切刀只是悬在肩膀前的一小片圆盘。结论：旧圈选是在屏幕上画圆，跟模型表面没关系。

- **根因**：① `minEnclosingCircle` 把笔迹压成屏幕圆，笔迹落在模型哪一段被丢掉；② 圆内 61 点采样只落在朝向相机的半边；③ `auto` 只在 `shapeAxes(samples).elong >= 1.5` 时才判「横切肢体」，肩膀这类粗壮部位必然退回「平行屏幕」；④ 半径取屏幕圆换算值，与真实截面无关。加上「必须一笔画完 + 全程 `controls.enabled=false` + 没有会切下哪一块的反馈」。
- **新做法**：`surfaceHitAt()` 每个屏幕点射线打到模型，记世界点 + 朝外法线；`fitRingPlane()` 用点做平面拟合 + 由表面法线反推肢体轴向，两种估计按夹角分级校验，判断不出才退回「沿画的线切」；`fitCircle2D()`（Kåsa，归一化求解 + 退化保护）在拟合平面里定圆心和半径；`angularCoverage()` 统计覆盖角；`cutterFromRing()` 摆切刀。
- **会切下哪一块**：`previewSplit` 新增 `opts.wantSideGeo`（默认关闭），返回 `sideSmall` / `geoSmall` 做琥珀色半透明高亮；`sectionContourCount()`（并查集，端点 1e-4 去重）数切面穿过几处轮廓，用来提示「这一刀同时切到了别的部位」。
- **交互**：画圈时 `controls.mouseButtons = { LEFT: null, MIDDLE: DOLLY, RIGHT: ROTATE }`，只在「正在画这一笔」期间锁相机；右键 `contextmenu` 被吞掉且不再承担取消；Esc 取消、Ctrl+Z 撤销；`exitSplit` / `confirmSplit` / `fitCutterToPart` / 滑块 / 翻转 / 旧圈选都先 `ringYield()`。
- **界面**：新增 `#btnRing` 主按钮、状态行、撤销 / 清空 / 定切面 / 取消 / 计算预览、两个勾选项、画布上方三步引导条；旧「屏幕圈选」与「圈选朝向」六选项移入「高级」折叠区（保留可用）。
- **大模型**：超过 `SPLIT_AUTO_PREVIEW_LIMIT = 600000` 面时只定切面、不自动算预览，状态行提示点「计算预览」。实测 68.4 万面零件：进入画圈 4 ms、画 41 点 164 ms、点「计算预览」13 ms 出结果、无 JS 报错。
- **踩坑**：① `sectionContourCount` 初次返回 24/48——漏了「一条线段自身两端连通」，补 `union(i*2, i*2+1)` 后单轮廓=1、双轮廓=2；② `geoSmall` 为 null——`groupGeometry()` 内部已做 `manifoldToGeometry`，又套一层会报 `man.getMesh is not a function`；③ 测试断言写错两处：法线与视线垂直时 `pickSign` 符号任意（改用非垂直 camDir 断言）、`THREE.MOUSE.ROTATE` 值是 0 不是 2；④ 进入画圈模式的 toast 会盖住画布上方的引导条，改为不弹（引导条 + 状态行已说明），并在画圈期间把 toast 下移；⑤ 「用这一圈定切面」按钮文字被折成两行，改用按文字宽度分配的一行。
- **测试**：新增 `test_ring_fit.mjs`（54 项，纯几何）与 `test_ring_cut.mjs`（57 项，自启服务 + 无头 Edge）。全量 **711 项全绿**（原有 600 项零回归）。`joint_T.stl` 只画前半圈实测：法线 `[0.9999996, -0.00088, 0.00014]`、圆心 `(30.004, 0.00004, 10.0005)`、拟合半径 4.994（真值 5）、覆盖角 167.4°、较小一侧 1401.5 mm³（理论 π·25·18 ≈ 1413.7）。
- **截图**：`docs/shots/v24_ring_drawing.png`（进入画圈）、`v24_ring_half.png`（只画前半圈自动补全）、`v24_ring_done.png`（补完背面 + 琥珀色高亮）、`v24_ring_fail.png`（画太短的提示与按钮）。
- **没做**：P2 的「转到能看清这一刀的角度」按钮、部位轴线辅助线、画圈后自动推荐销钉位置、触屏适配。

## 2026-12-06（v2.3.0：切刀默认不出现，圈选不挡手）

**用户反馈 2 条**（带图）：① 点「整件切割」后不要直接出现切割平面，一刀切面糊在模型上很突兀；② 点「圈选」时切面要藏起来，否则挡着画圈。

- **根因**：`enterSplit()` 一进来就把 `splitDisc / splitRing / splitZone` 置 `visible = true` 并 `transform.attach()`；`startLasso()` 只关了手柄响应（`transform.enabled = false`），切盘和圆环还留在场景里，所以圈选时那一片半透明圆盘正好压在模型上。
- **状态**：`state.split.cutterShown`（默认 `false`）+ `setCutterVisible(on)` 统一管切盘 / 圆环 / 作用范围 / 手柄（`transform.attach/detach` + `enabled`）。
- **进入切割**：不摆切刀，`#splitInfo` 显示「未定切面 · 在模型上画一圈，或点「手动摆切刀」」，toast 同步；新增 `#btnShowCutter`「手动摆切刀（拖箭头 / 圆环）」按钮。
- **圈选**：`startLasso()` 先记 `lasso.prevShown` 再收起；`cancelLasso()` / 圈没落到模型 / 判断不出朝向等失败分支都按 `prevShown` 恢复；`finishLasso()` 成功走 `applyCutter()` 自动摆出新切面。
- **动切刀就摆出来**：`applyCutter()`（贴合当前部位、覆盖整件、加大范围、圈选定面）、移动/旋转模式按钮、沿法线位置 / 旋转 / 半径 / 锯缝滑块、翻转切面、`moveSplitAlongNormal()` 都会先把切刀显示出来——避免「调了参数但看不到切面」。
- **未定切面不许确认**：`confirmSplit()` 增加守卫，否则会按默认位置（模型中心）直接切一半，用户根本没同意切那里。
- **预览只在可见时算**：`scheduleSplitPreview()` / `runSplitPreview()` 在 `!cutterShown` 时直接清空，隐藏的切刀不再算布尔、也不显示「将被锯掉」的读数。
- **测试**：`test_split_local_ui` 加 U1b 共 9 条（进入不显示 / 未定切面提示 / 未定不能确认 / 点按钮显示 / 圈选收起 / 取消恢复 / 状态行位置）；U12 改为比较几何并单独断言「取消后重新显示」；`test_big_perf` 加 1 条「进入切割不摆切刀」，降级提示改为点「手动摆切刀」后断言。全量 **600 项全绿**（231 + 92 + 26 + 58 + 57 + 13 + 58 + 33 + 32）。
- **截图**：`docs/shots/v23_enter_no_cutter.png`（进入后干净）、`v23_cutter_on.png`（手动摆出切刀）、`v23_lasso_hidden.png`（圈选时切刀收起）。
- **已知取舍**：进切割后什么都不做直接点「确认切割」会被拦一次并提示，这是有意的——默认切面在模型正中，误切的代价比多点一下大。

## 2026-12-05（v2.2.0：销钉预览与切削语义）

**用户反馈 4 条**（带 5 张截图）：① 自动接触面中心模式下只看得到两个孔环，销钉没显示，不像手动放置那样有一根穿过去的柱；② 别再说「刻 A / 刻 B」，要写「红色减去蓝色 / 蓝色减去红色」；③ 切削预览也要用红蓝表示——蓝色削红，红件被削处变蓝；红色削蓝，蓝件被削处变红；④ 已经加完销钉还挂着「一键加销钉」，应换成「上一步 + 导出」。

- **P1 补丁（用户二次反馈：销钉出现约一秒就消失）**：真凶不在 `updateAutoPreview`，而在画布的 `pointermove` 监听——它把「非手动模式」也算进「该隐藏 ghost」的条件，于是进入第 3 步刚显示的金色销钉，只要指针进一次画布就被置 `visible=false`，而提示行还在（截图正是「提示绿的、销钉没了、两个孔环还在」）。改为非手动模式直接 return，指针移动完全不碰 ghost；新增 D1b 三条断言（扫过画布后可见 / 原位 / 提示未清），并先还原旧逻辑确认该测试会红（`visible=false`）再修，防止再回退。
- **P1 销钉看不见的根因**：`ghost` 网格其实一直在（`visible=true`、`scale.y=6.9`），但材质是绿色 `0x3fb950` + `opacity 0.45`，压在红蓝模型上几乎和背景融在一起，看上去只剩两端孔环。改为金色实心 `0xF2C14E`、`opacity 0.85`；`updateAutoPreview()` 里按方案有效性切换金色 / 红色 `0xF85149`，保证放不下时也能立刻看出来。
- **P2 文案**：`#carveSide` 两个选项改「蓝色减去红色（B 被削，推荐）」「红色减去蓝色（A 被削）」；`#paramNote` 与 `updateParamNote()` 的 `dowel` 分支都补上「蓝色减去红色 → 红色件被蓝色削掉一层；红色减去蓝色 → 蓝色件被红色削掉一层。」（只在 HTML 里改会被运行时覆盖，测试抓到了）；切削预览开关说明改「用切削方颜色标出被削掉的部分」。全页不再出现「刻 A / 刻 B」。
- **P3 切削颜色**：`updateCutPreview3D()` 的网格材质从统一琥珀改为执行方颜色——carve 模式 `res.side==='B' ? COL_B : COL_A`，平面模式 `it.kind==='A' ? COL_B : COL_A`；底部图例同步写「蓝色减去红色：红色件被削 X mm³，蓝色件保持原形」并配对应圆点。切刀本体仍是琥珀 `COL_CUT`，只改「削掉的那块料」的颜色，避免和 A 红撞色。
- **P4 完成态按钮**：`data-foot="step4"` 内新增 `#genDoneActions`（`上一步` + `导出`），`setGenDone(on)` 统一切换它与 `#btnGenerate` 的显隐；`doGenerate()` 开始时复位、成功/回退成功时置完成态、失败保持；`#btnNextJoint` 与撤销路径都会复位。`上一步` 走 `undoLast() → setStep(3) → setPlaceMode() → focusOnInterface()`，历史同步清空，不会留下「已加销钉 1 组」的假状态。
- **回退要「回到原样」**：实测发现生成成功会强制切回自动模式并 `clearManual()`，撤销回布点后手动放的点全丢、还得重新点。改法：`state.history` 记录生成时的 `placeMode`；`undoLast()` 返回被撤销的记录；`上一步` 按记录还原布点方式，手动模式把 `positions` 逐个 `addManualPeg()` 放回视图（标记、孔环、方案一起重建），提示条写「回到手动布点（N 根还在）」。换零件仍走「继续下一个关节 →」或顶栏「2 选关节」，撤销提示里也写了。
- **测试**：新增 `test_v22.mjs` 32 项（自动预览可见/金色/有长度、鼠标扫过画布不被吹掉、下拉与说明文案、页面无刻 A/B、默认蓝色预览、切到红色预览、图例文字、双按钮显隐、上一步清历史回第 3 步、撤销后提示换关节路径、导出开抽屉、手动布点撤销后回手动模式且点位与标记保留、无 JS 报错）；`test_ab_colors.mjs` 的文案断言同步改「蓝色减去红色/红色减去蓝色」。全量 **590 项全绿**（231 + 92 + 26 + 49 + 57 + 12 + 58 + 33 + 32）。
- **截图**：`docs/shots/v22_auto_peg.png`（自动模式金色销钉 + 底部图例）、`v22_carve_blue.png`（蓝件半透明，红件被削处显示为蓝色）、`v22_done_actions.png`（第 4 步「上一步 / 导出」）。
- **已知取舍**：完成态不再保留「一键加销钉」，要再加一组走「继续下一个关节 →」；「上一步」回到第 3 步布点（不是第 2 步选关节），自动/手动布点方式与点位都还原，撤销后 toast 明确提示「要换关节点顶栏 2 选关节」——布点层回退和换零件分工不混。

## 2026-12-05（v2.1.0：A/B 颜色语义）

**用户反馈**：「现在是分为 A、B。刻 A 刻 B 用户根本分不清是什么部位切割什么部位。」截图里彩色模型本体是紫/棕/粉/黄，A 的蓝色和 B 的橙色只改了 `material.color` 或加很暗的自发光，被顶点色吞掉，根本看不出整件归属。

- **定案**：A = 红 `#E5484D`、B = 蓝 `#3B82F6`；切割/锯切 = 琥珀 `#F5A623`（B 原来的橙色让给切割，避免 A 红 vs 红刀撞色）。
- **3D 实现**：`updateColors()` 重写——选中 A/B 时 `material.vertexColors = false` + `color = 红/蓝` + 暗红/暗蓝 `emissive`；取消选中 `vertexColors = 几何是否带 color`，彩色模型 `color = #ffffff` 恢复原色，无色模型回 `#9AA4B2`。只改材质显示，`geometry.attributes.color` / `faceMaskId` 不动，3MF 导出颜色不受影响。
- **调用时机补齐**：`doGenerate` 生成后、`btnUndo` 撤销后、`restoreCurrentPair` 回退后都调用 `updateColors()`，避免新几何 + 旧材质状态错位。
- **切刀/切削**：`splitDisc` / `splitRing` / `splitOutline` / `kerfMat` / `cutQuad` / `cutEdge` 全部改 `COL_CUT`；切削预览网格从「carve 红、A 蓝、B 橙」统一为琥珀；图例写「刻 A 红件 / 刻 B 蓝件」。
- **孔环**：A 环红、B 环蓝；`host` 判断从 `col === 0x4c9aff` 改为 `col === COL_A`。
- **UI**：`--sem-a/#e5484d`、`--sem-b/#3b82f6`、`--sem-cut/#f5a623`，A/B 槽与零件行底色改红/蓝 soft；`selectionHud b.b` 从 `#c17a00` 改为 `var(--sem-b)`；新增 `.ab-legend`；`#carveSide` 选项写「蓝色件 / 红色件」；「显示切削预览（红色 = 将被削掉）」改「琥珀 = 将被削掉」。
- **清理**：删除未使用的 `matA` / `matB`；`test_split_local_ui` 的「红色锯缝」文案改「琥珀色锯缝」。
- **测试**：新增 `test_ab_colors.mjs` 33 项（token、彩色 3MF 选中/取消、无色 STL、切刀色、生成后保持、撤销）。全量 **558 项全绿**（231 + 92 + 26 + 49 + 57 + 12 + 58 + 33）。
- **截图**：`docs/shots/v21_ab_colored.png`（彩色模型 A 红 B 蓝）、`v21_carve.png`（刻 A 红件 + 红蓝图例）、`v21_result.png`（结果页 A 红 B 蓝）。
- **已知取舍**：取消选择才能看彩色原貌；生成结果页保持红蓝以便分离检查，点「透视」仍可看轮廓。

## 2026-12-05（v2.0.0：界面与交互重做）

**用户要求**：按 `计划书_v2.0_UI_UX重做.md` 把网页端 UI/UX 完整落地，然后审查全部代码、跑自动化测试、全面优化并出报告。用户已授权自主执行。

- **设计方向**：计划书第 3 章已拍板「白底浅色 + 墨色主按钮」；第 13 章残留的「青绿主色 / 只做深色」是旧稿，按第 3 章统一。`--accent: #111827`，A/B/切刀/销钉分别用蓝/橙/红/金语义色。
- **布局**：顶栏（品牌、可点击文件 chip、四步 stepper、撤销/导出/快捷键）+ 侧栏 `#panelScroll` + 吸底 `#panelFoot`（`data-foot` 四组切换）+ 首屏欢迎卡/流程卡 + 视口 HUD/选择信息/切面图例/视图工具/统计条 + 导出抽屉 + 快捷键全屏面板。
- **交互**：A/B 槽、`renderParts()` 虚拟列表（>60 件，`PART_ROW_H=32`）、高级区 `details` 记忆、形状/样式图标分段同步原生 select、`setStep()` 统一驱动 stepper/foot/滚动/HUD/首屏、`initUI()` 绑定快捷键与抽屉、导出范围记忆。
- **按需渲染**：`needsRender + invalidate()`，静止不 `renderer.render`；`dprCap` 连续 45 帧平均 >24ms 降到 1.0、<12ms 回升；实测静止 1.3 s 帧增量 ≤3。
- **浅色 3D**：baseMat `0x9aa4b2`、Hemisphere 白/浅灰、曝光 0.95、网格 `0xd5dae1`、切刀红 `0xff4d4d`；A/B 自发光、透视选中 0.88 / 未选 0.12。
- **审查修复**：
  - `restoreGroup()` 在「当前几何 === oldA」时会 dispose 即将恢复的几何 → 加同一性判断；
  - `generate()` 插销模式下 `Bh === B`，收尾 `Bh.delete()` 会重复释放 → 改用幂等 `del()`；
  - `totalTris()` 对非索引几何返回 0 → 加 position fallback；
  - 导出范围「仅修改的零件」时 FBX/ZIP/3MF 仍带全部销钉 → 新增 `dowelsFor()` 按 `userData.pair` 过滤；
  - `buildFBX()` 临时 clone 的材质未释放 → 导出后遍历 dispose；
  - `collectMeshes()` 空网格先 clone 再检查 → 改为先检查；
  - `confirmSplit()` 未使用的 `mat` clone → 删除；
  - CSS 补 `.muted`；`selectionHud` 浅色文字改 `var(--ok)/var(--info)`；`plan.reason` 加 `esc()`。
  - **验证后撤销**：`wasm.Mesh` 在当前 manifold-3d 3.5.5 没有 `delete()` API（加了会 `mesh.delete is not a function`），Mesh 由 JS GC 回收；Manifold 对象仍全部显式 delete。
- **测试**：`test_ui_v2.mjs` 58 项；全量 **525 项全绿**（231 几何 + 92 局部切割 + 26 圈选 + 49 切割 UI + 57 E2E + 12 大模型性能 + 58 UI 专项）。
- **性能**：72 万面进入切割 27 ms、12 次拖动 7 ms、手动预览 4091 ms、缓存后 2082 ms（与 v1.3.1 基线一致）；253.8 万面导入约 5–10 s、生成一组销钉 0.88 s。
- **已知未修**：颜色接缝跳色；孔口边缘厚度未校验；250 万面 3MF 导出峰值内存约 1 GB；`threemf.js` 的 `faceFilament` 只写不读（预留调试）。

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