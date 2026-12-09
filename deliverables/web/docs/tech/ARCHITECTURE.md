# 架构（v2.27.0）

> 这份文档回答一个问题：**代码为什么这样分层，改东西该落在哪一层。**
> 换版本时同步这里的版本号和文件清单；数字类信息（测试条数、耗时）以 `docs/tech/TESTING.md` 为准。

## 一句话架构

界面由 `bundle.js` 驱动。关节切削预览、自动试放和正式生成交给同源模块 Worker `joint-worker.js`。Worker 在本机加载 Manifold WASM，接收输入网格的副本，通过可转移缓冲区交回成品。更改参数或退出布点会取消过期的预览。整件拆分与初始接触面分析仍在主线程运行。

## 三层，自上而下只依赖下一层

| 层 | 位置 | 允许做什么 | 禁止做什么 |
|---|---|---|---|
| 界面层 | `src/main.js`（约 5400 行） | DOM 事件、three.js 场景、把状态画到界面、调下层纯函数 | 自己写几何算法、直接改 `geometry` 顶点 |
| 纯逻辑层 | `src/core` `src/io` `src/cutting` `src/pins` `src/ui` `src/workflow` | 输入 → 输出，无 DOM、无全局状态、可在 Node 里直接单测 | 碰 `document` / `window` / three.js 对象 |
| 几何内核层 | `src/geom.js`（3028 行）、`src/threemf.js`、`src/export3mf.js`、`src/loaders.js` | BVH、接触面分析、布尔、销钉规划、格式读写 | 读界面状态、弹提示 |

分层的唯一判据是**能不能在 Node 里跑**：纯逻辑层和几何内核层都必须能 `import` 进 `node test_xxx.mjs` 跑完，跑不了就说明它偷偷依赖了浏览器。`src/geom.js` 已经是这个状态（无 DOM），所以几何类单测有 11 个文件。

## 一次生成任务的真实调用链

```
用户点「生成销钉」
  → main.js doGenerate()
    → getParams()                        读界面参数，做边界钳制
    → runJoint('generate', …) → worker → geom.generate(meshA, meshB, info, params)
        ① 消互嵌（把穿进对方的肉削掉）
        ② 直壁让位（沿装配方向放样出通道，避开倒扣）
        ③ 按需打通（互插 / 倒扣分开判定）
        ④ 打销钉孔 + 生成销钉几何
        ⑤ 成品互嵌测量、适用模式的直线装配复核
    → makeJoint(...)                     把结果包成关节实体（几何 + id + 状态）
    → updateHistoryUI() / renderJointList() / renderDrawerSummary()
```

没有可加工的销位时，Worker 将原因交回界面。计算成功后，界面确认选件仍有效，再替换网格并记录撤销快照。部分销位被跳过时结果带有 `rejected`，额外零件各自报告处理结果。关节清单从成品复核读取状态及原因。

## 状态归属

| 状态 | 归谁 | 说明 |
|---|---|---|
| `state`（`src/workflow/state.js`） | 界面层持有 | 单例对象；`reset()` 是唯一合法的清空手段 |
| 几何对象（three.js `BufferGeometry`） | 界面层持有，纯逻辑层只读 | 历史里存的是参数快照 + 几何引用，模块不许原地改 |
| 关节清单 | `state.history` + `src/workflow/joint_list.js` | 列表渲染、排序、汇总全走纯函数，界面只负责塞进 DOM |
| 会话 | `localStorage['dowel.session.v1']` | 只存参数不存几何（`src/workflow/session.js`）；恢复一律标 stale，不假装能直接装 |
| 偏好 | `localStorage`（`prefs`） | 单位、语言、侧栏开合等，坏值一律回默认 |

## 目录与文件职责（v2.27.0 实测行数）

```
deliverables/web/
├─ index.html                约 640 行   四步向导 + 侧栏卡片 + 抽屉
├─ style.css                 约 1500 行  浅色主题、动效令牌、语义色
├─ build.mjs                             esbuild 打包 + 注入 __APP_VERSION__
├─ src/
│  ├─ main.js                 5448 行    渲染、交互、UI 接线、window.__dowel 测试钩子
│  ├─ geom.js                 3028 行    BVH / 接触面 / 布尔 / 销钉 / 切割 / 装配检查
│  ├─ loaders.js               162 行    STL / OBJ / 3MF / FBX 读取与单位归一
│  ├─ threemf.js               359 行    3MF 解析（自写轻量 XML，不用 DOMParser）
│  ├─ export3mf.js             237 行    3MF 打包（JSZip，含颜色与零件树）
│  ├─ core/colors.js            16 行    三色常量（A 红 / B 蓝 / 切削橙）
│  ├─ core/text.js              24 行    界面文案拼装（数量、单位、复数）
│  ├─ cutting/decide.js         55 行    切削模式的判定（是否需要消互嵌/让位）
│  ├─ cutting/gesture.js        66 行    圈选手势的几何换算
│  ├─ io/download.js            28 行    下载与文件名生成
│  ├─ pins/propose.js           77 行    单根销钉候选点生成与打分
│  ├─ pins/spread.js           105 行    多根贪心最远点布点 + 最小间距
│  ├─ pins/notes.js             86 行    布点提示文案（「只够 1 根」这类）
│  ├─ ui/focus.js               95 行    焦点环、Tab 顺序、Esc 归还
│  ├─ ui/live.js                30 行    aria-live 播报（礼貌 / 打断两档）
│  ├─ ui/motion.js              89 行    动效令牌与降级（reduced-motion）
│  ├─ ui/semantic.js            49 行    状态的三重编码（颜色 + 字母 + 文字）
│  ├─ workflow/state.js        159 行    全局状态与 reset
│  ├─ workflow/joints.js       219 行    关节实体 makeJoint 与几何快照
│  ├─ workflow/joint_list.js   171 行    清单行、排序、汇总、禁用
│  ├─ workflow/refresh.js      138 行    失效重算（stale）
│  └─ workflow/session.js      117 行    会话保存/校验/恢复
└─ docs/                                 tech + baseline + 发布检查报告
```

## 构建与运行

```bash
npm install
npm run build        # → dist/{bundle.js, joint-worker.js, index.html, style.css, manifold.wasm}
npm start            # python serve.py，默认 8123，自动往后找空端口
```

`build.mjs` 从 `package.json` 读版本号，用 esbuild 的 `define` 注入 `__APP_VERSION__`，运行时挂在 `window.__dowel.version`。**版本号的唯一真源是 `package.json`**，界面、测试、发布包都从这一处读；README 里的版本号是展示值，必须跟它一致。

## 界面层的硬约定

1. 界面只出现人话：不出现「法线」「PCA」「布尔」「流形」。
2. 状态不只靠颜色：`src/ui/semantic.js` 的三重编码（颜色 + 字母徽章 + 文字）是硬要求，`forced-colors` 模式也要能读。
3. 动效必须可关：`prefers-reduced-motion: reduce` 时全部动画降到 0 ms（`src/ui/motion.js`）。
4. 窄屏不许撑破：CSS Grid 一律 `minmax(0, 1fr)`，`1fr` 会把面板撑坏。
5. 测试钩子 `window.__dowel` 是公开契约：改它的字段要同步改测试（当前在 `src/main.js` 约 5084 行起）。

## 版本与发布的关系（v2.27 起）

- `package.json` → `build.mjs` → `dist/bundle.js`（`__APP_VERSION__`）→ 页面 `window.__dowel.version`。四级同源。
- 发布物由 `make_release.mjs` 生成，预检由 `preflight.mjs` 跑，两者都不碰 git。
- 提交、打 tag、发 Release 是人手动做的决定，脚本不代劳。

## 想改东西时的落点

| 想改的 | 落在哪 |
|---|---|
| 接触面判定 / 销钉深度 / 让位策略 | `src/geom.js`，配套 `test_geom*.mjs` |
| 布点规则（几根、间距） | `src/pins/propose.js`、`src/pins/spread.js` |
| 清单、排序、汇总 | `src/workflow/joint_list.js` + `main.js` 的 `renderJointList()` |
| 会话存取 | `src/workflow/session.js` |
| 界面布局、卡片、抽屉 | `index.html` + `style.css` + `main.js` 的渲染函数 |
| 状态语义与徽章 | `src/ui/semantic.js` + `style.css` 的 `--sem-*` |
| 新增导出格式 | 仿 `export3mf.js`，在 `main.js` 导出出口挂一个 |
