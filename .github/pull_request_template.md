## 变更摘要

<!--
协作语言规范：所有 Issue 与 PR 标题（保留 feat:/fix:/[feat]/[fix] 等标准前缀）及正文统一使用中文。
简明说明本 PR 解决的问题、改动动机与核心方案
-->

- **关联 Issue**：Closes #
- **所属模块**：`hub-contracts` / `widget-pkg` / `hub-store` / `core-bus` / `hub-app` / `agent-workspace` / `desktop-shell` / `features` / `widgets` / `docs` / `ci`
- **开发 Worktree 分支**：`feat/issue-<id>-<slug>` / `fix/issue-<id>-<slug>` / `docs/issue-<id>-<slug>`

---

## 视觉验收证据（截图 / GIF / 录屏，UI 与动效变更必填）

<!--
严禁将临时 PR 验收截图、GIF 或录屏提交进代码分支或 main！
请使用以下任一方式附带视觉证据（均由 GitHub user-attachments 托管，不进入 Git 历史）：
1. Agent / CLI（需 gh v2.106+）：先输出至已忽略目录（如 ./test-results/issue-<id>-<desc>.png），使用原生 --attach 上传；
   若正文（--body / --body-file）中已引用对应相对路径（如 ![说明](./test-results/issue-<id>-<desc>.png)），gh 会自动重写为 user-attachments 托管链接（单次最多 50 个附件）；未在正文引用的附件会自动追加至末尾。
   # 创建 PR 时直接附带截图/视频（正文内引用 ./test-results/xxx.png 会自动重写）
   gh pr create --body-file pr.md --attach './test-results/issue-<id>-<desc>.png#说明'
   # 或给已有 PR 补充截图
   gh pr edit <pr-number> --attach './test-results/issue-<id>-<desc>.png#说明'
   gh pr comment <pr-number> --attach './test-results/issue-<id>-<desc>.png#说明'
2. GitHub 网页端直接拖拽图片/视频至本区域（由 GitHub user-attachments 托管）。
若为纯后端 / 协议 / 文档 PR，请说明并附测试或检查输出。
-->

- [ ] 已附带真实截图 / GIF / 录屏（或明确标注「纯后端/文档变更，无 UI 改动」）
- [ ] 未将临时验收截图 / GIF / 录屏提交进代码分支或 `main`（已通过 `gh pr --attach` 或网页拖拽托管于 GitHub `user-attachments`）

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

## UI 文案与术语自检（[docs/ui-copy-guidelines.md](../docs/ui-copy-guidelines.md)）

- [ ] 默认界面（开发者模式关闭）零内部黑话与调试噪音（无引擎代号、`com.pulsehub.*`、`--ph-*`、`iframe sandbox`、`postMessage`、`0 FPS`、`http_poll`、`local_command` 等）
- [ ] 卡片/设置文案克制精简（标题 ≤ 8 字、简介 ≤ 1 句 / ≤ 24 字），补充说明已收进 `?` 提示或可折叠详情
- [ ] 错误 Toast / 弹窗使用「人话摘要 + 建议操作 + 可折叠/复制技术详情」，无原始 Rust / Serde / JSON-RPC 报错裸露
- [ ] 新增技术诊断信息已接入「开发者模式」开关并附带默认隐藏与开启可见的单测覆盖
- [ ] 本 PR 标题（保留前缀）与正文统一使用中文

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
