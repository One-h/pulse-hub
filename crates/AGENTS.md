# Rust 工作区

修改 `crates/` 或 `src-tauri/` 时同时遵守[根规则](../AGENTS.md)和[分层规范](../docs/layering.md)。业务代码禁止随意 `.unwrap()` 或 `.expect()`。

## 八个 crate 的边界

下表只列允许依赖的本仓 crate。“及以下”沿运行时依赖链向下，不含独立导出工具 `schema-export`。

| crate | 允许依赖 | 职责 |
| --- | --- | --- |
| `hub-contracts` | 无 | 跨界 DTO、`RichBlock`、`HubEvent`、MCP 入参、常量、线格式序列化与反序列化、单值纯校验（`validate_*`、`is_*`、`default_*`） |
| `widget-pkg` | `hub-contracts` | manifest、sources、config、resolvers、包导入导出、沙箱静态扫描及依赖 `WidgetPackage` 的几何工具与包装消息（`SandboxVerifyRequest`、`ArtifactSourceReloadResult`） |
| `hub-store` | `hub-contracts`、`widget-pkg` | 单一 SQLite 连接、版本化迁移、按域划分的 Repository |
| `core-bus` | `hub-store` 及以下 | `EventBus`（pub/sub 与 samples）、Push 网关、Pull / `local_command` / `agent_monitor` 调度、proxy、secrets、resolvers、通知规则引擎 |
| `hub-app` | `core-bus` 及以下 | 非 Agent 用例服务，包括 `WidgetService`、`CanvasService`（layout、zone、viewport）、`SettingsService`、`SecretService`、`SharedResolverService` |
| `agent-workspace` | `hub-app` 及以下 | ACP host / pool / observer、`AcpSessionService`、artifact（live / source / archive / graph / rich）、`DeliverService`、HITL、`hub_analytics`、`workspace_search` 和 MCP 适配器 |
| `src-tauri`（包名 `pulse-hub`，desktop-shell） | 全部 | IPC、悬浮 / 置顶 / 穿透、托盘、窗口可见性与系统休眠信号、快捷键、更新器和唯一组合根 |
| `schema-export`（bin） | `hub-contracts`、`widget-pkg` | 导出 `schemas/*.json`，生成链和防漂移检查见根规则 |

## 领域与存储

- `hub-contracts` 禁止 I/O、投影、diff、状态构造、列表维护、文案或标题推导等领域行为。跨领域 DTO 归此处，行为归领域模块。
- `widget-pkg/src/lib.rs` 只声明模块并显式 `pub use`。禁止通配重导出、引入或重导出其他领域 DTO、生成代码或读取系统环境。纯画布几何归 `hub-app::canvas_geometry`。
- `hub-store` 禁止发布事件、调度、编排业务或做领域计算。投影、diff、列表维护由服务算好再交给存储。`pnpm contracts:purity-check` 同时约束契约与存储层。
- SQLite 表结构只能在 `crates/hub-store/src/migrations.rs` 追加经批准的 `PRAGMA user_version` 迁移。按列探测只能保留在 v1 baseline。
- `core-bus` 禁止硬编码具体业务、直接引入大模型 SDK、绕过 Manifest 权限白名单联网或实现 acp / artifact / hitl / analytics / search 领域逻辑。通过 trait（如 `AcpRouteDeliverer`）注入上层能力。
- `hub-app` 禁止依赖 `agent-workspace`，Agent 域需求通过 hook trait 注入。`agent-workspace` 禁止绕过 `widget-pkg` 校验落盘，未发起对话前不得常驻外部 Agent 进程。
- `src-tauri` 禁止无跨平台抽象的单 OS 硬编码。不得向 WebView 或插件透传明文 Secret。

## 入口与唯一组合根

- Tauri command、MCP tool、HTTP handler 只解析校验入参、调用单个 `<Domain>Service` 方法、映射错误并序列化结果。查询也走服务。由入口构造 `Origin` 字符串并原样透传。
- 入口禁止内容归一化、构造状态、计算落位或多步编排。不得直连 `bus.store()`、`StateStore`、`schedule_widget_sources`、`stop_widget_sources`、业务事件 `publish` 或产生文件系统副作用。
- 服务与领域模块禁止导入 `crate::mcp::*`、`src-tauri::commands::*` 等适配器。共用函数与常量下沉到领域模块。
- 仅在 `src-tauri/src/bootstrap.rs` 构造一次服务，通过 `Services`（`Arc` 集合）注入 `AppContext` 与 `McpServer`。适配器不得持有 `StateStore` 或调用 `*Service::new`，测试用共享夹具 `test_services()`。
- MCP 入参结构体派生 `Deserialize` 和 `JsonSchema`，由 `schemars` 生成 `inputSchema`，禁止手写 `json!()` schema。统一用 `serde_json::from_value::<XxxArgs>(args)` 解析。
- 本地与 CI 用 `pnpm adapter:check`（`scripts/check-adapter-purity.mjs`）检查 `src-tauri/src/commands/**`、`crates/agent-workspace/src/mcp/**`、`crates/core-bus/src/server.rs` 和服务文件的入口纯度、反向依赖和行数。禁止直连或突破预算。
- 不含测试，每个 `mcp/tools_*.rs` ≤ 400 行，`src-tauri/src/commands/*.rs` ≤ 600 行。`crates/*/src` 下的 `*service*.rs`、`services/` 或 `service/` 内单文件 ≤ 1000 行，超限按子用例拆成目录。运行时例外仅为 `acp/pool/**`、`observer.rs`、`host.rs`。
