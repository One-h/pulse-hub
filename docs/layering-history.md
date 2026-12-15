# Pulse Hub 分层架构演进历史（附录）

> 本文档为 [docs/layering.md](./layering.md) 的历史附录，保留三轮架构分层整理（Epic `#360`、`#397`、`#424`）的背景说明、依赖图与迁移进度表；现行有效规则以 [docs/layering.md](./layering.md) 为准。

---

## 第一轮：基础分层整理（Epic `#360` · 已完成）

第一轮整理确立了 Rust 8 Crate 分层（将原 `core-protocol` 更名为 `agent-workspace` 并清理兼容 re-export）、`hub-app` 用例层、`hub-store` 与 `PRAGMA user_version` 版本化迁移、`core-bus` 去 Service Locator，以及前端 `platform/` + `shared/` + `contracts/` + `features/` 目录迁移与遗留目录清理（删除旧 `src/canvas-runtime/`、`src/hooks/`、`src/components/`、`src/generated/`）。

### 迁移进度（第一轮 Epic `#360`）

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

> 备注：`#369` 同时迁出了原暂留 `widget-pkg` 的 6 个行为/环境读取函数（`build_artifact_live_logic_js`、`build_artifact_static_logic_js`、`render_ai_prompt_template`、`resolve_action_cwd`、`expand_tilde_path`、`detect_system_locale`）。

---

## 第二轮：语义纯度、唯一组合根与前端单向分层（Epic `#397` · 已完成）

针对第一轮合入后暴露出的适配器语义膨胀、跨 IPC 类型未闭环、画布几何分散、多组合根与前端 feature 网状循环依赖等问题，第二轮整理收紧了 6 项约束并纳入 CI 门禁：入口适配器升级为语义纯度与行数预算、全量跨 IPC DTO 进入 `hub-contracts` 并禁止前端重名导出、纯画布几何与落位收口到 `hub-app`、唯一组合根收归 `src-tauri/src/bootstrap.rs`、前端确立 L0–L5 单向依赖与注册式扩展、`preview` 改为 mock transport。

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

### 迁移进度（第二轮 Epic `#397`）

| 轨道 | Issue | 事项 | 依赖 | 当前状态 |
|---|---|---|---|---|
| 规范 | `#398` | 分层规范第二版写入 `docs/layering.md` 与 `AGENTS.md` | — | 已完成 |
| 契约 | `#399` | Tauri / MCP 跨 IPC DTO 全部纳入 `hub-contracts` 生成链，删除前端手写类型并新增重名类型门禁 | `#398` | 已完成 |
| Rust | `#400` | 画布几何集中到 `hub-app::canvas_geometry`，`CanvasService::place_card` 成为唯一落位入口 | `#398` | 已完成 |
| Rust | `#401` | 按子用例拆分 `AcpSessionService`（`service/` 目录） | `#399` | 已完成 |
| Rust | `#402` | 新建 `DeliverService`：交付与 Rich Patch 用例迁出 MCP 适配器，服务不再依赖适配器 | `#400`, `#399` | 已完成 |
| Rust | `#403` | 唯一组合根：`Services` 统一注入 `AppContext` / `McpServer`，并升级为语义纯度与行数预算门禁 | `#402`, `#401` | 已完成（Rust 第二轮收官） |
| 前端 | `#404` | 前端预览模式改为 mock transport，清除 `features/` / `app/` 中 `isTauriRuntime` 分支 | `#399` | 已完成 |
| 前端 | `#405` | 前端共享内核归位：跨领域常量 / 工具 / 桌面设置模型下沉，领域逻辑迁出 `shared/lib` | `#404` | 已完成 |
| 前端 | `#406` | 画布引擎解耦：卡片类型注册表 + 工作区装配迁到 `app/`，`canvas` 不再依赖任何 feature | `#405` | 已完成 |
| 前端 | `#407` | 前端剩余上行依赖倒置（端口 / 插槽）+ Bus 事件处理器注册化 | `#406` | 已完成 |
| 前端 | `#408` | 前端层级依赖与防循环门禁、收窄 `index.ts` 导出（≤ 40）、第二轮文档收尾 | `#407` | 已完成（前端第二轮收官） |

> 历史背景说明：第一轮与第二轮执行期曾设有并发约束（如前端轨道同时最多 2 个 PR 在途、变更边界时同步更新进度表）；两轮收官后，该波次并发限制已随迁移结束而自然退出。

---

## 第三轮：数据契约强类型、落位权威与契约纯度（Epic `#424` · 已完成）

针对前两轮合入后暴露出的核心数据契约缺乏强类型（积木块、MCP 入参、`hub.*` 系统事件）、卡片落位权威分散在前后端、`hub-contracts` 混入领域行为与 `hub-store` 承担领域计算等问题，第三轮整理将积木块、MCP 入参与 `HubEvent` 全部纳入生成链，将落位权威收归后端，并将领域计算从 `hub-contracts` 与 `hub-store` 中剥离。随后 `#441` 补齐了 `fixtures/rich-blocks/` 双端积木块一致性测试，`#442` 将测试推送收归 `platform` 并用 ESLint 禁止 `app/` 与 `features/` 直连网络，`#443` 将 `docs/layering.md` 重写为按主题组织的现行规范并将历史进度归档至本文档。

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

### 迁移进度（第三轮 Epic `#424` 及后续收尾）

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
| 后续加固 | `#441` | 共用 `fixtures/rich-blocks/` 联合约束 Rust `RichBlock` 反序列化与前端 `coerceRichBlocks` | `#429` | 已完成 |
| 后续加固 | `#442` | 测试推送统一收归 `bus_send_test_push` 并由 ESLint 禁止 `app/` 与 `features/` 直连网络 | `#427` | 已完成 |
| 文档收整 | `#443` | 合并 `docs/layering.md` 为按主题组织的现行规范、历史移入附录、修复失效链接并接入链接检查门禁 | `#441`, `#442` | 已完成 |
