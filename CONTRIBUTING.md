# Contributing to Pulse Hub

在提交代码或 PR 前，请先阅读 [AGENTS.md](./AGENTS.md) 与 [docs/layering.md](./docs/layering.md) 中的模块边界、分层规范、性能红线与安全铁律。

---

## 1. 分支与提交规范

### 分支与 Worktree 规范
每个 GitHub Issue 必须在独立的 git worktree 与分支中开发（基于最新 `origin/main`）：
- Worktree 路径：`runtimes/worktrees/pulse-hub/issue-<id>-<slug>`
- 分支命名：`<type>/issue-<id>-<short-desc>`（无关联 Issue 的杂项可用 `<type>/<module>-<short-desc>`）

- `feat/issue-12-docker-widget`
- `fix/issue-18-canvas-raf-leak`
- `sec/issue-21-manifest-validator`
- `perf/issue-25-worker-freeze`
- `chore/issue-70-split-tests-chrome-helper`

**提 PR 前同步主干**：在提交 PR（`gh pr create`）前，务必再次执行 `git fetch origin && git merge origin/main` 合并最新主干并按改动范围复跑[本机精准快测（Fast Local Gate）](#本机精准快测fast-local-gate与云端-ci-全量回归分层)，避免并发合入导致一提交就冲突。

### Worktree 依赖与 Rust 编译缓存复用

为避免每个新 worktree 重复联网拉包或从零编译 300+ Rust 依赖（每次耗时 2–4 分钟、额外占用 3–7 GB `target/` 磁盘），新建 worktree 后请遵循以下缓存复用实践：

1. **一键初始化与缓存诊断（推荐）**：
   ```bash
   # 在新 worktree 根目录执行：自动以 --prefer-offline 离线硬链接 Node 依赖，并只读诊断 Rust 缓存配置
   node scripts/prepare-worktree.mjs

   # 仅预览将执行的安装命令与当前缓存状态（不写入任何文件、不修改全局配置）
   node scripts/prepare-worktree.mjs --dry-run
   ```
2. **Node 依赖离线快装（2–5 秒完成）**：
   直接运行以下命令可命中本机 pnpm 全局 store 硬链接，避免联网解析拖慢准备速度：
   ```bash
   pnpm install --frozen-lockfile --prefer-offline
   ```
   若本机 pnpm store 尚未缓存新增包导致离线失败，再回退到 `pnpm install --frozen-lockfile`。
3. **Rust 编译缓存复用（二选一或组合）**：
   - **方案 A：`sccache`（推荐，多 worktree 并发编译零锁冲突）**
     - 安装：`brew install sccache`（macOS）或 `cargo install sccache --locked`（跨平台）。
     - 在环境变量（如 `~/.zshrc`）设置 `export RUSTC_WRAPPER=sccache`，或在 `~/.cargo/config.toml` 配置：
       ```toml
       [build]
       rustc-wrapper = "sccache"
       ```
     - 优势：多个 worktree 同时执行 `cargo clippy` / `cargo test` 时无 Cargo 目标目录锁竞争，所有第三方与 workspace crate 编译产物跨 worktree 自动复用。
   - **方案 B：共享 `CARGO_TARGET_DIR`（适合单/低并发复用编译产物）**
     - 在环境变量中指定统一目标目录（如 `export CARGO_TARGET_DIR="$HOME/.cache/pulse-hub-cargo-target"`），或在 `~/.cargo/config.toml` 配置：
       ```toml
       [build]
       target-dir = "/path/to/shared/pulse-hub-cargo-target"
       ```
     - 优势：避免每个 worktree 生成独立的 3–7 GB `target/` 目录并直接复用增量编译产物；注意高并发同时在多个 worktree 运行 Cargo 时会排队等待目录锁，多 Agent 并行场景建议优先使用 `sccache`。

### Conventional Commits
提交信息格式：`<type>(<scope>): <summary>`

- **`type`**：`feat` | `fix` | `perf` | `sec` | `refactor` | `test` | `docs` | `ci` | `chore`
- **`scope`**：对应核心模块、目标分层 Crate 或前端 feature：
  `hub-contracts` | `widget-pkg` | `hub-store` | `core-bus` | `hub-app` | `agent-workspace` | `desktop-shell` | `features`（或具体域 `canvas` / `widgets` / `artifacts` / `agent` / `notifications` / `hitl` / `search` / `desktop` / `settings`）| `platform` | `shared` | `ci` | `docs`

示例：
- `feat(agent-workspace): inject local MCP server in ACP session/new`
- `sec(core-bus): block cloud metadata IP in network proxy`
- `perf(canvas): freeze offscreen canvas worker after idle`

---

## 2. 四层测试规范

所有 PR 必须包含与改动风险匹配的测试覆盖：

### 前端测试分层与 Headless Chrome 复用规范
为避免 2 核 Linux CI 上并发启动多个 Chrome 导致抢占 CPU / `/dev/shm` 超时或临时目录 `ENOTEMPTY` 清理抖动，前端测试分为两层：
- **Tier 1 快速单测（`pnpm test`，`tests/*.test.ts`）**：覆盖纯逻辑、状态机、协议/Schema 校验、几何计算、轻量 DOM 与 Node Worker 沙箱测试，零浏览器进程启动，每次提交必跑。
- **Tier 2 真实浏览器冒烟（`pnpm test:browser`，`tests/browser/*.test.ts`）**：仅用于真实浏览器能力验证（`OffscreenCanvas` + Web Worker 生命周期、`<iframe sandbox="allow-scripts">` 隔离与 `postMessage`、真实 CSS `pointer-events` 命中与画布拖拽）。通过 `vitest.browser.config.ts` **串行**执行并复用同一共享无头 Chrome 实例。
- **强制复用共享 Helper**：禁止在测试文件中私自 `spawn` Chrome 或复制 CDP/临时目录清理样板代码；所有真实浏览器测试必须放在 `tests/browser/`，统一使用 `tests/helpers/headlessChrome.ts` 与 `tests/helpers/browserTestHarness.ts`。
- **新特性独立新增测试文件（防并发合并冲突）**：新增功能或独立缺陷修复的单元、集成与浏览器测试，优先按特性新建独立测试文件（例如 `tests/<feature>.test.ts`、`tests/browser/<feature>.test.ts`、`crates/agent-workspace/tests/<feature>.rs`、`crates/core-bus/tests/<feature>.rs`），避免持续向巨型老测试文件（如 `acp_e2e.rs`、`mcp_acp_tools.rs`、`store_tests.rs`、`acp-session-cards.test.ts`）尾部堆叠用例；仅在修改既有测试逻辑本身时才编辑原测试文件。

### 本机精准快测（Fast Local Gate）与云端 CI 全量回归分层

当前仓库已包含 62+ 真实浏览器测试文件与多 crate Rust workspace。为将普通 Issue 的本机验证压缩至 1 分钟以内，同时保持安全检查、零警告、L1–L3 测试覆盖与 PR 视觉截图要求不降级，本地与云端实行明确分层：

1. **本机提交 PR 前快速门禁（Fast Local Gate，按改动范围精准执行）**：
   - **前端 / 脚本改动**：
     - `pnpm boundaries:check`、`pnpm deps:check`、`pnpm exports:check`、`pnpm types:dup-check`、`pnpm typecheck`、`pnpm lint`、`pnpm test`（全量 L1 快速单测，`< 20s`）及 `pnpm build`；
     - 仅当修改 Schema / 跨端契约（`crates/hub-contracts`、`crates/widget-pkg`、`crates/schema-export`、`schemas/`、`src/contracts/`）时加跑 `pnpm schema:check`。
   - **Rust 改动**（仅当改动涉及 `crates/` 或 `src-tauri/` 时运行；纯前端/文档 PR 无需运行 Rust 检查）：
     - `cargo fmt --all -- --check`
     - `cargo clippy --workspace --all-targets -- -D warnings`
     - 受影响 crate 的 `cargo test -p <crate>`（例如 `cargo test -p agent-workspace`）；仅当修改跨 crate 公共契约（如 `widget-pkg` 或共享总线接口）时再运行 `cargo test --workspace`。
   - **真实浏览器测试**（仅当改动涉及前端 / UI / 画布 / 沙箱时运行）：
     - 本机**只需精准运行本次新增及直接受影响的 `tests/browser/<feature>.test.ts`**，并完成真实 UI 验收截图：
       ```bash
       pnpm exec vitest run --config vitest.browser.config.ts tests/browser/<feature>.test.ts
       ```
     - 无需在本机串行重跑全量 `pnpm test:browser`（62+ 文件串行需 4–6 分钟）。
2. **云端 CI 全量回归兜底（GitHub Actions PR CI）**：
   - PR 推送后，GitHub Actions CI 会自动执行全量 62+ 浏览器测试的 4 路均衡分片并行（`node scripts/run-browser-shard.mjs --shard=1/4..4/4`）、全量 Rust `cargo test --workspace` 与 `macos-latest` / `windows-latest` 双平台编译（`build-matrix`），**全绿才允许合入**。
   - 若云端 CI 报偶发或跨模块失败，再按失败用例名称在本机精准复现并修复。

### L1 单元测试（每次提交 & CI 必跑）
- **Rust (`cargo test`)**：Event Bus 路由、Pull 调度退避、网络域名白名单（含内网段放行与云元数据拦截）、MCP Tool 参数校验、ACP JSON-RPC 编解码、Manifest 校验。
- **前端 (`vitest`)**：画布视口矩阵变换、按需 RAF 启停状态机、帧预算降档状态机、Schema 渲染器、Logic Worker 调度。

### L2 安全与沙箱回归测试（每次 PR 必跑）
仓库需持续维护恶意插件测试用例集，验证以下行为 100% 生效：
1. 死循环 Canvas 脚本 → `≤ 500ms` 内强杀，主画布不卡顿。
2. Worker 内尝试调用 `fetch` / `WebSocket` / `importScripts` → 全部阻断。
3. `logic` Worker 超时（`> 50ms`）与原型链污染 → 正确隔离并熔断。
4. 未声明白名单的外部域名与云元数据地址（`169.254.169.254`）→ 拦截；Manifest 已声明的内网地址 → 正常代理放行。

### L3 协议与端到端集成测试（每次 PR 必跑）
1. **Push + Pull 闭环**：HTTP Push & Mock Pull → 前端 `logic` Worker 清洗 → SQLite 持久化 → 画布收到 State 增量。
2. **ACP + MCP 闭环**：Mock ACP Agent 通过 `session/new` 接入本地 MCP → 调用 `widget_write` 与 `widget_verify` → 画布热更新。
3. **分享闭环**：导出 `Widget Package` → 在干净状态导入安装并正常运行。

### L4 性能与跨平台冒烟（合入主干 / 发版前必跑）
- `macos-latest` 与 `windows-latest` 双端编译通过。
- 10 卡片内存采集（`≤ 180 MB`）、静止 `0 FPS` 验证、窗口隐藏后台冻结 CPU `< 0.5%` 验证。

---

## 3. PR 规范与合入门禁

1. **单一职责与完整闭环**：一个 PR 只解决一个清晰问题或交付一个独立可测的完整能力，不顺手重构无关模块（不设死板的行数红线，以评审清晰和变更内聚为准）；必须关联对应 Issue（`Closes #<id>`）。
2. **模块放置与分层规范（详见 [docs/layering.md](./docs/layering.md)）**：
   - **前端 `features/` 分层**：代码按 `src/app/`、`src/platform/`（`@tauri-apps/api/*` 与 preview mock Transport 唯一允许层）、`src/contracts/`（自动生成协议类型，禁止手改）、`src/shared/` 与 L0–L5 单向依赖的 `src/features/<domain>/{components,hooks,model,index.ts}` 组织（由 `pnpm boundaries:check`、`pnpm deps:check`、`pnpm exports:check`、`pnpm types:dup-check` 与 ESLint 强制校验，`index.ts` 禁止 `export *` 且导出数 `≤ 40`）；组件同名 `.css` 与组件就近放在 `components/` 下并由组件自身 import；禁止跨 feature 直接 import 内部文件，禁止向 `src/app/styles.css`、`src/app/App.tsx` 与 `HybridCanvas.tsx` 堆砌非编排代码。
   - **扩展点**：内置卡片放于 `widgets/<id>/`（自动发现，含可选 `catalog.json`）；设置页签放于所属 `settings` 组件目录并在 `tabRegistry.tsx` 注册。
   - **测试文件隔离**：新特性与独立缺陷修复优先按特性新建独立测试文件，避免向巨型老测试文件尾部追加用例。
   - **Rust 分层与入口纯度**：Tauri command / MCP tool / HTTP handler 仅作入口适配器（解析入参 → 调用 `<Domain>Service` → 映射错误），禁止直接访问 `.store()`、调度或发布业务事件；`widget-pkg` 仅承载卡片包规范与包相关工具，跨领域 DTO 按 [docs/layering.md §1](./docs/layering.md#1-crate-分层与职责) 归属 `hub-contracts`（禁止向 `widget-pkg` 新增其他领域 DTO）。
3. **视觉与实测证据（必填，严禁提交进分支）**：
   - 凡涉及 UI、交互、动效、主题或卡片渲染的 PR，**必须在 PR 描述中附带真实截图、GIF 或录屏视频**；纯后端 / 协议 / 文档 PR 需附带对应的测试或检查输出证据。
   - **禁止将临时 PR 验收截图、GIF 或录屏提交进代码分支或 `main`**（禁止向仓库提交 `docs/pr-evidence/` 等临时验收文件）：
     - **Agent / CLI 上传（需 `gh v2.106+`）**：先输出至已忽略目录（如 `test-results/issue-<id>-<desc>.png`）或 `/tmp/`，通过原生 `gh pr create` / `edit` / `comment` 的 `--attach <file>#<alt>` 参数直接上传图片/视频到 GitHub `user-attachments`（单次最多 50 个附件；正文内引用的相对路径如 `![说明](./test-results/issue-<id>-<desc>.png)` 会自动重写为托管链接，未在正文引用的附件会自动追加至末尾；视频渲染为播放器，不附带 `#alt`）：
       ```bash
       # 创建 PR 时直接附带截图/视频（正文内引用 ./test-results/xxx.png 会自动重写）
       gh pr create --body-file pr.md --attach './test-results/issue-<id>-<desc>.png#说明'
       # 或给已有 PR 补充截图
       gh pr edit <pr-number> --attach './test-results/issue-<id>-<desc>.png#说明'
       gh pr comment <pr-number> --attach './test-results/issue-<id>-<desc>.png#说明'
       ```
     - **GitHub 网页拖拽**：人工在 GitHub 网页编辑 PR 时可直接拖拽上传（由 GitHub `user-attachments` 托管，不会写入 Git 历史）。
4. **契约变更说明**：修改 `Widget Package` Schema、MCP Tool 签名或 SQLite 表结构的 PR，必须同步更新自动生成类型并说明兼容性/迁移方式。
5. **CI 强制门禁（全绿方可 Merge，承担全量回归兜底）**：
   - `rust-check`（`cargo fmt --all -- --check` + `pnpm adapter:check` + `pnpm contracts:purity-check` + `pnpm hub-events:check` + `cargo clippy --workspace --all-targets -- -D warnings` + `cargo test --workspace`）
   - `web-check`（`pnpm boundaries:check` + `pnpm deps:check` + `pnpm exports:check` + `pnpm types:dup-check` + `pnpm typecheck` + `pnpm lint` + `pnpm adapter:check` + `pnpm contracts:purity-check` + `pnpm hub-events:check` + `pnpm schema:check` + 快速单测 `pnpm test` + `pnpm build`）
   - `docs-check`（`pnpm docs:links-check`：校验 `README.md`、`AGENTS.md`、`CONTRIBUTING.md` 与 `docs/**/*.md` 的相对路径及 `.md#anchor` 章节锚点）
   - `browser-smoke`（按前端/画布/沙箱路径触发，CI 以 4 路矩阵分片并行运行 `node scripts/run-browser-shard.mjs --shard=1/4..4/4` 覆盖全部 62+ 真实浏览器测试，每分片内仍串行复用单一共享无头 Chrome）
   - `build-matrix`（macOS + Windows 双端构建检查，仅在 Rust/Tauri 源码及 `src-tauri/src/bootstrap.rs` 编译期嵌入的 3 个 starter widgets 变更时触发；其余内置示例卡由 `rust-check` 与 `browser-smoke` 完整覆盖）
6. **安全审查**：涉及 `widget-pkg`、沙箱、权限代理或 ACP/MCP 写操作的 PR，必须完整勾选 PR 模板中的安全自检项并经人工 Review 确认。

---

## 4. 发布构建与发版流程（Release Workflow）

桌面安装包打包由独立工作流 [`.github/workflows/release.yml`](./.github/workflows/release.yml) 负责，**仅在推送 `v*` 标签或手动触发 `workflow_dispatch` 时运行**（不会在 PR 或 `main` 合入时自动执行，确保日常 CI 保持快速）：

- **产生产物**：
  - `macos-latest`：`aarch64-apple-darwin`（Apple Silicon `.dmg`）与 `x86_64-apple-darwin`（Intel `.dmg`）
  - `windows-latest`：`x86_64-pc-windows-msvc`（NSIS `.exe` 与 WiX `.msi`）
  - 全平台统一校验文件 `SHA256SUMS.txt`
- **本地实测打包**：
  ```bash
  pnpm tauri build
  ```
- **标准正式发版（推荐，兼容 `main` Ruleset / `ci-gate`，零额外 Secret）**：
  因为 `main` 分支启用了强制 `ci-gate` Ruleset，发版工作流**不再直推 `refs/heads/main`**（避免触发 `GH013`），且 `verify-ci` 始终强制校验 `main` HEAD 已有成功的 `ci.yml` push run：
  1. **先通过 PR 递增版本并合入 `main`**：
     ```bash
     git fetch origin main && git checkout -b chore/release-v0.1.28 origin/main
     node scripts/bump-version.mjs patch && node scripts/bump-version.mjs --check
     git add -u && git commit -m "chore(release): bump version to v0.1.28"
     git push -u origin chore/release-v0.1.28
     gh pr create --base main --head chore/release-v0.1.28 --title "chore(release): bump version to v0.1.28"
     ```
     等待 PR 通过 `ci-gate` 合入 `main`，并确认 `main` HEAD 的 push `CI` 绿灯。
  2. **一键打附注 Tag 并完成三端打包与发布**：
     ```bash
     # 发布当前 main HEAD 的版本（也可传入与当前 main HEAD 一致的显式版本号，如 0.1.28）
     gh workflow run release.yml --ref main -f release_version=current
     ```
     `prepare-release` 会校验 `refs/heads/main`、`verify-ci` 绿灯、`node scripts/bump-version.mjs --check`（全部版本声明与 `Cargo.lock` 一致）以及远端尚不存在 `refs/tags/v<version>`，随后**仅推送附注标签 `v<version>`**（不推 `refs/heads/main`），在同一 Workflow Run 中直接完成三端打包、GitHub Release 发布与可选 Homebrew 更新。
  - **可选自动化 Bump PR（`secrets.RELEASE_TOKEN`）**：若传入 `patch` / `minor` / `major` 或高于当前 `main` 的显式版本号，工作流严禁直推 `main`；配置了具备 `contents: write` + `pull-requests: write` 且能触发 `pull_request` CI 的 `secrets.RELEASE_TOKEN` 时，会自动创建 `chore/release-v<version>` 分支并打开版本 bump PR（并跳过下游构建）；未配置时会在 `GITHUB_STEP_SUMMARY` 与报错日志中输出完整两步发版指引并退出。
- **手动触发构建验证（`workflow_dispatch`，留空 `release_version`）**：
  - 在 GitHub Actions → **Release Build** 点击 **Run workflow**（或执行 `gh workflow run release.yml`），保持 `release_version` 为空即可维持原有手动试构行为。
  - 默认 `create_release=false` 仅生成可下载的 Actions Artifacts 供测试；将 `create_release` 设为 `true` 时会创建带 `SHA256SUMS.txt` 的预览 Release。
- **传统手工打 Tag 发版（100% 向后兼容）**：
  可使用 `node scripts/bump-version.mjs <patch|minor|major|0.1.28>` 与 `node scripts/bump-version.mjs --check` 确保 `package.json`、`Cargo.toml`、`src-tauri/tauri.conf.json` 与 `Cargo.lock` 版本号一致，通过 PR 过 `ci-gate` 合入 `main` 且 `main` CI 绿灯后，执行：
  ```bash
  git tag -a v0.1.28 -m "Release v0.1.28" && git push origin refs/tags/v0.1.28
  ```
  `verify-ci` 会额外执行 `node scripts/bump-version.mjs --check-tag <tag>` 校验 Tag 与全部版本声明严格一致，防止误推版本不匹配的 Tag；随后跳过 `prepare-release`，直接构建全部平台安装包、生成真实 Changelog、更新 `latest.json` / `SHA256SUMS.txt` 并发布/更新对应 GitHub Release（附未签名构建的 macOS Gatekeeper / Windows SmartScreen 安装提示）。
- **Release 编译缓存预热（`release-cache-warm.yml`）**：
  - 独立工作流 [`.github/workflows/release-cache-warm.yml`](./.github/workflows/release-cache-warm.yml) 会在 `Cargo.lock`、`Cargo.toml`、`crates/*/Cargo.toml`、`src-tauri/Cargo.toml` 或工作流自身变更合入 `main` 时（也支持手动 `workflow_dispatch`）先由轻量 `check` Job（`scripts/check-release-cache-warm.mjs`）判定：若本次推送仅为 `chore(release):` 纯 workspace 版本号升级且无第三方依赖变化，则自动跳过预热，避免发版瞬间与 `Release Build` 争抢 `macos-latest` 配额；真实依赖变更或 `workflow_dispatch` 时正常后台预热三端 `--release` 依赖编译缓存及对应平台 pnpm 缓存并写入 `refs/heads/main`，不阻塞 PR CI、也不打包安装包或发布 Release。
  - 正式 `v*` 标签构建时，`release.yml` 直接读取 `refs/heads/main` 的预热缓存，并通过 `save-if` 禁止向一次性 `refs/tags/v*` 上传死缓存；普通发版步骤不变，首次大依赖变更合入 `main` 后会自动在后台完成预热（必要时也可手动运行 `gh workflow run release-cache-warm.yml`）。
- **可选签名 Secrets（未配置时默认产出可用未签名安装包）**：
  - macOS：`APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`（及公证变量 `APPLE_ID` / `APPLE_PASSWORD` / `APPLE_TEAM_ID` 或 `APPLE_API_KEY` / `APPLE_API_ISSUER`）
  - Windows：`WINDOWS_CERTIFICATE`（Base64 `.pfx`）、`WINDOWS_CERTIFICATE_PASSWORD`（及可选 `WINDOWS_CERTIFICATE_THUMBPRINT`、`WINDOWS_TIMESTAMP_URL`）
- **应用内更新（Tauri v2 Updater）一次性密钥生成与配置**：
  Pulse Hub 采用「只提示、不自动下载/重启，用户点击后经 Ed25519 验签一键覆盖升级」方案（基于 GitHub Releases 静态 `latest.json`）。未配置私钥时日常 CI 与发版构建仍正常通过，客户端会自动降级为「仅提示新版本 + 引导前往 GitHub 手动下载」。启用完整应用内一键更新只需一次性配置：
  1. 在本地生成 Ed25519 更新签名密钥对（**严禁将私钥提交至 Git**）：
     ```bash
     pnpm tauri signer generate -w ~/.tauri/pulse-hub.key
     ```
  2. 将私钥文件内容填入 GitHub 仓库 **Settings → Secrets and variables → Actions → Secrets**：
     - `TAURI_SIGNING_PRIVATE_KEY`：`~/.tauri/pulse-hub.key` 完整内容
     - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（若生成密钥时设置了密码）
  3. 将对应的公钥（`~/.tauri/pulse-hub.key.pub` 的 Base64 内容）写入以下任一位置（二选一，或同时配置，环境变量优先）：
     - GitHub 仓库 **Actions Variables** 中的 `TAURI_UPDATER_PUBKEY`（推荐，构建发版包时自动注入），或
     - `src-tauri/tauri.conf.json` 中的 `plugins.updater.pubkey` 字段。
  4. 配置完成后推送正式 `v*` 标签，工作流会自动产出按架构命名的 `Pulse-Hub_<ver>_aarch64.app.tar.gz(.sig)`、`Pulse-Hub_<ver>_x64.app.tar.gz(.sig)`、`Pulse-Hub_<ver>_x64-setup.exe.sig` 及标准 `latest.json` 并随 Release 发布。
