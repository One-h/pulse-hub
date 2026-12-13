# Pulse Hub 架构设计

## 1. 设计目标

Pulse Hub 是一个跨平台（macOS / Windows）悬浮动态信息画布与本地多 Agent 协作工作台，围绕**卡片信息画布**与**Agent 工作台**两条并列主线设计，核心解决三个矛盾：
1. **高自由度 vs 低资源占用**：既能呈现流畅的动态画面与动画，又保证静止 `0 FPS`、后台冻结、空画布 `≤ 80 MB` 内存。
2. **AI 参与创作与协作 vs 运行期零 Token**：Agent 通过 ACP + MCP 参与卡片创作与工作台任务交付，日常数据卡片一旦通过沙箱验证即固化为确定性 `Widget Package`，运行期零 AI 调用。
3. **个人定制 vs 一键分享**：开发者手写插件与 Agent 生成卡片采用完全一致的包格式，支持导出分享与安全安装。

---

## 2. 平台与 Agent 能力边界（Platform vs. Agent Boundary）

为防止后续迭代将特定业务流程（如 GitHub Issue/PR 处理、Jira 工单同步、Sentry 告警分诊等）硬编码进 Pulse Hub 底座，全仓库将以下能力划分固化为**长期架构红线**：

### 2.1 平台层只提供通用基础设施与安全护栏

Pulse Hub 底座各模块（详见 [docs/layering.md](./layering.md) 中的 Rust 8 crate 目标分层与前端 `features/` 分层规范）仅负责领域无关的通用能力：

1. **通用 Event Bus 与调度机制**：提供 Push 网关（HTTP Webhook / WebSocket）、声明式 Pull / `local_command` / `agent_monitor` 调度、条件规则匹配、冷却与去重（`forSec` / `cooldownSec`），不内置特定第三方系统的业务语义或字段解析。
2. **通用会话生命周期与 MCP 控制原语**：通过 `acp_list` / `acp_read` / `acp_spawn` / `acp_send` / `acp_cancel`（以及 `canvas_*`、`widget_*`、`topic_*`、`ui_*`）暴露标准化的画布排布、跨引擎子进程托管、非阻塞指令排队与状态可视化能力。
3. **平台级防失控与安全护栏**：
   - 并发运行上限控制（`maxConcurrentAcpSessions`，达上限时拒绝派发并明确报错）；
   - 调度来源留痕（在时间线标注消息派发来源，便于人类追溯、暂停或接管）；
   - ACP 权限审批、声明式网络/命令白名单、敏感凭据隔离与脱敏、`ui_ask` 人类介入（HITL）及一键取消/回收。

### 2.2 具体业务决策与工作流完全归属 Agent 与上层卡片

1. **严禁向平台核心硬编码具体业务流**：底座代码绝不写死 GitHub、Jira、Sentry、特定仓库分支/worktree 命名策略或业务编排状态机。
2. **业务判断与编排自治**：采集哪些数据源、如何判断事件是否需要处置、选用哪个 ACP 引擎或模型、使用哪个工作目录或分支策略、如何拆解并派发子会话任务，全部由上层 Widget 卡片包（`manifest` / `logic` / `actions`）与 Agent（侧边抽屉、画布会话卡或外部 CLI Agent）自行决策并通过通用原语组合完成。

---

## 3. 总体架构与双主线模型

```mermaid
flowchart LR
    subgraph External["外部与本地数据源"]
        Push["Push: Webhook / WS / CLI"]
        Pull["Pull: 外部 API / 内网服务 (Ollama/Docker/HA)"]
    end

    subgraph RustCore["Rust 底座 (Tauri v2 · 目标分层见 docs/layering.md)"]
        Bus["core-bus + hub-store\nEvent Bus / Pull 调度 / Proxy / SQLite"]
        App["hub-app\n非 Agent 域用例服务"]
        Workspace["agent-workspace (现 core-protocol)\nACP Host / Artifact / HITL / Search / MCP"]
        Shell["src-tauri\nIPC 适配 + 窗口 / 托盘 / 可见性信号"]
    end

    subgraph Agent["按需外部 Agent (ACP · 按引擎共享进程多路复用)"]
        ExtAgent["Claude Code / Codex / AGY / OpenCode / DSH ..."]
    end

    subgraph Frontend["前端运行时 (WebView · features/ 分层)"]
        LogicW["Logic Web Worker\n(无 I/O, 50ms 超时)"]
        Canvas["Hybrid Canvas & Agent Workspace UI\n底层 Canvas + Schema/SVG/HTML + ACP/Artifact/HITL/Search"]
        ViewW["View Worker Pool\n(OffscreenCanvas, ≤ 8ms/帧)"]
    end

    Push --> Bus
    Pull <--> Bus
    Bus --> App
    App <--> Workspace
    Workspace <== "ACP (stdio JSON-RPC)\nsession/new 注入 MCP" ==> ExtAgent
    ExtAgent -. "调用 MCP Tools" .-> Workspace
    Shell --> Workspace
    Shell --> Canvas
    Bus -- "原始事件 / State 增量" --> LogicW
    LogicW -- "nextState 回写 & 渲染触发" --> Canvas
    Canvas <--> ViewW
```

### 主线一：卡片信息画布（Widget Canvas · 双路径模型）
- **创作 / 修改路径（Slow Path · ACP + MCP）**：
  1. 用户在画布或浮层呼出对话，Rust 底座通过 ACP 按需拉起（或复用）对应引擎的共享外部 Agent 进程，并在 `session/new` 中注入 Pulse Hub 本地 MCP Server。
  2. Agent 调用 MCP Tools 查看数据样本、编写 `manifest` / `logic` / `view`、触发沙箱试跑并自愈修复。
  3. 验证通过后固化为标准 `Widget Package` 并热更新到画布；外部 Agent 按引擎维护单一共享进程，未发起对话前保持 `0 MB`，关闭应用或手动断开连接时释放全部子进程至 `0 MB`。
- **日常运行路径（Fast Path · 确定性执行）**：
  1. `core-bus` 接收 Push 事件或按 Manifest 声明定时 Pull 数据（通过 Rust 代理自动解密本地加密 SQLite 中的 Secret 并注入 Header）。
  2. 事件经前端 `logic` Worker 清洗计算 `nextState` 并持久化至 SQLite。
  3. 仅推送变更后的 State 增量给对应卡片，唤醒按需渲染（`Schema/SVG`、`html-sandbox` 或 `OffscreenCanvas` Worker）。

### 主线二：Agent 工作台（Agent Workspace）
与卡片信息画布并列，Pulse Hub 将本地多 Agent 的编排、交付、伴随观测、人工审批与全局检索组织为统一桌面工作台：
1. **ACP 会话卡与按引擎共享进程多路复用**：支持多引擎并发会话卡、父子血缘追踪（`acp_spawn`）、非阻塞指令排队、会话级 `session/cancel` 与中断恢复；每个引擎全局懒启动并复用单一共享子进程（多会话严格按 `sessionId` 隔离，手动断开或退出应用时统一清理至 `0 MB`）。
2. **结构化产物交付（`artifact` / `graph` / `rich`）**：Agent 通过 `canvas_deliver`、`canvas_graph_patch` 与 `canvas_rich_patch` 将 `markdown`、`html`、`pr`、`rich`（15 种原生 UI 块）以及演进式可回放图谱 `graph`（Living Graph 2.0，支持因果高亮、时间线回放与分支分叉）沉淀为画布上的版本化独立卡片，并支持通过 `liveProposal` 受控升级为实时卡片。
3. **伴随 `observer`**：监听会话执行状态与上下文变化，协同生成/更新画布产物、进度摘要与关联图谱。
4. **人类介入（HITL）**：通过 `ui_ask`（阻塞式确认 / 选择 / 结构化表单）与 `ui_present`（非阻塞状态 / 进度卡）在收件箱托盘中收口高敏审批与人工决策，不污染画布主排版。
5. **全工作区检索（Workspace Search / `⌘K`）**：基于 SQLite FTS 与本地索引覆盖画布、ACP 会话（含归档）、交付产物与图谱、画布卡片及快捷命令，实现秒级定位与 Focus 跳转。

---

## 4. 混合画布与低功耗调度

### 4.1 三层画布结构
1. **底层全局 Canvas**：背景网格、数据推送时的流光连线与脉冲反馈。
2. **中层卡片节点层**（共享 GPU `transform: translate3d() scale()`）：
   - `schema`：声明式原子组件（指标卡、列表、图表、快捷按钮），适合高信息密度与文字复制。
   - `svg`：矢量图形 + CSS 动效。
   - `canvas-worker`：独立 `Web Worker + OffscreenCanvas`，适合波形、雷达、粒子等高动态画面。
3. **顶层 HUD 浮层**：ACP 对话框、快捷命令栏、高优告警 Toast、权限确认弹窗。

### 4.2 资源与可见性状态机
| 窗口 / 卡片状态 | Canvas 渲染帧率 | Worker 策略 | Pull 调度器 |
| :--- | :--- | :--- | :--- |
| **前台聚焦 + 动画活跃** | 最高 `60fps`（超 `8ms` 降 `30fps`，超 `16ms` 降 `15fps`） | 最多 `5` 个活跃 Canvas Worker | 按 Manifest 正常间隔 |
| **前台静止（`render` 返回 `false`）** | **`0 FPS`**（停止 RAF） | 保持待命，无定时开销 | 按 Manifest 正常间隔 |
| **卡片离屏 / 超出并发上限** | **`0 FPS`** | 截帧为 `ImageBitmap` 后回收 Worker | 正常或按优先级降频 |
| **窗口隐藏到托盘 / 被遮挡 / 锁屏** | **`0 FPS`** | 冻结所有 Canvas Worker；保留隐藏 WebView 供 `logic` Worker 处理后台事件 | 非高优 Pull 自动拉长间隔或暂停 |

---

## 5. 仓库目录结构

> 完整分层规则、依赖约束与迁移进度见 [docs/layering.md](./layering.md)（前端 `src/` `features/` 分层已全量落地；Rust Workspace `#369` / `#370` 仍在按计划演进）。

```text
pulse-hub/
├── AGENTS.md                        # 工程红线、模块边界与入口规则
├── CONTRIBUTING.md                  # 提交、测试与 PR 规范
├── docs/
│   ├── architecture.md              # 本文档（总体架构与双主线模型）
│   ├── layering.md                  # 分层架构规范、依赖矩阵与迁移进度
│   ├── protocol-spec.md             # Widget Package / Push-Pull / MCP / ACP 契约
│   └── ui-copy-guidelines.md        # UI 文案与信息分层规范
├── schemas/                         # 由 schema-export 生成的 JSON Schema（唯一真相源）
├── widgets/                         # 内置示例卡片包（manifest.json + catalog.json）
├── crates/                          # Rust Workspace
│   ├── hub-contracts/               # [目标态] 跨边界 DTO 与纯校验（零本仓依赖）
│   ├── widget-pkg/                  # 卡片包规范、导入导出、沙箱静态扫描与几何计算
│   ├── hub-store/                   # [目标态] 单库 SQLite、user_version 迁移与按域 Repository
│   ├── core-bus/                    # EventBus、Push 网关、Pull/CLI 调度、proxy、secrets、规则引擎
│   ├── hub-app/                     # [目标态] 非 Agent 域用例服务（WidgetService / CanvasService 等）
│   ├── agent-workspace/             # [目标态，现 core-protocol] ACP / Artifact / HITL / 检索 / MCP
│   └── schema-export/               # [目标态 bin] 导出 schemas/*.json
├── src-tauri/                       # desktop-shell（Tauri IPC 适配、窗口、托盘、组合根）
├── src/                             # 前端分层（React + TypeScript；顶层由 boundaries:check 强制白名单）
│   ├── app/                         # 组合根：App.tsx、providers、appCoordinator、useBusEvents、HUD 外壳
│   ├── platform/                    # 宿主交互唯一出口（api/、events/、runtime.ts、preview/）
│   ├── contracts/                   # 从 schemas/*.json 自动生成的 TS 类型
│   ├── shared/                      # ui/、hooks/、lib/、i18n/、theme/（仅 tokens 与主题）
│   ├── features/                    # 按业务域聚合（components/ + 同名 .css、hooks/、model/、index.ts）
│   │   ├── canvas/                  # 混合画布、视口引擎、手势、脉冲光束、分区框、迷你地图
│   │   ├── widgets/                 # 卡片渲染宿主、Worker/HTML 沙箱（含 workers/）与内置目录
│   │   ├── agent/                   # ACP 会话卡、抽屉、血缘连线与伴随 observer UI
│   │   ├── artifacts/               # rich / graph (Living Graph) / pr / html / markdown 交付卡
│   │   ├── notifications/           # 通知中心与规则路由设置
│   │   ├── hitl/                    # ui_ask / ui_present 人工介入托盘
│   │   ├── search/                  # 全局命令面板（⌘K）与工作区检索
│   │   ├── settings/                # 设置弹窗与页签注册
│   │   └── desktop/                 # 贴边呼出、窗口/托盘状态与快捷键交互
│   ├── main.tsx                     # 前端挂载入口
│   └── vite-env.d.ts                # Vite 类型声明
└── tests/                           # L1 单测、L2 安全沙箱、L3 协议集成与 Tier 2 浏览器测试
```
