## 变更摘要

<!-- 简明说明本 PR 解决的问题、改动动机与核心方案 -->

- **所属模块**：`widget-pkg` / `core-bus` / `core-protocol` / `canvas-runtime` / `desktop-shell` / `docs` / `ci`
- **关联 Issue**：#

---

## 模块边界与契约检查

- [ ] 改动严格遵守 `AGENTS.md` 中的五模块单向依赖红线，无跨层越权调用
- [ ] 如涉及 `Widget Package` Manifest、MCP Tool 签名或 SQLite Schema 变更，已同步更新生成类型并补充兼容性说明（不涉及则勾选）

---

## 安全与沙箱自检

- [ ] 未向 WebView 或插件脚本暴露任何明文 Secret / API Key
- [ ] 未在主线程引入 `eval` / `new Function` 或放宽 Worker 沙箱 / CSP 限制
- [ ] 如涉及网络代理或权限变更：所有目标主机均在 `manifest.json` 声明，且云元数据地址（`169.254.169.254`）保持拦截
- [ ] 如涉及 ACP/MCP 写操作或高敏动作，已走用户显式确认机制

---

## 性能红线自检

- [ ] 未引入无条件常驻 60fps `requestAnimationFrame` 循环（静止态保持 `0 FPS`）
- [ ] 未引入后台隐藏/锁屏时无法冻结的定时任务或活跃 Worker
- [ ] 未导致空画布内存（`≤ 80 MB`）或 10 卡片负载（`≤ 180 MB`）明显回退

---

## 验证证据

<!-- 列出已运行的本地命令、测试层级（L1/L2/L3/L4）与结果；涉及 UI/动画请附截图或指标 -->

- [ ] L1 单元测试通过（`cargo test` / `pnpm test`）
- [ ] L2 沙箱与安全回归通过
- [ ] L3 协议/集成测试通过
- [ ] 跨平台影响已评估（macOS / Windows）
