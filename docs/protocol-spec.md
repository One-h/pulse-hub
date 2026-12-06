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
  "topics": ["system.gpu", "alerts.gpu"],
  "sources": [
    {
      "id": "ollama-ps",
      "type": "http_poll",
      "url": "http://127.0.0.1:11434/api/ps",
      "method": "GET",
      "intervalSec": 10,
      "topic": "system.gpu",
      "headers": {
        "Authorization": "Bearer {{secret:ollama_token}}"
      }
    }
  ],
  "permissions": {
    "network": ["127.0.0.1:11434"]
  },
  "configSchema": {
    "type": "object",
    "properties": {
      "warnThreshold": { "type": "number", "default": 80 }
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
- `sources` 支持三种声明式类型：
  1. `http_poll`：定时拉取外部或内网 HTTP API，目标主机必须在 `permissions.network` 精确声明（禁止 `*` 通配符；内网段声明即放行，云元数据 `169.254.169.254` 默认拦截）。
  2. `system_metrics`：底座原生跨平台采集（`metrics: ["cpu", "memory"]`），无需网络权限、零额外进程。
  3. `local_command`：静态声明固定 `command` + `args` 数组（不经 `sh -c`，禁止 `sh`/`bash`/`zsh`/`powershell` 等原始 Shell 解释器，单次执行 5 秒超时），必须在 `permissions.commands` 显式声明并在导入安装时高亮提示用户批准。
- `{{secret:<key>}}` 仅由 Rust 代理层从本地 AES-256-GCM 加密的 SQLite 密钥表解密替换注入，永不暴露给前端。

### 1.2 `logic.js` 契约（前端 Logic Worker）

```js
/**
 * 运行于无网络、无 DOM 的前端 Web Worker，单次执行限时 <= 50ms。
 * @param {object} event  - { topic: string, payload: unknown, ts: number }
 * @param {object} state  - 上一次持久化的卡片状态
 * @param {object} config - 用户在 configSchema 中填写的非敏感配置
 * @returns {object} nextState - 新的可序列化 JSON 状态（可附带 _meta.priority / _meta.ttlSec）
 */
export function onEvent(event, state, config) {
  return {
    ...state,
    lastUpdated: event.ts,
    data: event.payload,
  };
}
```

### 1.3 `view.js` 契约（`canvas-worker` 模式）

```js
/**
 * 运行于独立 Web Worker + OffscreenCanvas，单帧预算 <= 8ms。
 */
export function setup(ctx, state, meta) {
  // 可选：初始化粒子、缓存静态图层或主题参数
}

/**
 * 可选：响应节流后的卡片指针交互（move <= 30Hz / click / leave）。
 * 坐标已归一化为卡片本地逻辑 CSS 像素（与 DPR 及画布缩放解耦）。
 *
 * @param {object} event - { kind: 'move' | 'click' | 'leave', x: number, y: number, button: number }
 * @param {object} state - 来自 logic.js 的最新只读状态
 * @param {object} meta  - { width, height, dpr, theme, tokens, pointer }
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
 *   width, height, dpr, theme, tokens,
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
- **向后兼容**：`onPointer` 与 `meta.pointer` 均为可选扩展；未实现 `onPointer` 的已有 `canvas-worker` 卡片仍可正常渲染，并可在 `render` 中直接读取 `meta.pointer`。
- **节流与静止 0 FPS**：主线程对 `pointermove` 按每帧最多 1 次（`<= 30Hz`，默认 34ms 间隔含尾随刷新）节流，并在 `pointerleave` 时取消待发 move；静止态卡片在 `move` / `click` / `leave` 唤醒单帧重绘后，只要 `render()` 返回 `false` 即刻回落 `0 FPS`。
- **安全边界**：`onPointer` 返回的 `actionId` 仅在显式 `click` 时受理，且必须匹配 `manifest.actions` 并经过与按钮一致的 `permissions.network` 与 `requiresConfirm` 校验；`cursor` 仅允许标准 CSS 关键字，拦截 `url(...)` 外部请求。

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

`core-protocol` 通过本地 Streamable HTTP / stdio 暴露标准 MCP Server，核心 Tools 如下：

| Tool 名称 | 权限等级 | 说明 |
| :--- | :--- | :--- |
| `topic.list` | Read | 列出当前存在的 Topic 及最近活跃时间 |
| `topic.inspect` | Read | 获取指定 Topic 最近 N 条脱敏数据样本，供 Agent 理解数据结构 |
| `widget.list` | Read | 列出画布上所有已安装卡片的元数据与运行状态 |
| `widget.read` | Read | 读取指定卡片的 `manifest.json`、`logic.js`、`view.js` 与当前 `state` |
| `widget.write` | Write（新增权限需确认） | 创建或更新卡片包；自动触发 Schema 校验与静态扫描 |
| `widget.verify` | Read / Sandbox | 将指定卡片放进前端沙箱喂样本数据试跑 1 帧，返回报错栈、单帧耗时及是否通过 |
| `widget.export` | Read | 将卡片打包为可分享的 `.pulsewidget` 文件路径 |
| `widget.delete` | High（需确认） | 删除指定卡片实例 |
| `canvas.layout` | Write | 调整卡片坐标、尺寸、可见性或切换场景模式 |

---

## 4. ACP Client 接入流程

Pulse Hub 作为 **ACP（Agent Client Protocol）Client** 管理本地外部 Agent（如 Claude Code、Codex、OpenCode）：

1. **按需拉起**：用户打开画布 ACP 浮层时，Rust `core-protocol` 以子进程方式启动用户选定的 ACP Agent（stdio JSON-RPC 2.0）。
2. **注入 MCP Server**：在 ACP `session/new` 握手中，通过 `params.mcpServers` 自动注入 Pulse Hub 本地 MCP Server 配置（携带本次会话临时 Token）。
3. **权限确认桥接**：当 Agent 通过 ACP 请求高敏操作（如 `widget.write` 新增外部网络域名、或执行 `widget.delete`）时，Hub 弹出原生确认框，用户批准后才放行。
4. **空闲回收**：关闭对话浮层或空闲超过 10 分钟后，优雅终止外部 Agent 子进程，保证日常运行期 Agent 侧 `0 MB` 内存与 `0 Token` 消耗。
