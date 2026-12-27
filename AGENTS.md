# Pulse Hub 工程规则

本文件是全仓最高工程约束。所有开发者与 Agent 在设计、实现、测试和提交 PR 时都必须遵守本文件。依赖只向下流动，禁止越界调用和循环依赖。

## 目录与必读规则

- 修改 `crates/` 或 `src-tauri/` 前先读 [Rust 八个 crate 的职责、依赖与适配器规则](crates/AGENTS.md)。`src-tauri/` 是桌面壳和唯一组合根。
- **改动任何 `src/` 文件前，必须先读 [`src/features/AGENTS.md`](src/features/AGENTS.md)**。规则覆盖整个 TypeScript 前端，包括画布、Agent 工作台、宿主交互和 Worker 沙箱。
- `widgets/<widget-id>/` 存放自动发现的内置示例卡片，必含 `manifest.json`，可附 `catalog.json`。`schemas/` 和 `src/contracts/` 是生成物，`fixtures/` 是双端比对样例。
- `tests/` 存放前端与集成测试，`scripts/` 提供生成与门禁工具。详见[现行分层规范](docs/layering.md)、[演进历史](docs/layering-history.md)和[贡献指南](CONTRIBUTING.md)。

## 变更权限

| Allowed（可直接做） | Require Approval（先获批准） | Never（禁止） |
| --- | --- | --- |
| 单个 crate 或单个前端 feature 内的实现、对应单测与门禁检查 | 调整 crate 间依赖关系 | 绕过或削弱 `pnpm boundaries:check`、`pnpm contracts:purity-check` 或 `pnpm schema:check` |
| | 变更 `crates/hub-contracts` 公共 DTO 或事件协议 | 在 v1 baseline 之外新增 `PRAGMA table_info` 或 `ADD COLUMN` 探测式迁移 |
| | 在 `crates/hub-store` 新增 `PRAGMA user_version` 迁移版本 | |

## 跨端契约与几何

- 跨 Rust、TS、MCP、Widget Package 的结构，包括 Tauri command 入参和返回值、MCP 返回值及前端消费的 Bus payload，统一在 `hub-contracts` 或 `widget-pkg` 用 Rust `serde` + `schemars` 定义。
- `crates/schema-export` 导出唯一的 `schemas/*.json`，再生成 `src/contracts/**/*.ts`。禁止手改生成物、手写前后端双份类型或在 `src/` 重名声明 `export interface` / `export type`。CI 必须校验字段漂移。
- Rich / Schema 积木块（含 `sketch`、`flow`）统一用 `hub-contracts` 的 `RichBlock`（`#[serde(tag = "type")]`）。只在反序列化与写入边界兼容、归一化一次，业务代码禁止用 `obj.get("type")` 等手工解析。
- 前端积木块类型只取自 `@contracts`。`coerceRichBlocks` 与 Rust 反序列化共用 `fixtures/rich-blocks/`，冲突以 Rust 为准。
- `hub.*` 系统事件统一定义为 `hub-contracts` 的 `HubEvent`，只能用 `bus.publish_hub(HubEvent::...)` 发送，禁用字符串加 `json!()`。用户或卡片自定义动态 topic 除外。前端 topic 常量与按 topic 区分的联合类型由枚举生成。
- 新卡片只由后端 `CanvasService::place_card` 落位。双端可各算 rendered box / chrome 尺寸，但须由 Rust 生成 `fixtures/geometry/*.json`，Rust 与 Vitest 分别比对。

## 安全与用户界面

- 插件 `logic` 和 `view` 默认无网络、文件、Shell 或剪贴板权限。禁止插件直连第三方 API。内置卡片无特权。Agent 生成的卡片必须与开发者插件完全同构。通过 MCP 生成或修改的卡片须与人工插件通过相同的 Schema 校验、静态扫描和沙箱试跑。
- Pull URL 与 Action Webhook 必须在 `manifest.json` 的 `permissions.network` 精确声明主机，禁止 `*`，安装时由用户显式确认。
- Rust 代理放行已声明的 `localhost`、`127.0.0.0/8`、`::1`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`，默认拦截云元数据地址 `169.254.169.254`。
- API Key / Token 用 AES-256-GCM 加密存入本地 SQLite，主密钥另存于本地受限权限文件。仅 Rust 代理在请求时按模板注入 Header。前端只读写密钥名，WebView 和插件脚本永远不可见明文。
- 统一用 `tracing` 记录结构化日志，禁止输出 Secret、Authorization Header 或未脱敏的敏感 payload。
- WebView 强制严格 CSP，仅连接本地底座 `127.0.0.1`。本地 Push 与 MCP Server 默认仅绑定 `127.0.0.1` 并校验 Bearer Token。
- ACP Agent 新增网络域名权限、删除卡片、触发写操作 Webhook 等高敏变更，必须通过 ACP 权限确认取得用户批准。
- 所有页面、内置卡片、设置与错误提示遵守 [UI 文案规范](docs/ui-copy-guidelines.md)。默认关闭开发者模式，禁止内部黑话、平铺说明书和调试角标。原始后端报错不得作 Toast 主文案。新增诊断信息须受开发者模式控制并补显隐单测。

## 性能预算

以 Apple Silicon macOS 和 Windows 11 核显本为基准，任何 PR 都不得超标或劣化超过 10%。

| 场景 | 硬限制与处置 |
| --- | --- |
| 冷启动与容量 | 空画布常驻 RSS ≤ 80 MB，首屏可交互 ≤ 1.2 s。10 张活跃卡（含 3 张动态 Canvas）≤ 180 MB。单个 Widget Package ≤ 2 MB。 |
| ACP 外部进程 | 对话前 0 MB。每引擎单进程共享，`session/cancel` 不终止共享进程。关闭应用或手动断开时释放全部子进程至 0 MB。 |
| 无动画、无更新 | 0 FPS，CPU < 0.5%，GPU 0%。 |
| 隐藏、遮挡或锁屏 | Canvas 动画冻结为静态 `ImageBitmap`，非关键 Pull 降频或暂停，CPU < 0.5%。 |
| 前台活跃 Canvas | 单帧 ≤ 8 ms。连续 3 帧 > 8 ms 降至 30fps，> 16 ms 降至 15fps。Worker 心跳超时 > 500 ms 强制 `worker.terminate()`。 |
| 并发与延迟 | 活跃 Canvas Worker 默认上限 5，超限自动快照冻结离屏或最久未交互卡片。Push 到达底座至卡片首帧更新 P95 ≤ 50 ms。`logic` Worker 单次 `onEvent` ≤ 50 ms。 |

## 本机门禁（Fast Local Gate）

按改动范围叠加执行，静态检查零警告。按 [CONTRIBUTING.md](CONTRIBUTING.md) 补齐对应 L1–L3 测试，不得降低安全、覆盖或视觉验收要求。

- 文档改动运行 `pnpm docs:links-check`。纯文档或纯前端无需跑 Rust。
- 前端运行 `pnpm boundaries:check`、`pnpm deps:check`、`pnpm exports:check`、`pnpm types:dup-check`、`pnpm typecheck`、`pnpm lint`、`pnpm test` 和 `pnpm build`。
- Rust（`crates/` 或 `src-tauri/`）运行 `cargo fmt --all -- --check`、`pnpm adapter:check`、`pnpm contracts:purity-check`、`pnpm hub-events:check`、`cargo clippy --workspace --all-targets -- -D warnings` 和受影响的 `cargo test -p <crate>`。跨 crate 公共契约变更再跑 `cargo test --workspace`。
- 修改契约后先跑 `pnpm contracts:gen`（依次执行 `cargo run -p schema-export -- schemas` 与 `node scripts/generate-contracts.mjs`），再跑 `pnpm types:dup-check`、`pnpm schema:check`。跨端契约变更同步跑 `cargo test`。
- Tier 1 的 `pnpm test` 全跑 `tests/*.test.ts` 中的确定性单测与 Node Worker 沙箱测试，禁止拉起 Chrome。
- Tier 2 的 `pnpm test:browser` 仅覆盖 jsdom 无法模拟的能力，如 OffscreenCanvas + Worker、`<iframe sandbox="allow-scripts">` 隔离、CSS pointer-events 与画布拖拽。
- 真实浏览器测试只放 `tests/browser/*.test.ts`，通过 `tests/helpers/headlessChrome.ts` 和 `tests/helpers/browserTestHarness.ts` 串行复用单一无头 Chrome。禁止自行启动 Chrome 或重复实现 `spawn`、`MiniCdpClient`、临时 `userDataDir` 清理。
- 前端、UI、画布或沙箱改动，本机只跑新增和直接受影响的 `pnpm exec vitest run --config vitest.browser.config.ts tests/browser/<feature>.test.ts` 并完成真实 UI 截图验收。
- 新功能与独立修复优先按特性新建单元、集成和浏览器测试文件，避免向巨型旧文件尾部追加。仅修改已有测试逻辑时才编辑原测试文件。

## Issue 与 PR

1. 新需求和 Bug 修复由 GitHub Issue 驱动。一 Issue 一分支一 worktree，禁止混入其他 Issue 或直接在 `runtimes/pulse-hub` 开发。
2. 从最新 `origin/main` 创建 `runtimes/worktrees/pulse-hub/issue-<id>-<slug>`，分支用 `feat/issue-<id>-<slug>` 或 `fix/issue-<id>-<slug>`，文档和治理可用 `docs/` 或 `chore/`。
3. 优先用 `node scripts/prepare-worktree.mjs`（支持 `--dry-run`）或 `pnpm install --frozen-lockfile --prefer-offline` 复用缓存。Rust 推荐 `sccache`，低并发可共享 `CARGO_TARGET_DIR`。
4. 交互、渲染、动画、主题、布局或卡片展示改动必须在本地应用或浏览器实测视觉与交互，确保可用且控制台零报错。ACP、MCP、Push、Pull 或 `local_command` 改动必须跑通真实 E2E。
5. 提 PR 前执行 `git fetch origin && git merge origin/main`，解决冲突并按范围复跑本机门禁。通过后推送并用 `gh pr create` 提交，正文必须含 `Closes #<id>`。纯后端、协议、规则或文档 PR 附关键测试或运行输出。
6. UI、样式、动效或卡片渲染 PR 正文必须有真实截图、GIF 或录屏，否则禁止合入。临时媒体放临时或忽略目录，禁止提交到任何分支（含 `main`），也不得放入 `docs/pr-evidence/`。
7. 用 GitHub 网页拖拽上传，或用 gh v2.106+ 的 `gh pr create`、`edit`、`comment` 配合 `--attach '<file>#<alt>'` 上传至 `user-attachments`。单次最多 50 个，正文相对路径自动改写，未引用的附件追加至末尾。
8. GitHub Actions PR CI 必须全绿。全量 62+ 浏览器测试分四片并行（`--shard=1/4..4/4`）、`cargo test --workspace` 和 macOS/Windows 双平台编译由 CI 按范围执行。本机无需串行重跑全量浏览器测试，跨模块失败按用例复现修复。
9. 等待人工 Review 和合并。未经明确授权不得自行合入 `main`。合入后及时清理对应本地 worktree。
