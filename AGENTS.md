# Pulse Hub Engineering Guardrails (`AGENTS.md`)

本文件是 `pulse-hub` 仓库的最高工程约束，所有人类开发者与 AI Agent 在本仓库内的架构设计、代码编写、测试与 PR 提交均须严格遵守。

---

## 1. 模块边界与依赖红线

完整分层规范与迁移进度见 [docs/layering.md](./docs/layering.md)。系统按以下 Rust Crate 与前端分层严格解耦，**依赖必须单向流动，禁止越界调用与循环依赖**：

### Rust Workspace（8 Crate 分层）

1. **`hub-contracts`**（见 [docs/layering.md](./docs/layering.md)）
   - 职责：只允许放跨进程/跨边界数据类型（DTO、强类型积木块 `RichBlock`、系统事件 `HubEvent`、MCP 入参结构体，第三轮 `#426`/`#430` 迁移中）、常量、与线格式相关的反序列化/序列化逻辑、对单个值的纯校验（`validate_*`）。
   - 允许依赖：无本仓 crate。
   - **红线**：严禁依赖任何本仓 crate；严禁做 I/O；严禁放置投影、diff、状态构造、列表维护、文案或标题推导等领域行为（已由 `#432` 迁出至所属领域模块，并由 `pnpm contracts:purity-check` 强制校验，见 [docs/layering.md §11.5](./docs/layering.md#115-hub-contracts-只放契约)）。
2. **`widget-pkg`**
   - 职责：卡片包规范（`manifest` / `sources` / `config` / `resolvers` / `package` 导入导出 / 沙箱静态扫描），以及依赖 `WidgetPackage` 的几何工具函数与包装消息（`SandboxVerifyRequest`、`ArtifactSourceReloadResult`）。
   - 允许依赖：`hub-contracts`（严禁重导出其他领域 DTO 或新增其他领域 DTO）。
   - **红线**：开发者插件与 Agent 生成卡片必须 100% 同构；禁止为内置卡片开设规范外特权后门 API；严禁放入其他领域的 DTO、做代码生成或读取系统环境（纯画布几何与唯一落位算法已由 `#400` 统一收口至 `hub-app::canvas_geometry` 与 `CanvasService::place_card`，见 [docs/layering.md §9.3](./docs/layering.md#93-画布几何单一归属)）。
3. **`hub-store`**（见 [docs/layering.md](./docs/layering.md)）
   - 职责：单一 SQLite 连接管理、`PRAGMA user_version` 版本化迁移、按域划分的 Repository。
   - 允许依赖：`hub-contracts`、`widget-pkg`。
   - **红线**：严禁发布事件、调度或编排业务；严禁做领域计算（投影、diff、列表维护等，须由服务计算好后再交给存储；已由 `#432` 收口并由 `pnpm contracts:purity-check` 强制校验，见 [docs/layering.md §11.5](./docs/layering.md#115-hub-contracts-只放契约)）；`PRAGMA table_info` / `ADD COLUMN` 仅允许保留在 `v1` baseline 中，禁止在其他模块或后续迁移中新增探测式迁移。
4. **`core-bus`**
   - 职责：`EventBus`（pub/sub + samples）、Push 网关、Pull / `local_command` / `agent_monitor` 调度、`proxy`、`secrets`、`resolvers`、通知规则引擎。
   - 允许依赖：`hub-store`、`widget-pkg`、`hub-contracts`。
   - **红线**：严禁写死具体业务逻辑（如解析特定天气/股票字段）；严禁直接引入大模型 SDK；严禁绕过 Manifest 权限白名单发起网络请求；严禁出现 `acp` / `artifact` / `hitl` / `analytics` / `search` 领域逻辑，对上层需求一律通过 trait 注入（参照现有 `AcpRouteDeliverer`）；所有 `hub.*` 系统事件只能通过 `bus.publish_hub(HubEvent::...)` 发送，禁止用字符串字面量加 `json!()` 发送 `hub.*` topic（用户/卡片自定义动态 topic 除外；第三轮迁移中，由 `#431` 落地，见 [docs/layering.md §11.3](./docs/layering.md#113-系统事件强类型)）。
5. **`hub-app`**（见 [docs/layering.md](./docs/layering.md)）
   - 职责：非 Agent 域的用例服务：`WidgetService`、`CanvasService`（含 layout / zone / viewport / `canvas_geometry` 与统一 `place_card` 落位）、`SettingsService`、`SecretService` 等。
   - 允许依赖：`core-bus` 及以下。
   - **红线**：严禁依赖 `agent-workspace`；Agent 域对它的需求通过 hook trait 注入。
6. **`agent-workspace`**（见 [docs/layering.md](./docs/layering.md)）
   - 职责：ACP host / pool / observer、`AcpSessionService`、artifact（`live` / `source` / `archive` / `graph` / `rich`）、HITL、`hub_analytics`、`workspace_search`，以及 MCP server（仅作为适配器）。
   - 允许依赖：`hub-app` 及以下。
   - **红线**：严禁绕过 `widget-pkg` 校验直接落盘；严禁 MCP tool 直接访问 store；严禁服务或领域模块 import 适配器模块（`crate::mcp::*`）；`McpServer` 不得持有 `StateStore` 或自行 `Service::new`（见 [docs/layering.md §9.1、§9.4](./docs/layering.md#91-入口适配器从字面纯度升级为语义纯度)）；积木块业务代码禁止 `obj.get("type")` 等手工解析，兼容与归一化仅允许在反序列化与写入边界处理（第三轮迁移中，由 `#426` 落地，见 [docs/layering.md §11.1](./docs/layering.md#111-内容模型强类型)）；未发起对话前严禁预先常驻外部 Agent 进程。
7. **`src-tauri`**（`desktop-shell`）
   - 职责：Tauri IPC 适配、窗口管理（悬浮/置顶/穿透）、托盘、窗口可见性与系统休眠信号、快捷键、更新器，以及唯一组合根（只在 `src-tauri/src/bootstrap.rs` 中完成 `Services` 装配与注入）。
   - 允许依赖：全部。
   - **红线**：严禁在 command 内直接编排业务；严禁在 `bootstrap.rs` 之外另建组合根（见 [docs/layering.md §9.4](./docs/layering.md#94-组合根唯一)）；严禁将明文 Secret 透传给 WebView 或插件脚本；严禁引入无跨平台抽象层的单 OS 硬编码逻辑。
8. **`schema-export`**（bin，见 [docs/layering.md](./docs/layering.md)）
   - 职责：从 `hub-contracts` 和 `widget-pkg` 导出 `schemas/*.json`（导出命令：`cargo run -p schema-export -- schemas`）。
   - 允许依赖：`hub-contracts`、`widget-pkg`。

### 入口适配器规则与唯一组合根（摘要）

> **过渡期说明（第三轮迁移中，见 [docs/layering.md §11–§12](./docs/layering.md#11-第三版增补epic-424)）**：在对应子 issue（`#426`–`#432`）合入前，存量代码允许保持原样，**但任何新增或修改的代码必须严格遵守以下第三轮规则**。

适用于 Tauri command、MCP tool、HTTP handler（详见 [docs/layering.md §2](./docs/layering.md#2-入口适配器规则) 与 [§9.1](./docs/layering.md#91-入口适配器从字面纯度升级为语义纯度)）：
- **语义纯度（只做三件事）**：解析和校验入参 → 调用**单个** `<Domain>Service` 方法 → 映射错误并序列化结果。不得在入口内做内容归一化、state 构造、落位计算或多步编排。
- **MCP 契约单一来源（第三轮迁移中，由 `#430` 落地，见 [docs/layering.md §11.2](./docs/layering.md#112-mcp-契约单一来源)）**：每个 MCP tool 入参类型由 Rust 结构体定义并派生 `Deserialize` 与 `JsonSchema`，`inputSchema` 由 `schemars` 生成，**禁止手写 `json!()` schema**；参数解析统一为 `serde_json::from_value::<XxxArgs>(args)`。
- **系统事件强类型（第三轮迁移中，由 `#431` 落地，见 [docs/layering.md §11.3](./docs/layering.md#113-系统事件强类型)）**：所有 `hub.*` 系统事件在 `hub-contracts` 定义为 `HubEvent` 枚举，发送方只能通过 `bus.publish_hub(HubEvent::...)` 发出，禁止用字符串字面量加 `json!()` 发送 `hub.*` topic（用户/卡片自定义动态 topic 除外）。
- **单向依赖（服务不得反向依赖适配器）**：服务和领域模块严禁 import 适配器模块（`crate::mcp::*`、`src-tauri::commands::*`）；适配器与服务共用的函数或常量须放入领域模块。
- **禁止**在入口直接调用 `bus.store()`、`schedule_widget_sources` / `stop_widget_sources`、`StateStore`、`*Service::new`、业务事件 `publish` 或文件系统副作用。
- **行数预算（不含测试）**：单个 `mcp/tools_*.rs` **≤ 400 行**；单个 `src-tauri/src/commands/*.rs` **≤ 600 行**；`crates/*/src` 下 `*service*.rs` 或 `services/` / `service/` 内单个文件 **≤ 1000 行**（超过须按子用例拆成目录；`acp/pool/**`、`observer.rs`、`host.rs` 列为运行时内部复杂度例外）。
- **读操作同样走服务**，不得以「只是查询」绕过服务层；事件来源 `Origin` 字符串（如 `"ui:install"`、`"mcp:widget_write"`）由入口构造并透传，保持不变。
- **唯一组合根**：组合根只在 `src-tauri/src/bootstrap.rs` 中（服务仅构造一次），通过 `Services` 结构体（`Arc` 集合）注入 `AppContext` 和 `McpServer`；`McpServer` 等适配器不持有 `StateStore`，不自行调用 `Service::new`（测试通过共享夹具 `test_services()` 构造服务）。
- **CI 门禁强制**：`src-tauri/src/commands/**`、`crates/agent-workspace/src/mcp/**`、`crates/core-bus/src/server.rs` 与 `crates/*/src` 服务文件生产代码的入口语义纯度、逆向依赖（`crate::mcp`）及行数预算由门禁命令 `pnpm adapter:check`（`scripts/check-adapter-purity.mjs`）强制校验，严禁回退直连或突破预算。

### 前端运行时与沙箱红线（`features/` & `canvas-runtime`）

- 负责混合画布视口（平移/缩放/吸附/弹簧动效）、底层全局 Canvas、`Schema/SVG` 渲染器、前端双 **Web Worker 沙箱**（承载 `logic` 数据清洗与 `OffscreenCanvas` 渲染）、帧预算熔断及 Agent 工作台 UI。
- **红线**：严禁在主线程 `eval` / `new Function` 执行插件代码；严禁常驻无条件 60fps `requestAnimationFrame` 空转；严禁插件直连外部第三方 API；`@tauri-apps/api/*` 只允许在 `src/platform/` 中出现。

---

## 2. 性能红线（不可回归）

以 macOS（Apple Silicon）与 Windows 11（核显本）为基准，任何 PR 不得导致以下指标超标或劣化超过 10%：

- **内存**：
  - 冷启动空画布常驻内存（RSS）：`≤ 80 MB`
  - 10 张活跃卡片（含 3 张动态 Canvas 卡）：`≤ 180 MB`
  - ACP Agent 外部进程占用：按引擎维护单一共享进程多路复用（会话级 `session/cancel` 不终止共享进程），关闭应用或手动断开连接时释放全部子进程至 `0 MB`；未发起对话前保持 `0 MB`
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

- **Schema-First 与跨 IPC 契约闭环**：所有跨 Rust / TS / MCP / `Widget Package` 的数据结构，以及**所有作为 Tauri command 入参或返回值、MCP 返回值、Bus 事件 payload 被前端使用的类型**，一律由 Rust `serde` + `schemars`（`hub-contracts` / `widget-pkg`）经 `crates/schema-export` 导出唯一 `schemas/*.json` 并自动生成 `src/contracts/**/*.ts`——修改任何契约类型后必须运行 `pnpm contracts:gen`（依次执行 `cargo run -p schema-export -- schemas` 与 `node scripts/generate-contracts.mjs`），严禁前端手写与后端对应的类型或双份定义，严禁手工编辑 `schemas/` / `src/contracts/` 自动生成产物，严禁 `src/` 中出现重名的 `export interface` / `export type`，并通过 `pnpm types:dup-check`、`pnpm schema:check` 与 CI 字段级防漂移门禁校验（见 [docs/layering.md §4](./docs/layering.md#4-契约与前端类型) 与 [§9.2](./docs/layering.md#92-契约所有跨-ipc-的类型都必须生成)）。
  - **第三轮数据契约扩展（第三轮迁移中，见 [docs/layering.md §11.1–§11.3](./docs/layering.md#11-第三版增补epic-424)）**：积木块、MCP 入参、`hub.*` 事件也必须走生成链。**积木块类型必须来自 `@contracts`（`#426`、`#429` 迁移中）**：所有积木块（Rich / Schema blocks，含 `sketch`、`flow`）在 `hub-contracts` 中定义为强类型 `RichBlock`（`#[serde(tag = "type")]`），兼容旧数据与宽松输入仅允许在反序列化逻辑处理、归一化只在写入边界（`DeliverService` / rich patch / graph patch）做一次，前端积木块类型一律来自 `@contracts` 生成产物且渲染代码不再承担容错归一化；MCP tool 入参结构体派生 `Deserialize` 与 `JsonSchema` 生成 `inputSchema`（`#430` 迁移中）；`hub.*` 系统事件由 `HubEvent` 生成前端 topic 常量与按 topic 区分的联合类型，前端 `busHandlers` 按生成类型注册（`#431` 迁移中）。在对应子 issue 合入前，存量代码允许保持原样，**但任何新增或修改的代码必须严格遵守新规则**。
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
    - **前端改动**：本机运行 `pnpm boundaries:check`、`pnpm deps:check`、`pnpm exports:check`、`pnpm types:dup-check`、`pnpm typecheck`、`pnpm lint`、`pnpm schema:check`（仅契约变更时）、`pnpm test`（全量 L1 快速单测）及 `pnpm build`。
    - **Rust 改动**（仅改动涉及 `crates/` 或 `src-tauri/` 时运行，纯前端/文档 PR 无需跑 Rust）：本机运行 `cargo fmt --all -- --check`、`pnpm adapter:check`、`pnpm contracts:purity-check`、`pnpm hub-events:check`、`cargo clippy --workspace --all-targets -- -D warnings` 及受影响 crate 的 `cargo test -p <crate>`（跨 crate 公共契约变更时再跑 `cargo test --workspace`）。
    - **真实浏览器测试**（仅改动涉及前端/UI/画布/沙箱时运行）：本机**只需精准运行本次新增及直接受影响的 `tests/browser/<feature>.test.ts`**（如 `pnpm exec vitest run --config vitest.browser.config.ts tests/browser/<feature>.test.ts`）并完成真实 UI 验收截图，无需在本机串行重跑全量 62+ 浏览器测试。
    - **云端 CI 全量回归**：全量 62+ 浏览器测试 4 分片并行（`--shard=1/4..4/4`）、全 workspace Rust 测试（`cargo test --workspace`）与 macOS/Windows 双平台编译统一由 GitHub Actions PR CI 全绿兜底把关；若 CI 报跨模块失败，再按失败用例在本机精准复现修复。
  - **禁止私自启动 Chrome**：严禁在任何测试文件中重复编写 `spawn(chromeBin, ...)` / `MiniCdpClient` / 临时 `userDataDir` 清理逻辑；所有真实浏览器测试必须放在 `tests/browser/` 并统一复用 `tests/helpers/headlessChrome.ts`（及 `tests/helpers/browserTestHarness.ts`）。
  - **按特性独立新增测试文件（防尾部冲突）**：新增功能或独立缺陷修复的单元/集成/浏览器测试，优先按特性新建独立测试文件（如 `tests/<feature>.test.ts`、`tests/browser/<feature>.test.ts`、`crates/agent-workspace/tests/<feature>.rs`），避免持续向巨型老测试文件（如 `acp_e2e.rs`、`mcp_acp_tools.rs`、`store_tests.rs`、`acp-session-cards.test.ts`）尾部堆叠引发合并冲突；仅在修改既有测试逻辑本身时才编辑原测试文件。
- **模块化放置与分层规范（见 [docs/layering.md §6](./docs/layering.md#6-前端分层) 与 [§9.5](./docs/layering.md#95-前端feature-分层与依赖方向)）**：
  - **前端最终分层（`features/` 规范与 L0–L5 依赖方向）**：`src/` 顶层仅允许 `app/`（组合根）、`platform/`（宿主交互与 `@tauri-apps/api/*` 唯一出口）、`contracts/`（由 `pnpm contracts:gen` 自动生成协议类型）、`shared/`（`ui/`、`hooks/`、`lib/`、`i18n/`、`theme/`）、`features/<domain>/`、`main.tsx` 与 `vite-env.d.ts`，由 `pnpm boundaries:check`、`pnpm deps:check` 与 ESLint 边界规则在本地及 CI 强制校验；每个 feature 内按 `components/`（同名 `.css` 与组件就近存放并由组件自身 import）、`hooks/`、`model/`（纯 TS 无 React/platform 依赖）和对外唯一入口 `index.ts` 分层，禁止跨 feature 直接 import 内部文件，同步禁止向 `src/app/styles.css`、`src/app/App.tsx`、`HybridCanvas.tsx` 堆叠非编排代码。
    - **L0–L5 单向依赖与防循环**（见 [docs/layering.md §9.5](./docs/layering.md#95-前端feature-分层与依赖方向)）：`contracts` / `shared` / `platform` → `L0: canvas` → `L1: widgets` → `L2: artifacts` → `L3: agent` → `L4: notifications / search / hitl / desktop`（同层互不依赖）→ `L5: settings` → `app/`。只允许依赖更低层 feature，同层互不依赖，禁止 feature 级和文件级循环依赖（由 `pnpm deps:check` 与 ESLint 强制拦截）；`platform/` 可以 import `shared/lib`，但 `shared/lib` 中不得有领域逻辑；单 feature 的 `index.ts` 禁止 `export *` 且导出符号数 **≤ 40**（由 `pnpm exports:check` 强制校验）。
    - **预览模式隔离**（见 [docs/layering.md §9.5](./docs/layering.md#95-前端feature-分层与依赖方向)）：预览模式仅存在于 `platform/`（`platform/api` 启动时选择 `tauriTransport` 或 `previewTransport` 模拟 `TAURI_COMMANDS`）。**严禁在 `features/` 和 `app/` 中写 `isTauriRuntime()` 分支或 import `platform/preview`**（由 `pnpm deps:check` 与 ESLint 强制拦截）；演示事件生成（`simulateDemoBusPush`）须归入 `platform/preview`，不得留在 `app/` 层（第三轮迁移中，由 `#427` 迁移）。
    - **落位权威在后端**（第三轮迁移中，由 `#428` 落地，见 [docs/layering.md §11.4](./docs/layering.md#114-落位权威在后端)）：新卡片落位**只由后端** `CanvasService::place_card` 计算，前端通过命令请求落位结果，**前端不得实现落位算法**；前后端都需要的尺寸计算（rendered box / chrome）允许两端各有一份，但必须有由 Rust 生成样例数据（`fixtures/geometry/*.json`）、Rust 与 vitest 各自运行比对的一致性测试（在 `#428` 合入前存量代码允许暂留，新增或修改代码须严格遵守）。
  - **扩展点注册 / 自动发现**：
    - 内置示例卡片须置于 `widgets/<widget-id>/`（含 `manifest.json` 与可选 `catalog.json`）由内置目录注册表自动发现；设置页签须在所属 `settings` 模块新增独立组件并在 `tabRegistry.tsx` 声明注册。
    - **注册式扩展与依赖倒置**（见 [docs/layering.md §9.5](./docs/layering.md#95-前端feature-分层与依赖方向)）：卡片类型通过 `canvas` 的 `registerCardKind` 注册表注册（`canvas` 只认识通用 `CardDescriptor`，由 `app/workspace/` 统一装配）；Bus 事件处理器通过各 feature 导出的 `busHandlers`（`topic → handler`）由 `src/app/busHandlers.ts` 汇总交给 `platform/events` 订阅；低层所需高层能力通过 port 接口与 `WidgetFrameExtension` 插槽依赖倒置并由 `app/` 注入。
  - **Rust 契约与域分层**：`crates/widget-pkg/src/lib.rs` 仅作为模块声明与显式 `pub use` 重导出根，仅保留卡片包规范与依赖 `WidgetPackage` 的几何工具函数（严禁 `pub use ...::*;` 拍平或重导出其他领域 DTO；纯画布几何计算与唯一 `CanvasService::place_card` 落位算法已收口至 `hub-app::canvas_geometry` 与 `CanvasService::place_card`，见 [docs/layering.md §9.3](./docs/layering.md#93-画布几何单一归属)）；跨领域 DTO 按 [docs/layering.md §1](./docs/layering.md#1-目标分层rust) 归入 `hub-contracts`（严禁向 `widget-pkg` 新增其他领域 DTO），`hub-contracts` 只允许放数据类型、常量、线格式反序列化/序列化逻辑及单值纯校验（`validate_*`），领域行为归所属领域模块且 `hub-store` 不做领域计算（已由 `#432` 收口并由 `pnpm contracts:purity-check` 门禁强制校验，见 [docs/layering.md §11.5](./docs/layering.md#115-hub-contracts-只放契约)），Schema 导出统一经由 `crates/schema-export`（`cargo run -p schema-export -- schemas`）。
  - **SQLite 表结构变更铁律**：以后所有 SQLite 表结构变更只能以在 `crates/hub-store/src/migrations.rs` 中新增 `PRAGMA user_version` 版本化迁移的形式提交，禁止再写按列探测式迁移（`PRAGMA table_info` / `ADD COLUMN` 仅允许保留在 `v1` baseline 迁移函数中）。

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
     - 前端改动：`pnpm boundaries:check && pnpm deps:check && pnpm exports:check && pnpm types:dup-check && pnpm typecheck && pnpm lint && pnpm test && pnpm build`（涉及协议/Schema 变更时加跑 `pnpm schema:check`；涉及前端/UI/画布/沙箱时加跑本次新增及直接受影响的 `pnpm exec vitest run --config vitest.browser.config.ts tests/browser/<feature>.test.ts`）。
     - Rust 改动（仅涉及 `crates/` 或 `src-tauri/` 时）：`cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings` 及受影响 crate 的 `cargo test -p <crate>`（跨 crate 公共契约变更时跑 `cargo test --workspace`）。
     - 全量 62+ 浏览器测试 4 分片并行、全 workspace Rust 测试与 macOS/Windows 双平台编译统一由 GitHub Actions PR CI 全绿兜底，无需本地串行重跑全量 `pnpm test:browser`。
   - 验证通过后推送分支并提交 PR，等待人工 Review 合并；未获明确授权不得自行 merge `main`。
   - PR 合入后及时清理对应的本地 worktree。
