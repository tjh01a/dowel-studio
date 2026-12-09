# 测试（v2.27.0）

> 数字全部来自 **2026-12-09 本机实测**（v2.27.1：`npm run test:fast` 与 `test:all` 直接跑；v2.27.0 的 `node preflight.mjs` 完整模式总耗时 321.4 s，全部通过）。
> 换机器、换模型、加测试后这些数会变——以 `node run_all_tests.mjs --list` 和每次实际输出为准，不要照抄本页。

## 一、分档与入口

| 命令 | 跑什么 | 文件数 | 断言 | 实测耗时 | 什么时候跑 |
|---|---|---|---|---|---|
| `npm run test:fast` | 纯逻辑：几何 + 格式/纯函数 | 24 | 1073 | 36.1 s | 改算法、改纯函数，随时跑 |
| `npm run test:all` | 上面两类 + 界面契约 + 用户路径（开浏览器） | 40 | 1712 | 318.7 s | 改界面、改交互、提交前 |
| `npm run test:large` | 大模型 / 性能 / 需外部调试端口 | 3 | — | 默认不跑 | 动几何主流程时手动跑 |
| `npm run test:visual` | 三个界面基准截图比对 | 3 图 | — | 约 25 s | 改 CSS / 布局后 |
| `npm run preflight` | 构建 + 快测 + 全量 + 干净副本 + smoke + 打包 + 便携包校验 | — | — | 321.4 s | 发布前 |

其他入口：

```bash
node run_all_tests.mjs --list            # 列出所有文件与分类，不执行
node run_all_tests.mjs --only spread,ui  # 只跑名字含这些片段的
node run_all_tests.mjs --with-audit      # 大模型类里那条审计再跑一遍
node test_spread.mjs                     # 单文件，退出码 0 = 通过
```

**快测不碰浏览器**：`--fast` 时 runner 会打印「Edge 本次不需要（纯逻辑）」。一旦有浏览器测试被误分进纯逻辑档，这条提示就会变，等于自检。

## 二、分类口径（`test_categories.mjs`，冻结）

| 分类 | 中文名 | 文件数 | 判据 |
|---|---|---|---|
| `unit-geom` | 几何单测 | 11 | 只碰 `geom.js` 及几何工具，不碰 DOM、不开浏览器 |
| `unit-format` | 格式/纯函数单测 | 13 | 导入导出命名、颜色、3MF 解析、状态与刷新契约、关节/会话/布点纯逻辑、默认让位方式守卫 |
| `ui` | 界面契约（浏览器） | 4 | 动效、焦点、播报、语义、窄屏抽屉 |
| `flow` | 用户路径 E2E（浏览器） | 12 | 导入 → 选件 → 切割/布点 → 生成 → 撤销 → 导出 |
| `large` | 大模型/性能 | 3 | 默认不跑，需真实大模型或调试端口 |
| `visual` | 基准截图 | 3 | 由 `visual_check.mjs` 管，不算 `test_*.mjs` |

分类是**显式名单**，不是靠文件名猜。新加 `test_xxx.mjs` 没登记就会落到 `unit-geom` 并打一行 ⚠，提醒补分类——这是故意的：宁可提示，也不让某个文件因为命名"看起来像"就被塞进错档。

## 三、runner 每次输出什么

```
合计：40 个文件（unit-geom 11 / unit-format 13 / ui 4 / flow 12）· 断言 1712 条 · 耗时 318.7s · 全部通过
环境指纹：Edge 156.0.4314.50 · 夹具 0d4a53982128 · 日志 test-logs/2026-12-09_05-47-05/
```

- **环境指纹**：Edge 版本（PowerShell 读 `VersionInfo.ProductVersion`）+ 夹具 sha1（>4 MB 的文件取首尾各 64 KB 采样，避免每次都读 36 MB）。
  「同一套测试在两台机器上一过一挂」时，先比这两串：Edge 换了、模型换了，结论就不可比。
- **日志**：每个测试文件一份 `<name>.log`，加一份 `_summary.txt`，落在 `test-logs/<时间戳>/`，只保留最近 20 次。
- **失败时**：直接打印该文件日志的最后 20 行和相对路径，不用回头翻。
- **清理**：只杀本次自己起的 Edge（按 `dowel-e2e-<pid>-<port>` 标记匹配进程）并删对应 profile，**不动用户自己开的浏览器**。

## 四、视觉基准

```bash
npm run test:visual          # 比对
npm run test:visual:update   # 重建基准（确认改动是对的之后）
```

三个场景：第 3 步两根销钉的画布、关节清单卡、导出抽屉汇总。比对在页面内用 canvas 2D 读两张图算差值：

- 平均通道差 `mean ≤ 1.2` 且 90% 像素差 ≤ 2.0 才算过；
- 失败时把当前图存成 `docs/shots/visual_fail_<name>_current.png`，看得见差在哪；
- 基准和渲染后端绑定，换机器先看 `docs/baseline/README.md` 再决定要不要重建。

## 五、夹具

| 夹具 | 内容 | 用在 |
|---|---|---|
| `testdata/colored_pair.3mf` | 2 件（arm_red / body_dark），16.7 万面，带逐面颜色 | 绝大多数 E2E、smoke |
| `testdata/joint_T.stl`、`part_2/11/13/14.stl` | 单件与真实拆件 | 几何、格式、切割 |
| `testdata/big_perf.stl` | 35.9 MB，性能类 | `large` |

大模型夹具（15 件 / 253 万面）**不在仓库里**，所以 `test_multi_fit_e2e` 只能 SKIP 并明确说明原因，不伪装成通过。

## 六、写测试的固定套路

1. 纯逻辑优先：能在 Node 里断言的，绝不放到浏览器里点。
2. 断言数量要可数：每个 `check()` 一行，最后打印 `X 通过 / Y 失败`。
3. 浏览器测试统一 `import puppeteer from './edge_launch.mjs'` —— Edge 156 的 `msedge.exe` 是启动器，直接 `launch()` 会「Code: 0」失败，这层封装改成「自己起 Edge → 轮询 `/json/version` → connect」。
4. 页面加载后先 `waitForFunction(() => window.__dowel)`，再断言；静态服务必须指向 `dist`（测的是打包产物，不是源码）。
5. 断言要绑真实结果：例如「预览 2 根 → 生成 2 根」，而不是「预览有文字」。

## 七、已知盲区（写在这里，免得以为测过了）

- 视觉基准只比静止帧，动效中间帧没测。
- `large` 类默认不跑，几何主流程出问题时它不会自动报警。
- 真实模型只有 16.7 万面这一套，253 万面 / 15 件的极端场景无夹具。
- 不测打印结果本身：装配三态是几何判定，不等于打出来一定装得上（公差、材料收缩靠试件）。
