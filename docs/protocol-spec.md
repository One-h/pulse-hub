# Pulse Hub 核心协议与契约规范 (v1 Draft)

本规范定义 `Widget Package`、Push/Pull 数据总线、MCP Tools 以及 ACP 接入的标准契约。Rust 侧通过 `serde` + `schemars` 导出 JSON Schema 到 `schemas/`，前端自动生成对应 TypeScript 类型。

---

## 1. 统一卡片插件包：`Widget Package`

无论是开发者手写、还是 ACP Agent 生成的卡片，均以统一目录或 `.pulsewidget`（ZIP）包存储与分享：

```text
my-widget/
├── manifest.json     # 元信息、订阅主题、Pull 数据源、网络权限、用户配置项
├── logic.js          # 可选：前端 Logic Worker 执行的数据清洗函数
└── view.js           # 渲染定义（schema/svg 模板或 Canvas Worker setup/render 脚本）
```

### 1.1 `manifest.json` 规范示例

```json
{
  "schemaVersion": "1.0",
  "id": "com.example.gpu-pulse",
  "name": "Local GPU Pulse",
  "version": "0.1.0",
  "author": "agent:claude-code",
  "renderer": "canvas-worker",
  "defaultSize": { "w": 320, "h": 180 },
  "defaultPinned": false,
  "topics": ["system.gpu", "alerts.gpu"],
  "sources": [
    {
      "id": "ollama-ps",
      "type": "http_poll",
      "url": "http://127.0.0.1:11434/api/ps?model={{config:modelFilter}}",
      "method": "GET",
      "intervalSec": "{{config:pollIntervalSec}}",
      "topic": "system.gpu",
      "headers": {
        "Authorization": "Bearer {{config:apiToken}}"
      }
    }
  ],
  "permissions": {
    "network": ["127.0.0.1:11434"]
  },
  "configSchema": {
    "type": "object",
    "required": ["modelFilter", "apiToken"],
    "properties": {
      "modelFilter": {
        "type": "string",
        "title": "模型筛选",
        "description": "按名称前缀过滤本地推理实例",
        "enum": ["all", "qwen", "llama"],
        "default": "all"
      },
      "apiToken": {
        "type": "string",
        "format": "secret",
        "title": "本地网关密钥",
        "description": "关联本地 AES-256-GCM 密钥库（仅写入密钥名，前端不可回读明文）"
      },
      "pollIntervalSec": {
        "type": "integer",
        "title": "刷新周期 (秒)",
        "default": 10,
        "minimum": 2,
        "maximum": 3600
      },
      "warnThreshold": { "type": "number", "default": 80, "minimum": 10, "maximum": 100 },
      "overrideBg": { "type": "string", "format": "color", "title": "背景色覆盖" },
      "overrideAccent": { "type": "string", "format": "color", "title": "强调色覆盖" }
    }
  },
  "actions": [
    {
      "id": "restart-worker",
      "label": "重启服务",
      "type": "http_webhook",
      "url": "http://127.0.0.1:11434/api/restart",
      "method": "POST",
      "requiresConfirm": true
    }
  ]
}
```

**强制校验规则**：
- `sources` 支持四种声明式类型：
  1. `http_poll`：定时拉取外部或内网 HTTP API，目标主机必须在 `permissions.network` 精确声明（禁止 `*` 通配符；内网段声明即放行，云元数据 `169.254.169.254` 默认拦截）。
  2. `system_metrics`：底座原生跨平台采集（`metrics: ["cpu", "memory"]`），无需网络权限、零额外进程。
  3. `local_command`：静态声明固定 `command` + `args` 数组（不经 `sh -c`，禁止 `sh`/`bash`/`zsh`/`powershell` 等原始 Shell 解释器，单次执行 5 秒超时），必须在 `permissions.commands` 显式声明并在导入安装时高亮提示用户批准。
  4. `agent_monitor`：只读本地 AI Agent 状态采集器（`engines: ["claude", "codex", "agy", "opencode", "dsh"]`、可选 `intervalMs` 与 `staleTtlSec`），零网络权限、零 Shell 命令、禁止回读对话正文/Prompt/密钥，并自动融合 `agent.tasks.push` Hook 状态与内置 ACP 会话状态。
- `actions` 支持三种声明式类型（支持 `kind` 或向后兼容的 `type` 字段）：
  1. `http_webhook`：通过 Rust 代理执行外发或内网 HTTP 请求，目标主机须声明在 `permissions.network`，支持 `requiresConfirm` 人工确认（默认 `true`）与 `{{secret:<key>}}` 注入。
  2. `bus_publish`：无需网络权限，向本地 Event Bus 指定 `topic` 发布结构化事件（强制拦截空 topic 与 `hub.*` 系统保留前缀，`requiresConfirm` 默认 `true`）。
  3. `ai_prompt`（推荐声明 `"kind": "ai_prompt"`，默认一键直接触发 `requiresConfirm: false`）：基于工作目录 `cwd` 直接调用用户配置的默认 ACP 引擎执行卡片动作，支持以下字段：
     - `promptTemplate`（必填）：支持 `{{cwd}}`、`{{toContext}}` / `{{context}}`、`{{state}}` / `{{state.<dot.path>}}`、`{{config:<key>}}` / `{{config.<key>}}`、`{{widget.id}}` / `{{widget.name}}` / `{{widget.renderer}}` 与 `{{payload}}` / `{{payload.<dot.path>}}`；严禁引用 `{{secret:...}}` 或 `format: "secret"` 配置字段。
     - `cwd`（可选）：支持固定路径或 `{{config:<key>}}` 模板；省略或相对路径（如 `.`）时，依次继承卡片配置工作目录（`cwd` / `workingDir` / `workDir` / `repoPath` / `projectPath` / `workspacePath` 或 `format: "directory"|"cwd"`）与全局默认工作目录（`DesktopSettings.defaultCwd`），不做额外目录隔离。
     - `resultTopic`（可选）：执行完成后向 Event Bus 发布结构化结果事件（同 `bus_publish` 规则，禁止空值与 `hub.*` 前缀）。
     - `resultTarget`（可选）：支持 `state`（合并或写入 `state.aiResult`）、`state.<dot.path>`（写入指定状态路径并持久化）、`preview` / `panel`（仅在卡片内置结果浮层展示，点击「采纳」后再写回状态）、`clipboard`、`topic`（仅发布至 `resultTopic`）。执行中支持卡片内流式展示进度与取消，完成后支持一键复制与采纳（`html-sandbox` 可通过 `window.pulseHub.onActionAdopt(cb)` 响应采纳）。
- `{{secret:<key>}}` 仅由 Rust 代理层从本地 AES-256-GCM 加密的 SQLite 密钥表解密替换注入，永不暴露给前端。

#### 1.1.1 `configSchema` 引擎与 `{{config:<key>}}` 数据源模板规范

1. **数据源模板 `{{config:<key>}}` 能力与边界**：
   - 允许在 `manifest.sources` 的以下字段引用 `{{config:<key>}}`（解析时自动将持久化配置与 `configSchema.properties[*].default` 合并）：
     - `http_poll.url`：仅允许替换**路径与查询参数**；静态校验与运行时校验双重禁止在 `scheme`、`userinfo`、`host`、`port` 出现模板占位符，且解析前后 URL 的 `scheme`/`host`/`port`/`username`/`password` 必须严格一致并满足 `permissions.network` 白名单（禁止通过配置值篡改目标域名或绕过白名单）。
     - `http_poll.headers`：支持普通 `{{config:<key>}}`、`{{secret:<key>}}`、`{{secret:{{config:<key>}}}}` 以及直接引用 `format: "secret"` 的 `{{config:<key>}}`（采用单遍 Token 扫描，防止普通配置值注入 `{{secret:...}}` 产生二次越权解密）。
     - `local_command.args`：支持在固定命令参数数组中按单参数元素安全替换 `{{config:<key>}}`（不经过 Shell；禁止引用 `format: "secret"` 或 `{{secret:...}}`，禁止 `\r`/`\n`/`\0` 控制字符）。
     - `intervalSec`：支持正整数（`>= 1`）或单一模板字符串 `"{{config:<key>}}"`（解析结果必须为 `>= 1` 的整数）。
   - 用户保存配置后，Rust `core-bus`（`EventBus::update_widget_config`）自动执行 Schema 校验、SQLite 持久化，并**热重启**该卡片全部 Pull / `local_command` / `system_metrics` 调度器立即生效。

2. **必填校验与「待配置」引导态（Setup State）**：
   - 支持 JSON Schema 标准 `required: string[]`；配置弹窗对必填项标注红色 `*` 并在提交前强制校验。
   - 若卡片存在未填写的必填项（或必填的 `format: "secret"` 密钥尚不存在于本地密钥库），Rust 底座暂不启动对应数据源，画布渲染清晰的「需完成配置」引导状态卡片与一键配置按钮（不启动前端 Worker 沙箱，维持 0 FPS）；用户填写并保存后自动热激活数据源与渲染器。

3. **丰富表单控件与分层展示**：
   - `enum`：渲染为下拉选择框并校验枚举合法性。
   - `minimum` / `maximum`（及 `type: "integer"`）：数字范围与整数校验、输入约束与区间提示。
   - `format: "color"`：渲染为颜色选择器 + CSS 安全色值输入与清除控制（拦截 `url(...)`、`expression(...)` 等危险值）。
   - `format: "secret"`：直接关联本地 AES-256-GCM 加密密钥库，支持在卡片配置弹窗中选择已有密钥名或加密写入新密钥；`widget_configs` 仅保存**密钥名**，前端与 `logic.js` 不可回读明文，且禁止将该字段注入 URL 或 `local_command.args`。
   - `description`：固定展示于输入控件下方作为参数说明提示。
   - **外观覆盖折叠区**：`overrideBg`、`overrideAccent`、`overrideBorder`、`overrideText`、`overrideTrack` 等视觉覆盖字段自动归类到底部默认折叠的「外观覆盖」区块，主表单聚焦业务核心参数。

#### 1.1.2 可选国际化扩展 `manifest.i18n`（向后兼容）

卡片包可在 `manifest.json` 顶层声明可选 `i18n` 字典，按语言标签（当前支持 `"zh-CN"` 与 `"en-US"`）覆盖卡片名称、描述、操作按钮、配置表单及通知预设；未声明 `i18n` 的已有卡片包完全向后兼容，直接回退至 `manifest.name` / `configSchema` / `actions` / `notificationPresets` 原始字段：

```json
{
  "i18n": {
    "zh-CN": {
      "name": "本地 GPU 脉冲",
      "description": "实时监测本地推理显存与负载",
      "actions": { "restart-worker": "重启服务" },
      "configSchema": {
        "modelFilter": { "label": "模型筛选", "description": "按前缀过滤模型", "placeholder": "all" }
      },
      "notificationPresets": {
        "gpu-high": { "name": "显存预警", "title": "GPU 预警", "body": "占用率 {{memPct}}%" }
      }
    },
    "en-US": {
      "name": "Local GPU Pulse",
      "description": "Monitors local inference VRAM and load",
      "actions": { "restart-worker": "Restart Worker" }
    }
  }
}
```

宿主语言偏好由 `DesktopSettings.locale`（`"system" | "zh-CN" | "en-US"`，默认 `"system"`）控制；解析后实时注入下述各渲染运行时。

### 1.2 `logic.js` 契约（前端 Logic Worker）

```js
/**
 * 运行于无网络、无 DOM 的前端 Web Worker，单次执行限时 <= 50ms。
 * @param {object} event  - { topic: string, payload: unknown, ts: number, source?: string }
 * @param {object} state  - 上一次持久化的卡片状态
 * @param {object} config - 用户在 configSchema 中填写的非敏感配置
 * @param {object} [meta] - 可选宿主上下文：{ locale?: 'zh-CN' | 'en-US' }
 * @returns {object} nextState - 新的可序列化 JSON 状态（可附带 _meta.priority / _meta.ttlSec）
 */
export function onEvent(event, state, config, meta) {
  const isZh = meta?.locale === 'zh-CN';
  return {
    ...state,
    lastUpdated: event.ts,
    data: event.payload,
  };
}

/**
 * 可选（无破坏扩展）：为外部 Agent 生成面向语义理解的精简/结构化上下文。
 * 运行于无网络、无 DOM 的前端 Web Worker（单次限时 <= 50ms）；
 * 传入的 config 已完全剔除 format: "secret" 敏感字段，state 也经过密钥/凭据脱敏。
 * 未导出 toContext 时，MCP `canvas_context` 直接返回完整的脱敏后 state（不做 4KB 截断）。
 * @param {object} state  - 脱敏后的卡片持久化状态
 * @param {object} config - 已剔除 secret 字段的卡片配置
 * @param {object} [meta] - 可选运行时元信息（当前含 { locale }）
 * @returns {unknown} 可序列化 JSON 上下文对象
 */
export function toContext(state, config, meta) {
  return state;
}
```

> **实时切换语言**：当用户在设置页切换宿主语言时，前端向卡片发送 `source: "ui:locale"`、`payload: {}` 与更新后的 `meta.locale`；有状态累计逻辑（如事件流、历史队列）应跳过 `event.source === 'ui:config' || event.source === 'ui:locale'`，仅按新 `meta.locale` 重新生成展示文本，避免产生重复事件。

### 1.3 `view.js` 契约（`canvas-worker` 模式）

```js
/**
 * 运行于独立 Web Worker + OffscreenCanvas，单帧预算 <= 8ms。
 */
export function setup(ctx, state, meta) {
  // 可选：初始化粒子、缓存静态图层或主题参数；meta.locale 可用
}

/**
 * 可选：响应节流后的卡片指针交互（move <= 30Hz / down / up / click / leave）。
 * 坐标已归一化为卡片本地逻辑 CSS 像素（与 DPR 及画布缩放解耦）。
 *
 * @param {object} event - { kind: 'move' | 'down' | 'up' | 'click' | 'leave', x: number, y: number, button: number, buttons?: number }
 * @param {object} state - 来自 logic.js 的最新只读状态
 * @param {object} meta  - { width, height, dpr, theme, tokens, locale, pointer }
 * @returns {object|void} 可选声明式指令：
 *   - { cursor?: string }   更新画布光标（仅放行标准 CSS 关键字，禁止 url(...)）
 *   - { actionId?: string } 仅在 kind === 'click' 时触发 manifest.actions 中已声明且过权检的操作
 *   - { redraw?: boolean }  默认 true；显式返回 false 可跳过本次按需重绘
 */
export function onPointer(event, state, meta) {
  if (event.kind === 'leave') {
    return { cursor: 'default' };
  }
  return { cursor: 'crosshair' };
}

/**
 * @param {OffscreenCanvasRenderingContext2D} ctx
 * @param {object} state - 来自 logic.js 的最新只读状态
 * @param {number} dt    - 距上一帧的毫秒数
 * @param {object} meta  - {
 *   width, height, dpr, theme, tokens, locale,
 *   pointer: { x: number, y: number, inside: boolean } | null
 * }
 * @returns {boolean}    - true 表示需要下一帧动画；false 表示静止（引擎自动停表 0 FPS）
 */
export function render(ctx, state, dt, meta) {
  ctx.clearRect(0, 0, meta.width, meta.height);
  return false;
}
```

**指针交互与功耗/安全约束**：
- **向后兼容**：`onPointer`、`meta.pointer` 与 `meta.locale` 均为可选扩展；未读取这些字段的已有 `canvas-worker` 卡片仍可正常渲染。
- **实时语言重绘与静止 0 FPS**：主线程在宿主语言变更时立即向 Canvas Worker 推送 `{ type: 'locale', locale }` 并按需唤醒单帧重绘；静止态卡片在重绘完成后若 `render()` 返回 `false` 即刻回落 `0 FPS`。
- **节流与功耗**：主线程对 `pointermove` 按每帧最多 1 次（`<= 30Hz`，默认 34ms 间隔含尾随刷新）节流，并在 `pointerleave` 时取消待发 move。
- **安全边界**：`onPointer` 返回的 `actionId` 仅在显式 `click` 时受理，且必须匹配 `manifest.actions` 并经过与按钮一致的 `permissions.network` 与 `requiresConfirm` 校验；`cursor` 仅允许标准 CSS 关键字，拦截 `url(...)` 外部请求。

### 1.4 Rich Block Schema 契约（`schema` 模式）

当 `manifest.renderer` 为 `"schema"` 时，`view.js` 仅需静态返回 `false`（`export function render() { return false; }`），前端由 `SchemaCard` 消费 `state` JSON 直接渲染声明式 UI，天然继承 4 套主题（Obsidian / Paper / Nordic Slate / Studio Amber）的 `--ph-*` Design Tokens、原生支持文本复制，且保持 **静止 0 FPS**。

#### 卡片顶层状态字段（向后兼容 + 颜色覆盖）

| 字段 | 类型 | 说明 |
| :--- | :--- | :--- |
| `title` / `subtitle` | `string?` | 卡片标题与副标题（缺省回退至 `manifest.name`） |
| `badge` / `badgeTone` | `string?` | 右上角状态徽章及语义色调（`success` / `warning` / `danger` / `accent` / `muted`） |
| `footer` | `string?` | 卡片底部元信息栏 |
| `overrideBg` / `overrideAccent` / `overrideBorder` / `overrideText` | `string?` | 卡片级 CSS 颜色覆盖（注入 `--ph-card-*`；拦截 `url()`、`expression()` 等非安全值） |
| `metrics` | `Array<{ label, value, tone? }>` | 向后兼容：传统键值对指标行 |
| `items` | `Array<{ title, detail?, level?, time? }>` | 向后兼容：传统事件/文件列表流 |
| `blocks` | `SchemaBlock[]` | **Rich Block Schema 积木数组**（可与 `metrics` / `items` 共存） |

#### 核心积木类型（`state.blocks`）

1. **指标与轻量可视化**：
   - `kpi`：`{ type: "kpi", label, value, unit?, delta?, deltaTone?, tone?, hint? }` — 大号 `tabular-nums` 数字、单位、涨跌徽章与辅助说明。
   - `progress`：`{ type: "progress", label, value, max?, detail?, tone?, showPercent? }` — 进度条 / 容量条（自动按 `value / max` 计算百分比，`max` 默认 `100`）。
   - `sparkline`：`{ type: "sparkline", label?, values: number[], variant?: "area"|"line"|"bar", tone?, valueLabel?, min?, max?, height? }` — 纯静态 SVG 趋势折线 / 面积 / 柱状图（0 FPS）。
   - `status_grid`：`{ type: "status_grid", label?, columns?, items: Array<{ label, status?, detail? }> }` — 多服务状态灯紧凑矩阵（`columns` 默认 `2`，范围 `1..4`）。
2. **富内容与数据**：
   - `markdown`：`{ type: "markdown", content }` — 纯 React AST 安全子集渲染（`#`~`###` 标题、`**bold**`、`*italic*`、列表、`>` 引用、行内/围栏代码、`[label](url)`）；禁用原始 HTML 与 `javascript:` / `data:` 危险链接。
   - `table`：`{ type: "table", label?, columns: Array<{ key, label, align?, width? }>, rows, compact? }` — 紧凑数据表；单元格支持原始值或 `{ text, tone?, badge? }` 状态徽章，超长自动省略并提供 `title` 悬浮提示。
   - `log`：`{ type: "log", label?, entries: Array<{ time?, level?, message } | string>, maxHeight?, autoScroll? }` — 等宽终端日志流，按级别着色、自动滚动到底部并提供一键复制按钮。
   - `image`：`{ type: "image", src, alt?, caption?, height?, fit? }` — 受限图片展示；**仅允许安全光栅 `data:image/*`（`png`/`jpeg`/`gif`/`webp`/`avif`，拦截 `data:image/svg+xml`）或 `manifest.permissions.network` 显式声明的 `http:`/`https:` 主机**，且强制拦截 `169.254.169.254`。
3. **布局与轻量交互**：
   - `row`：`{ type: "row", gap?: "xs"|"sm"|"md", align?: "start"|"center"|"stretch", children: SchemaBlock[] }` — 卡片内横向多列等分排版。
   - `grid`：`{ type: "grid", columns?: 1..4, gap?: "xs"|"sm"|"md", children: SchemaBlock[] }` — 卡片内多列网格排版（支持嵌套积木，最大深度 6 层）。
   - `tabs`：`{ type: "tabs", defaultTab?, activeTab?, tabs: Array<{ id, label, badge?, blocks: SchemaBlock[] }> }` — 单卡内多视图切换。
   - `checklist`：`{ type: "checklist", label?, items: Array<{ id?, label, checked, meta?, tone? }> }` — 可勾选待办项；勾选后原地更新卡片本地 `state` 并持久化（Tauri 写入 SQLite `save_widget_state`，浏览器预览写入 `localStorage`）。

### 1.5 `html-sandbox` 契约与运行时 `locale` 注入

当 `manifest.renderer` 为 `"html-sandbox"` 时，单文件 `view.html` 运行于隔离 `<iframe sandbox="allow-scripts">` 中，宿主在安全引导脚本中注入以下全局桥接 API（`window.pulseHub`）并设置 `<html lang="<locale>">`：

- `window.pulseHub.getLocale()`：返回当前解析后的宿主语言（`'zh-CN' | 'en-US'`）。
- `window.pulseHub.onLocale(handler)`：订阅语言变更；用户切换语言时宿主通过 `postMessage({ type: 'ph:locale', locale })` 实时下发并同步更新沙箱内部 `document.documentElement.lang` 与回调函数。
- `ph:init` 消息同样携带 `locale`，保证首次渲染与热切换零重载一致性。

#### `logic.js` 输出 Rich Block 示例

```json
{
  "title": "Service Ops Cockpit",
  "subtitle": "prod-us-west",
  "badge": "healthy",
  "badgeTone": "success",
  "blocks": [
    {
      "type": "row",
      "children": [
        { "type": "kpi", "label": "Throughput", "value": 608, "unit": "req/s", "delta": "+12.4%", "tone": "accent" },
        { "type": "kpi", "label": "P95 Latency", "value": 18, "unit": "ms", "delta": "-4ms", "deltaTone": "success" }
      ]
    },
    { "type": "progress", "label": "Memory Quota", "value": 11264, "max": 16384, "detail": "11.0 / 16 GB" },
    { "type": "sparkline", "label": "CPU Telemetry", "variant": "area", "values": [22, 26, 29, 31], "valueLabel": "31.4%" },
    {
      "type": "tabs",
      "defaultTab": "overview",
      "tabs": [
        {
          "id": "overview",
          "label": "状态",
          "blocks": [
            {
              "type": "status_grid",
              "columns": 2,
              "items": [
                { "label": "core-bus", "status": "ok", "detail": "4ms" },
                { "label": "mcp-server", "status": "ok", "detail": "12 tools" }
              ]
            }
          ]
        },
        {
          "id": "todo",
          "label": "检查项",
          "blocks": [
            {
              "type": "checklist",
              "items": [
                { "id": "chk-schema", "label": "Schema 校验通过", "checked": true }
              ]
            }
          ]
        }
      ]
    }
  ]
}
```

---

## 2. Push / Pull 数据总线协议

本地 `core-bus` 默认监听 `http://127.0.0.1:<port>`，所有写接口需携带 `Authorization: Bearer <local_token>`。

| 接口 | 方法 | 说明 |
| :--- | :--- | :--- |
| `/api/v1/push/:topic` | `POST` | 外部服务或本地脚本推送任意 JSON Payload 到指定 `topic` |
| `/api/v1/ws` | `GET (WS)` | 高频流式推送与前端 State 增量订阅通道 |
| `/api/v1/topics` | `GET` | 列出所有活跃 `topic` 与最近样本时间戳 |
| `/api/v1/health` | `GET` | 本地健康检查（仅返回状态与版本号） |

统一内部事件结构：
```json
{
  "topic": "ci.build",
  "payload": { "repo": "pulse-hub", "status": "passed" },
  "ts": 1765000000000,
  "source": "push:http"
}
```

---

## 3. MCP Server Tools 清单（底座暴露给 Agent）

`agent-workspace` 通过本地 Streamable HTTP / stdio 暴露标准 MCP Server。为兼容 Gemini / AGY / OpenAI 等模型对函数名仅允许 `[a-zA-Z0-9_-]` 的规范，`tools/list` 对外统一声明下划线命名（`tools/call` 仍对旧 `.` 名称保留向后兼容别名映射）：

| Tool 名称 | 权限等级 | 说明 |
| :--- | :--- | :--- |
| `topic_list` | Read | 列出当前存在的 Topic 及最近活跃时间 |
| `topic_inspect` | Read | 获取指定 Topic 最近 N 条脱敏数据样本，供 Agent 理解数据结构 |
| `widget_list` | Read | 列出已安装卡片、布局（含可选 `pinned`）、`canvasGeometry` 画布间距常量与每张卡片外框 `renderedBoxes` |
| `widget_read` | Read | 读取指定卡片的 `manifest.json`、`logic.js`、`view.js`/`view.html`、当前 `state` 与外框 `chrome` 高度元数据 |
| `widget_write` | Write（新增权限需确认） | 创建或更新卡片包；自动触发 Schema 校验与静态扫描 |
| `widget_verify` | Read / Sandbox | 将指定卡片放进前端沙箱喂样本数据试跑 1 帧，返回报错栈、单帧耗时及是否通过 |
| `widget_export` | Read | 将卡片打包为可分享的 `.pulsewidget` 文件路径 |
| `widget_delete` | High（需确认） | 删除指定卡片实例 |
| `canvas_list` | Read | 列出所有画布及排序信息 |
| `canvas_create` | Write | 创建新的自定义画布 |
| `canvas_layout` | Write | 调整卡片坐标、内容区尺寸（`w`/`h`）、可见性与视口固定 `pinned`，并返回更新后的外框 `renderedBoxes` |
| `canvas_auto_layout` | Write | 按 `grid` / `masonry` / `focus` 自动排版未固定卡片（自动跳过 `pinned: true` 悬浮卡）并返回 `items` 与外框 `renderedBoxes` |
| `canvas_context` | Read | 读取目标画布（默认当前活跃画布）所有开启 AI 共享的卡片摘要，或按 `widgetId` 获取单卡完整脱敏详情、Topic 与最近 N 条总线事件 |
| `canvas_deliver` | Write | 将 ACP 会话产出的独立交付物（`markdown` / `html` / `pr` / `rich`）封装为同构沙箱卡片投放至画布，自动排布于来源会话邻近空位并支持同 `artifactId` 原地版本更新 |
| `acp_list` | Read | 跨画布列出 ACP 会话（自动识别 `activeCanvasId`，将当前画布会话始终置顶，其余按 `updatedAt` 倒序），返回高密度摘要元数据 |
| `acp_read` | Read | 按 `sessionId` 读取指定 ACP 会话的基础元数据、待审批权限列表与统一结构化时间线（支持摘要模式与完整工具输入/输出展开），实现跨引擎可读 |
| `ui_ask` | Interactive (HITL) | 在独立交互收件箱中向用户呈现阻塞式确认 / 单选 / 表单卡片（复用 Rich Block `SchemaCard`）并等待人工响应或超时 |
| `ui_present` | Interactive (HITL) | 按 `cardId` 幂等创建或更新非阻塞临时状态/进度/摘要卡片，不污染持久画布布局 |
| `acp_spawn` | Write | 在目标画布自动寻找不遮挡空位新建并启动 ACP 会话卡片（受 `maxConcurrentAcpSessions` 并发护栏保护） |
| `acp_send` | Write | 向指定 `sessionId` 投递新指令或回复（运行中非阻塞入队并标注调度来源） |
| `acp_cancel` | Write | 优雅终止指定 `sessionId` 当前正在执行的轮次并保留历史消息与卡片 |
| `acp_archive` | Write | 归档指定 `sessionId` 会话卡片并移出画布（保留 SQLite 历史可找回；默认拦截 `running`/`waiting` 态，支持 `force: true`；拒绝 `acp-drawer`） |
| `acp_delete` | High（需确认） | 彻底删除指定 `sessionId` 会话卡片（活动或已归档）、销毁进程/内存态并清理 SQLite 记录（强制 `confirmed: true`；默认拦截 `running`/`waiting` 态；拒绝 `acp-drawer`） |
| `rule_list` | Read | 列出通知与事件路由规则（含全局 `notificationsMuted` / `autoRoutingPaused` 状态），支持按 `topic` 或 `targetSessionId` 过滤（兼容 `rule.list` 别名） |
| `rule_upsert` | Write | 新建或按 `id` 更新确定性通知/路由规则，写库后立即热刷新 `NotificationRuleEngine` 并广播 `hub.notification.rules.updated`（兼容 `rule.upsert` 别名） |
| `rule_delete` | High（需确认） | 按 `id` 删除通知/路由规则（强制要求 `confirmed: true`），立即热刷新引擎并广播变更（兼容 `rule.delete` 别名） |

### 3.1 卡片外框几何与画布间距约定（`renderedBox` / `canvasGeometry`）

`CanvasLayoutItem` 中的 `w` 与 `h` 仅表示卡片内部 **`.widget-content` 内容区尺寸**，而非最外层 `.widget-frame` 渲染包围盒：

- `headerHeight`：顶部拖拽标题栏 `.widget-drag-bar` 高度，固定 `30px`（含底边框）。
- `actionBarHeight`：底部操作栏 `.widget-actions-bar` 估算高度；当 `manifest.actions` 非空时为 `40px`（单行估计值，实际随换行约 `38–42px`），否则为 `0px`。
- `borderPx`：外框 `.widget-frame` 双侧边框（`1px × 2`），固定 `2px`。
- 外框真实几何：
  - `renderedBox.width = w + borderPx`
  - `renderedBox.height = h + headerHeight + actionBarHeight + borderPx`

`widget_list` 除兼容保留 `widgets` 与 `layouts` 外，新增返回：
- `canvasGeometry`：`{ safeOriginX: 60, safeOriginY: 80, recommendedGap: 24, gridSnap: 20, headerHeight: 30, defaultActionBarHeight: 40, frameBorderPx: 2 }`（`safeOriginY: 80` 用于避让顶部悬浮 Dock）。
- `renderedBoxes`：每条布局对应的 `{ canvasId, widgetId, visible, zIndex, pinned, renderedBox, chrome }`。

`widget_read` 额外返回 `chrome: { headerHeight, actionBarHeight, borderPx }`（卡片不存在时为 `null`）。
`canvas_layout` 接收 `{ canvasId?, items }`（其中每项支持可选 `pinned?: boolean`，缺省为 `false`；当 `pinned: true` 时，`x` / `y` 表示相对画布视口左上角的固定坐标且渲染缩放恒为 `1`，`canvas_auto_layout` 会自动跳过所有已固定卡片）并返回 `{ ok, count, renderedBoxes }`，便于 Agent 单次往返核对边距；**画布仍允许有意叠放/重叠卡片，不会拒绝或强行推开重叠坐标**。当 Agent 希望避免重叠时，下一张卡片应放置在 `y >= renderedBox.y + renderedBox.height + recommendedGap`（首行 `y >= safeOriginY`）。

### 3.2 Human-in-the-Loop 交互卡片契约（`ui_ask` & `ui_present`）

外部 CLI / ACP Agent（如 `Claude Code`、`Codex`、`AGY`、`OpenCode`、`DSH`）可通过 `ui_ask` 与 `ui_present` 在独立于持久画布的**交互收件箱抽屉（Inbox Tray）**中呈现交互卡片：

1. **`ui_ask`（阻塞式人工决策 / 表单）**：
   - 请求字段：`title`（必填）、`sourceAgent`、`urgency`（`silent` | `normal` | `attention`）、`timeoutSec`（默认 `300`，范围 `0.05..86400`）、`body`（直接复用 1.4 节 `SchemaCard` Rich Block 结构）、`response`（`kind: "confirm" | "choice" | "form"`、`options`、`fields`、`allowComment`）。
   - 每个请求分配独立 `requestId` 与 Tokio `oneshot` 通道并记入 SQLite `hitl_ask_requests` 日志；支持多 Agent 并发排队互不阻塞。
   - 返回：`{ requestId, status: "answered" | "dismissed" | "timeout", choice?, values, comment?, answeredAt }`。
   - **断连自清理**：若 MCP HTTP 客户端在用户响应前断开，服务端 `Drop` 守卫立即移除过期卡片并将 SQLite 状态标记为 `cancelled`。

2. **`ui_present`（非阻塞临时进度 / 摘要卡片）**：
   - 请求字段：`cardId`（幂等键，缺省自动生成）、`title`、`sourceAgent`、`status`（`running` | `success` | `warning` | `error`）、`urgency`、`dismissible`（默认 `true`）、`body`（复用 `SchemaCard` Rich Block）。
   - 相同 `cardId` 重复调用原地更新状态并保留原始 `createdAt`，`dismissible: true` 时用户可随时清理。

3. **本地 Bus 同步与回调接口**（`127.0.0.1` + Bearer Token）：
   - WebSocket `/api/v1/ws` 实时广播 `hub.hitl.updated`（负载为 `HitlInboxSnapshot`）。
   - HTTP：`GET /api/v1/hitl/cards`、`POST /api/v1/hitl/ask/:requestId/respond`、`POST /api/v1/hitl/present/:cardId/dismiss`。

### 3.3 画布上下文读取契约（`canvas_context`）

外部 Agent 通过 `canvas_context` 以两段式（摘要浏览 + 按需取详）读取 Pulse Hub 当前桌面上下文：

1. **画布摘要模式**（不传 `widgetId`）：
   - 参数：`{ canvasId?: string }`；未指定 `canvasId` 时读取当前活跃画布（`DesktopSettings.activeCanvasId`，缺省为 `default`）。
   - 返回：`{ mode: "summary", canvasId, canvasName, count, widgets: [{ id, widgetId, title, name, renderer, hasCustomContext, context, updatedAt }] }`。
   - 若卡片在 `logic.js` 中导出了 `toContext(state, config, meta)`（其中 `meta.locale` 可选）且前端沙箱在线，优先返回经过二次脱敏的 `toContext` 输出；老卡片未导出 `toContext` 或前端未连接时自动回退到完整的脱敏后 `state`（不做强制 4KB 截断）。

2. **单卡按需详情模式**（传入 `widgetId`）：
   - 参数：`{ canvasId?: string, widgetId: string, includeRecentEvents?: boolean, eventLimit?: number }`（`eventLimit` 默认 `5`，合法范围 `1..=20`）。
   - 返回：`{ mode: "detail", canvasId, canvasName, id, widgetId, title, name, renderer, hasCustomContext, context, state, config, topics, updatedAt, recentEvents? }`；当 `includeRecentEvents: true` 时按时间倒序返回最多 `eventLimit` 条匹配该卡 `manifest.topics` 的脱敏总线事件样本。

3. **隐私脱敏与共享开关铁律**：
   - `config` 中所有声明 `format: "secret"` 的字段、敏感键名（`token`/`secret`/`password`/`apiKey`/`authorization` 等）以及真实密钥明文在进入 `toContext` 前及返回外部 Agent 前均被彻底移除或脱敏为 `[REDACTED]`；凭据模式（`Bearer ...`、`ghp_...`、`github_pat_...`、`xoxb-...`、Token 边界 `sk-...`、`AKIA...`、`AIza...`、PEM 私钥等）同步脱敏。
   - 卡片支持轻量「允许外部 AI 读取」开关（SQLite `widget_context_permissions` + `manifest.allowAiRead`，默认开启兼容老卡片）；关闭时该卡绝不出现在摘要列表中，且按 `widgetId` 请求详情时直接拒绝并不返回任何数据。

### 3.4 跨画布 ACP 会话感知与读取契约（`acp_list` & `acp_read`）

Pulse Hub 维护全画布 ACP 多会话卡片（及活跃使用中的侧边抽屉会话 `acp-drawer`）的实时状态与统一结构化时间线缓存（并发写穿持久化至 SQLite `acp_sessions` 与 `acp_timeline_items`），通过以下两个只读 MCP 工具使 Claude Code / Codex / AGY / OpenCode / DSH 彼此可见、可发现、可跨引擎互相读取：

1. **`acp_list`（跨画布全局会话索引）**：
   - 参数：`{ canvasId?: string, includeArchived?: boolean, excludeSessionId?: string }`（均为可选；省略 `canvasId` 时扫描全部画布，`includeArchived` 默认 `false`）。
   - 排序优先级：自动从桌面配置解析当前活跃画布 `activeCanvasId`，**始终将 `isCurrentCanvas: true` 的会话置顶排列**，并在「当前画布组」与「其余画布组」内部严格按 `updatedAt` 倒序（`sessionId` 升序作为平局兜底）。
   - 返回（`AcpListResult`）：`{ activeCanvasId, activeCanvasName, count, sessions: [{ sessionId, canvasId, canvasName, isCurrentCanvas, title, engine, model, cwd, remoteSessionId, status, archived, lastUserPrompt, lastAssistantSummary, messageCount, updatedAt }] }`。
   - **纯净与脱敏**：未激活且无历史消息的抽屉会话（`acp-drawer`）默认不污染列表；`lastUserPrompt` 自动剥离内部注入的画布坐标前缀并经过 Vault 密钥明文与凭据模式脱敏。

2. **`acp_read`（跨引擎结构化内容读取）**：
   - 参数：`{ sessionId: string, limit?: number, includeToolCalls?: boolean }`（`sessionId` 必填；`limit` 默认 `30`，合法范围 `1..=200`；`includeToolCalls` 默认 `false`）。
   - 返回（`AcpReadResult`）：包含会话元数据（`sessionId`, `canvasId`, `canvasName`, `isCurrentCanvas`, `title`, `engine`, `model`, `cwd`, `remoteSessionId`, `status`, `lastError`, `archived`）、全部未决权限请求 `pendingPermissions[]` 以及最近 `limit` 条按时间正序排列的统一时间线消息 `messages[]`（`user` / `assistant` / `thought` / `tool` / `permission` / `error`）。
   - **两级工具详略控制**：`includeToolCalls: false`（默认）时，`tool` 消息仅返回单行 `summary`（如 `[execute] Run git diff (completed) — ...`），节省上下文 Token；`includeToolCalls: true` 时额外展开二次脱敏后的完整 `input`、`output`、`detail` 与 `locations`。

3. **极简平台上下文与 `systemPrompt` 首轮注入**：
   - 无论是 `acp_spawn` 还是手动新建画布 ACP 会话卡片，在向新会话发送首轮消息（及重置清空 / 重开新轮次且未通过 `session/load` 恢复时的首条消息）时，底座自动注入严格 **≤ 3 行**的极简平台默认上下文前缀 `[Pulse Hub Context]`（仅传递 `canvasId` / `activeCanvasId` / `sessionId` 坐标及一句核心 MCP 协作提示：`acp_list` / `acp_read` / `acp_spawn` / `acp_send` / `canvas_context` / `ui_ask`），并在存在持久化 `systemPrompt` 时自动合并下发 `[System Prompt]` 段，避免在后续轮次重复消耗 Token。
   - 用户原始输入作为 `displayText` 独立持久化，且前端时间线气泡、队列展示及 `acp_list` / `acp_read` 摘要均通过 `strip_injected_acp_prompt_context` / `stripInjectedAcpPromptContext` 自动剥离注入的系统与上下文前缀，保证界面展示纯净无噪声。

### 3.5 通用 ACP 会话控制原语与平台并发护栏（`acp_spawn` / `acp_send` / `acp_cancel` / `acp_archive` / `acp_delete`）

Pulse Hub 平台层遵循 [架构边界红线](./architecture.md#2-平台与-agent-能力边界platform-vs-agent-boundary)，仅提供与具体业务无关的通用会话控制与安全护栏能力：

1. **`acp_spawn`（自动落位新建并启动会话卡片）**：
   - 输入参数：`{ canvasId?, title, engine?, cwd, initialPrompt?, systemPrompt?, permissionMode?, model?, parentSessionId? }`。
     - `canvasId` 省略时默认使用 `DesktopSettings.activeCanvasId`（回退 `"default"`）；
     - `engine` 支持 `"claude"` / `"codex"` / `"agy"` / `"opencode"` / `"dsh"`（省略时优先选择本机已检测到的引擎，默认 `"claude"`）；
     - `cwd` 必须为本机已存在的目录；
     - `systemPrompt` 可选持久化系统提示词，写入会话模型（`AcpSessionCardRecord.systemPrompt` 与 SQLite `acp_sessions.system_prompt`），首次发消息及重置/重开新轮次首条消息时自动与 ≤ 3 行平台默认上下文合并下发，不会污染时间线用户气泡；
     - `permissionMode` 支持 `"ask"`（交互审批）/ `"auto_allow"` / `"plan"`；省略时自动继承全局 `DesktopSettings.defaultAcpPermissionMode`（默认 `"ask"`）。
   - 自动避让排布：结合目标画布上所有可见 Widget 卡片外框几何（`renderedBox`，含 30px 标题栏、40px 操作栏与 2px 边框）与已有 ACP 会话卡片几何，按 `canvasGeometry`（`safeOriginX = 60`、`safeOriginY = 80`、`recommendedGap = 24`、`gridSnap = 20`）寻找不遮挡的合理空位建卡。
   - 返回：`{ sessionId, canvasId, status, layout }`（其中 `layout` 含 `x`、`y`、`w`、`h`、`visible`、`zIndex` 与外框 `renderedBox`）。若提供 `initialPrompt`，将在后台非阻塞启动首轮执行并写入统一时间线与派发来源（若提供 `parentSessionId` 则标注「由会话 X 派发」），同时通过 `hub.acp.updated` 实时同步前端画布。
   - **并发护栏（`CONCURRENCY_LIMIT_REACHED`）**：`DesktopSettings.maxConcurrentAcpSessions` 默认为 `4`（合法范围 `1..=32`）。当活跃 `running` 会话数达到上限时，`acp_spawn` 立即拒绝建卡并返回包含 `CONCURRENCY_LIMIT_REACHED` 的明确错误。

2. **`acp_send`（非阻塞投递指令 / 运行中排队）**：
   - 输入参数：`{ sessionId, prompt, source? }`（`source` 可为调用方会话 ID 字符串或 `{ sessionId?, label?, kind? }` 结构）。
   - 行为：若目标会话当前处于空闲 / 等待回复 / 完成 / 异常状态，则非阻塞立即启动执行；若目标会话正处于 `running` 状态，则按 FIFO 队列排队并在当前轮次自然完成后自动依次执行。
   - 来源留痕：消息写入时间线时携带结构化 `AcpDispatchSource`（持久化于统一 `acp_timeline_items` 并同步供 `acp_read` 读取），前端卡片时间线与专注弹窗以轻量标识展示派发来源（如「由会话 X 派发」/「Dispatched by session X」）。
   - 返回：`{ ok, sessionId, queued, status }`。

3. **`acp_cancel`（优雅终止当前轮次并保留历史）**：
   - 输入参数：`{ sessionId }`。
   - 行为：向目标会话发送 ACP `session/cancel` 通知并取消当前挂起的权限请求，将当前轮次收敛为 `idle`；完整保留会话卡片、已有历史消息时间线与尚未消费的排队指令（不会因取消而自动触发后续排队指令）。
   - 返回：`{ ok, sessionId, cancelled, status }`。

4. **`acp_archive`（归档并移出画布，历史可找回）**：
   - 输入参数：`{ sessionId, force? }`（`sessionId` 必填；`force` 可选，默认 `false`）。
   - 安全边界：严禁归档内置抽屉会话 `acp-drawer`（返回 `InvalidParams`）；当目标会话正处于 `running` 或 `waiting` 活跃态且 `force != true` 时拒绝并返回明确错误（提示先 `acp_cancel` 或传 `force: true`）；目标不存在时返回 `InvalidParams`。
   - 行为：复用 `AcpSessionPool::archive_session` 安全断开子进程、落盘时间线并在 SQLite 标记 `archived = true`、`visible = false`；若目标已处于归档态则幂等返回 `{ ok: true, sessionId, canvasId, archived: true, alreadyArchived: true }`；归档成功后通过 Event Bus 广播 `hub.acp.updated`（`{ action: "archived", sessionId, canvasId }`）实时同步前端画布移除卡片。
   - 返回：`{ ok, sessionId, canvasId, archived, alreadyArchived }`。

5. **`acp_delete`（彻底删除 ACP 会话卡片与持久化记录）**：
   - 输入参数：`{ sessionId, confirmed, force? }`（`sessionId` 与 `confirmed` 必填，**必须显式传入 `confirmed: true`**，缺失或 `false` 时返回 `ConfirmationRequired`；`force` 可选，默认 `false`）。
   - 安全边界：严禁删除内置抽屉会话 `acp-drawer`（返回 `InvalidParams`）；当目标会话处于 `running` 或 `waiting` 活跃态且 `force != true` 时拒绝并返回明确错误（传 `force: true` 时强制销毁进程后删除）。
   - 行为：支持删除画布活动卡片与已归档会话；调用 `AcpSessionPool::destroy_session` 终止进程、清理内存态与 `agent_monitor` 登记，并调用 `delete_acp_session` 删除 SQLite `acp_sessions` 与 `acp_timeline_items` 记录；目标会话不存在时与 `widget_delete` / `rule_delete` 语义对齐，幂等返回 `{ ok: true, sessionId, deleted: false }` 且不广播事件；删除成功后通过 Event Bus 广播 `hub.acp.updated`（`{ action: "deleted", sessionId, canvasId }`）实时同步前端画布与已归档列表，且其子会话的 `parentSessionId` 在 `acp_list` / `acp_read` 与前端谱系链路中自动安全降级。
   - 返回：`{ ok, sessionId, deleted }`。

### 3.6 通知与事件路由规则管理契约（`rule_list` / `rule_upsert` / `rule_delete`）

`agent-workspace` 通过以下 3 个平台通用 MCP 工具向 Agent 开放 Event Bus 通知与 ACP 自动路由规则管理能力（`tools/list` 对外标准名为下划线形式 `rule_list`、`rule_upsert`、`rule_delete`，`dispatch_tool` 同时向后兼容 `rule.list`、`rule.upsert`、`rule.delete` 点号别名）：

1. **`rule_list`（列出规则与全局开关状态）**：
   - 输入参数：`{ topic?: string, targetSessionId?: string }`（均可选；拒绝未定义字段）。
     - `topic`：支持精确匹配或与规则通配模式互匹配（如传入 `"alerts.ci"` 可命中 `"alerts.*"`）。
     - `targetSessionId`：仅返回 `actions.routeToAcpSession.targetSessionId` 匹配的规则。
   - 返回：`{ count, rules, settings, notificationsMuted, autoRoutingPaused }`。

2. **`rule_upsert`（新建或更新规则并热生效）**：
   - 输入参数：`{ id?, name, enabled?, topic, matchMode?, conditions?, forSec?, cooldownSec?, dedupKeyTemplate?, dedupTtlSec?, actions?, sourceWidgetId? }`。
     - `conditions[]`：`{ path, op, value? }`，复用 `NotificationRule` 校验逻辑，严格检查 `op`（`eq` / `neq` / `gt` / `gte` / `lt` / `lte` / `contains` / `exists`）、合法 JSON Path（`$topic` / `$source` / `$ts` 或点/下标路径）与比较操作数。
     - `dedupKeyTemplate`：严格校验 `{{field}}` 占位符语法与路径，拒绝未闭合括号、空占位符、非法路径、控制字符及密钥占位符。
     - `actions`：支持 `osNotification`、`highlightWidgetId`、`summonEdge`（`left` / `right` / `top` / `bottom`）与 `routeToAcpSession`（启用时必填 `targetSessionId`，缺省 `promptTemplate` 自动回退为 `"[{{topic}}] {{payload}}"`）。
     - **严格字段白名单**：拒绝不存在的异常字段（如误传 `dedupKey`、`conditions[*].operator` 或企图绕过全局开关的 `autoRoutingPaused`），返回明确错误提示。
   - 实时热更新与同步：持久化至 SQLite `notification_rules` 后，立即热刷新内存中的 `NotificationRuleEngine`（无需重启）并清理对应规则的旧 `forSec` 挂起状态，同时向总线发布 `hub.notification.rules.updated`（`hub.notification.*` 不会再次触发规则引擎），前端通过 `/api/v1/ws` 收到事件后实时刷新「设置 → 通知规则」。
   - **全局暂停约束**：Agent 不可通过 MCP 修改 `NotificationSettings.autoRoutingPaused` 或 `notificationsMuted`；当人类开启全局「暂停自动事件投递」时，通过 `rule_upsert` 创建/更新的 `routeToAcpSession` 规则同样被严格阻断。
   - 返回：`{ ok, created, id, rule, notificationsMuted, autoRoutingPaused }`。

3. **`rule_delete`（安全删除规则并热生效）**：
   - 输入参数：`{ id, confirmed }`（`id` 必填，**必须显式传入 `confirmed: true`**，缺失或 `false` 时返回 `confirmation required` 错误）。
   - 行为：从 SQLite `notification_rules` 与 `notification_rule_dedup` 删除指定规则并立即热刷新内存中的 `NotificationRuleEngine`；若删除成功，向总线发布 `hub.notification.rules.updated` 通知前端实时刷新。
   - 返回：`{ ok, id, deleted }`。

### 3.7 画布交付物卡片投放契约（`canvas_deliver` 与 `manifest.artifact`）

为解决 ACP 会话过程与最终成果混杂的问题，底座提供高层 MCP 原语 `canvas_deliver`（`tools/call` 同时兼容 `canvas.deliver` 别名），在不新增第三套卡片体系的前提下将交付成果封装为标准同构 `Widget Package`（通过 `manifest.artifact` 轻量元数据标识来源与版本）：

- **同构契约扩展（`manifest.artifact`）**：可选对象 `{ kind: "markdown" | "html" | "pr" | "rich" | "graph", sourceSessionId?, artifactId, version, sourceUrl?, sourcePath? }`；缺省为 `None`，100% 向后兼容已有卡片。`sourceUrl` 严格校验仅允许 `http://` 与 `https://`（拦截 `javascript:` / `data:` / `file:` 与云元数据地址）。
- **输入参数**：`{ artifactId, kind, title, content, sourceSessionId?, canvasId?, summary?, sourceUrl?, sourcePath?, w?, h? }`。
  - `markdown`：Markdown 字符串，封装为 `renderer: "schema"` + `markdown` Rich Block，保留代码块一键复制与安全外链校验。
  - `html`：单文件或片段 HTML 字符串，封装为 `renderer: "html-sandbox"`，100% 经过 `widget-pkg` 静态安全扫描与既有严格 `<iframe sandbox="allow-scripts">` CSP，不开放任何特权 API 或外链网络权限。
  - `pr`：结构化 PR 对象（`{ url, number?, title?, status?, branch?, base?, ci?, summary?, filesChanged?, additions?, deletions?, checklist? }`），封装为 `renderer: "schema"` 的状态胶囊、KPI/Diff 摘要、可勾选验收清单与安全外链。
  - `rich`：标准 `SchemaCard` Rich Block body（`{ blocks, subtitle?, badge?, badgeTone?, footer? }`）。
  - `graph`：演进式可回放画布图谱（Living Graph），可传入 `{}` 空图起手，或附带初始 `{ groups?, nodes?, edges?, milestones?, ops?, note? }`；自动初始化 SQLite `artifact_graph_branches`（默认 `main` 分支）与 `artifact_graph_ops` 事件表。
- **确定性包 ID、自动排布与原地版本更新**：
  - 自动生成确定性包 ID `com.pulsehub.artifact.<sanitized-artifact-id>`，随包附带导出 `toContext(state)` 的 `logic.js` 并同步持久化初始状态（`save_widget_state`），方便其他 Agent 通过 `canvas_context` 直接读取引用。
  - 首次投放且 `sourceSessionId` 指向同画布可见 ACP 卡片时，复用 `find_non_overlapping_child_card_slot` 自动落位于来源卡片邻近无重叠槽位；同 `artifactId` 二次调用则原地更新内容、递增 `version`（`v2, v3...`）并完整保留用户在画布上的坐标与尺寸。
  - 成功后广播 `hub.widget.updated` 与 `hub.layout.updated` 实时同步前端画布，返回 `{ ok, widgetId, artifactId, kind, version, canvasId, updated, layout }`。
  - **独立生命周期**：交付卡作为独立 Widget 持久化于画布，归档或删除来源 ACP 会话卡片后仍完整保留，仅来源条优雅降级为静态提示。

### 3.8 演进式可回放画布图谱原语（`canvas_graph_patch` / `canvas_graph_read` / `artifact_graph_fork`）

1. **通用图谱状态机与安全校验（`widget-pkg`）**：
   - 节点状态 `GraphNodeStatus`：`exploring` | `active` | `verified` | `rejected`（压暗留痕不删除） | `blocked` | `decided`。
   - 连线类型 `GraphEdgeKind`：`leads_to` | `supports` | `refutes` | `evolves_to` | `spawns`。
   - 增量操作 `GraphOp`（`op` 标签联合）：`upsert_group`、`add_node`、`update_node`、`add_edge`、`mark_milestone`；严禁裸 HTML、外链仅放行 `http://` / `https://`（拦截 `javascript:` / `data:` / `file:` / `169.254.169.254`），单次上限 64 条、单分支总操作上限 2000 条。
2. **`canvas_graph_patch`（低 Token 增量追加）**：
   - 入参：`{ artifactId, branchId?, sessionId?, actor?, note?, ops: GraphOp[] }`（`branchId` 缺省 `"main"`）。
   - 校验后按顺序追加写入 SQLite `artifact_graph_ops`，更新聚合快照与 `widget_states`，广播轻量 `hub.graph.patched` 事件实时增量更新前端画布并维持静止 `0 FPS`。
3. **`canvas_graph_read`（确定性历史投影读取）**：
   - 入参：`{ artifactId, branchId?, upToSeq?, includeHistory? }`。
   - 按祖先分支 `1..=forkedFromSeq` 拼接当前分支操作并确定性重放至 `upToSeq`（严格隔离 `> upToSeq` 的后续操作），返回 `{ ok, artifactId, widgetId, branchId, branches, projection, ops? }`。
4. **`artifact_graph_fork`（历史步数分叉推演 · Tauri Command）**：
   - 入参：`{ artifactId, fromBranch, fromSeq, focusNodeId?, title, engine?, prompt, cwd? }`。
   - 在 SQLite 创建继承 `1..=fromSeq` 的新 `fork-*` 分支，基于截至 `fromSeq` 的纯净截断投影生成上下文快照（严禁包含 `> fromSeq` 结论），自动派生带血缘连线的新 ACP 会话卡片并注入目标 `branchId` 首轮提示词，同时广播 `hub.graph.patched` 切换前端图谱至新分支视图。

---

## 4. ACP Client 接入流程

Pulse Hub 作为 **ACP（Agent Client Protocol）Client** 管理本地外部 Agent（如 Claude Code、Codex、OpenCode、DSH）：

1. **按需拉起**：用户打开画布 ACP 浮层时，Rust `agent-workspace` 以子进程方式启动用户选定的 ACP Agent（stdio JSON-RPC 2.0）。
2. **注入 MCP Server**：在 ACP `session/new` 握手中，通过 `params.mcpServers` 自动注入 Pulse Hub 本地 MCP Server 配置（携带本次会话临时 Token）。
3. **权限确认桥接**：当 Agent 通过 ACP 请求高敏操作（如 `widget_write` 新增外部网络域名、或执行 `widget_delete`）时，Hub 弹出原生确认框，用户批准后才放行。
4. **共享进程与手动/退出释放**：按引擎维护单一共享外部 Agent 进程（首次发起对话时按需拉起，跨多会话卡与抽屉多路复用；无活跃请求时维持 `0 Token` 消耗）；单会话取消仅发送 `session/cancel` 通知，不误杀共享进程；在设置页手动断开连接或退出应用时优雅终止全部共享子进程（释放至 `0 MB` 内存）。
5. **卡片一键 AI 动作执行（`ai_prompt`）**：点击卡片底部的 `ai_prompt` 按钮后，宿主直接基于解析后的 `cwd` 按需拉起默认 ACP Agent（同样注入本地 MCP Server），通过 `widget-ai-event` 通道流式推送进度至当前卡片并支持随时取消；完成后按 `resultTarget` / `resultTopic` 自动回填卡片状态与总线并立即回收临时子进程（维持 `0 MB` 空闲占用与静止 `0 FPS`）。
