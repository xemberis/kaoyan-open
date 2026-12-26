# 心理学考研工具开源版（kaoyan-open · v0.1.1）

软件源码采用 **MIT** 许可（见 `LICENSE`）。**MIT 仅授权源代码本身，不包含项目名称、标识及官方在线服务品牌授权；任何第三方再分发或打包版本不得以官方名义宣传。** 内容包按包独立管理许可、来源与使用权（见 `CONTENT-LICENSE.md`）。本仓库为完全离线优先的本地学习引擎，不依赖任何私有目录，不包含政治资产，默认关闭联网与外部模型调用。

## 在本机运行（Windows / macOS / Linux）

安装 Node.js 24（含 npm），从 GitHub 下载或克隆源码，在仓库根目录执行：

```sh
npm ci
npm run build
npm start
```

浏览器打开 <http://127.0.0.1:3120>。这是本地服务，不是公共在线站点；保持启动终端打开，使用结束后在同一终端按 Ctrl+C 停止。若端口被占用，请先确认是谁在使用，不要结束不认识的进程。支持通过浏览器地址栏安装为桌面应用。

## 五包清洁架构与内容包（V2.5 M1 完整开源信度版 · v0.1.x）

- `apps/web`：Next.js 16 + React 19 本地前台（RSC-First 首屏直出 + 模块化原生 CSS `@layer` + 本地自托管 KaTeX 公式排版 + `Ctrl/⌘+K` 离线 FTS5 检索与 `?` 快捷键指南 + 四主入口「今天、学习、练习、复盘」+ 单列「扫码核对」「全局工具」+ A4 物理分印页 + 本地 CSRF/Zod 安全层）。
- `packages/app-core`：无头应用服务层（Today / Study / Practice / Review / Search / PrintQr / Tools 7 大服务，纯只读复盘、修订链待核计数与复测去重）。
- `packages/kernel-schema`：SQLite（WAL + 外键 + `PRAGMA user_version` v1→v2 事务迁移 + FTS5 密封隔离索引 + 测试隔离库门禁）、草稿防丢与采分点个人提醒、勘误升级 Diff 预览、UUID v4 幂等与 409 冲突双版留存、`stableStringify` 备份恢复与一键导出 Markdown（`.md`）。
- `packages/scheduler-engine`：纯函数 FSRS-5/6 兼容 DSR 底座（M/D/I/P + `[+144h, +240h)` 密封变式复测 + `explainMasteryTrail` + 考期前置拉回 + 轻松日 + 非密封任务负载均衡 + 减压与撤销）。
- `packages/print-qr`：ISO/IEC 18004 修复版离线 QR 生成器（8 掩码惩罚优选 + 4 模块标准静区 + `jsqr` 真解码回环验收）与离线摄像头/本地图片扫码定位。
- `packages/byok-client`：默认关闭的单轮 BYOK 客户端（`validateByokEndpoint` 安全校验、主流服务商与本机 Ollama/LM Studio 预设、连通测试、Prompt 检视、Token/费用预估与本机密钥管理）。
- `content-packs/psych-312-reliability`：正式「信度」全章原创内容包（CC-BY-SA-4.0，8 大核心模块、8 道原创首练、11 道未见密封变式、8 道节末微检，总计 27 题及 46 条逐点量规）。

## 内容包热插拔接入说明

后续新增合规内容包时无需修改引擎代码：
1. 将符合 `ContentPackManifest` 契约的内容包目录放入 `content-packs/<pack_id>/`。
2. 运行 `npm.cmd run checksums`（macOS/Linux 运行 `npm run checksums`）同步真实计数与 SHA-256。
3. 在「全局工具 → 内容包管理」点击 **扫描内容包目录**（或上传 `.json` 并先查看勘误升级差异预览）。

## 独立干净复现与验收命令

```powershell
npm.cmd ci
npm.cmd run checksums
npm.cmd run typecheck
npm.cmd test
npm.cmd run hygiene-audit
npm.cmd run export-verify
npm.cmd run build
npm.cmd run test:e2e
```
