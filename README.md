# Pulse Hub

**Pulse Hub** 是一个跨平台、低资源占用的桌面悬浮动态信息中枢（Desktop Canvas Hub），基于 **Tauri v2（Rust + WebView）** 构建。

## 核心特性

- **Push + Pull 统一数据总线**：Rust 底座同时支持外部/本地服务推送（HTTP Webhook / WebSocket / CLI）与声明式定时拉取（Pull Scheduler），原生支持本地及内网服务（Ollama、Docker、Home Assistant 等）。
- **混合画布 + 双前端 Worker 沙箱**：支持声明式 Schema/SVG 卡片与 `Web Worker + OffscreenCanvas` 动态动画卡片；静止强制 `0 FPS`，后台自动冻结，单帧超时自动降频/熔断。
- **人机同构的 `Widget Package`**：无论是开发者手写，还是 AI Agent 生成的卡片，均固化为同一套可一键分享、安全隔离的标准插件包。
- **ACP Client + MCP Server**：Hub 作为 MCP Server 暴露底座能力，通过 ACP（Agent Client Protocol）按需直连本地任意外部 Agent（Claude Code、Codex、OpenCode 等）创作/修改卡片逻辑与画面；平时 Agent 休眠不占资源。

## 文档索引

- [AGENTS.md](./AGENTS.md) — 面向人工与 AI Agent 的强制开发红线、模块边界、性能与安全指标
- [CONTRIBUTING.md](./CONTRIBUTING.md) — 分支规范、提交规范、四层测试要求与 PR 合入门禁
- [docs/architecture.md](./docs/architecture.md) — 五大模块架构、数据流、生命周期与资源控制设计
- [docs/protocol-spec.md](./docs/protocol-spec.md) — `Widget Package` 规范、Push/Pull 协议、MCP Tools 清单与 ACP 接入契约
