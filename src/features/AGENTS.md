# TypeScript 前端

遵守[全仓规则](../../AGENTS.md)与[前端分层](../../docs/layering.md#7-前端分层)。保持 `strict: true` 和零警告，禁止新增 `any` 或无注释的 `@ts-ignore`。

## 文件与依赖

- `src/` 顶层只允许 `app/`（组合根）、`platform/`（宿主交互）、`contracts/`（生成类型）、`shared/`、`features/<domain>/`、`main.tsx` 和 `vite-env.d.ts`。
- `shared/` 分为 `ui/`、`hooks/`、`lib/`、`config/`、`i18n/` 和 `theme/`。`platform/` 可引用 `shared/lib`，其中不得放领域逻辑。
- 每个 feature 分为 `components/`、`hooks/`、`model/`。同名 CSS 与组件就近存放，由组件自行导入。`model/` 只写纯 TS，不依赖 React 或 platform。
- 仅通过 feature 的 `index.ts` 对外提供接口，禁止 `export *`，导出符号 ≤ 40。禁止跨 feature 引用内部文件。
- 从底向上依次为基础层（contracts、shared、platform）、L0 canvas、L1 widgets、L2 artifacts、L3 agent、L4 notifications / search / hitl / desktop、L5 settings、app。
- feature 只依赖更低层，同层互不依赖。禁止 feature 级和文件级循环。本地和 CI 均执行根文件所列边界、依赖、导出检查和 ESLint 规则。
- `app/styles.css`、`app/App.tsx`、`HybridCanvas.tsx` 不堆放非编排代码。

## 宿主、预览与注册

- 只有 `platform/` 可引用 `@tauri-apps/api/*`。`platform/api` 启动时选择 `tauriTransport` 或模拟 `TAURI_COMMANDS` 的 `previewTransport`。预览逻辑留在 platform，`simulateDemoBusPush` 放在 `platform/preview`。
- `app/` 与 `features/` 禁止写 `isTauriRuntime()` 分支、导入 `platform/preview` 或直接发起网络请求（`fetch`、`WebSocket`、`XMLHttpRequest`）。
- `canvas` 只识别通用 `CardDescriptor`，由 `app/workspace/` 统一装配并调用 `registerCardKind` 注册卡片。低层通过 port 接口与 `WidgetFrameExtension` 插槽获取由 app 注入的高层能力。
- 各 feature 按生成类型导出 `busHandlers`（topic → handler）。由 `app/busHandlers.ts` 汇总，交给 `platform/events` 订阅。
- 设置页签在 `settings` 内单建组件，并在 `tabRegistry.tsx` 注册。

## 画布与双 Worker

- `features/canvas` 管理混合视口的平移、缩放、吸附、弹簧动效、底层全局 Canvas 和 Schema/SVG 渲染。前端通过命令请求后端落位，禁止自行实现落位算法。
- 禁止主线程用 `eval` 或 `new Function` 执行插件代码，禁止无条件常驻 60fps `requestAnimationFrame` 空转。按根文件的帧预算降档、冻结和熔断。
- Canvas 的 `view` 在 Web Worker 中使用 `OffscreenCanvas`，遮蔽 `fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`、`importScripts`。
- 数据清洗用独立无 I/O 的 `logic` Web Worker，冻结原型链，`onEvent` 超过 50 ms 即熔断。
