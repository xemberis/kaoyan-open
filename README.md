# 心理学考研工具开源版（kaoyan-open · v0.1.2）

软件源码采用 **MIT** 许可（见 `LICENSE`）。**MIT 仅授权源代码本身，不包含项目名称、标识及官方在线服务品牌授权；任何第三方再分发或打包版本不得以官方名义宣传。** 内容包按包独立管理许可、来源与使用权（见 `CONTENT-LICENSE.md`）。本仓库为完全离线优先的本地学习引擎，不依赖任何私有目录，不包含政治资产，默认关闭联网与外部模型调用。

## 一键打开（Windows / macOS / Linux）

- **Windows**：双击 `start.bat` 自动在 `http://127.0.0.1:3120` 启动本地生产服务并打开浏览器；运行 `stop.bat`（核验 `logs/server.pid`）安全停服。
- **macOS / Linux**：在项目目录运行 `bash start.sh` 启动服务，运行 `bash stop.sh` 停止服务。
- 支持通过浏览器地址栏一键安装为桌面应用（Web App Manifest）。

## 五包清洁架构与内容包（V2.5 M1 完整开源信度版 · v0.1.x）

- `apps/web`：Next.js 16 + React 19 本地前台（RSC-First 首屏直出 + 模块化原生 CSS `@layer` + 本地自托管 KaTeX 公式排版 + `Ctrl/⌘+K` 离线 FTS5 检索与 `?` 快捷键指南 + 四主入口「今天、学习、练习、复盘」+ 单列「扫码核对」「全局工具」+ A4 物理分印页 + 本地 CSRF/Zod 安全层）。
- `packages/app-core`：无头应用服务层（Today / Study / Practice / Review / Search / PrintQr / Tools / Vocab 8 大服务，纯只读复盘、修订链待核计数、复测去重与可选英语词卡独立队列）。
- `packages/kernel-schema`：SQLite（WAL + 外键 + `PRAGMA user_version` v1→v3 事务迁移 + FTS5 密封隔离索引 + 测试隔离库门禁）、草稿防丢与采分点个人提醒、勘误升级 Diff 预览、UUID v4 幂等与 409 冲突双版留存、`stableStringify` 备份恢复与一键导出 Markdown（`.md`）。
- `packages/scheduler-engine`：纯函数 FSRS-5/6 兼容 DSR 底座（M/D/I/P + `[+144h, +240h)` 密封变式复测 + `explainMasteryTrail` + 考期前置拉回 + 轻松日 + 非密封任务负载均衡 + 减压与撤销）。
- `packages/print-qr`：ISO/IEC 18004 修复版离线 QR 生成器（8 掩码惩罚优选 + 4 模块标准静区 + `jsqr` 真解码回环验收）与离线摄像头/本地图片扫码定位。
- `packages/byok-client`：默认关闭的单轮 BYOK 客户端（`validateByokEndpoint` 安全校验、主流服务商与本机 Ollama/LM Studio 预设、连通测试、Prompt 检视、Token/费用预估、密钥零泄漏、**12 条心理学防幻觉 + 统计克制 + 无焦虑确定性核验引擎 (`guard-v0.1`)** 与 **312 四科 16 专题免笔记按主题出题引擎**）。
- `content-packs/psych-312-reliability`：正式「信度」全章原创内容包（CC-BY-SA-4.0，8 大核心模块、8 道原创首练、11 道未见密封变式、8 道节末微检，总计 27 题及 46 条逐点量规）。
- `optional-packs/english-vocab-5544`：可选考研英语核心 5,544 词扩展包（字段级版权清洗：4,447 条原创例句保留、1,097 条受限来源例句清空），在 `/vocab` 独立词卡工作台一键验签挂载，使用独立每日队列与上限，不修改专业课主观题掌握度。

## 内容包热插拔接入与多包并存说明

后续新增合规内容包时无需修改引擎代码（支持多内容包并存：学习页自动按包分组与动态生成逻辑地图，练习中心、小模考、复盘与 A4 导出均支持按包或跨包筛选，跨包整卷导出自动切换 `KYOPEN2B` 统一离线核对码）：
1. 将符合 `ContentPackManifest` 契约的内容包目录放入 `content-packs/<pack_id>/`。
2. 运行 `npm.cmd run checksums`（macOS/Linux 运行 `npm run checksums`）同步真实计数与 SHA-256。
3. 在「全局工具 → 内容包管理」点击 **扫描内容包目录**（或上传 `.json` 并先查看勘误升级差异预览）。

题包校验包含标准及自定义清单字段。若自制扩展包因旧工具遗漏字段而校验失败，请先核对原件与扩展字段，再在自己的制作副本上重新运行校验生成命令。

## Windows 绿色免安装便携包（零 Node 安装门槛）

```powershell
npm.cmd run package:portable
npm.cmd run test:portable
```

构建产物输出至 `dist-portable/kaoyan-open-portable-win64/`（传 `--zip` 可同步打包 `.zip`），内置与原生 SQLite ABI 严格匹配的 `runtime/node.exe`、独立生产服务、`content-packs/`、`start.bat`、`stop.bat` 与 `self-check.bat` 一键离线自检。解压后双击 `start.bat` 即可零安装运行，所有用户数据保存在便携包目录内的 `data-local/`。

打包会先核对独立服务的构建号和前端静态资源，在同一输出目录的暂存区完成文件和校验清单，再替换成品。启用 `--zip` 时，压缩成功后才替换目录与 ZIP。已有输出含学习数据或日志时，先把该目录完整移到另一处保留，再重新打包。打包器会拒绝指向复制范围之外或私有文件的链接。

在首次打开便携包前运行 `npm.cmd run test:portable`。检查要求便携清单、包内构建号和当前源码构建输出相符，并在系统临时目录中新建副本测试。如果输出已有学习数据、日志或来自其他构建，请保留原包并重新打包。

便携包的 `self-check.bat` 会核对 `PORTABLE_SHA256SUMS.txt` 中列出的运行文件和发布资料，包括构建号、前端与服务端分块、SQLite 原生模块。若报告文件缺失或校验不一致，请重新解压完整便携包。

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

## 独立干净复现记录（M1 实测基线）

- **验证环境**：Windows 11 + Node.js v24.x（内置便携运行时同步打包同 ABI `node.exe`）
- **9 项全量门禁结果（全部退出码 `0`）**：
  - `npm.cmd run package:portable` / `npm.cmd run test:portable`：清空 `PATH` 隔离启动、离线 SQLite+FTS5 与内容包/可选词卡包 SHA-256 自检通过
  - `npm.cmd run build` / `npm.cmd run checksums`：Next.js 16 生产构建通过，`SHA256SUMS.txt` 全量生成
  - `npm.cmd run typecheck` / `npm.cmd test`：TypeScript 零报错，全量单元与安全/隔离测试通过
  - `npm.cmd run hygiene-audit` / `npm.cmd run export-verify`：0 违规项，备份导出与隔离恢复实体/版本/账本/墓碑一致
  - `npm.cmd run test:e2e`：18 项浏览器端到端验收全过（覆盖断网学习、换题复测、多包 `KYOPEN2B`、可选 5,544 词卡、免笔记按主题出题、12 条 AI 防幻觉核查及 6 视口零溢出）
- **校验和核对**：Windows 可用 `Get-FileHash <文件路径> -Algorithm SHA256` 对照根目录 `SHA256SUMS.txt`；macOS/Linux 可执行 `shasum -a 256 -c SHA256SUMS.txt`。
