# Pulse Hub 分层架构规范

> 本文档为 Pulse Hub 架构分层整理（Epic `#360`）的唯一准绳，定义 Rust Workspace 与前端 `src/` 的目标分层、依赖边界、入口适配器规则、契约生成链、存储规范、过渡期规则与迁移进度。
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
  A["agent-workspace（现 core-protocol）\nACP / Artifact / HITL / 检索 / MCP"]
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
| `hub-contracts` | 所有跨进程、跨边界的 DTO（`canvas`、`acp`、`hitl`、`notifications`、`desktop`、`graph`、`rich`、`sketch`、`search`、`artifact`、`bus`、`validation`）和这些 DTO 的纯函数校验 | 无 | 依赖任何本仓 crate；做 I/O |
| `widget-pkg` | 卡片包规范：`manifest` / `sources` / `config` / `resolvers` / `package` 导入导出 / 沙箱静态扫描；以及依赖 `WidgetPackage` 的几何计算与包装消息（`SandboxVerifyRequest`、`ArtifactSourceReloadResult`） | `hub-contracts` | 放入其他领域的 DTO；代码生成；读取系统环境（过渡期 `detect_system_locale` 等行为函数登记在下方「待迁出」清单，由 `#369` 迁出） |
| `hub-store` | 单一 SQLite 连接管理、`user_version` 版本化迁移、按域划分的 Repository | `hub-contracts`、`widget-pkg` | 发布事件、调度、业务编排 |
| `core-bus` | `EventBus`（pub/sub + samples）、Push 网关、Pull / `local_command` / `agent_monitor` 调度、`proxy`、`secrets`、`resolvers`、通知规则引擎 | `hub-store`、`widget-pkg`、`hub-contracts` | 出现 `acp` / `artifact` / `hitl` / `analytics` / `search` 领域逻辑；对上层的需求一律通过 trait 注入（参照现有 `AcpRouteDeliverer`） |
| `hub-app`（新，目标态） | 非 Agent 域的用例服务：`WidgetService`、`CanvasService`（含 layout / zone / viewport）、`SettingsService`、`SecretService` 等 | `core-bus` 及以下 | 依赖 `agent-workspace`；Agent 域对它的需求通过 hook trait 注入 |
| `agent-workspace`（目标态，由 `core-protocol` 更名） | ACP host / pool / observer、`AcpSessionService`、artifact（`live`/`source`/`archive`/`graph`/`rich`）、HITL、`hub_analytics`、`workspace_search`，以及 MCP server（作为适配器） | `hub-app` 及以下 | MCP tool 直接访问 store |
| `src-tauri` | Tauri IPC 适配、窗口 / 托盘 / 快捷键 / 更新器、组合根（bootstrap 中完成依赖装配） | 全部 | command 内直接编排业务 |
| `schema-export`（bin） | 从 `hub-contracts` 和 `widget-pkg` 导出 `schemas/*.json`（`cargo run -p schema-export -- schemas`） | `hub-contracts`、`widget-pkg` | — |

### 待迁出清单（暂留 `widget-pkg`，由 `#369` 迁走）

以下行为类/环境读取函数暂留 `widget-pkg`（待 `#369` 迁往所属领域，不在 `#364` 中搬迁以控制变更范围）：

| 符号 | 当前位置 | 拟迁往目标 | 责任 Issue |
|---|---|---|---|
| `build_artifact_live_logic_js` | `crates/widget-pkg/src/manifest.rs` | Artifact / 用例域 | `#369` |
| `build_artifact_static_logic_js` | `crates/widget-pkg/src/manifest.rs` | Artifact / 用例域 | `#369` |
| `render_ai_prompt_template` | `crates/widget-pkg/src/manifest.rs` | AI Action / 执行域 | `#369` |
| `resolve_action_cwd` | `crates/widget-pkg/src/manifest.rs` | AI Action / 执行域 | `#369` |
| `expand_tilde_path` | `crates/widget-pkg/src/manifest.rs` | 路径 / 运行时工具 | `#369` |
| `detect_system_locale` | `crates/widget-pkg/src/system_locale.rs` | 桌面 / 平台运行时 | `#369` |

> 迁移过渡期说明：`crates/widget-pkg/src/lib.rs` 暂保留 `pub use hub_contracts::*;` 兼容 shim（由 `#370` 统一清理调用方 import 后删除）。

---

## 2. 入口适配器规则

适用于 **Tauri command**、**MCP tool**、**HTTP handler**。

1. **只做三件事**：解析和校验入参 → 调用服务 → 映射错误并序列化结果。
2. **禁止**直接调用 `bus.store()`、`schedule_widget_sources` / `stop_widget_sources`、业务事件的 `publish`，以及文件系统副作用。这些全部属于服务。
3. **读操作也走服务**（例如 `WidgetService::list_with_state`），不得因为「只是查询」就开后门。
4. **事件来源标记保持不变**：`Origin`（如 `"ui:install"`、`"mcp:widget_write"` 等）由入口构造并传给服务，字符串保持不变。
5. **入口纯度 CI 门禁**：`src-tauri/src/commands/**`、`crates/core-protocol/src/mcp/**` 与 `crates/core-bus/src/server.rs` 生产代码的入口纯度由 `pnpm adapter:check`（`scripts/check-adapter-purity.mjs`）强制校验。

---

## 3. 用例服务规范

- **命名与强类型签名**：命名为 `<Domain>Service`，方法名就是用例名（`install` / `delete` / `rename` / `auto_layout` …）。入参使用强类型 `struct`，不要传 `serde_json::Value`；错误使用领域错误类型（`thiserror`），由入口映射为 `String` 或 `McpError`。
- **一个用例对应一个实现**：校验 → 持久化 → 文件副作用 → 调度 → 发布事件。顺序在服务内固定，各入口不得自行增删步骤。
- **对外契约保持稳定**：事件名、payload、MCP tool 名和参数、Tauri command 名和参数**保持不变**（前端和外部 Agent 不感知）。
- **跨域协作通过 hook trait 完成**：例如 `hub-app` 中的 `CanvasService::delete` 需要终止该画布上的 ACP 会话，就通过 `CanvasDeletionHook` 调用，由 `agent-workspace` 实现并在 `bootstrap` 中注入。

---

## 4. 契约与前端类型

- **唯一真相链**：Rust 类型（`hub-contracts` / `widget-pkg`）→ `schemas/*.json` → **自动生成** `src/contracts/**/*.ts`（通过 `pnpm contracts:gen`）。
- **禁止手改生成物**：`pnpm schema:check` 与 CI 重新生成后 `git diff --exit-code -- schemas src/contracts` 必须为空（字段级防漂移）。
- **严格隔离手写类型**：前端专用的手写类型不得放进 `src/contracts/`。

---

## 5. 存储

- **保持单库与按域 Repository**：`hub-store` 内按域划分 Repository：`widgets`、`canvases`（layouts / zones / viewports）、`notifications`、`secrets`、`acp_sessions`（含 timeline）、`artifacts`（graph / rich）、`analytics`、`search`。
- **版本化迁移**：迁移使用 `PRAGMA user_version` 有序列表。第一个迁移是 **baseline**，必须能识别并接管现有用户库（不丢数据、不重建表）。之后**禁止**再写「按列探测」式迁移。
- **连接模型不变**：本轮不更换连接或并发模型（仍是现有 `Mutex` 语义），只收口访问路径。

---

## 6. 前端分层

```text
src/
├── app/          # 组合根：App.tsx、providers、appCoordinator、全局快捷键、AppModals、HUD 外壳
├── platform/     # 宿主交互唯一出口：api/<domain>.ts（类型化 invoke）、events/（Bus WS + Tauri listen）、runtime.ts、preview/（mock 运行时）
├── contracts/    # 生成的协议类型（取代 generated/）
├── shared/       # ui/、hooks/、lib/、i18n/、theme/（仅 tokens 与主题）
└── features/
    ├── canvas/  widgets/  agent/  artifacts/
    ├── notifications/  hitl/  search/  settings/  desktop/
```

**依赖规则**（由 eslint 强制，`#372` 引入）：

| 层 | 可以 import | 不可以 import |
|---|---|---|
| `app/` | 任意 | — |
| `features/<x>/` | `shared`、`platform`、`contracts`；其他 feature **只能经由** `features/<y>/index.ts` | 其他 feature 的内部文件、`app/` |
| `platform/` | `contracts`、`shared/lib` | `features`、`app` |
| `shared/` | `contracts` | `features`、`platform`、`app` |
| `@tauri-apps/api/*` | 只允许在 `platform/` 中出现 | — |

**feature 内部结构**：
- `components/`：React 组件；同名 `.css` 与组件放在一起，由组件自己 import。
- `hooks/`：该 feature 专属的 React hooks。
- `model/`：纯 TS，不依赖 React，也不调用 `platform`，可直接单测。
- `index.ts`：对外的唯一入口。

**路径别名**：`@app/*`、`@features/*`、`@shared/*`、`@platform/*`、`@contracts/*`，需同时配置在 `tsconfig`、`vite` 和 `vitest` 中。

**过渡期规则**：
- **`#372` 合入前**：`features/` 骨架与路径别名尚未建立时，如业务需求必须新增前端文件，允许暂时写入对应遗留位置（遵循按域/按文件拆分的防冲突约定），但**必须在 PR 中明确说明**并在对应前端迁移 issue 中一并迁出。
- **从 `#372` 到 `#378`**：
  - 遗留目录（`canvas-runtime/`、`components/`、`hooks/`、`state/`、`styles/`、`theme/`、`widgets/`、`demo/`）**冻结**：禁止新增文件，只允许迁出和为迁移所需的最小修改，新代码必须写到目标位置（原 `src/generated/` 已随 `#366` 删除并迁至自动生成的 `src/contracts/`）。
  - eslint 对遗留目录使用 allowlist 放宽规则，`#378` 完成全量迁移后删除遗留目录与 allowlist。

迁移文件时需要同步：
- `tests/` 中的 import 路径（测试文件位置不强制跟随迁移）；
- Vite Worker 的 `new URL(..., import.meta.url)` 引用（`WorkerHost.ts`、`SandboxVerifier.ts`、`CanvasCard.tsx` 等）。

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
3. 按改动范围运行 `cargo fmt --check`、`cargo clippy --workspace --all-targets -D warnings`、`cargo test --workspace`、`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm test:browser`、`pnpm schema:check`（以及 [CONTRIBUTING.md](../CONTRIBUTING.md) 定义的本机快速门禁与云端 CI 全量回归），全部通过。
4. 前端迁移类 PR 必须真实启动应用冒烟（打开画布、`canvas-worker` 卡片、ACP 会话卡、设置页），附截图，并确认控制台 0 报错。
5. 改变边界的 PR，需同步更新本文档末尾的「迁移进度」表。
6. **并发约束**：
   - Rust 轨道（B / C / D）与前端轨道（F）可以并行。
   - 前端迁移（F3–F8）同时最多 2 个 PR 在途。
   - 开工前先 rebase 最新 `main`。

---

## 8. 迁移进度

| 轨道 | Issue | 事项 | 依赖 | 当前状态 |
|---|---|---|---|---|
| 规范 | `#361` | 落地分层规范并修正文档漂移 | — | 已完成 |
| 用例层 | `#362` | `hub-app`：卡片生命周期用例 | `#361` | 已完成 |
| 用例层 | `#363` | ACP 会话用例收口 | `#361` | 已完成 |
| 用例层 | `#365` | `hub-app`：画布 / 布局 / 分区用例 | `#362` | 已完成 |
| 用例层 | `#367` | 剩余直连收口 + 适配器纯度门禁 | `#365`, `#363` | 已完成 |
| 契约 | `#364` | 拆分 `widget-pkg` / 新建 `hub-contracts` | `#361` | 已完成 |
| 契约 | `#366` | 前端契约类型真正生成（`src/contracts`） | `#364` | 已完成 |
| 存储与域 | `#368` | `hub-store` + `user_version` 迁移 | `#367`, `#364` | 已完成（本 PR 落地） |
| 存储与域 | `#369` | `core-bus` 瘦身 / `EventBus` 去 Service Locator | `#368` | 待开工 |
| 存储与域 | `#370` | `core-protocol` 更名 `agent-workspace` | `#369` | 待开工 |
| 前端 | `#371` | `platform` 层（API / 事件 / preview） | `#366` | 已完成 |
| 前端 | `#372` | `features` 骨架 + 别名 + eslint 边界 | `#371` | 已完成（本 PR 落地） |
| 前端 | `#373` | 迁移 `hitl` / `notifications` / `search` | `#372` | 待开工 |
| 前端 | `#374` | 迁移 `settings` / `desktop` | `#372` | 待开工 |
| 前端 | `#375` | 迁移 `artifacts` | `#372` | 已完成（本 PR 落地） |
| 前端 | `#376` | 迁移 `widgets` | `#372` | 待开工 |
| 前端 | `#377` | 迁移 `agent` | `#375` | 已完成（本 PR 落地） |
| 前端 | `#378` | 迁移 `canvas` + 删除遗留目录 + 收紧规则 | `#373`, `#374`, `#376`, `#377` | 待开工 |
