# 发布预检报告 v2.27.1

> 生成时间：2026-12-09 06:29:57 ｜ 模式：快速（跳过全量） ｜ 总耗时 62.3 s
> 本报告由 `node preflight.mjs` 生成；只代表本机结果，不替代 CI。

## 结果

| 步骤 | 结果 | 耗时 | 说明 |
|---|---|---|---|
| 构建（版本注入） | ✅ 通过 | 0.3 s | bundle 2.53 MB · sha256 9579815a982a |
| 快测（unit-geom + unit-format） | ✅ 通过 | 40.9 s | 合计：24 个文件（unit-geom 11 / unit-format 13）· 断言 1073 条 · 耗时 40.6s · 全部通过 |
| 干净副本构建一致性 | ✅ 通过 | 0.6 s | 依赖路径规范化后一致 |
| 真实模型 smoke（导入→生成→导出 3MF） | ✅ 通过 | 11.2 s | 通过 |
| 打发布包（便携 + 源码） | ✅ 通过 | 2.5 s | 发布包已生成于 release/ · SHA256SUMS.txt 已更新（未提交、未推送、未建 tag） |
| 便携包解压启动校验 | ✅ 通过 | 6.8 s | PASS  11 通过 / 0 失败 |

## 关键数字

- 快测：合计：24 个文件（unit-geom 11 / unit-format 13）· 断言 1073 条 · 耗时 40.6s · 全部通过
- 全量：（本次跳过，发布前必须补跑 `npm run test:all`）
- bundle：2.53 MB · sha256 9579815a982a79090cc7208a13656b294c30e99a7e0e9e9785251e80128b9db5
- 便携包：786 KB · sha256 b17fcf23047350174517fcc606a5be1a9579f663ce8ae4adb87c87948e32845c
- 源码包：906 KB · sha256 97e3521e4da8bb93bc71a388f31b48c4b485f2adf249859f39701a19054c3ce2
- 便携包启动：PASS  11 通过 / 0 失败

## 还没做的（发布时才做）

- [ ] `git add -A && git commit`（本轮只改本地，未提交）
- [ ] `git tag v2.27.1` 并推送
- [ ] GitHub Release 上传两个 zip 与 `release/SHA256SUMS.txt`
- [ ] 官网/README 下载链接指向新包（当前仍指 v2.5.0）

## 回滚

1. 下载物留在 release 目录，旧版 zip 不删；出问题时把 README 下载链接指回上一版即可。
2. 若已打 tag：`git tag -d v2.27.1` + `git push origin :refs/tags/v2.27.1`，并删除对应 Release。
3. 构建产物可随时用同一份源码 `npm run build` 重建（预检已验证两次构建哈希一致）。
