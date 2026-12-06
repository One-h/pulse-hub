# Pulse Hub 架构设计

## 1. 设计目标

Pulse Hub 是一个跨平台（macOS / Windows）悬浮动态信息画布，核心解决三个矛盾：
1. **高自由度 vs 低资源占用**：既能呈现流畅的动态画面与动画，又保证静止 `0 FPS`、后台冻结、空画布 `≤ 80 MB` 内存。
2. **AI 参与创作 vs 运行期零 Token**：Agent 通过 ACP + MCP 参与卡片的数据逻辑和渲染画面创作，一旦通过沙箱验证即固化为确定性 `Widget Package`，运行期零 AI 调用。
3. **个人定制 vs 一键分享**：开发者手写插件与 Agent 生成卡片采用完全一致的包格式，支持导出分享与安全安装。

---

## 2. 平台与 Agent 能力边界（Platform vs. Agent Boundary）

为防止后续迭代将特定业务流程（如 GitHub Issue/PR 处理、Jira 工单同步、Sentry 告警分诊等）硬编码进 Pulse Hub 底座，全仓库将以下能力划分固化为**长期架构红线**：

### 2.1 平台层只提供通用基础设施与安全护栏

Pulse Hub 核心模块（`widget-pkg`、`core-bus`、`core-protocol`、`canvas-runtime`、`desktop-shell`）仅负责领域无关的通用能力：

1. **通用 Event Bus 与调度机制**：提供 Push 网关（HTTP Webhook / WebSocket）、声明式 Pull / `local_command` / `agent_monitor` 调度、条件规则匹配、冷却与去重（`forSec` / `cooldownSec`），不内置特定第三方系统的业务语义或字段解析。
2. **通用会话生命周期与 MCP 控制原语**：通过 `acp.list` / `acp.read` / `acp.spawn` / `acp.send` / `acp.cancel`（以及 `canvas.*`、`widget.*`、`topic.*`、`ui.*`）暴露标准化的画布排布、跨引擎子进程托管、非阻塞指令排队与状态可视化能力。
3. **平台级防失控与安全护栏**：
   - 并发运行上限控制（`maxConcurrentAcpSessions`，达上限时拒绝派发并明确报错）；
   - 调度来源留痕（在时间线标注消息派发来源，便于人类追溯、暂停或接管）；
   - ACP 权限审批、声明式网络/命令白名单、敏感凭据隔离与脱敏、`ui.ask` 人类介入（HITL）及一键取消/回收。

### 2.2 具体业务决策与工作流完全归属 Agent 与上层卡片

1. **严禁向平台核心硬编码具体业务流**：底座代码绝不写死 GitHub、Jira、Sentry、特定仓库分支/worktree 命名策略或业务编排状态机。
2. **业务判断与编排自治**：采集哪些数据源、如何判断事件是否需要处置、选用哪个 ACP 引擎或模型、使用哪个工作目录或分支策略、如何拆解并派发子会话任务，全部由上层 Widget 卡片包（`manifest` / `logic` / `actions`）与 Agent（侧边抽屉、画布会话卡或外部 CLI Agent）自行决策并通过通用原语组合完成。

---

## 3. 总体架构与双路径模型

```mermaid
flowchart LR
    subgraph External["外部与本地数据源"]
        Push["Push: Webhook / WS / CLI"]
        Pull["Pull: 外部 API / 内网服务 (Ollama/Docker/HA)"]
    end

    subgraph RustCore["Rust 底座 (Tauri v2)"]
        Bus["core-bus\nEvent Bus / Pull Scheduler / Proxy / SQLite"]
        Proto["core-protocol\nMCP Server + ACP Client"]
        Shell["desktop-shell\n窗口 / 托盘 / 可见性信号"]
    end

    subgraph Agent["按需外部 Agent (ACP)"]
        ExtAgent["Claude Code / Codex / OpenCode ..."]
    end

    subgraph Frontend["前端运行时 (WebView)"]
        LogicW["Logic Web Worker\n(无 I/O, 50ms 超时)"]
        Canvas["Hybrid Canvas\n底层 Canvas + Schema/SVG 层"]
        ViewW["View Worker Pool\n(OffscreenCanvas, ≤ 8ms/帧)"]
    end

    Push --> Bus
    Pull <--> Bus
    Bus <--> Proto
    Proto <== "ACP (stdio JSON-RPC)\nsession/new 注入 MCP" ==> ExtAgent
    ExtAgent -. "调用 MCP Tools" .-> Proto
    Shell --> Bus
    Shell --> Canvas
    Bus -- "原始事件 / State 增量" --> LogicW
    LogicW -- "nextState 回写 & 渲染触发" --> Canvas
    Canvas <--> ViewW
```

### 双路径执行模型
- **创作 / 修改路径（Slow Path · ACP + MCP）**：
  1. 用户在悬浮浮层呼出对话，Rust `core-protocol` 通过 ACP 按需启动本地外部 Agent，并在 `session/new` 中注入 Pulse Hub 本地 MCP Server。
  2. Agent 调用 MCP Tools 查看数据样本、编写 `manifest` / `logic` / `view`、触发沙箱试跑并自愈修复。
  3. 验证通过后固化为标准 `Widget Package` 并热更新到画布；对话结束空闲超时后回收外部 Agent 子进程（空闲内存 `0 MB`）。
- **日常运行路径（Fast Path · 确定性执行）**：
  1. `core-bus` 接收 Push 事件或按 Manifest 声明定时 Pull 数据（通过 Rust 代理自动解密本地加密 SQLite 中的 Secret 并注入 Header）。
  2. 事件经前端 `logic` Worker 清洗计算 `nextState` 并持久化至 SQLite。
  3. 仅推送变更后的 State 增量给对应卡片，唤醒按需渲染（`Schema/SVG` 或 `OffscreenCanvas` Worker）。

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

## 5. 推荐仓库目录结构

```text
pulse-hub/
├── AGENTS.md                        # 工程红线与模块边界
├── CONTRIBUTING.md                  # 提交、测试与 PR 规范
├── docs/
│   ├── architecture.md              # 本文档
│   └── protocol-spec.md             # Widget Package / Push-Pull / MCP / ACP 契约
├── schemas/                         # 自动生成的 JSON Schema（唯一真相源）
├── crates/                          # Rust Workspace
│   ├── widget-pkg/                  # Manifest Schema、打包导入导出与静态校验
│   ├── core-bus/                    # Axum Push 网关、Pull 调度、Event Bus、SQLite、代理
│   └── core-protocol/               # MCP Server + ACP Client
├── src-tauri/                       # desktop-shell（Tauri v2 入口、窗口、托盘、可见性信号）
├── src/                             # 前端（React + TypeScript）
│   ├── canvas-runtime/              # 视口引擎、混合画布、按需 RAF、Worker 池与熔断
│   ├── workers/                     # logic-sandbox.worker.ts & canvas-sandbox.worker.ts
│   ├── components/                  # Schema 原子组件库 & ACP 浮层 UI
│   └── generated/                   # 从 schemas/ 自动生成的 TS 类型
└── tests/                           # L2 安全恶意插件用例集 & L3 协议集成测试
```
