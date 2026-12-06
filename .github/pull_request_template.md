## 变更摘要

<!-- 简明说明本 PR 解决的问题、改动动机与核心方案 -->

- **关联 Issue**：Closes #
- **所属模块**：`widget-pkg` / `core-bus` / `core-protocol` / `canvas-runtime` / `desktop-shell` / `widgets` / `docs` / `ci`
- **开发 Worktree 分支**：`feat/issue-<id>-<slug>` 或 `fix/issue-<id>-<slug>`

---

## 视觉验收证据（截图 / GIF / 录屏，UI 与动效变更必填）

<!-- 请直接粘贴截图、GIF 或录制视频；若为纯后端/协议 PR，请说明并附 E2E 运行输出 -->

- [ ] 已附带真实截图 / GIF / 录屏（或明确标注「纯后端变更，无 UI 改动」）

---

## 模块边界与契约检查

- [ ] 改动严格遵守 `AGENTS.md` 中的五模块单向依赖红线，无跨层越权调用
- [ ] 如涉及 `Widget Package` Manifest、MCP Tool 签名或 SQLite Schema 变更，已同步更新生成类型并补充兼容性说明（不涉及则勾选）

---

## 安全与沙箱自检

- [ ] 未向 WebView 或插件脚本暴露任何明文 Secret / API Key
- [ ] 未在主线程引入 `eval` / `new Function` 或放宽 Worker 沙箱 / CSP 限制
- [ ] 如涉及网络代理或 `local_command`：所有目标主机/命令均在 `manifest.json` 声明，云元数据（`169.254.169.254`）与原始 Shell 解释器保持拦截
- [ ] 如涉及 ACP/MCP 写操作或高敏动作，已走用户显式确认机制

---

## 性能红线自检

- [ ] 未引入无条件常驻 60fps `requestAnimationFrame` 循环（静止态保持 `0 FPS`）
- [ ] 失焦可见态维持省电渲染（`15 FPS`），真正隐藏时自动冻结 Worker
- [ ] 未导致空画布内存（`≤ 80 MB`）或 10 卡片负载（`≤ 180 MB`）明显回退

---

## 验证证据

- [ ] L1 单元测试通过（`cargo test` / `pnpm test`）
- [ ] L2 沙箱与安全回归通过
- [ ] L3 协议/端到端集成测试通过
- [ ] 跨平台影响已评估（macOS / Windows）
