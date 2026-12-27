<div align="center">
  <p>
    <a href="./README.md">English</a> | <strong>简体中文</strong>
  </p>
  <img src="./assets/icon.png" alt="Pulse Hub Icon" width="108" height="108" />
  <h1>Pulse Hub</h1>
  <p>
    <a href="https://github.com/One-h/pulse-hub/releases/latest"><img src="https://img.shields.io/github/v/release/One-h/pulse-hub?label=Latest%20Release" alt="Latest Release" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/github/license/One-h/pulse-hub?label=License" alt="MIT License" /></a>
    <a href="#30-秒极速上手"><img src="https://img.shields.io/badge/macOS-Apple%20Silicon%20%2F%20Intel-555555" alt="macOS: Apple Silicon / Intel" /></a>
    <a href="https://pulse-hub.cloud.run"><img src="https://img.shields.io/badge/Website-pulse--hub.cloud.run-7c8cf8" alt="官网与在线体验" /></a>
    <a href="https://github.com/One-h/homebrew-tap/blob/main/Casks/pulse-hub.rb"><img src="https://img.shields.io/badge/Homebrew-Cask-fbb040" alt="Homebrew Cask" /></a>
  </p>
  <p>
    <strong>用空间桌面画布（spatial desktop canvas）实现本地多智能体编排（multi-agent orchestration）。</strong>
  </p>
  <p>
    <a href="https://pulse-hub.cloud.run"><strong>官网与在线体验</strong></a> •
    <a href="#30-秒极速上手">30 秒上手</a> •
    <a href="#核心能力">核心能力</a> •
    <a href="#演示">演示</a> •
    <a href="#主题与交互体验">主题与体验</a> •
    <a href="#渲染器与内置卡片19">内置卡片 (19)</a> •
    <a href="#mcp-工具集32">MCP 工具 (32)</a> •
    <a href="#快捷键">快捷键</a> •
    <a href="#安装与构建">安装与构建</a> •
    <a href="#参与贡献与技术文档">技术文档</a>
  </p>
  <br />
  <video src="https://github.com/user-attachments/assets/59de4bee-9124-4075-b378-79fc6d3e8122" width="100%" controls muted></video>
  <p>
    <sub>
      <strong>30 秒产品演示</strong>（<code>1440×810</code> · <code>30 FPS</code> · 无声）：多 Agent 并行拉起（<code>⌘N</code>）→ 画布化交付、血缘连线与 Living Graph 2.0 → <code>0 FPS</code> 待机桌面墙。<br />
      亦可查看 <a href="https://github.com/user-attachments/assets/8ca61a92-106b-4898-899d-1672b50a7bbe">GIF 动态预览</a> 或 <a href="./assets/showcase/hero-canvas.png">静态桌面墙截图</a>。
    </sub>
  </p>
</div>

---

## 30 秒极速上手

> **并行评审同一个 PR。** 让 Claude Code 排查回归风险，让 Codex 找出漏测场景。两张结果卡并排看，不用来回切换终端标签页，也不用在单 Agent IDE 里翻聊天记录。
>
> Pulse Hub 通过 **ACP** 启动本地会话，也支持 OpenCode 和 Antigravity。让每个 Agent 调用 **MCP** 工具 `canvas_deliver`，就能把评审结果放到画布上，保留每一版。

**macOS 通过 Homebrew 安装**

```bash
brew install --cask One-h/tap/pulse-hub
```

Pulse Hub 尚未通过 Apple 公证。请先确认你信任[发布者和 Tap](https://github.com/One-h/homebrew-tap)，并核对下载文件。若提示缺少 Tap，运行 `brew tap One-h/tap` 后重试。若 Homebrew 提示需要信任，请仅授权该 Cask（`brew trust --cask One-h/tap/pulse-hub`），再重试安装。若首次启动时 macOS 无法验证开发者，可在「系统设置 → 隐私与安全性」中选择[仍要打开](https://support.apple.com/zh-cn/102445)。

仅在仍支持该选项的旧版 Homebrew 上，才可用 `brew install --cask --no-quarantine One-h/tap/pulse-hub` 跳过下载隔离。该选项在 5.0 弃用、[5.1 禁用](https://github.com/Homebrew/brew/commit/20762967fc8c6ac82bbc26508dc93f3ee3db176e)、6.0 移除。

**下载最新版本（[`v0.1.27`](https://github.com/One-h/pulse-hub/releases/tag/v0.1.27)）：**

| 平台 | 直链下载 |
| :--- | :--- |
| **macOS（Apple Silicon）** | [Pulse-Hub_0.1.27_aarch64.dmg](https://github.com/One-h/pulse-hub/releases/download/v0.1.27/Pulse-Hub_0.1.27_aarch64.dmg) |
| **macOS（Intel）** | [Pulse-Hub_0.1.27_x64.dmg](https://github.com/One-h/pulse-hub/releases/download/v0.1.27/Pulse-Hub_0.1.27_x64.dmg) |
| **Windows（x64）** | [Pulse-Hub_0.1.27_x64-setup.exe](https://github.com/One-h/pulse-hub/releases/download/v0.1.27/Pulse-Hub_0.1.27_x64-setup.exe) · [MSI 安装包](https://github.com/One-h/pulse-hub/releases/download/v0.1.27/Pulse-Hub_0.1.27_x64_en-US.msi) |
| **Linux** | `v0.1.27` 暂未打包预编译安装包，请参考[从源码构建与运行](#从源码构建与运行) |
| **校验与历史版本** | [SHA256SUMS.txt](https://github.com/One-h/pulse-hub/releases/download/v0.1.27/SHA256SUMS.txt) · [全部 Releases](https://github.com/One-h/pulse-hub/releases) |

**无需 CLI 即可查看默认画布上的 CPU 脉冲雷达和系统指标。要创建 Agent 交付卡片，请按以下 3 步操作。**

1. **启动 Pulse Hub**，可通过 Homebrew 或对应平台的安装包安装（若遇未签名系统拦截提示，见下方[首次启动说明](#预编译安装包)）。
2. **按 `⌘N` / `Ctrl+N`**，选择本机已安装的 CLI Agent：`claude`、`codex`、`opencode`、`agy` 或 `dsh`。
3. **触发一次交付**，让 Agent 输出评审报告、排查图谱或状态总览，看结构化、可交互的卡片直接落在会话旁边。

---

## 为什么选择 Pulse Hub？

当你同时开着 3–5 个终端窗口跑 AI 编程 Agent 时，上下文切换和翻日志很容易失控。Pulse Hub 把「常驻桌面信息墙」和「本地多 Agent 协作画布」合二为一：

- **相比多终端分屏**：每个 **ACP** 会话是一张可拖动、可缩放、带父子谱系连线的画布卡片；中间思考和工具调用自动折叠为单行摘要，时间线始终清爽。
- **相比传统 IDE 对话框**：复杂输出不再沉没在聊天记录里，而是以版本化的 **Rich 卡片**、**Living Graph 2.0 因果图谱**、**PR 评审卡**、**交互式 HTML** 和 **Markdown 报告** 直接落盘画布。
- **事件驱动与壁钟定时**：本地事件总线、确定性规则引擎和原生定时触发器，可以把 CI 状态、Webhook、本机指标和定时巡检自动路由到桌面通知或指定 Agent 会话。
- **严格沙箱与极致省电**：所有卡片默认零权限、可导出为 `.pulsewidget` 分享；密钥以 `AES-256-GCM` 加密隔离在本地底座；静止态强制 **`0 FPS`**（CPU `< 0.5%`），隐藏窗口自动冻结动画。

---

## 核心能力

### 1. 多 Agent ACP 编排

- **5 个内置本地引擎 + 自定义 ACP**：原生支持 **Claude Code**（`claude`）、**Codex**（`codex`）、**Antigravity**（`agy`）、**OpenCode**（`opencode`）与 **DSH**（`dsh`），也支持在设置中配置自定义 ACP 启动命令。
- **`⌘N` / `Ctrl+N` 极速建会话与记忆默认**：自动记住上次的工作目录、引擎、权限模式（`ask` / `auto_allow` / `plan`）、是否自动交付画布产物，以及**按引擎隔离**的模型和思考等级，不会串引擎。
- **多模态附件与回合折叠**：支持粘贴或拖拽图片（最大 10 MB）与本地文件（最大 20 MB，单次最多 8 个），自动拦截不安全载荷；每轮中间步骤与工具调用默认折叠为紧凑状态条。
- **父子谱系与 `@card` / `@zone` 上下文**：通过 `acp_spawn(parentSessionId)` 派生的子会话与通过 `canvas_deliver(sourceSessionId)` 交付的产物自动绘制连线；对话中可直接引用画布卡片或分区上下文。
- **共享进程复用与生命周期保护**：每个引擎仅按需拉起一个共享子进程多路复用（取消单轮不会杀掉共享进程），退出或手动断开后释放至 `0 MB`；支持 `maxConcurrentAcpSessions` 并发上限（默认 `4`）、重启自动恢复中断会话，以及归档/删除时的 `cascadeArtifacts` 策略。

### 2. 画布化交付与 Living Graph 2.0

开启「自动交付画布产物」或由 Agent 调用 `canvas_deliver` 后，复杂结果会以独立、带版本号（`v1`、`v2`……）的沙箱卡片落在源会话旁边：

- **`rich`（原生 `SchemaCard`，18 种积木块）**：
  - *数据*：`kpi`、`progress`、`sparkline`（`line` / `area` / `bar`）、`bar_chart`（支持 `compareValue` 对比与自动差值百分比）
  - *状态*：`status_grid`、`table`、`checklist`、`timeline`、`log`、`callout`
  - *图表与白板*：`flow`（自动拓扑流程图）、`sketch`（草图/架构示意）
  - *媒体与正文*：`media_compare`（可拖动前后对比滑块与多栏画廊）、`image`、`markdown`
  - *布局*：`row`、`grid`、`tabs`
  - 配合 `canvas_rich_patch` 支持低 Token 增量更新指定积木块。
- **`graph`（Living Graph 2.0）**：通过 `canvas_graph_patch` 与 `canvas_graph_read` 增量构建因果与架构图谱，支持 `LR` / `TB` 自动布局、上下游因果路径高亮、SQLite 持久化**逐步时间线回放**（`1x` / `2x`）与**分支探索（Fork）**，静止时保持 `0 FPS`。
- **`pr` / `html` / `markdown`**：分别用于结构化 PR 评审卡、`<iframe sandbox="allow-scripts">` 交互原型与完整技术报告。
- **语言自动对齐与零权限 `liveProposal`**：自动向 Agent 同步当前界面语言（`zh-CN` / `en-US`）；任何静态产物都可附带 `liveProposal` 申请升级为实时卡片，但默认进入零权限 `pending_approval` 状态，须由用户显式审批（权限扩大时会自动重置审批）。

### 3. 任务簇与一键结案

- **按任务簇自动布局（`cluster`）**：一键把每个会话与其关联产物就近归组排布，与 `grid`、`masonry`、`focus` 四种布局策略并存，自动保留固定、隐藏和已归档卡片。
- **自动任务分区框与收拢产物（Gather）**：可选为含产物的任务簇自动生成可折叠分区框（不覆盖手动分区）；也可在会话标题栏一键将散落各处的关联产物收拢到卡片右侧。
- **一键批量结案**：从顶栏或布局菜单一键查看当前画布已完成/空闲会话及关联产物，批量归档结案并可选自动重排剩余卡片，随时可从归档抽屉找回。

### 4. Quick Capture 全局极速捕获

- 默认按下 **`⌥⇧P`（macOS）/ `Alt+Shift+P`（Windows）**（可在设置中自定义或关闭），无需切回主窗口即可弹出悬浮捕获栏。
- 支持一键把当前文本或截图**派发给 ACP 会话**，或直接**存为画布速记卡**。
- **隐私优先**：仅在按下热键瞬间读取一次剪贴板，绝不在后台轮询或保存剪贴板历史。

### 5. 壁钟定时触发器

- 原生支持 `daily_time`（每日定时）、`weekdays_time`（工作日定时）、5 字段 `cron` 与 `on_wake_once_daily`（唤醒后每日一次），最小间隔 60 秒。
- 内置唤醒防风暴策略（`skip` / `fire_once_on_wake`），触发后向本地事件总线发送 `schedule.<id>` 事件，可直接联动规则引擎或指定 ACP 会话。
- 既可在设置界面可视化管理，也可由 Agent 通过 `schedule_list`、`schedule_upsert`、`schedule_delete` 编排。

### 6. 事件总线、规则引擎与 HITL 收件箱

- **统一事件总线**：Push Webhook、原生宿主指标、HTTP 轮询、白名单 CLI 命令、本地 AI 状态监听与定时触发器统一汇入本地 `{ topic, payload, ts }` 总线（绑定 `127.0.0.1` + Bearer Token 鉴权）。
- **确定性规则引擎**：支持通配符 topic 与 `all` / `any` 条件谓词，内置持续时长（`forSec`）、冷却时间（`cooldownSec`）与去重（`dedupKeyTemplate`），可触发系统通知、卡片高亮、边缘弹出或 `routeToAcpSession` 自动派单。
- **HITL 人机协同收件箱**：外部与画布 Agent 可通过 `ui_ask` 发起阻塞式 `confirm` / `choice` / `form` 审批，或通过 `ui_present` 幂等更新状态与进度卡，避免污染主画布布局。

### 7. 隐私安全与 `0 FPS` 省电

- **本地密钥库（`AES-256-GCM`）**：API Token 加密存储在本地 SQLite，主密钥单独置于受限权限密钥文件；仅 Rust 代理层在发请求时注入 `{{secret:key_name}}`，前端与插件脚本永远拿不到明文。
- **双前端 Worker 沙箱 + 严格 CSP**：`view` 运行在 `Web Worker + OffscreenCanvas`（遮蔽网络 API，单帧预算 `≤ 8 ms`，`> 500 ms` 心跳超时自动熔断）；`logic` 运行在无 I/O Worker（`50 ms` 超时熔断）；`html-sandbox` 使用隔离 `<iframe sandbox="allow-scripts">` 并限制并发 LRU 上限。
- **声明式零权限模型**：`permissions.network` 禁止 `*` 通配符并始终拦截 `169.254.169.254`；`permissions.commands` 仅放行声明的可执行文件，禁止裸 Shell。
- **`0 FPS` 空闲预算**：静止态强制 `0 FPS`（CPU `< 0.5%`，GPU `0%`）；窗口隐藏或遮挡时自动冻结动画并降频非关键采集。

---

## 演示

### 一键自动布局与多画布切换

一键在 **Grid**、**Masonry**、**Focus** 与 **Task Clusters** 之间切换，并通过底部 Dock 或快捷键（`⌘1–9`、`⌘[` / `⌘]`）无缝切换多画布。

<div align="center">
  <img src="./assets/showcase/demo-layout-canvas.gif" alt="一键自动布局与多画布切换演示" width="880" />
</div>

### 实时 Push 脉冲连线与 `0 FPS` 空闲预算

Push 数据到达底座后触发按需贝塞尔脉冲连线，实时更新卡片并在动画结束后立刻回到 `0 FPS`。

<div align="center">
  <img src="./assets/showcase/demo-push-pulse.gif" alt="Push 数据脉冲连线与实时更新演示" width="880" />
</div>

### 卡片级 `✦ AI` 改写与快速抽屉

点击任意卡片标题栏的 **`✦ AI`** 即可带着当前卡片上下文打开快速 Agent 抽屉；按 **`⌘N` / `Ctrl+N`** 创建独立 ACP 会话卡，按 **`⌘K` / `Ctrl+K`** 呼出全局命令面板。

<div align="center">
  <img src="./assets/showcase/demo-agent-remix.gif" alt="卡片 AI 改写与 Agent 抽屉演示" width="880" />
</div>

---

## 主题与交互体验

- **全局命令面板（`⌘K` / `Ctrl+K`）**：中英文模糊搜索画布、AI 会话（含归档）、交付产物与图谱、卡片及快捷操作。
- **轻量小地图与固定悬浮卡**：右下角实时小地图支持点击/拖拽平移及离屏告警定位；任意卡片可设为 `pinned` 固定在视口坐标上。
- **四角自由缩放与四边呼出**：所有卡片支持 `nw / ne / sw / se` 四角缩放并实时显示尺寸气泡；可绑定全局热键让指定画布从屏幕左/右/上/下边缘滑出。
- **中英双语实时切换**：支持跟随系统或无重启即时切换简体中文与英文。

### 4 套 Design Token 主题

按 **`⌘,` / `Ctrl+,`** 或从命令面板切换主题，所有渲染器的卡片会自动继承 `--ph-*` 变量与 `meta.tokens`：

| **Obsidian** *（深色 · 靛蓝 `#7c8cf8`）* | **Paper** *（浅色 · 钴蓝 `#2563eb`）* |
| :---: | :---: |
| <img src="./assets/showcase/theme-obsidian.png" alt="Obsidian 主题" width="420" /> | <img src="./assets/showcase/theme-paper.png" alt="Paper 主题" width="420" /> |
| **Nordic Slate** *（冷灰 · 青绿 `#2dd4bf`）* | **Studio Amber** *（暖暗 · 琥珀 `#f59e0b`）* |
| <img src="./assets/showcase/theme-slate.png" alt="Nordic Slate 主题" width="420" /> | <img src="./assets/showcase/theme-amber.png" alt="Studio Amber 主题" width="420" /> |

---

## 渲染器与内置卡片（19）

所有内置卡片、第三方插件和 AI 生成卡片遵循完全同构的 [`Widget Package`](./docs/protocol-spec.md) 规范，并运行在以下 4 类沙箱渲染器之一：

| 渲染器 | 执行模型 | 适用场景 |
| :--- | :--- | :--- |
| `schema` | 原生 React `SchemaCard`（18 种积木块） | KPI、对比柱图、折线、表格、时间线、清单、提示框、流程图/草图、媒体滑块对比、标签页 |
| `svg` | 声明式矢量图形 + `--ph-*` 主题变量 | 轻量仪表盘、圆环与状态指示器 |
| `canvas-worker` | Web Worker + `OffscreenCanvas`（`≤ 8 ms` 帧预算、静止 `0 FPS`） | 高密度波形、雷达图、表盘与自定义 2D 可视化 |
| `html-sandbox` | 隔离 `<iframe sandbox="allow-scripts">` + 严格 CSP | 看板、便签、快捷操作面板等交互小应用与 HTML 原型 |

全部 19 个内置卡片位于 [`widgets/`](./widgets)（由 [`builtinCatalog.ts`](./src/features/widgets/catalog/builtinCatalog.ts) 自动发现），首次启动自动预装 **CPU 脉冲雷达** 与 **系统与延迟**：

- **开发效率（8）**：[AI 任务雷达](./widgets/com.pulsehub.agent-radar) · [Agent 效能复盘](./widgets/com.pulsehub.agent-ops) · [Git 仓库状态](./widgets/com.pulsehub.git-status) · [本地开发端口](./widgets/com.pulsehub.dev-ports) · [GitHub 开发监控](./widgets/com.pulsehub.github-dev-watcher) · [GitHub Actions](./widgets/com.pulsehub.gh-actions) · [Docker 容器](./widgets/com.pulsehub.docker-monitor) · [Git Worktrees](./widgets/com.pulsehub.git-worktrees)
- **系统与服务监控（5）**：[端点可用性](./widgets/com.pulsehub.endpoint-uptime) · [磁盘与电量](./widgets/com.pulsehub.disk-power) · [CPU 脉冲雷达](./widgets/com.pulsehub.pulse-radar) · [系统与延迟](./widgets/com.pulsehub.service-metrics) · [构建与告警](./widgets/com.pulsehub.webhook-alerts)
- **效率与交互工具（6）**：[快捷操作台](./widgets/com.pulsehub.action-deck) · [世界时钟](./widgets/com.pulsehub.world-clock) · [技术资讯](./widgets/com.pulsehub.tech-feed) · [快速便签](./widgets/com.pulsehub.quick-scratchpad) · [迷你看板](./widgets/com.pulsehub.mini-kanban) · [专注计时](./widgets/com.pulsehub.focus-clock)

所有卡片均可导出为 `.pulsewidget` 压缩包（点击标题栏 `↗` 或调用 `widget_export`），导入时需用户显式审阅并授权 `permissions.network` / `permissions.commands`。

---

## MCP 工具集（32）

Pulse Hub 内置本地 Streamable HTTP **MCP Server**（默认 `http://127.0.0.1:4820/mcp`，Bearer Token 鉴权），所有由 Pulse Hub 启动的 ACP 会话自动挂载该服务，外部 MCP 客户端也可直接接入（共 **32 个工具 / 8 大领域**，定义见 [`crates/agent-workspace/src/mcp/mod.rs`](./crates/agent-workspace/src/mcp/mod.rs)）：

| 领域 | 工具 | 用途 |
| :--- | :--- | :--- |
| **画布上下文、交付与图谱（5）** | `canvas_context`, `canvas_deliver`, `canvas_rich_patch`, `canvas_graph_patch`, `canvas_graph_read` | 读取共享画布上下文与语言；交付/更新 5 类产物（可附带 `liveProposal`）；增量修补 `rich` 积木块；流式更新与回放 Living Graph |
| **多 Agent ACP 编排（7）** | `acp_list`, `acp_read`, `acp_spawn`, `acp_send`, `acp_cancel`, `acp_archive`, `acp_delete` | 查询会话、读取时间线、带谱系派生子会话、排队发指令、取消回合、带 `cascadeArtifacts` 归档/删除 |
| **自动化与通知规则（3）** | `rule_list`, `rule_upsert`, `rule_delete` | 查询、热更新与删除事件路由规则（支持 `forSec`、`cooldownSec`、去重与 `routeToAcpSession`） |
| **壁钟定时触发器（3）** | `schedule_list`, `schedule_upsert`, `schedule_delete` | 管理每日/工作日/5 字段 Cron/唤醒一次的本地定时触发器 |
| **HITL 人机协同（2）** | `ui_ask`, `ui_present` | 在收件箱发起阻塞式审批/表单，或幂等更新状态进度卡 |
| **卡片包管理（6）** | `widget_list`, `widget_read`, `widget_verify`, `widget_write`, `widget_export`, `widget_delete` | 读取卡片包与几何信息、在真实沙箱试跑校验、写入/更新、导出 `.pulsewidget`、确认删除 |
| **画布与布局（4）** | `canvas_list`, `canvas_create`, `canvas_layout`, `canvas_auto_layout` | 管理多画布、坐标尺寸与固定态，触发 `grid` / `masonry` / `focus` / `cluster` 自动布局 |
| **事件总线检查（2）** | `topic_list`, `topic_inspect` | 列出活跃 topic 并检查脱敏后的近期事件样本 |

---

## 数据接入

支持 4 类核心数据源（另提供声明式 `agent_monitor` 监测本地 AI 状态与 `hub_analytics` 零权限效能统计）：

```bash
# 方式 A：从任意脚本、CI 或 Webhook 推送（地址与 Token 在 设置 → 开发者与本地 复制）
curl -X POST http://127.0.0.1:4820/api/v1/push/ci.build \
  -H "Authorization: Bearer <YOUR_LOCAL_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"value": 88, "status": "ok", "branch": "main"}'
```

- **方式 B：`system_metrics`** — 由 Rust 底座原生采集 CPU 与内存，无需外部常驻守护进程。
- **方式 C：`http_poll`** — 轮询本地（如 Ollama、Docker、Home Assistant）或远端 API，支持 `{{secret:key_name}}` 模板由代理层注入密钥。
- **方式 D：`local_command`** — 直接执行白名单内的 CLI 工具（如 `git`、`docker`、`gh`、`lsof`），禁止裸 Shell。

详细 JSON 示例与安全策略请参考[英文版 Connecting Data](./README.md#connecting-data) 与 [`docs/protocol-spec.md`](./docs/protocol-spec.md)。

---

## 快捷键

| 快捷键 / 手势 | 功能 |
| :--- | :--- |
| `⌘K` / `Ctrl+K` | 打开 / 关闭**全局命令面板** |
| `↑` / `↓`、`Enter`、`⌘↵` / `Ctrl↵`、`Esc` | 在命令面板中导航、跳转执行、打开聚焦视图或关闭 |
| `⌘N` / `Ctrl+N` | 打开**新建 ACP 会话**弹窗（记住工作目录、引擎、权限与分引擎模型默认） |
| `⌘,` / `Ctrl+,` | 打开 / 关闭**设置** |
| `⌘1–9` / `Ctrl+1–9` | 直达第 1–9 个画布（在会话输入框内同样生效） |
| `⌘[` / `⌘]` 或 `Ctrl+[` / `Ctrl+]` | 切换上一 / 下一画布（循环） |
| `Shift+1` | **适应视口**（平滑框选所有可见卡片） |
| 拖拽空白画布 | 平移画布（单击空白处取消选中） |
| 按住 `Space` + 拖拽 / 鼠标中键拖拽 | 强制平移画布（可在卡片上方直接触发） |
| `Shift` + 点击 / `Shift` + 拖拽 | 多选或框选卡片 |
| `Esc` | 退出输入框聚焦，或退出框选并清除选中 |
| `Enter` / `Shift+Enter`（会话输入框） | 发送指令 / 换行（兼容中文输入法组字） |
| 滚轮 / 触控板捏合 | 平移或缩放画布（`Ctrl` / `⌘` + 滚轮缩放，可滚动卡片内容优先滚动） |
| 拖拽标题栏 / 四角 | 移动卡片或群组（20px 网格吸附）/ 四角自由缩放并实时显示尺寸 |
| `⌥⇧P` / `Alt+Shift+P` *（可配置）* | 呼出 **Quick Capture** 极速捕获悬浮栏 |
| 全局与四边呼出热键 *（可配置）* | 显隐主窗口或从屏幕四边滑出抽屉画布（默认边缘组合：`⌘⌥←/→/↑/↓` 或 `Ctrl+Alt+方向键`） |

---

## 安装与构建

### 预编译安装包

从 [`v0.1.27` Release](https://github.com/One-h/pulse-hub/releases/tag/v0.1.27) 或 [GitHub Releases](https://github.com/One-h/pulse-hub/releases) 下载对应安装包（含 `SHA256SUMS.txt` 校验文件）：
- **macOS**：Apple Silicon（`aarch64`）与 Intel（`x86_64`）`.dmg`
- **Windows**：`x64` NSIS（`.exe`）与 WiX（`.msi`）

> **未签名构建首次启动提示：**
> - **macOS** 仅在信任来源并验证下载后，按[首次启动说明](#30-秒极速上手)操作。
> - **Windows**：在 SmartScreen 弹窗中点击**更多信息 → 仍要运行**。

### 从源码构建与运行

环境要求：**Rust**（最新稳定版）、**Node.js** 22+、**pnpm** 10+。

```bash
git clone https://github.com/One-h/pulse-hub.git
cd pulse-hub
pnpm install

# 终端 1：启动 Vite 前端开发服务
pnpm dev

# 终端 2：启动 Tauri v2 桌面端
cargo run --manifest-path src-tauri/Cargo.toml

# 或打包生产安装包（.app / .dmg / .exe / .msi / Linux bundle）
pnpm tauri build
```

常用校验命令：

```bash
pnpm typecheck && pnpm lint && pnpm schema:check && pnpm test && pnpm test:browser && pnpm build
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test --workspace
```

---

## 版本发布与自动更新

**可选的 Homebrew 更新** 在本仓库的 Actions Secrets 中设置 `HOMEBREW_TAP_TOKEN`，使用仅授权 `One-h/homebrew-tap` 的细粒度个人访问令牌，授予 **Contents 读写** 权限并确保允许直接提交到 `main`。正式版发布后，工作流会下载已发布的 `SHA256SUMS.txt` 和两种架构的 DMG，校验通过才更新 `Casks/pulse-hub.rb`。未设置令牌或预发布时跳过。更新失败不影响已发布版本，可在 Actions 中查看原因。

桌面端打包与发布由 [`.github/workflows/release.yml`](./.github/workflows/release.yml) 驱动，自动基于 Conventional Commits（[`scripts/generate-release-notes.mjs`](./scripts/generate-release-notes.mjs)）生成变更日志与 `SHA256SUMS.txt`，并支持基于 **Ed25519** 签名的 Tauri v2 应用内确认式更新（读取 `latest.json`，无静默重启）。

---

## 参与贡献与技术文档

- [docs/architecture.md](./docs/architecture.md) — 系统架构、双主线（Widget 画布与 Agent 工作台）及 `0 FPS` 资源模型
- [docs/layering.md](./docs/layering.md) — Crate 与前端分层规范、入口适配器规则、契约与 CI 门禁（[演进历史](./docs/layering-history.md)）
- [docs/protocol-spec.md](./docs/protocol-spec.md) — `Widget Package`、Push/Pull、MCP 工具与 ACP 协议规范
- [docs/ui-copy-guidelines.md](./docs/ui-copy-guidelines.md) — UI 文案规范与开发者模式信息分层
- [AGENTS.md](./AGENTS.md) — 工程护栏、安全铁律与性能红线
- [CONTRIBUTING.md](./CONTRIBUTING.md) — Issue 驱动 worktree 流程、测试分层与 PR 门禁

## 开源协议

[MIT](./LICENSE)
