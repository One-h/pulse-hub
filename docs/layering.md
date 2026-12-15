# Pulse Hub 分层架构规范

> 本文档为 Pulse Hub 架构分层整理（第一轮 Epic `#360` 与第二轮 Epic `#397` 已全量收官，第三轮 Epic `#424` 进行中）的唯一准绳，定义 Rust Workspace 与前端 `src/` 的目标分层、依赖边界、入口适配器规则、契约生成链、存储规范与演进进度。
> 后续所有架构演进与重构 PR 均须严格遵循本文档，并与 [AGENTS.md](../AGENTS.md)、[docs/architecture.md](./architecture.md) 保持同步。

---

## 1. 目标分层（Rust）

```mermaid
flowchart BT
  C["hub-contracts\n跨边界 DTO + 纯校验"]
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
| `hub-contracts` | 只允许放跨进程/跨边界数据类型（DTO、强类型积木块 `RichBlock`、系统事件 `HubEvent`、MCP 入参结构体）、常量、与线格式相关的反序列化/序列化逻辑、对单个值的纯校验（`validate_*`） | 无 | 依赖任何本仓 crate；做 I/O；放置投影、diff、状态构造、列表维护、文案或标题推导等领域行为（已由 `#432` 迁出至所属领域模块并纳入 `pnpm contracts:purity-check` 门禁，见 [§11.5](#115-hub-contracts-只放契约)） |
| `widget-pkg` | 卡片包规范：`manifest` / `sources` / `config` / `resolvers` / `package` 导入导出 / 沙箱静态扫描；以及依赖 `WidgetPackage` 的几何工具函数与包装消息（`SandboxVerifyRequest`、`ArtifactSourceReloadResult`） | `hub-contracts` | 放入其他领域的 DTO；代码生成；读取系统环境（原 6 个待迁出行为函数已由 `#369` 全部迁出；纯画布几何与唯一落位算法由第二轮 `#400` 统一收口至 `hub-app`，见 [§9.3](#93-画布几何单一归属)） |
| `hub-store` | 单一 SQLite 连接管理、`user_version` 版本化迁移、按域划分的 Repository | `hub-contracts`、`widget-pkg` | 发布事件、调度、业务编排；领域计算（投影、diff、列表维护等由服务计算好后再交给存储；已由 `#432` 收口并纳入 `pnpm contracts:purity-check` 门禁，见 [§11.5](#115-hub-contracts-只放契约)） |
| `core-bus` | `EventBus`（pub/sub + samples）、Push 网关、Pull / `local_command` / `agent_monitor` 调度、`proxy`、`secrets`、`resolvers`、通知规则引擎 | `hub-store`、`widget-pkg`、`hub-contracts` | 出现 `acp` / `artifact` / `hitl` / `analytics` / `search` 领域逻辑；对上层的需求一律通过 trait 注入（参照现有 `AcpRouteDeliverer`） |
| `hub-app` | 非 Agent 域的用例服务：`WidgetService`、`CanvasService`（含 layout / zone / viewport / `canvas_geometry` 与统一 `place_card` 落位）、`SettingsService`、`SecretService` 等 | `core-bus` 及以下 | 依赖 `agent-workspace`；Agent 域对它的需求通过 hook trait 注入 |
| `agent-workspace` | ACP host / pool / observer、`AcpSessionService`、artifact（`live`/`source`/`archive`/`graph`/`rich`）、HITL、`hub_analytics`、`workspace_search`，以及 MCP server（仅作为适配器） | `hub-app` 及以下 | MCP tool 直接访问 store；服务/领域模块 import 适配器模块（`crate::mcp::*`）；`McpServer` 持有 `StateStore` 或自行构造服务（见 [§9.1](#91-入口适配器从字面纯度升级为语义纯度)、[§9.4](#94-组合根唯一)） |
| `src-tauri` | Tauri IPC 适配、窗口 / 托盘 / 快捷键 / 更新器、唯一组合根（仅在 `src-tauri/src/bootstrap.rs` 中完成 `Services` 装配与注入） | 全部 | command 内直接编排业务；在 `bootstrap.rs` 之外另建组合根（见 [§9.4](#94-组合根唯一)） |
| `schema-export`（bin） | 从 `hub-contracts` 和 `widget-pkg` 导出 `schemas/*.json`（`cargo run -p schema-export -- schemas`） | `hub-contracts`、`widget-pkg` | — |

### 待迁出清单（`#369` 已清空）

（已清空：原暂留 `widget-pkg` 的 `build_artifact_live_logic_js`、`build_artifact_static_logic_js`、`render_ai_prompt_template`、`resolve_action_cwd`、`expand_tilde_path`、`detect_system_locale` 6 个行为/环境读取函数已由 `#369` 全部迁出至对应域；`#370` 已删除 `widget-pkg` 与 `core-bus` 的迁移期兼容 re-export。）

---

## 2. 入口适配器规则

适用于 **Tauri command**、**MCP tool**、**HTTP handler**。

1. **只做三件事（语义纯度）**：解析和校验入参（MCP tool 参数须由 Rust 结构体派生 `Deserialize` + `JsonSchema` 生成 `inputSchema`，禁止手写 `json!()` schema，参数解析统一为 `serde_json::from_value::<XxxArgs>(args)`；已由 `#430` 落地，见 [§11.2](#112-mcp-契约单一来源)） → 调用**一个**服务方法 → 映射结果并序列化。不得包含内容归一化、state 构造、落位计算或多步编排（见 [§9.1](#91-入口适配器从字面纯度升级为语义纯度)）。
2. **禁止**直接调用 `bus.store()`、`schedule_widget_sources` / `stop_widget_sources`、`StateStore`、`*Service::new`、业务事件的 `publish`，以及文件系统副作用。这些全部属于服务。
3. **服务与领域模块禁止反向依赖适配器**：服务和领域模块不得 import 适配器模块（`crate::mcp::*`、`src-tauri::commands::*`）；适配器与服务共用的函数或常量须下沉到领域模块（见 [§9.1](#91-入口适配器从字面纯度升级为语义纯度)）。
4. **读操作也走服务**（例如 `WidgetService::list_with_state`），不得因为「只是查询」就开后门。
5. **事件来源标记保持不变**：`Origin`（如 `"ui:install"`、`"mcp:widget_write"` 等）由入口构造并传给服务，字符串保持不变。
6. **入口纯度与行数预算 CI 门禁**：`src-tauri/src/commands/**`、`crates/agent-workspace/src/mcp/**`、`crates/core-bus/src/server.rs` 与 `crates/*/src` 服务文件生产代码的入口语义纯度、逆向依赖（`crate::mcp`）与行数预算（不含测试：`mcp/tools_*.rs` ≤ 400 行、`src-tauri/src/commands/*.rs` ≤ 600 行、单个服务文件 ≤ 1000 行；`acp/pool/**`、`observer.rs`、`host.rs` 为运行时内部复杂度例外）由 `pnpm adapter:check`（`scripts/check-adapter-purity.mjs`）强制校验。

---

## 3. 用例服务规范

- **命名与强类型签名**：命名为 `<Domain>Service`，方法名就是用例名（`install` / `delete` / `rename` / `auto_layout` …）。入参使用强类型 `struct`，不要传 `serde_json::Value`；错误使用领域错误类型（`thiserror`），由入口映射为 `String` 或 `McpError`。
- **一个用例对应一个实现**：校验 → 持久化 → 文件副作用 → 调度 → 发布事件。顺序在服务内固定，各入口不得自行增删步骤。
- **对外契约保持稳定**：事件名、payload、MCP tool 名和参数、Tauri command 名和参数**保持不变**（前端和外部 Agent 不感知）。
- **跨域协作通过 hook trait 完成**：例如 `hub-app` 中的 `CanvasService::delete` 需要终止该画布上的 ACP 会话，就通过 `CanvasDeletionHook` 调用，由 `agent-workspace` 实现并在 `bootstrap` 中注入。

---

## 4. 契约与前端类型

- **覆盖范围（第二轮、第三轮扩展）**：
  - **第二轮（已完成）**：**所有作为 Tauri command 入参或返回值、MCP 返回值、Bus 事件 payload 被前端使用的类型**，一律定义在 `hub-contracts` 中（新增 `ipc` 模块，或按域放入现有模块），派生 `JsonSchema`。
  - **第三轮（已全面落地，见 [§11.1–§11.3](#11-第三版增补epic-424)）**：**积木块、MCP 入参、`hub.*` 事件也必须走生成链**——所有积木块（Rich / Schema blocks，包括 `sketch`、`flow`）在 `hub-contracts` 定义强类型 `RichBlock` 并生成 `@contracts` 前端类型（`#426`、`#429`）；每个 MCP tool 入参结构体派生 `Deserialize` 与 `JsonSchema`，`inputSchema` 由 `schemars` 生成（禁止手写 `json!()` schema，`#430`）；所有 `hub.*` 系统事件在 `hub-contracts` 定义为 `HubEvent` 枚举并生成前端 topic 常量与按 topic 区分的联合类型（`#431`）。
- **唯一真相链**：Rust 类型（`hub-contracts` / `widget-pkg`）→ `schemas/*.json` → **自动生成** `src/contracts/**/*.ts`（通过 `pnpm contracts:gen`）。
- **禁止手改生成物**：`pnpm schema:check` 与 CI 重新生成后 `git diff --exit-code -- schemas src/contracts` 必须为空（字段级防漂移）。
- **严格隔离手写类型，禁止手写后端对应类型与重名导出**：前端专用的手写类型不得放进 `src/contracts/`；前端**禁止**手写与后端对应的类型，`src/` 中不允许出现重名的 `export interface` / `export type`，由 `pnpm types:dup-check`（`scripts/check-duplicate-exports.mjs`）在本地与 CI 强制校验（已随 `#399` 全量闭环，详见 [§9.2](#92-契约所有跨-ipc-的类型都必须生成)）。

---

## 5. 存储

- **保持单库与按域 Repository**：`hub-store` 内按域划分 Repository：`widgets`、`canvases`（layouts / zones / viewports）、`notifications`、`secrets`、`acp_sessions`（含 timeline）、`artifacts`（graph / rich）、`analytics`、`search`。
- **版本化迁移**：迁移使用 `PRAGMA user_version` 有序列表。第一个迁移是 **baseline**，必须能识别并接管现有用户库（不丢数据、不重建表）。之后**禁止**再写「按列探测」式迁移。
- **连接模型不变**：本轮不更换连接或并发模型（仍是现有 `Mutex` 语义），只收口访问路径。
- **不做领域计算（已由 `#432` 收口，见 [§11.5](#115-hub-contracts-只放契约)）**：`hub-store` 不做领域计算（投影、diff、列表维护等由服务计算好后再交给存储，并由 `pnpm contracts:purity-check` 门禁强制校验）。

---

## 6. 前端分层

```text
src/
├── app/          # 组合根：App.tsx、providers、appCoordinator、busHandlers、useBusEvents、HUD 外壳、workspace/ 跨 feature 装配
├── platform/     # 宿主交互唯一出口：api/<domain>.ts（类型化 Transport）、events/（Bus WS + Tauri listen + busRegistry）、runtime.ts、preview/（previewTransport mock 运行时）
├── contracts/    # 自动生成的协议类型与跨边界常量（由 pnpm contracts:gen 生成）
├── shared/       # ui/（含 settings-kit/）、hooks/、lib/（纯领域无关工具）、config/（仅应用级配置模型）、i18n/、theme/（仅 tokens 与主题）
├── features/
│   ├── canvas/  widgets/  agent/  artifacts/
│   ├── notifications/  hitl/  search/  settings/  desktop/
├── main.tsx
└── vite-env.d.ts
```

**L0–L5 feature 层级与依赖方向**（已由 `#404`–`#408` 全量落地，完整规范见 [§9.5](#95-前端feature-分层与依赖方向)）：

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

**依赖规则与 CI 门禁**（顶层目录隔离、L0–L5 单向依赖、feature 级与文件级防循环、跨边界 barrel-only、`isTauriRuntime`/`platform/preview` 隔离、`@tauri-apps/api` 隔离、`index.ts ≤ 40` 导出上限及禁止 `export *` 均已由 `eslint.config.js`、`pnpm boundaries:check`、`pnpm deps:check` 与 `pnpm exports:check` 在本地与 CI 强制校验）：

| 层 | 可以 import | 不可以 import |
|---|---|---|
| `app/` | 任意（`platform/preview` 除外） | `platform/preview`（不得出现 `isTauriRuntime()` 分支） |
| `features/<x>/` | `shared`、`platform`（不含 `platform/preview`）、`contracts`；**仅限更低层的** `features/<y>/index.ts`（遵循 L0–L5 单向依赖） | 同层或更高层的 `features`、其他 feature 的内部文件、`app/`、`platform/preview` |
| `platform/` | `contracts`、`shared/lib`（**但 `shared/lib` 中不得有领域逻辑**） | `features`、`app` |
| `shared/` | `contracts` | `features`、`platform`、`app`；领域逻辑不得进入 `shared/lib` 或 `shared/config` |

- **`shared/config/` 约束**：`shared/config/` 仅用于**应用级配置模型**（与桌面设置一一对应的默认值和规范化函数），不得放入任何 feature 领域逻辑。
| `@tauri-apps/api/*` | 只允许在 `platform/` 中出现 | `app/`、`features/`、`shared/`、`contracts/` |

**feature 内部结构**：
- `components/`：React 组件；同名 `.css` 与组件放在一起，由组件自己 import。
- `hooks/`：该 feature 专属的 React hooks。
- `model/`：纯 TS，不依赖 React，也不调用 `platform`，可直接单测。
- `index.ts`：对外的唯一入口（禁止 `export *` 规避统计，导出符号数严格 `≤ 40`；辅助工具组按语义收口为命名空间对象，如 `canvasGeometry`、`canvasShortcuts`、`widgetStores`、`widgetPorts`、`widgetSandbox`、`widgetSchemaHelpers`、`widgetHelpers`、`artifactHelpers`、`agentHelpers`）。

**卡片类型注册表与工作区装配隔离（`#406`）**：
- `src/features/canvas/`（L0）定义通用 `CardDescriptor` 与 `CardKindDefinition` 注册表（`registerCardKind`），提供通用画布引擎（几何、minimap、语义缩放、分区、手势、脉冲拓扑）和纯舞台组件 `CanvasStage`。`canvas` 严禁依赖任何其他 `@features/*`，由 `eslint.config.js` 强制校验，`src/features/canvas/index.ts` 对外导出收窄至 `≤ 40` 个符号。
- 各业务 feature（`widgets` / `artifacts` / `agent`）分别导出 `registerWidgetsCardKinds()`、`registerArtifactsCardKinds()`、`registerAgentCardKinds()`，声明各自卡片的识别（`matches`）、尺寸测量（`measure`）、分区边界（`zoneBox`）、minimap 元数据（`minimap`）、语义缩放摘要（`semantic`）、组件渲染（`render`）、脉冲路由及画布叠加层（如 `acp-lineage`），由 `src/app/workspace/registerWorkspaceCardKinds.ts` 在启动时统一注册。
- 需要跨多个 feature 协调的工作区装配（`CanvasWorkspace`、`HybridCanvas`、`BottomDock`、`useCanvasState`、`useWidgetLayouts` 等）统一放置在 `src/app/workspace/`。

**第三轮前端落位权威、积木块类型与演示事件隔离（已全面落地，见 [§11.1](#111-内容模型强类型)、[§11.4](#114-落位权威在后端)）**：
- 新卡片落位**只由后端** `CanvasService::place_card` 计算，前端通过命令请求落位结果，前端不得实现落位算法（已由 `#428` 落地）；前后端共用的尺寸计算须有由 Rust 生成样例数据（`fixtures/geometry/*.json`）的一致性测试。
- 前端积木块类型一律来自 `@contracts` 自动生成产物，渲染代码不再承担容错归一化（已由 `#429` 落地）。
- 演示事件生成已归入 `platform/preview`，由 `previewTransport` 的事件通道发射，不得留在 `app/` 层（`#427` 已完成）。

**端口与插槽（Ports & Frame Extensions）与注册式 Bus 事件处理器（`#407`）**：
- **卡片框架扩展插槽（`frameExtensions`）**：`src/features/widgets/frame/frameExtensions.ts` 定义 `WidgetFrameExtension` 与 `registerWidgetFrameExtension`，提供头部徽标（`renderHeaderBadges`）、工具栏动作（`renderToolbarActions`）、副标题栏/来源条（`renderSubHeader`）、内容区覆写（`renderContent`）、底部栏（`renderFooter`）、导出项（`renderExportItems`）、语义摘要（`resolveSemanticModel`）、扩展高度与属性等插槽；`artifacts`（`createArtifactFrameExtension`）与 `notifications`（`createNotificationFrameExtension`）各自注册实现，并通过 `selectCardData` + `WidgetCardFrame` 的片区浅比较保持兄弟卡片 `React.memo` 渲染隔离。
- **低层端口（Ports）与组合根注入**：
  - `widgets`（L1）在 `model/widgetPorts.ts` 定义 `WidgetAgentPort`、`WidgetNotificationPort`、`PackageApprovalDescriber`、`StandaloneSketchVideoExporter`（及 `TargetWidgetContext`）；
  - `artifacts`（L2）在 `model/sessionPort.ts` 定义 `ArtifactSessionPort`（及 `ParentCardResolution`）；
  - 高层 feature（`agent` / `artifacts` / `notifications`）各自导出 `register*Extensions()`，由 `src/app/workspace/registerWorkspaceExtensions.ts` 在启动时统一注入，`AppModals` / `AppWorkspaceContext` / `HybridCanvas` 同步装配运行时依赖。
- **注册式 Bus 事件处理器（`busHandlers`）**：
  - `@platform/events`（`busRegistry.ts`）提供通用的 `matchesBusTopicPattern`、`sortRegisteredBusHandlers` 与 `dispatchRegisteredBusEvent`；
  - `hitl`、`notifications`、`canvas`、`agent`、`artifacts`、`widgets` 各自导出 `busHandlers`；
  - `src/app/busHandlers.ts` 负责显式排序汇总（非 `hub.*` 最近主题缓存 `order: 10` → `artifacts` 信号预采集 `order: 20` → `hub.*` 领域系统处理器 `order: 30` → `*` 脉冲与卡片沙箱分发 `order: 100`），`src/app/useBusEvents.ts` 仅负责 hook 状态、订阅汇总、去重与生命周期管理（≤ 300 行）。

**路径别名**：`@app/*`、`@features/*`、`@shared/*`、`@platform/*`、`@contracts/*`，需同时配置在 `tsconfig`、`vite` 和 `vitest` 中。

**顶层结构约束**：
- `src/` 顶层仅允许 `app/`、`platform/`、`contracts/`、`shared/`、`features/`、`main.tsx`、`vite-env.d.ts`（由 `pnpm boundaries:check` 在本地与 CI `web-check` 强制校验；原遗留目录与 `LEGACY_ALLOWLIST` 已随 `#378` 全量清理）。
- 新增 Vite Worker 的 `new URL(..., import.meta.url)` 引用（如 `WorkerHost.ts`、`SandboxVerifier.ts`、`CanvasCard.tsx`）须指向各自 feature 内的最终路径。

---

## 7. 全局约束（每个子 issue 都适用）

1. **零行为变更。** 唯一例外是子 issue 中明确列出的修复项。以下内容一律不变：
   - 事件名
   - MCP tool 名和参数
   - Tauri command 名和参数
   - `schemas/*.json` 的内容（`#364` 要求输出逐字节一致）
   - SQLite 表结构（`#368` 的迁移机制除外）
   - UI 外观
2. 一个 issue 对应一个 worktree、一个 PR，PR 正文写 `Closes #<id>`，遵守 [AGENTS.md §5](../AGENTS.md#5-issue-驱动迭代与-pr-视觉交付规则)。
3. 按改动范围运行 `cargo fmt --check`、`cargo clippy --workspace --all-targets -D warnings`、`cargo test --workspace`、`pnpm boundaries:check`、`pnpm deps:check`、`pnpm exports:check`、`pnpm types:dup-check`、`pnpm adapter:check`、`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm test:browser`、`pnpm schema:check`（以及 [CONTRIBUTING.md](../CONTRIBUTING.md) 定义的本机快速门禁与云端 CI 全量回归），全部通过。
4. 前端迁移类 PR 必须真实启动应用冒烟（打开画布、`canvas-worker` 卡片、ACP 会话卡、设置页），附截图，并确认控制台 0 报错。
5. 改变边界的 PR，需同步更新本文档末尾的「迁移进度」表。
6. **并发约束**：
   - Rust 轨道（B / C / D）与前端轨道（F）可以并行。
   - 前端迁移（F3–F8）同时最多 2 个 PR 在途。
   - 开工前先 rebase 最新 `main`。

---

## 8. 迁移进度（第一轮 Epic #360 · 已完成）

| 轨道 | Issue | 事项 | 依赖 | 当前状态 |
|---|---|---|---|---|
| 规范 | `#361` | 落地分层规范并修正文档漂移 | — | 已完成 |
| 用例层 | `#362` | `hub-app`：卡片生命周期用例 | `#361` | 已完成 |
| 用例层 | `#363` | ACP 会话用例收口 | `#361` | 已完成 |
| 用例层 | `#365` | `hub-app`：画布 / 布局 / 分区用例 | `#362` | 已完成 |
| 用例层 | `#367` | 剩余直连收口 + 适配器纯度门禁 | `#365`, `#363` | 已完成 |
| 契约 | `#364` | 拆分 `widget-pkg` / 新建 `hub-contracts` | `#361` | 已完成 |
| 契约 | `#366` | 前端契约类型真正生成（`src/contracts`） | `#364` | 已完成 |
| 存储与域 | `#368` | `hub-store` + `user_version` 迁移 | `#367`, `#364` | 已完成 |
| 存储与域 | `#369` | `core-bus` 瘦身 / `EventBus` 去 Service Locator | `#368` | 已完成 |
| 存储与域 | `#370` | 原 `core-protocol` 更名 `agent-workspace` 并清理兼容 re-export | `#369` | 已完成 |
| 前端 | `#371` | `platform` 层（API / 事件 / preview） | `#366` | 已完成 |
| 前端 | `#372` | `features` 骨架 + 别名 + eslint 边界 | `#371` | 已完成 |
| 前端 | `#373` | 迁移 `hitl` / `notifications` / `search` | `#372` | 已完成 |
| 前端 | `#374` | 迁移 `settings` / `desktop` | `#372` | 已完成 |
| 前端 | `#375` | 迁移 `artifacts` | `#372` | 已完成 |
| 前端 | `#376` | 迁移 `widgets` | `#372` | 已完成 |
| 前端 | `#377` | 迁移 `agent` | `#375` | 已完成 |
| 前端 | `#378` | 迁移 `canvas` + 删除遗留目录 + 收紧规则 | `#373`, `#374`, `#376`, `#377` | 已完成 |

---

## 9. 第二版增补（Epic #397）

> 第一轮规范（`#360`，见 §1–§8）继续有效。针对第一轮合入后暴露出的适配器语义膨胀、跨 IPC 类型未闭环、画布几何分散、多组合根与前端 feature 网状循环依赖等问题，第二轮整理（Epic `#397`）增补以下 6 条约束。Rust 轨道（`#399`–`#403`）与前端轨道（`#404`–`#408`）均已全量落地并纳入 CI 强制门禁，所有新增与存量代码一律严格遵守。

### 9.1 入口适配器：从"字面纯度"升级为"语义纯度"

- Tauri command、MCP tool、HTTP handler **只能**做三件事：解析入参 → 调用**一个**服务方法 → 映射结果。不得包含内容归一化、state 构造、落位计算或多步编排。
- **服务和领域模块不得 import 适配器模块**（`crate::mcp::*`、`src-tauri::commands::*`）。适配器与服务都需要的函数或常量，放在领域模块里。
- 行数预算（不含测试）：
  - 单个 `mcp/tools_*.rs` ≤ 400 行；
  - 单个 `src-tauri/src/commands/*.rs` ≤ 600 行；
  - 单个服务文件（`crates/*/src` 下 `*service*.rs` 或 `services/` / `service/` 目录）≤ 1000 行，超过就按子用例拆成目录（`acp/pool/**`、`observer.rs`、`host.rs` 列为运行时内部复杂度例外）。
- 上述语义纯度、逆向依赖与行数预算由 CI 门禁 `pnpm adapter:check`（`scripts/check-adapter-purity.mjs`）强制检查（已随 `#403` 全量收官生效）。

### 9.2 契约：所有跨 IPC 的类型都必须生成

- 凡是作为 **Tauri command 入参或返回值、MCP 返回值、Bus 事件 payload** 被前端使用的类型，一律定义在 `hub-contracts` 中（新增 `ipc` 模块，或按域放入现有模块），派生 `JsonSchema`，由 `schema-export` 导出，并生成到 `src/contracts`。
- 前端**禁止**手写与后端对应的类型。`src/` 中不允许出现重名的 `export interface/type`，由 `pnpm types:dup-check`（`scripts/check-duplicate-exports.mjs`）在 CI 中强制校验（已由 `#399` 全量闭环落地）。

### 9.3 画布几何：单一归属

- 所有纯几何计算统一放在 `hub-app` 的 `canvas_geometry` 模块，包括 rendered box、chrome、不重叠落位、子卡落位、恢复布局、自动排布。依赖 `WidgetPackage` 的部分可以继续调用 `widget-pkg` 的工具函数。
- `CanvasService` 统一提供 `place_card(kind, size, anchor)`。导入、交付、ACP 卡片创建、恢复都必须调用它。**全仓库只保留一套落位算法**（已由 `#400`、`#402` 收口并删除 `agent-workspace/src/layout.rs`）。

### 9.4 组合根唯一

- 服务**只在** `src-tauri/src/bootstrap.rs` 中构造一次，用 `Services` 结构体（`Arc` 集合）注入 `AppContext` 和 `McpServer`。
- `McpServer` 不持有 `StateStore`，不构造任何服务。测试通过共享夹具 `test_services()` 构造服务（已由 `#403` 收官落地）。

### 9.5 前端：feature 分层与依赖方向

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

- **只允许依赖更低层的 feature**，同层互不依赖，**禁止 feature 级与文件级循环**。由 `scripts/check-frontend-deps.mjs`（`pnpm deps:check`，基于 TypeScript AST + Tarjan SCC）与 `eslint.config.js` 的 L0–L5 规则在本地及 CI `web-check` 强制校验（`#408` 落地）。
- **卡片类型改为注册式**：`canvas` 提供 `registerCardKind({ kind, measure, render, minimapMeta, semanticMeta })`。`widgets`、`artifacts`、`agent` 各自注册，由 `app/` 统一调用注册。`canvas` 只认识通用的 `CardDescriptor`（`#406` 落地）。
- **依赖倒置（端口与插槽）**：低层需要高层能力或扩展 UI 时，由低层定义端口接口或插槽注册表（`widgets` 定义 `WidgetAgentPort` / `WidgetNotificationPort` / `PackageApprovalDescriber` / `StandaloneSketchVideoExporter` 与 `WidgetFrameExtension`；`artifacts` 定义 `ArtifactSessionPort`），高层（`agent` / `artifacts` / `notifications`）分别实现并通过 `src/app/workspace/registerWorkspaceExtensions.ts` 在组合根统一注册注入（`#407` 落地）。
- **Bus 事件处理器改为注册式**：各 feature 导出 `busHandlers`（`topic → handler`），`src/app/busHandlers.ts` 显式排序汇总并注入依赖后经由 `@platform/events` 的 `busRegistry` 调度，`src/app/useBusEvents.ts` 仅保留订阅汇总、去重与生命周期管理（≤ 300 行，`#407` 落地）。
- **预览模式只存在于 `platform/`**：`platform/api` 是唯一端口，启动时选择 `tauriTransport` 或 `previewTransport`。preview 实现与 `TAURI_COMMANDS` 相同的命令表来模拟后端。`features/` 和 `app/` 中**不得**出现 `isTauriRuntime()` 分支，也不得 import `platform/preview`（`#404` 落地，`pnpm deps:check` 与 ESLint 强制拦截）。
- `shared/` 只放与领域无关的工具，以及纯 UI 和 i18n；**领域逻辑不得进入 `shared/lib`**（`#405` 落地）。
- 每个 feature 的 `index.ts` 禁止 `export *` 且导出符号数 `≤ 40`，由 `scripts/check-feature-exports.mjs`（`pnpm exports:check`）在本地及 CI `web-check` 强制校验（`#408` 落地）。

### 9.6 全局约束（沿用 #360 §7）

- **零行为变更**：事件名、MCP tool 和 Tauri command 的名称与参数、SQLite 表结构、UI 外观一律不变。例外是 `#399` 会让 `schemas/` 和 `src/contracts` **新增**类型，但已有输出不变。
- 一个 issue 对应一个 worktree、一个 PR，PR 正文写 `Closes #<id>`。
- 涉及前端的 PR 必须真实启动冒烟并附截图，控制台 0 报错。
- 改变边界的 PR 需同步更新 `docs/layering.md` 中的「第二轮迁移进度」表。
- 前端轨道严格串行（`#404` → `#408`），Rust 轨道按依赖图推进；两条轨道之间唯一的交汇点是 `#399`。

---

## 10. 第二轮迁移进度（Epic #397 · 已完成）

```mermaid
flowchart LR
  R0["#398 规范第二版落地"] --> T1["#399 IPC DTO 全量进契约"]
  R0 --> G1["#400 画布几何 + 落位统一"]
  T1 --> G3["#401 拆分 AcpSessionService"]
  G1 --> G2["#402 DeliverService 迁出 MCP"]
  T1 --> G2
  G2 --> G4["#403 唯一组合根 + 语义纯度门禁"]
  G3 --> G4
  T1 --> FA["#404 预览改为 mock transport"]
  FA --> FB["#405 共享内核归位"]
  FB --> FC["#406 画布引擎解耦 + 卡片注册"]
  FC --> FD["#407 依赖倒置 + 事件处理器注册"]
  FD --> FE["#408 层级与防循环门禁"]
```

| 轨道 | Issue | 事项 | 依赖 | 当前状态 |
|---|---|---|---|---|
| 规范 | `#398` | 分层规范第二版写入 `docs/layering.md` 与 `AGENTS.md` | — | 已完成 |
| 契约 | `#399` | Tauri / MCP 跨 IPC DTO 全部纳入 `hub-contracts` 生成链，删除前端手写类型并新增重名类型门禁 | `#398` | 已完成 |
| Rust | `#400` | 画布几何集中到 `hub-app::canvas_geometry`，`CanvasService::place_card` 成为唯一落位入口 | `#398` | 已完成 |
| Rust | `#401` | 按子用例拆分 `AcpSessionService`（`service/` 目录，单文件 ≤ 800 行） | `#399` | 已完成 |
| Rust | `#402` | 新建 `DeliverService`：交付与 Rich Patch 用例迁出 MCP 适配器，服务不再依赖适配器 | `#400`, `#399` | 已完成 |
| Rust | `#403` | 唯一组合根：`Services` 统一注入 `AppContext` / `McpServer`，并升级为语义纯度与行数预算门禁 | `#402`, `#401` | 已完成（Rust 第二轮收官） |
| 前端 | `#404` | 前端预览模式改为 mock transport，清除 `features/` / `app/` 中 `isTauriRuntime` 分支 | `#399` | 已完成 |
| 前端 | `#405` | 前端共享内核归位：跨领域常量 / 工具 / 桌面设置模型下沉，领域逻辑迁出 `shared/lib` | `#404` | 已完成 |
| 前端 | `#406` | 画布引擎解耦：卡片类型注册表 + 工作区装配迁到 `app/`，`canvas` 不再依赖任何 feature | `#405` | 已完成 |
| 前端 | `#407` | 前端剩余上行依赖倒置（端口 / 插槽）+ Bus 事件处理器注册化 | `#406` | 已完成 |
| 前端 | `#408` | 前端层级依赖与防循环门禁、收窄 `index.ts` 导出（≤ 40）、第二轮文档收尾 | `#407` | 已完成（前端第二轮收官） |

---

## 11. 第三版增补（Epic #424）

> 第一轮规范（`#360`，见 §1–§8）与第二轮规范（`#397`，见 §9–§10）继续有效。针对前两轮合入后暴露出的核心数据契约缺乏强类型（积木块、MCP 入参、`hub.*` 系统事件）、卡片落位权威分散在前后端、`hub-contracts` 混入领域行为与 `hub-store` 承担领域计算等问题，第三轮整理（Epic `#424`）增补以下 5 条数据契约规范与全局约束。
>
> **落地状态（第三轮已完成，Epic `#424` / `#425`–`#432`）**：本节 11.1–11.5 条规则已全部落地生效，所有新增与存量代码均须严格遵守。

### 11.1 内容模型强类型

> 状态：**已完成**（由 `#426`、`#429` 落地）。

- 所有积木块（Rich / Schema blocks，包括 `sketch`、`flow`）在 `hub-contracts` 中定义为**强类型**（`#[serde(tag = "type")]` 枚举 `RichBlock` 及各自结构体）。
- **兼容旧数据和宽松输入的唯一位置**是反序列化逻辑（serde `alias` / 自定义 `Deserialize` / `TryFrom<Value>`），业务代码不得再出现 `obj.get("type")` 等手工解析。
- **归一化只在写入边界做一次**（`DeliverService` / rich patch / graph patch）。之后存储、投影、前端渲染拿到的都是规范化后的强类型数据。
- 前端积木块类型一律**生成**（`@contracts`），渲染代码不再承担容错归一化。
- **前端摄入边界容错保留理由与双端一致性约束（`#441`）**：`src/features/widgets/renderers/coerceRichBlocks.ts` 保留在渲染前的统一摄入边界，原因是部分数据源不经过 Rust `DeliverService` / `RichBlock` serde 写入路径——包括前端 `logic.js` Web Worker 沙箱输出（`widgetsBusHandlers['*']` / `refreshWidgetsForLocale` 直接写入 `widgetRuntimeStore` 并经 `saveWidgetState` 以非强类型 JSON 落库）、活体卡片 `buildLiveLogicJs` 透传外部 HTTP/WS Push（`POST /api/v1/push/{topic}`）的 `payload.blocks`、`crates/core-bus/src/bus/actions.rs::backfill_ai_action_result` 的非契约 JSON 回填、浏览器预览态（`previewWorkspaceHandlers.ts`）以及 `#426`/`#429` 之前的历史 `widget_states` 存量数据。前端 `coerceRichBlocks` 与 Rust `RichBlock` 反序列化由共用样例目录 `fixtures/rich-blocks/` 联合约束（`crates/hub-contracts/tests/rich_blocks_conformance.rs` 与 `tests/rich-blocks-conformance.test.ts`），规则如有冲突一律以 Rust 为准。

### 11.2 MCP 契约单一来源

> 状态：**已完成**（由 `#430` 落地）。

- 每个 MCP tool 入参类型由 Rust 结构体定义并派生 `Deserialize` 与 `JsonSchema`，tool 的 `inputSchema` 由 `schemars` **生成**，禁止手写 `json!()` schema。
- 参数解析统一为 `serde_json::from_value::<XxxArgs>(args)`。

### 11.3 系统事件强类型

> 状态：**已完成**（由 `#431` 落地）。

- 所有 `hub.*` 系统事件在 `hub-contracts` 中定义为**带类型枚举** `HubEvent`（变体 = topic，字段 = payload），发送方只能通过 `bus.publish_hub(HubEvent::...)` 发出，禁止用字符串字面量加 `json!()` 发送 `hub.*` topic。
- 生成前端 topic 常量与按 topic 区分的联合类型，前端 `busHandlers` 按生成类型注册。
- 用户/卡片自定义的数据 topic（Push / Pull 源，如 `system.pulse`）不在此列，仍为动态字符串。

### 11.4 落位权威在后端

> 状态：**已完成**（由 `#428` 落地）。

- 新卡片落位**只由后端** `CanvasService::place_card` 计算，前端通过命令请求落位结果，前端不得实现落位算法。
- 前后端都需要的尺寸计算（rendered box / chrome）允许两端各有一份，但必须有**一致性测试**：由 Rust 生成样例数据（`fixtures/geometry/*.json`），Rust 与 vitest 各自运行并比对结果。

### 11.5 `hub-contracts` 只放契约

> 状态：**已完成**（由 `#432` 落地）。

- `hub-contracts` 只允许放数据类型、常量、与线格式相关的反序列化/序列化逻辑、对单个值的纯校验（`validate_*`）。
- 投影、diff、状态构造、列表维护、文案或标题推导等**领域行为**归所属领域模块（`agent-workspace` 的 graph、rich、acp）。
- **`hub-store` 不做领域计算**：投影、diff、recent cwd 列表维护等由服务计算好后再交给存储。
- **CI 门禁强制**：`pnpm contracts:purity-check`（`scripts/check-contracts-purity.mjs`）校验 `crates/hub-contracts/src` 仅保留 `validate_*`/`is_*`/`default_*` 前缀、`serde_helpers` 或显式白名单函数，并禁止 `crates/hub-store/src` 引入或调用 `project_*`、`compute_*`、`build_*`、`derive_*`、`summarize_*` 等领域计算函数。

### 11.6 全局约束（沿用 `#360` §7 与 `#397` §9.6）

- MCP tool 和 Tauri command 的名称与参数、SQLite 表结构、UI 外观保持不变。
- **事件和积木块 JSON 线格式保持兼容**：旧数据必须可读，新写入数据规范化且前端可渲染，改变线格式须在 PR 中列出对照表。
- 一 issue 一 worktree 一 PR，PR 正文写 `Closes #<id>`；涉及前端的 PR 需要真实启动冒烟并附截图（控制台 0 报错）；改变边界的 PR 需更新 `docs/layering.md` 中的「第三轮迁移进度」表。
- **并发约束**：前端相关 PR（`#429`、`#431`、`#428`）同时最多 2 个在途；开工前先 rebase 最新 `main`。

---

## 12. 第三轮迁移进度（Epic #424）

```mermaid
flowchart LR
  S0["#425 规范第三版落地"] --> K1["#426 Rust 积木块强类型 + 单点归一化"]
  K1 --> K2["#429 前端改用生成的积木块类型"]
  K1 --> K3["#430 MCP inputSchema 由 Rust 类型生成"]
  S0 --> V1["#427 演示事件迁入 preview transport"]
  V1 --> V2["#431 HubEvent 强类型事件"]
  S0 --> P1["#428 落位权威收归后端 + 几何一致性测试"]
  K1 --> C1["#432 contracts 去领域化 + store 不做领域计算"]
  V2 --> C1
```

| 轨道 | Issue | 事项 | 依赖 | 当前状态 |
|---|---|---|---|---|
| 规范 | `#425` | 分层规范第三版写入 `docs/layering.md` 与 `AGENTS.md` | — | 已完成 |
| 内容模型 | `#426` | Rust 积木块强类型 `RichBlock` + 写入边界单点归一化 + 旧数据迁移 + 生成 TS 类型 | `#425` | 已完成 |
| 内容模型 | `#429` | 前端积木块改用生成类型（`@contracts`），删除渲染侧容错归一化 | `#426` | 已完成 |
| 内容模型 | `#430` | 全部 29 个 MCP tool 入参改为 Rust 结构体，`inputSchema` 由 `schemars` 生成并加快照测试 | `#426` | 已完成 |
| 事件 | `#427` | 演示事件生成（`simulateDemoBusPush`）从 `app` 层迁入 `preview transport` | `#425` | 已完成 |
| 事件 | `#431` | `HubEvent` 强类型系统事件：发送方受约束，前端 topic 常量和联合类型由生成得到 | `#427` | 已完成 |
| 落位 | `#428` | 落位权威收归后端：前端改为请求 `place_card`，删除前端落位算法，新增前后端几何一致性测试 | `#425` | 已完成 |
| 契约纯度 | `#432` | `hub-contracts` 迁出领域行为，`hub-store` 不做领域计算，新增 contracts 纯度门禁 | `#426`, `#431` | 已完成 |
