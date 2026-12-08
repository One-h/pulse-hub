# Pulse Hub Engineering Guardrails (`AGENTS.md`)

本文件是 `pulse-hub` 仓库的最高工程约束，所有人类开发者与 AI Agent 在本仓库内的架构设计、代码编写、测试与 PR 提交均须严格遵守。

---

## 1. 模块边界与依赖红线

系统划分为 5 个严格解耦的核心模块，**依赖必须单向流动，禁止越界调用与循环依赖**：

1. **`widget-pkg`**（跨前后端共享契约）
   - 负责：`manifest` / `logic` / `view` / `actions` 的唯一规范、JSON Schema 定义、打包/导入/导出与静态校验。
   - **红线**：开发者插件与 Agent 生成卡片必须 100% 同构；禁止为内置卡片开设规范外特权后门 API。
2. **`core-bus`**（Rust：数据总线与代理）
   - 负责：Push 网关（HTTP Webhook / WS / CLI）、声明式 Pull 调度器、Event Bus（`{topic, payload, ts}`）、SQLite 状态持久化、受控网络代理。
   - **红线**：严禁写死具体业务逻辑（如解析特定天气/股票字段）；严禁直接引入大模型 SDK；严禁绕过 Manifest 权限白名单发起网络请求。
3. **`core-protocol`**（Rust：ACP Client + MCP Server）
   - 负责：MCP Server（暴露底座 Tools）与 ACP Client（按需拉起外部 Agent 子进程并在 `session/new` 注入 `mcpServers`）。
   - **红线**：严禁绕过 `widget-pkg` 校验直接落盘；严禁在无对话会话时常驻外部 Agent 进程。
4. **`canvas-runtime`**（TS：混合画布与前端 Worker 沙箱）
   - 负责：混合画布视口（平移/缩放/吸附/弹簧动效）、底层全局 Canvas、`Schema/SVG` 渲染器、前端双 **Web Worker 沙箱**（承载 `logic` 数据清洗与 `OffscreenCanvas` 渲染）及帧预算熔断。
   - **红线**：严禁在主线程 `eval` / `new Function` 执行插件代码；严禁常驻无条件 60fps `requestAnimationFrame` 空转；严禁插件直连外部第三方 API。
5. **`desktop-shell`**（Tauri v2 跨平台壳）
   - 负责：窗口管理（悬浮/置顶/穿透）、托盘、窗口可见性与系统休眠信号。
   - **红线**：严禁将明文 Secret 透传给 WebView 或插件脚本；严禁引入无跨平台抽象层的单 OS 硬编码逻辑。

---

## 2. 性能红线（不可回归）

以 macOS（Apple Silicon）与 Windows 11（核显本）为基准，任何 PR 不得导致以下指标超标或劣化超过 10%：

- **内存**：
  - 冷启动空画布常驻内存（RSS）：`≤ 80 MB`
  - 10 张活跃卡片（含 3 张动态 Canvas 卡）：`≤ 180 MB`
  - ACP Agent 空闲态外部进程内存：`0 MB`（空闲超 10 分钟自动回收）
  - 单个 `Widget Package` 体积上限：`≤ 2 MB`
- **CPU / GPU 与帧率**：
  - 完全静止态（无动画、无数据更新）：**强制 `0 FPS`**，CPU `< 0.5%`，GPU `0%`。
  - 窗口隐藏 / 遮挡 / 锁屏：自动冻结 Canvas 动画为静态 `ImageBitmap`，非关键 Pull 降频或暂停，CPU `< 0.5%`。
  - 前台活跃 Canvas 卡片单帧预算：`≤ 8 ms`；连续 3 帧 `> 8 ms` 降档至 `30fps`，`> 16 ms` 降档至 `15fps`；Worker 心跳超时 `> 500 ms` 强制 `worker.terminate()` 熔断。
  - 并发活跃 Canvas Worker 上限：默认 `5` 个，超出自动快照冻结离屏/最久未交互卡片。
- **延迟**：
  - 冷启动至首屏可交互：`≤ 1.2 s`
  - Push 到达底座 → 前端卡片首帧更新（P95）：`≤ 50 ms`
  - `logic` Worker 单次 `onEvent` 执行超时：`≤ 50 ms`

---

## 3. 安全与沙箱铁律

1. **默认零权限（Deny-by-Default）**：插件 `logic` 与 `view` 默认无网络、无本地文件、无 Shell、无剪贴板权限。
2. **声明式网络白名单与内网策略**：
   - 所有 Pull URL 与 Action Webhook 必须在 `manifest.json` 的 `permissions.network` 精确声明目标主机（禁止 `*` 通配符），安装时由用户显式确认。
   - **内网段全部放开**（`localhost`、`127.0.0.0/8`、`::1`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16` 在 Manifest 声明后即由 Rust 底座代理放行）。
   - 默认拦截云主机元数据地址（`169.254.169.254`）。
3. **密钥隔离**：API Key / Token 使用 AES-256-GCM 加密存入本地 SQLite（主密钥单独存放于本地受限权限密钥文件，免系统密钥链频繁弹窗），仅由 Rust 代理层在发请求时按模板注入 Header；前端与插件脚本永远不可见明文 Secret（前端仅可读写密钥名，不可回读明文）。
4. **双前端 Worker 沙箱 + CSP**：
   - `view`（Canvas）跑在 `Web Worker + OffscreenCanvas`，遮蔽 `fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`、`importScripts`。
   - `logic` 跑在前端无 I/O Web Worker，带 50ms 超时熔断与原型链冻结。
   - WebView 强制启用严格 CSP，仅允许连接本地底座 `127.0.0.1`。
5. **本地服务鉴权与 ACP 权限确认**：
   - 本地 Push Server 与 MCP Server 默认仅绑定 `127.0.0.1` + Bearer Token 鉴权。
   - ACP Agent 请求高敏变更（新增网络域名权限、删除卡片、触发写操作 Webhook）必须走 ACP 权限确认由用户批准。

---

## 4. 开发与校验规则

- **Schema-First**：跨 Rust / TS / MCP / `Widget Package` 的数据结构由 Rust `serde` + `schemars` 生成唯一 JSON Schema 与 TS 类型，禁止手工维护双份定义。
- **零警告静态检查**：
  - Rust：`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`；业务代码禁止随意 `.unwrap()` / `.expect()`。
  - TypeScript：`strict: true`，禁止新增 `any` 与无注释 `@ts-ignore`。
- **日志脱敏**：统一使用 `tracing` 结构化日志，严禁输出 Secret、Authorization Header 或未脱敏的敏感 Payload。
- **AI 产物零豁免**：Agent 通过 MCP 生成或修改的卡片代码必须通过与人工插件完全一致的 Schema 校验、静态扫描与沙箱试跑。
- **UI 文案与信息分层铁律**：所有前端页面、内置卡片（`widgets/*`）、设置项与错误提示必须严格遵守 [docs/ui-copy-guidelines.md](./docs/ui-copy-guidelines.md)——默认关闭「开发者模式」下零内部黑话、零平铺说明书、零调试角标（`0 FPS` / 引擎名 / `com.pulsehub.*` / `--ph-*` 等），原始后端报错禁止直接暴露为 Toast 主文案，新增技术诊断信息须接入开发者模式门控与显隐单测。
- **测试门禁与分层规范（本机精准快测 + 云端 CI 全量回归）**：所有改动必须按 [CONTRIBUTING.md](./CONTRIBUTING.md) 补齐对应层级的 L1–L3 测试并通过 CI（安全检查、零警告、L1–L3 覆盖与 PR 视觉截图要求不降级）：
  - **Tier 1 快速单测（`pnpm test`，`tests/*.test.ts`）**：仅运行确定性单元测试与 Node Worker 沙箱测试，严禁直接拉起 Chrome 进程。
  - **Tier 2 真实浏览器冒烟（`pnpm test:browser`，`tests/browser/*.test.ts`）**：仅用于 `OffscreenCanvas` + Web Worker、`<iframe sandbox="allow-scripts">` 隔离、真实 CSS `pointer-events` / 画布拖拽等 jsdom 无法模拟的能力，串行复用单一共享无头 Chrome 实例。
  - **本机快速门禁（Fast Local Gate）与云端 CI 全量兜底**：
    - **前端改动**：本机运行 `pnpm typecheck`、`pnpm lint`、`pnpm schema:check`（仅契约变更时）、`pnpm test`（全量 L1 快速单测）及 `pnpm build`。
    - **Rust 改动**（仅改动涉及 `crates/` 或 `src-tauri/` 时运行，纯前端/文档 PR 无需跑 Rust）：本机运行 `cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets -- -D warnings` 及受影响 crate 的 `cargo test -p <crate>`（跨 crate 公共契约变更时再跑 `cargo test --workspace`）。
    - **真实浏览器测试**（仅改动涉及前端/UI/画布/沙箱时运行）：本机**只需精准运行本次新增及直接受影响的 `tests/browser/<feature>.test.ts`**（如 `pnpm exec vitest run --config vitest.browser.config.ts tests/browser/<feature>.test.ts`）并完成真实 UI 验收截图，无需在本机串行重跑全量 62+ 浏览器测试。
    - **云端 CI 全量回归**：全量 62+ 浏览器测试 4 分片并行（`--shard=1/4..4/4`）、全 workspace Rust 测试（`cargo test --workspace`）与 macOS/Windows 双平台编译统一由 GitHub Actions PR CI 全绿兜底把关；若 CI 报跨模块失败，再按失败用例在本机精准复现修复。
  - **禁止私自启动 Chrome**：严禁在任何测试文件中重复编写 `spawn(chromeBin, ...)` / `MiniCdpClient` / 临时 `userDataDir` 清理逻辑；所有真实浏览器测试必须放在 `tests/browser/` 并统一复用 `tests/helpers/headlessChrome.ts`（及 `tests/helpers/browserTestHarness.ts`）。
  - **按特性独立新增测试文件（防尾部冲突）**：新增功能或独立缺陷修复的单元/集成/浏览器测试，优先按特性新建独立测试文件（如 `tests/<feature>.test.ts`、`tests/browser/<feature>.test.ts`、`crates/core-protocol/tests/<feature>.rs`），避免持续向巨型老测试文件（如 `acp_e2e.rs`、`mcp_acp_tools.rs`、`store_tests.rs`、`acp-session-cards.test.ts`）尾部堆叠引发合并冲突；仅在修改既有测试逻辑本身时才编辑原测试文件。
- **模块化放置规范（防热点冲突）**：
  - **样式隔离**：禁止向 `src/styles.css` 追加业务样式；新功能须创建独立的 `src/styles/<feature>.css` 并由所属组件直接 `import`（核心基础样式已拆分至 `src/styles/*.css`）。
  - **前端 Hook 与组件边界**：`src/App.tsx` 与 `src/components/HybridCanvas.tsx` 仅保留顶层编排；新增领域状态、手势或副作用须抽离为独立 `src/hooks/use<Domain>.ts` 与专注子组件。
  - **扩展点注册 / 自动发现**：新增内置示例卡片须置于 `widgets/<widget-id>/`（含 `manifest.json` 与可选 `catalog.json`）由 `src/widgets/builtinCatalog.ts` 自动发现；新增设置页签须在 `src/components/settings/` 新增独立组件并在 `tabRegistry.tsx` 声明注册。
  - **多语言与协议契约按域放置**：新增 UI 文案与类型须按业务域放入 `src/i18n/types/<domain>.ts` 与 `src/i18n/locales/{zh-CN,en-US}/<domain>.ts`（保持 `src/i18n/{types,zh-CN,en-US}.ts` 为薄聚合入口）；新增前端协议类型须按子域放入 `src/generated/protocol/{widget,canvas,desktop,notifications,hitl,acp}.ts`（保持 `src/generated/protocol.ts` 仅作重导出根）。
  - **Rust 契约分层**：`crates/widget-pkg/src/lib.rs` 仅作为模块声明与 `pub use` 重导出根；新领域模型与校验逻辑须按域放入 `manifest.rs`、`sources.rs`、`layout.rs`、`desktop.rs`、`package.rs`、`config.rs`、`hitl.rs` 或 `error.rs`。

---

## 5. Issue 驱动迭代与 PR 视觉交付规则

本仓库采用 **GitHub Issue 驱动开发**，所有新需求与 Bug 修复均须遵守以下强制流程：

1. **一 Issue 一独立 Worktree 与缓存复用**：
   - 严禁在主 checkout（`runtimes/pulse-hub`）直接开发，严禁将多个 Issue 混入同一个分支。
   - 领取 Issue `#<id>` 后，必须基于最新 `origin/main` 创建独立 worktree 与分支：
     - 路径：`runtimes/worktrees/pulse-hub/issue-<id>-<slug>`
     - 分支：`feat/issue-<id>-<slug>` 或 `fix/issue-<id>-<slug>`（文档/工程治理可用 `docs/` 或 `chore/`）
   - **新建 Worktree 缓存复用（避免重复拉包与从零编译 300+ crate）**：
     - **Node 依赖快装**：优先运行 `node scripts/prepare-worktree.mjs`（支持 `--dry-run` 只读预览）或直接执行 `pnpm install --frozen-lockfile --prefer-offline`，命中本机 pnpm 全局 store 硬链接（2–5 秒离线完成）。
     - **Rust 编译缓存复用**：推荐启用 `sccache`（多 worktree 并发编译零锁冲突且共享全部 crate 缓存），或配置共享 `CARGO_TARGET_DIR`（适合低并发场景复用编译产物，避免单 worktree 3–7 GB 磁盘膨胀）；详见 [CONTRIBUTING.md](./CONTRIBUTING.md#worktree-依赖与-rust-编译缓存复用)。
2. **真实 E2E 与 UI 验收（禁止只靠单测交差）**：
   - 涉及交互、渲染、动画、主题、布局或卡片展示的改动，必须在本地真实启动应用或浏览器完成视觉与交互验收，确保 0 控制台报错、功能真实可用。
   - 涉及 ACP / MCP / Push / Pull / `local_command` 的改动，必须跑通真实端到端测试。
3. **PR 强制附带视觉证据与 Issue 关联（严禁提交截图进 Git）**：
   - PR 正文必须包含 `Closes #<id>`。
   - **凡涉及 UI、样式、动效或卡片渲染的 PR，必须在 PR 描述中附带真实截图、GIF 或录屏视频**，否则视为未完成验收、禁止合入。
   - **严禁将临时 PR 验收截图、GIF 或录屏提交进任何代码分支或 `main`**（禁止提交 `docs/pr-evidence/` 或临时媒体文件到仓库）：
     - **Agent / CLI 方式（需 `gh v2.106+`）**：将截图或录屏输出到临时目录或已忽略目录（如 `test-results/issue-<id>-<desc>.png`），通过原生 `gh pr create` / `edit` / `comment` 的 `--attach <file>#<alt>` 上传至 GitHub `user-attachments`（单次最多 50 个附件；若 PR 正文已引用对应相对路径如 `![说明](./test-results/issue-<id>-<desc>.png)`，会自动重写为托管链接，未在正文引用的附件会自动追加至末尾）：
       ```bash
       # 创建 PR 时直接附带截图/视频（正文内引用 ./test-results/xxx.png 会自动重写）
       gh pr create --body-file pr.md --attach './test-results/issue-<id>-<desc>.png#说明'
       # 或给已有 PR 补充截图
       gh pr edit <pr-number> --attach './test-results/issue-<id>-<desc>.png#说明'
       gh pr comment <pr-number> --attach './test-results/issue-<id>-<desc>.png#说明'
       ```
     - **人工网页方式**：直接在 GitHub 网页端编辑 PR 时拖拽上传（由 GitHub `user-attachments` 托管，同样不进入 Git 历史）。
   - 纯后端 / 协议 / 规则 PR 需附带关键测试或运行输出证据。
4. **交接与合入边界**：
   - **提 PR 前二次同步最新 `origin/main` 并执行本机快速门禁（Fast Local Gate）**：执行 `gh pr create` 前必须先运行 `git fetch origin && git merge origin/main`，解决可能的新增冲突并按改动范围复跑本机快速门禁，避免 PR 一提交即冲突：
     - 前端改动：`pnpm typecheck && pnpm lint && pnpm test && pnpm build`（涉及协议/Schema 变更时加跑 `pnpm schema:check`；涉及前端/UI/画布/沙箱时加跑本次新增及直接受影响的 `pnpm exec vitest run --config vitest.browser.config.ts tests/browser/<feature>.test.ts`）。
     - Rust 改动（仅涉及 `crates/` 或 `src-tauri/` 时）：`cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings` 及受影响 crate 的 `cargo test -p <crate>`（跨 crate 公共契约变更时跑 `cargo test --workspace`）。
     - 全量 62+ 浏览器测试 4 分片并行、全 workspace Rust 测试与 macOS/Windows 双平台编译统一由 GitHub Actions PR CI 全绿兜底，无需本地串行重跑全量 `pnpm test:browser`。
   - 验证通过后推送分支并提交 PR，等待人工 Review 合并；未获明确授权不得自行 merge `main`。
   - PR 合入后及时清理对应的本地 worktree。
