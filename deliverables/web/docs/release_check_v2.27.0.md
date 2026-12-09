# 发布预检报告 v2.27.0

> 生成时间：2026-12-09 05:51:49 ｜ 模式：完整 ｜ 总耗时 321.4 s
> 本报告由 `node preflight.mjs` 生成；只代表本机结果，不替代 CI。

## 结果

| 步骤 | 结果 | 耗时 | 说明 |
|---|---|---|---|
| 构建（版本注入） | ✅ 通过 | 0.3 s | bundle 2.53 MB · sha256 81bfe2040bcc |
| 快测（unit-geom + unit-format） | ✅ 通过 | 36.5 s | 合计：23 个文件（unit-geom 11 / unit-format 12）· 断言 1063 条 · 耗时 36.4s · 全部通过 |
| 全量（含浏览器） | ✅ 通过 | 258.7 s | 合计：39 个文件（unit-geom 11 / unit-format 12 / ui 4 / flow 12）· 断言 1699 条 · 耗时 258.1s · 全部通过 |
| 干净副本构建一致性 | ✅ 通过 | 0.9 s | 依赖路径规范化后一致 |
| 真实模型 smoke（导入→生成→导出 3MF） | ✅ 通过 | 12.6 s | 通过 |
| 打发布包（便携 + 源码） | ✅ 通过 | 4.6 s | 发布包已生成于 release/ · SHA256SUMS.txt 已更新（未提交、未推送、未建 tag） |
| 便携包解压启动校验 | ✅ 通过 | 7.8 s | PASS  11 通过 / 0 失败 |

## 关键数字

- 快测：合计：23 个文件（unit-geom 11 / unit-format 12）· 断言 1063 条 · 耗时 36.4s · 全部通过
- 全量：合计：39 个文件（unit-geom 11 / unit-format 12 / ui 4 / flow 12）· 断言 1699 条 · 耗时 258.1s · 全部通过
- bundle：2.53 MB · sha256 81bfe2040bccf1d2360cebf555b9994d55602b0e97d6f8e17a4f9b9cf434550d
- 便携包：787 KB · sha256 0649c8218721d3dfb98d220d8a7b455714231d9a6cc2ebba3c9c678fae7ccdc4
- 源码包：905 KB · sha256 5eb8b24a06679119c228d7365258fdcc6708e80a32fc13c005dfdfb4022b4fb3
- 便携包启动：PASS  11 通过 / 0 失败

## 还没做的（发布时才做）

- [ ] `git add -A && git commit`（本轮只改本地，未提交）
- [ ] `git tag v2.27.0` 并推送
- [ ] GitHub Release 上传两个 zip 与 `release/SHA256SUMS.txt`
- [ ] 官网/README 下载链接指向新包（当前仍指 v2.5.0）

## 回滚

1. 下载物留在 release 目录，旧版 zip 不删；出问题时把 README 下载链接指回上一版即可。
2. 若已打 tag：`git tag -d v2.27.0` + `git push origin :refs/tags/v2.27.0`，并删除对应 Release。
3. 构建产物可随时用同一份源码 `npm run build` 重建（预检已验证两次构建哈希一致）。
