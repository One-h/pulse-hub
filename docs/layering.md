# Pulse Hub 分层架构规范

> 本文档是 Pulse Hub 架构分层与依赖边界的**现行唯一准绳**，定义 Rust Workspace 与前端 `src/` 的分层职责、入口适配器、用例服务、契约生成链、存储迁移、画布几何、前端运行时边界及 CI 门禁。
> 所有代码编写与架构演进均须严格遵守本文档，并与 [AGENTS.md](../AGENTS.md)、[docs/architecture.md](./architecture.md) 保持同步。演进历史见 [layering-history.md](./layering-history.md)。

---

## 1. Crate 分层与职责

Rust Workspace 由 8 个 Crate 组成，依赖必须单向流动，严禁越界调用或循环依赖：

```mermaid
flowchart BT
  C["hub-contracts\n跨边界 DTO / 积木块 / 事件 / 纯校验"]
  W["widget-pkg\n卡片包规范"]
  S["hub-store\nSQLite / 迁移 / Repository"]
  K["core-bus\n总线内核"]
  APP["hub-app\n非 Agent 域用例服务"]
  A["agent-workspace\nACP / Artifact / HITL / 检索 / MCP"]
  T["src-tauri\nIPC 适配 + 桌面壳"]
  X["schema-export（bin）"]
  W --> C
  S --> C
  S --> W
  K --> S
  APP --> K
  A --> APP
  T --> A
  X --> C
  X --> W
```

| Crate | 职责（只做这些） | 允许依赖的本仓 crate | 明确禁止 |
|---|---|---|---|
| `hub-contracts` | 只允许放跨进程/跨边界数据类型（DTO、强类型积木块 `RichBlock`、系统事件 `HubEvent`、MCP 入参结构体）、常量、与线格式相关的反序列化/序列化逻辑、对单个值的纯校验（`validate_*` / `is_*` / `default_*`） | 无 | 依赖任何本仓 crate；做 I/O；放置投影、diff、状态构造、列表维护、文案或标题推导等领域行为（由 `pnpm contracts:purity-check` 强制校验） |
| `widget-pkg` | 卡片包规范：`manifest` / `sources` / `config` / `resolvers` / `package` 导入导出 / 沙箱静态扫描；以及依赖 `WidgetPackage` 的几何工具函数与包装消息（`SandboxVerifyRequest`、`ArtifactSourceReloadResult`） | `hub-contracts` | 放入或重导出其他领域 DTO；代码生成；读取系统环境；为内置卡片开设规范外特权后门；存放通用画布落位或纯画布几何算法 |
| `hub-store` | 单一 SQLite 连接管理、`PRAGMA user_version` 版本化迁移、按域划分的 Repository | `hub-contracts`、`widget-pkg` | 发布事件、调度、业务编排；领域计算（投影、diff、列表维护等由服务计算好后再交给存储，由 `pnpm contracts:purity-check` 强制校验） |
| `core-bus` | `EventBus`（pub/sub + samples）、Push 网关、Pull / `local_command` / `agent_monitor` 调度、`proxy`、`secrets`、`resolvers`、通知规则引擎 | `hub-store`、`widget-pkg`、`hub-contracts` | 写死具体业务逻辑；直接引入大模型 SDK；绕过 Manifest 权限白名单发请求；出现 `acp` / `artifact` / `hitl` / `analytics` / `search` 领域逻辑（对上层需求一律通过 trait 注入，如 `AcpRouteDeliverer`）；用字符串字面量加 `json!()` 发送 `hub.*` 系统事件 |
| `hub-app` | 非 Agent 域的用例服务：`WidgetService`、`CanvasService`（含 layout / zone / viewport / `canvas_geometry` 与统一 `place_card` 落位）、`SettingsService`、`SecretService`、`SharedResolverService` 等 | `core-bus` 及以下 | 依赖 `agent-workspace`；Agent 域对它的需求通过 hook trait 注入（如 `CanvasDeletionHook`、`WidgetLifecycleHook`） |
| `agent-workspace` | ACP host / pool / observer、`AcpSessionService`、artifact（`live` / `source` / `archive` / `graph` / `rich`）、`DeliverService`、HITL、`hub_analytics`、`workspace_search`，以及 MCP server（仅作为适配器） | `hub-app` 及以下 | 绕过 `widget-pkg` 校验直接落盘；MCP tool 直接访问 store；服务/领域模块 import 适配器模块（`crate::mcp::*`）；`McpServer` 持有 `StateStore` 或自行构造服务；未发起对话前常驻外部 Agent 进程 |
| `src-tauri` | Tauri IPC 适配、窗口 / 托盘 / 快捷键 / 更新器、唯一组合根（仅在 `src-tauri/src/bootstrap.rs` 中完成 `Services` 装配与注入） | 全部 | command 内直接编排业务；在 `bootstrap.rs` 之外另建组合根；透传明文 Secret 给 WebView 或插件；无跨平台抽象层的单 OS 硬编码 |
| `schema-export`（bin） | 从 `hub-contracts` 和 `widget-pkg` 导出 `schemas/*.json`（`cargo run -p schema-export -- schemas`） | `hub-contracts`、`widget-pkg` | — |

---

## 2. 入口适配器

适用于 **Tauri command**（`src-tauri/src/commands/**`）、**MCP tool**（`crates/agent-workspace/src/mcp/**`）与 **HTTP handler**（如 `crates/core-bus/src/server.rs`）：

1. **语义纯度（只做三件事）**：解析和校验入参 → 调用**单个** `<Domain>Service` 方法 → 映射错误并序列化结果。严禁在入口内做内容归一化、state 构造、落位计算或多步编排。
2. **禁止直连底座与副作用**：严禁直接调用 `bus.store()`、`schedule_widget_sources`、`stop_widget_sources`、`StateStore`、`*Service::new`、`has_custom_*` / `rebuild_default_*`、业务事件 `publish`，以及绕过服务层直接产生文件系统副作用。
3. **单向依赖（禁止逆向依赖适配器）**：服务与领域模块严禁 import 适配器模块（`crate::mcp::*`、`src-tauri::commands::*`）；适配器与服务共用的函数或常量必须下沉至领域模块。
4. **读操作同样走服务**：例如 `WidgetService::list_with_state`，不得以「只是查询」为由绕过服务层直接读库。
5. **事件来源标记透传**：`Origin` 字符串（如 `"ui:install"`、`"mcp:widget_write"`）由入口构造并透传给服务，保持不变。
6. **行数预算（不含测试）**：
   - 单个 `crates/agent-workspace/src/mcp/tools_*.rs` **≤ 400 行**；
   - 单个 `src-tauri/src/commands/*.rs` **≤ 600 行**；
   - `crates/*/src` 下 `*service*.rs` 或 `services/` / `service/` 目录内单个文件 **≤ 1000 行**（超过须按子用例拆分为目录；`crates/agent-workspace/src/acp/pool/**`、`crates/agent-workspace/src/acp/pool/observer.rs`、`crates/agent-workspace/src/acp/host.rs` 列为运行时内部复杂度例外）。
7. **门禁约束**：入口语义纯度、逆向依赖与行数预算由 `pnpm adapter:check`（`scripts/check-adapter-purity.mjs`）在本地与 CI 强制校验。

---

## 3. 用例服务与组合根

### 3.1 用例服务规范

- **命名与强类型签名**：命名为 `<Domain>Service`，方法名即用例名（如 `install` / `delete` / `rename` / `auto_layout`）。入参使用强类型 `struct`（避免传 `serde_json::Value`）；错误使用领域错误类型（`thiserror`），由入口映射为 `String` 或 `McpError`。
- **单一闭环实现**：同一用例只保留一份实现，按「校验 → 持久化 → 文件副作用 → 调度 → 发布事件」的固定顺序在服务内收口，各入口不得自行增删步骤。
- **对外契约稳定**：事件名、payload、MCP tool 名与参数、Tauri command 名与参数保持稳定，前端与外部 Agent 不感知内部重组。
- **跨域协作通过 hook trait 完成**：例如 `hub-app` 中的 `CanvasService::delete` 需要终止该画布上的 ACP 会话时，通过 `CanvasDeletionHook` 调用，由 `agent-workspace` 实现并在组合根注入。

### 3.2 唯一组合根

- 服务**只在** `src-tauri/src/bootstrap.rs` 中构造一次，通过 `Services` 结构体（`Arc` 集合）统一注入 `AppContext` 和 `McpServer`。
- `McpServer` 等适配器不持有 `StateStore`，也不得自行调用 `*Service::new`。
- 测试统一通过共享夹具 `test_services()`（`crates/agent-workspace/tests/common/`）构造服务。

---

## 4. 契约与生成链

### 4.1 唯一真相链与防漂移

- **唯一生成链**：Rust 类型（`hub-contracts` / `widget-pkg`）→ `crates/schema-export`（`cargo run -p schema-export -- schemas`）→ `schemas/*.json` → `node scripts/generate-contracts.mjs` → `src/contracts/**/*.ts`。修改任何契约后必须运行 `pnpm contracts:gen`。
- **禁止手改生成物**：严禁手工编辑 `schemas/` 与 `src/contracts/` 自动生成产物；`pnpm schema:check` 与 CI 会重新执行生成链并要求 `git diff --exit-code -- schemas src/contracts` 为空。
- **严格隔离手写类型**：前端专用手写类型不得放入 `src/contracts/`；前端**禁止**手写与后端对应的类型，`src/` 中严禁出现重名的 `export interface` 或 `export type`，由 `pnpm types:dup-check`（`scripts/check-duplicate-exports.mjs`）强制校验。
- **`hub-contracts` 纯度约束**：`hub-contracts` 只允许放数据类型、常量、线格式相关的反序列化/序列化逻辑（`serde_helpers`）及单值纯校验函数（`validate_*`、`is_*`、`default_*` 及 `scripts/check-contracts-purity.mjs` 中的显式纯函数白名单）。投影、diff、状态构造、列表维护、文案或标题推导等领域行为必须归属对应领域模块（`agent-workspace` 的 `graph` / `rich` / `acp` 等），由 `pnpm contracts:purity-check` 强制校验。

### 4.2 IPC DTO

- 所有作为 **Tauri command 入参或返回值、MCP 返回值、Bus 事件 payload** 被前端使用的类型，一律定义在 `hub-contracts` 中（如 `ipc` 模块或对应领域模块），派生 `Serialize` / `Deserialize` 与 `JsonSchema`，经生成链输出到 `src/contracts/*.ts`。

### 4.3 积木块（`RichBlock`）与双端一致性边界

- **强类型定义**：所有积木块（Rich / Schema blocks，含 `sketch`、`flow`）在 `crates/hub-contracts/src/blocks/` 中定义为强类型枚举 `RichBlock`（`#[serde(tag = "type")]`）及各自结构体。
- **单一写入归一化**：兼容旧数据和宽松输入的唯一位置是反序列化逻辑（serde `alias` / 自定义 `Deserialize` / `TryFrom<Value>`），业务代码严禁出现 `obj.get("type")` 等手工解析；归一化只在写入边界（`DeliverService` / rich patch / graph patch）执行一次。
- **前端契约与渲染分工**：前端积木块类型一律来自 `@contracts` 自动生成产物，具体积木块渲染组件不再承担容错归一化。
- **前端摄入边界容错保留与共用一致性样例**：`src/features/widgets/renderers/coerceRichBlocks.ts` 保留在渲染前的统一摄入边界，用于承接不经过 Rust `DeliverService` / `RichBlock` serde 写入路径的数据源，包括：
  1. 前端 `logic.js` Web Worker 沙箱输出（`widgetsBusHandlers['*']` / `refreshWidgetsForLocale` 直接写入 `widgetRuntimeStore` 并经 `saveWidgetState` 以非强类型 JSON 落库）；
  2. 活体卡片 `buildLiveLogicJs` 透传外部 HTTP/WS Push（`POST /api/v1/push/{topic}`）的 `payload.blocks`；
  3. `crates/core-bus/src/bus/actions.rs::backfill_ai_action_result` 的非契约 JSON 回填；
  4. 浏览器预览模式（`src/platform/preview/previewWorkspaceHandlers.ts`）；
  5. 规范化之前的历史 `widget_states` 存量数据。
- 前端 `coerceRichBlocks` 与 Rust `RichBlock` 反序列化由共用样例目录 `fixtures/rich-blocks/` 联合约束（分别由 `crates/hub-contracts/tests/rich_blocks_conformance.rs` 与 `tests/rich-blocks-conformance.test.ts` 验证）；双端规则如有冲突，**一律以 Rust `RichBlock` 为准**。

### 4.4 MCP 入参契约

- 每个 MCP tool 的入参类型由 `crates/agent-workspace/src/mcp/args` 中的 Rust 结构体定义并派生 `Deserialize` 与 `JsonSchema`。
- tool 的 `inputSchema` 统一由 `schemars` 生成，**禁止手写 `json!()` schema**；参数解析统一为 `serde_json::from_value::<XxxArgs>(args)`。
- 全部 29 个 MCP tool 的 `inputSchema` 由 `crates/agent-workspace/tests/mcp_tool_schema_snapshots.rs` 进行快照回归校验。

### 4.5 系统事件（`HubEvent`）

- 所有 `hub.*` 系统事件在 `crates/hub-contracts/src/events.rs` 中定义为强类型枚举 `HubEvent`（变体对应 topic，字段对应 payload）。
- 发送方只能通过 `bus.publish_hub(HubEvent::...)` 发出，严禁在业务生产代码中使用 `"hub.*"` 字符串字面量加 `json!()` 发送系统事件（由 `pnpm hub-events:check` 在 Rust 与 TS 侧强制校验）。
- 前端 topic 常量与按 topic 区分的联合类型（`HubTopic`、`HubEvent`、`HubBusEvent<T>`、`HubBusEventHandler<T>`）由生成链自动输出至 `src/contracts/events.ts`，前端 `busHandlers` 按生成类型注册。
- 用户或卡片自定义的数据 topic（Push / Pull 源，如 `system.pulse`、`ci.build`）仍为动态字符串，不受 `HubEvent` 枚举限制。

### 4.6 共享常量

- 跨前后端共用的几何、布局、主题前缀、限制阈值与桌面默认值等常量在 Rust 契约中定义，经 `crates/schema-export` 导出为 `schemas/constants.json`，并由 `scripts/generate-contracts.mjs` 自动生成到 `src/contracts/constants.ts`，禁止两端分别硬编码。

---

## 5. 存储与迁移

- **单库与按域 Repository**：`hub-store` 维持单一 SQLite 连接（现有 `Mutex<Connection>` 语义），内部分域提供 Repository：`widgets`、`canvases`（layouts / zones / viewports）、`notifications`、`secrets`、`shared_resolvers`、`acp_sessions`（含 timeline）、`artifacts`（graph / rich）、`analytics`、`search`、`hitl`（另含脱敏模块 `redaction`）。
- **版本化迁移**：所有 SQLite 表结构或存量数据迁移必须在 `crates/hub-store/src/migrations.rs` 中通过 `PRAGMA user_version` 有序列表（`MIGRATIONS`）递增推进。`v1` baseline 负责兼容接管已有用户库（不丢数据、不重建表）；`PRAGMA table_info` 与 `ADD COLUMN` 探测式迁移**仅允许保留在 `v1` baseline 中**，后续迁移及其他模块严禁新增探测式迁移。
- **不做领域计算**：`hub-store` 只负责持久化与查询，严禁发布事件、调度任务，也严禁执行投影、diff、`recent cwd` 列表维护或 `project_*` / `compute_*` / `build_*` / `derive_*` / `summarize_*` 等领域计算（由 `pnpm contracts:purity-check` 强制校验）；所有衍生状态必须由服务计算好后再交由存储落盘。

---

## 6. 画布几何与落位

- **纯几何单一归属**：所有纯画布几何计算统一集中于 `crates/hub-app/src/canvas_geometry/`（含 `chrome`、`auto_layout`、`slot`），覆盖 outer rendered box、chrome 高度、不重叠槽位搜索、子卡落位、归档恢复布局与自动排布（`grid` / `masonry` / `focus`）。`widget-pkg` 仅保留依赖 `WidgetPackage` 的布局工具函数（`crates/widget-pkg/src/layout.rs`）。
- **落位权威在后端**：`CanvasService::place_card` 是全仓库唯一的卡片落位算法入口——导入卡片、交付产物、创建 ACP 会话卡与恢复布局均须调用它。前端通过后端命令请求落位结果，**严禁在前端实现落位算法**。
- **双端尺寸计算一致性门禁**：前后端共同使用的尺寸计算（rendered box / chrome）允许各自保留一份纯计算实现，但必须通过由 Rust 生成的标准样例（`fixtures/geometry/rendered-boxes.json`、`fixtures/geometry/place-card-scenarios.json`）在 Rust（`crates/hub-app/tests/geometry_consistency.rs`）与前端（`tests/geometry-consistency.test.ts`）各自运行并逐项比对。

---

## 7. 前端分层

### 7.1 顶层目录结构

```text
src/
├── app/          # 组合根：App.tsx、providers、appCoordinator、busHandlers、useBusEvents、HUD 外壳、workspace/ 跨 feature 装配
├── platform/     # 宿主交互唯一出口：api/<domain>.ts（类型化 Transport）、events/（Bus WS + Tauri listen + busRegistry）、runtime.ts、preview/（previewTransport mock 运行时）
├── contracts/    # 自动生成的协议类型与跨边界常量（由 pnpm contracts:gen 生成）
├── shared/       # ui/（含 settings-kit/）、hooks/、lib/（纯领域无关工具）、config/（仅应用级配置模型）、i18n/、theme/（仅 tokens 与主题）
├── features/
│   ├── canvas/  widgets/  artifacts/  agent/
│   ├── notifications/  hitl/  search/  desktop/  settings/
├── main.tsx
└── vite-env.d.ts
```

- `src/` 顶层仅允许上述目录与入口文件，由 `pnpm boundaries:check` 强制校验。
- 路径别名 `@app/*`、`@features/*`、`@shared/*`、`@platform/*`、`@contracts/*` 须在 `tsconfig.json`、`vite.config.ts` 与 `vitest.config.ts` 中保持一致。
- 新增 Vite Worker 的 `new URL(..., import.meta.url)` 引用须指向对应 feature 内的最终路径。

### 7.2 L0–L5 单向依赖与防循环

```text
app/                         组合根：工作区装配、注册所有卡片类型和事件处理器、注入端口实现
  ↑
settings                     L5：聚合各 feature 提供的设置页
  ↑
notifications · search · hitl · desktop      L4：外围功能，同层之间互不依赖
  ↑
agent                        L3
  ↑
artifacts                    L2
  ↑
widgets                      L1
  ↑
canvas                       L0：画布引擎 + 卡片类型注册表 + 通用舞台，不依赖任何 feature
  ↑
platform · shared · contracts
```

| 层 | 可以 import | 明确禁止 |
|---|---|---|
| `app/` | 任意（`platform/preview` 除外） | `platform/preview`、直接调用 `isTauriRuntime()`、绕过 feature `index.ts` 导入内部文件、直接发起网络请求（`fetch` / `WebSocket` / `XMLHttpRequest`） |
| `features/<x>/` | `shared`、`platform`（不含 `platform/preview`）、`contracts`；**仅限更低层的** `features/<y>/index.ts` | 同层或更高层的 `features`、任何 feature 内部文件、`app/`、`platform/preview`、`isTauriRuntime()`、`@tauri-apps/api/*`、直接发起网络请求 |
| `platform/` | `contracts`、`shared` | `features`、`app` |
| `shared/` | `contracts` | `features`、`platform`、`app`；领域逻辑进入 `shared/lib` 或 `shared/config` |
| `contracts/` | 仅内部生成文件互相引用 | `shared`、`platform`、`features`、`app` |

- **防循环与 barrel-only**：严禁 feature 级与文件级循环依赖（由 `pnpm deps:check` 使用 TypeScript AST + Tarjan SCC 强制校验）；跨 feature 及 `app/ → features/` 引用只能通过目标 feature 的 `index.ts`。
- **feature 内部结构与导出预算**：每个 feature 按 `components/`（同名 `.css` 与组件就近存放并由组件自身 import）、`hooks/`、`model/`（纯 TS，不依赖 React 与 `platform`）与唯一出口 `index.ts` 组织；`index.ts` 禁止 `export *` 且导出符号数 **≤ 40**（由 `pnpm exports:check` 强制校验），辅助工具按语义收口为命名空间对象（如 `canvasGeometry`、`canvasShortcuts`、`widgetStores`、`widgetPorts`、`widgetSandbox`、`widgetSchemaHelpers`、`widgetHelpers`、`artifactHelpers`、`agentHelpers`）。

### 7.3 注册式扩展、端口与插槽

- **卡片类型注册表**：`src/features/canvas/`（L0）仅认识通用 `CardDescriptor` 与 `CardKindDefinition` 注册表（`registerCardKind`），提供通用画布引擎与舞台 `CanvasStage`。`widgets`、`artifacts`、`agent` 各自导出 `register*CardKinds()`，声明识别、测量、分区边界、minimap、语义摘要、渲染、脉冲路由与叠加层，由 `src/app/workspace/registerWorkspaceCardKinds.ts` 在启动时统一注册。跨 feature 的工作区装配（`CanvasWorkspace`、`HybridCanvas`、`BottomDock`、`useCanvasState`、`useWidgetLayouts` 等）统一放置在 `src/app/workspace/`。
- **端口与框架插槽（依赖倒置）**：
  - `src/features/widgets/`（L1）在 `frame/frameExtensions.ts` 定义 `WidgetFrameExtension` 与 `registerWidgetFrameExtension`（头部徽标、工具栏动作、副标题栏、内容区覆写、底部栏、导出项、语义摘要等），并在 `model/widgetPorts.ts` 定义 `WidgetAgentPort`、`WidgetNotificationPort`、`PackageApprovalDescriber`、`StandaloneSketchVideoExporter`；
  - `src/features/artifacts/`（L2）在 `model/sessionPort.ts` 定义 `ArtifactSessionPort`；
  - 高层 feature（`agent`、`artifacts`、`notifications`）各自导出扩展与端口实现，由 `src/app/workspace/registerWorkspaceExtensions.ts` 在启动时统一注入。
- **注册式 Bus 事件处理器**：`@platform/events`（`busRegistry.ts`）提供通用的主题匹配与分发（`matchesBusTopicPattern`、`sortRegisteredBusHandlers`、`dispatchRegisteredBusEvent`）；各 feature 导出 `busHandlers`（`topic → handler`），`src/app/busHandlers.ts` 按显式顺序汇总（非 `hub.*` 最近主题缓存 `order: 10` → `artifacts` 信号预采集 `order: 20` → `hub.*` 领域系统处理器 `order: 30` → `*` 脉冲与卡片沙箱分发 `order: 100`），`src/app/useBusEvents.ts` 仅负责 hook 状态、订阅汇总、去重与生命周期管理。

### 7.4 Transport、预览隔离与 `shared/` 规则

- **Transport 与 `@tauri-apps/api/*` 隔离**：`src/platform/` 是宿主交互（`@tauri-apps/api/*`）与外部网络通信（HTTP `fetch`、`WebSocket` 等）的**唯一出口**。`src/platform/api/` 在启动时选择 `tauriTransport` 或 `previewTransport`（实现相同的 `TAURI_COMMANDS` 命令表，同时承载演示事件发射如 `simulateDemoBusPush`）。
- **禁止 `app/` 与 `features/` 直连网络及环境分支**：`src/app/` 与 `src/features/` 严禁直接调用 `fetch`、`window/globalThis/self.fetch`、`new WebSocket(...)` 或 `new XMLHttpRequest()`（包括测试推送等能力，统一经 `@platform/api` 调用后端 `bus_send_test_push`），也严禁出现 `isTauriRuntime()` 分支或 import `platform/preview`。由 `eslint.config.js`（`tests/eslint-network-boundary.test.ts` 验证）与 `pnpm deps:check` 双重拦截。
- **`shared/` 规则**：`shared/lib/` 只放领域无关的纯工具（不得出现领域逻辑）；`shared/config/` 只放应用级配置模型（与桌面设置一一对应的默认值和规范化函数，如 `desktopSettings.ts`）；`platform/` 可 import `shared/lib` 与 `contracts/`，但 `shared/` 不可反向依赖 `platform/`。

---

## 8. 门禁一览表

所有门禁以 [package.json](../package.json) 与 [.github/workflows/ci.yml](../.github/workflows/ci.yml) 为准，本地快测与云端 CI 共同保证分层与契约边界不可回归：

| 门禁名称 | 命令 | 脚本 / 执行器 | CI Job | 校验内容 |
|---|---|---|---|---|
| 顶层目录边界检查 | `pnpm boundaries:check` | `scripts/check-src-boundaries.mjs` | `web-check` | 校验 `src/` 顶层目录白名单及 9 个 feature 的 `index.ts` 入口 |
| 前端依赖与环检查 | `pnpm deps:check` | `scripts/check-frontend-deps.mjs` | `web-check` | 校验 L0–L5 单向依赖、barrel-only、Tarjan SCC 无环、以及 `isTauriRuntime`/`platform/preview`/`@tauri-apps/api` 隔离 |
| Feature 导出预算检查 | `pnpm exports:check` | `scripts/check-feature-exports.mjs` | `web-check` | 校验每个 feature `index.ts` 禁止 `export *` 且导出符号数 ≤ 40 |
| 前端重名类型检查 | `pnpm types:dup-check` | `scripts/check-duplicate-exports.mjs` | `web-check` | 禁止 `src/` 内出现重名 `export interface` / `export type` |
| TypeScript 严格检查 | `pnpm typecheck` | `tsc --noEmit` | `web-check` | TypeScript `strict: true` 全量类型检查 |
| ESLint 架构与网络边界 | `pnpm lint` | `eslint src tests scripts`（`eslint.config.js`） | `web-check` | 禁止 `any`/无注释 `@ts-ignore`；强制 L0–L5 边界、`@tauri-apps/api`/`isTauriRuntime`/`platform/preview` 隔离，以及 `app/` 与 `features/` 禁止直连 `fetch`/`WebSocket`/`XMLHttpRequest` |
| 入口适配器纯度与预算 | `pnpm adapter:check` | `scripts/check-adapter-purity.mjs` | `rust-check`, `web-check` | 检查 Tauri command / MCP tool / HTTP handler 语义纯度、禁止服务逆向依赖 `crate::mcp`、强制 MCP/Command/Service 文件行数预算 |
| 契约与存储纯度检查 | `pnpm contracts:purity-check` | `scripts/check-contracts-purity.mjs` | `rust-check`, `web-check` | 校验 `hub-contracts` 仅保留契约与纯校验函数；禁止 `hub-store` 包含领域计算函数 |
| 系统事件强类型门禁 | `pnpm hub-events:check` | `scripts/check-hub-events.mjs`（`rust-check` 带 `--rust-only`） | `rust-check`, `web-check` | 禁止在 `crates/hub-contracts/src/events.rs` 与 `src/contracts/` 之外出现 `"hub.*"` 字面量 |
| Schema 与 TS 契约防漂移 | `pnpm schema:check` | `scripts/check-schema-sync.mjs` + `git diff --exit-code -- schemas src/contracts` | `web-check` | 重新运行 `schema-export` 与 `generate-contracts.mjs`，验证提交产物与 Rust 类型零漂移 |
| Rust 格式检查 | `cargo fmt --all -- --check` | `rustfmt` | `rust-check` | Rust 全工作区格式化检查 |
| Rust Clippy 零警告 | `cargo clippy --workspace --all-targets -- -D warnings` | `clippy` | `rust-check` | Rust 全工作区与测试目标零警告静态检查 |
| Rust 单元与一致性测试 | `cargo test --workspace` | `cargo test` | `rust-check` | 全量 Rust L1/L3 测试，含几何一致性（`crates/hub-app/tests/geometry_consistency.rs`）、积木块一致性（`crates/hub-contracts/tests/rich_blocks_conformance.rs`）与 29 个 MCP 入参快照（`crates/agent-workspace/tests/mcp_tool_schema_snapshots.rs`） |
| 前端单测与一致性测试 | `pnpm test` | `vitest run` | `web-check` | 全量 L1/L2 单测，含几何一致性（`tests/geometry-consistency.test.ts`）、积木块一致性（`tests/rich-blocks-conformance.test.ts`）、ESLint 网络边界单测（`tests/eslint-network-boundary.test.ts`）、文档链接检查单测（`tests/doc-links-check.test.ts`）与门禁单测 |
| 前端生产构建 | `pnpm build` | `tsc --noEmit && vite build` | `web-check` | 验证前端生产包编译与 Vite Worker 路径解析 |
| 真实浏览器冒烟测试 | `pnpm test:browser` | `scripts/run-browser-shard.mjs --shard=1/4..4/4` | `browser-smoke` | 4 分片并行串行复用无头 Chrome 验证 L2/L3 沙箱、画布与 UI 交互 |
| 双平台桌面端编译 | `cargo check --manifest-path src-tauri/Cargo.toml` | `cargo check` | `build-matrix` | `macos-latest` 与 `windows-latest` 桌面端编译验证 |
| 文档相对链接与锚点检查 | `pnpm docs:links-check` | `scripts/check-doc-links.mjs` | `docs-check` | 校验 `README.md`、`AGENTS.md`、`CONTRIBUTING.md`、`docs/**/*.md` 中的相对路径与 `.md#anchor` 章节锚点有效性 |

---

## 9. 全局约束

1. **对外契约与线格式兼容**：MCP tool 与 Tauri command 的名称和参数、SQLite 存量数据兼容与 UI 外观保持稳定；事件与积木块 JSON 线格式须向后兼容旧数据且新写入保持规范化，若变更线格式须在 PR 正文中列出新旧对照表。`schemas/*.json` 与 `src/contracts/` 须随时与 Rust 类型保持零漂移。
2. **Issue 驱动与独立 Worktree**：一个 GitHub Issue 对应一个独立 worktree 与 PR，PR 正文须包含 `Closes #<id>`；开工与提 PR 前须基于最新 `origin/main` 同步并按 [CONTRIBUTING.md](../CONTRIBUTING.md) 执行本机快速门禁（由云端 CI 承担全量回归兜底）。
3. **视觉与实测证据**：涉及 UI、交互、动效、主题或卡片渲染的 PR 须真实启动应用或浏览器冒烟验证（控制台 0 报错）并在 PR 描述中附带托管截图/录屏（严禁提交媒体文件进 Git）；纯后端、协议或文档 PR 须附带对应测试或检查命令输出。
4. **规范与门禁同步**：凡调整模块边界、依赖方向或新增静态校验的 PR，须同步更新本文档对应章节及门禁一览表；详细工作流与红线见 [AGENTS.md](../AGENTS.md)。
