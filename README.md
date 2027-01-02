<div align="center">
  <p>
    <strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a>
  </p>
  <img src="./assets/icon.png" alt="Pulse Hub Icon" width="108" height="108" />
  <h1>Pulse Hub</h1>
  <p>
    <a href="https://github.com/One-h/pulse-hub/releases/latest"><img src="https://img.shields.io/github/v/release/One-h/pulse-hub?label=Latest%20Release" alt="Latest Release" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/github/license/One-h/pulse-hub?label=License" alt="MIT License" /></a>
    <a href="#quick-start-30s"><img src="https://img.shields.io/badge/macOS-Apple%20Silicon%20%2F%20Intel-555555" alt="macOS: Apple Silicon / Intel" /></a>
    <a href="https://pulse-hub.cloud.run"><img src="https://img.shields.io/badge/Website-pulse--hub.cloud.run-7c8cf8" alt="Website &amp; Live Demo" /></a>
    <a href="https://github.com/One-h/homebrew-tap/blob/main/Casks/pulse-hub.rb"><img src="https://img.shields.io/badge/Homebrew-Cask-fbb040" alt="Homebrew Cask" /></a>
  </p>
  <p>
    <strong>A spatial desktop canvas for multi-agent orchestration.</strong>
  </p>
  <p>
    <a href="https://pulse-hub.cloud.run"><strong>Website &amp; Demo</strong></a> •
    <a href="#quick-start-30s">Quick Start</a> •
    <a href="#core-capabilities">Capabilities</a> •
    <a href="#demos">Demos</a> •
    <a href="#themes--workbench-ux">Themes &amp; UX</a> •
    <a href="#renderers--built-in-widgets">Widgets (19)</a> •
    <a href="#mcp-toolset-overview">MCP Tools (32)</a> •
    <a href="#connecting-data">Connecting Data</a> •
    <a href="#keyboard-shortcuts">Shortcuts</a> •
    <a href="#getting-started">Getting Started</a> •
    <a href="#releases--signed-in-app-updates">Releases &amp; Updates</a>
  </p>
  <br />
  <video src="https://github.com/user-attachments/assets/59de4bee-9124-4075-b378-79fc6d3e8122" width="100%" controls muted></video>
  <p>
    <sub>
      <strong>30s Product Demo</strong> (<code>1440×810</code> · <code>30 FPS</code> · silent): parallel ACP sessions (<code>⌘N</code>) → canvas deliverables, lineage edges &amp; Living Graph 2.0 → <code>0 FPS</code> idle desktop wall.<br />
      Also available as an <a href="https://github.com/user-attachments/assets/8ca61a92-106b-4898-899d-1672b50a7bbe">animated GIF preview</a> or <a href="./assets/showcase/hero-canvas.png">static desktop wall screenshot</a>.
    </sub>
  </p>
</div>

---

## Quick Start (30s)

> **Review a PR in parallel.** Ask Claude Code to spot regressions and Codex to find missing tests. Compare their cards side by side without switching terminal tabs or scrolling through a single-agent IDE chat.
>
> Pulse Hub runs local agents, including OpenCode and Antigravity, in **ACP** sessions. Ask each agent to use the **MCP** tool `canvas_deliver` to post its findings as a versioned card.

**Install on macOS with Homebrew**

```bash
brew install --cask One-h/tap/pulse-hub
```

Pulse Hub is not notarized by Apple. Proceed only if you trust the [publisher and tap](https://github.com/One-h/homebrew-tap) and have verified the download. If Homebrew reports a missing tap, run `brew tap One-h/tap` and retry. If Homebrew requires trust, authorize just this cask with `brew trust --cask One-h/tap/pulse-hub` and retry. If macOS cannot verify the developer on first launch, use [Open Anyway](https://support.apple.com/en-us/102445) in **System Settings → Privacy & Security**.

Only on older Homebrew versions that still support it, `brew install --cask --no-quarantine One-h/tap/pulse-hub` skips download quarantine. Homebrew deprecated the option in 5.0, [disabled it in 5.1](https://github.com/Homebrew/brew/commit/20762967fc8c6ac82bbc26508dc93f3ee3db176e) and removed it in 6.0.

**Download Latest Release ([`v0.1.27`](https://github.com/One-h/pulse-hub/releases/tag/v0.1.27)):**

| Platform | Direct Download |
| :--- | :--- |
| **macOS (Apple Silicon)** | [Pulse-Hub_0.1.27_aarch64.dmg](https://github.com/One-h/pulse-hub/releases/download/v0.1.27/Pulse-Hub_0.1.27_aarch64.dmg) |
| **macOS (Intel)** | [Pulse-Hub_0.1.27_x64.dmg](https://github.com/One-h/pulse-hub/releases/download/v0.1.27/Pulse-Hub_0.1.27_x64.dmg) |
| **Windows (x64)** | [Pulse-Hub_0.1.27_x64-setup.exe](https://github.com/One-h/pulse-hub/releases/download/v0.1.27/Pulse-Hub_0.1.27_x64-setup.exe) · [MSI installer](https://github.com/One-h/pulse-hub/releases/download/v0.1.27/Pulse-Hub_0.1.27_x64_en-US.msi) |
| **Linux** | Not bundled in `v0.1.27` yet — [build from source](#build--run-locally-from-source) |
| **Checksums** | [SHA256SUMS.txt](https://github.com/One-h/pulse-hub/releases/download/v0.1.27/SHA256SUMS.txt) · [All Releases](https://github.com/One-h/pulse-hub/releases) |

**No CLI is needed for the CPU radar and system metrics on the default canvas. To create an agent deliverable, follow these three steps.**

1. **Launch Pulse Hub** after installing via Homebrew or the installer for your OS (if unsigned, see the [first-launch tip](#download-prebuilt-installers)).
2. **Press `⌘N` / `Ctrl+N`** and pick a locally installed CLI agent — `claude`, `codex`, `opencode`, `agy`, or `dsh`.
3. **Trigger a deliverable** — ask the agent for a review, architecture diagram, or status summary and watch a structured, versioned card land right beside your session on the canvas.

---

## Why Pulse Hub?

Pulse Hub combines a whisper-quiet floating desktop wall with a visual workspace for local AI coding agents:

- **Orchestrate multiple local AI agents side by side** — launch concurrent **ACP** session cards for **Claude Code**, **Codex**, **Antigravity (`agy`)**, **OpenCode**, and **DSH** right on your canvas, track parent–child lineage, and keep timelines clean.
- **Turn agent output into rich canvas deliverables** — instead of burying reports, diffs, and triage trees inside scrolling chat logs, agents deliver versioned **Rich Cards**, **Living Graph 2.0** replayable causal maps, **PR Review** cards, **Interactive HTML**, and **Markdown** reports directly onto the canvas.
- **Automate with an event bus & deterministic rules** — ingest Push webhooks, native host metrics, HTTP polls, and allowlisted CLI tools, then route matching events straight into OS alerts, edge drawers, or target ACP agent sessions.
- **Stay strictly sandboxed and whisper-quiet on battery** — idle widgets drop to **`0 FPS`** (`< 0.5%` CPU), hidden windows freeze automatically, secrets stay encrypted in an `AES-256-GCM` local vault, and every widget package is deny-by-default and shareable as a `.pulsewidget` archive.

---

## Core Capabilities

### 1. Multi-Agent ACP Session Orchestration

Run, monitor, and coordinate multiple local AI agent sessions directly as interactive cards on any canvas:

- **5 Built-In Local Engines (+ Custom ACP)**: First-class support for **Claude Code** (`claude`), **Codex** (`codex`), **Antigravity** (`agy`), **OpenCode** (`opencode`), and **DSH** (`dsh`), plus optional custom ACP launch commands in Settings.
- **Quick Spawn (`⌘N` / `Ctrl+N`) & Remembered Defaults**: Open the new session popover from anywhere on the canvas. Pulse Hub remembers your last working directory (`cwd`), engine, permission mode (`ask` / `auto_allow` / `plan`), `autoDeliverArtifacts` toggle, and **engine-isolated** model & thought-level selections so IDs never leak across engines.
- **Multimodal Attachments**: Attach images (`PNG`, `JPEG`, `WebP`, `GIF` up to 10 MB) and local files (up to 20 MB, up to 8 attachments per prompt) with strict validation against unsafe SVG/HTML payloads.
- **Clean Turn-Grouped Timelines**: Intermediate thinking steps and tool calls within each turn are automatically consolidated into a compact, single-line collapsible process bar (collapsed by default), keeping answers scannable while full traces stay one click away.
- **Lineage Tracking & Family Focus**: Sessions spawned via `acp_spawn(parentSessionId)` and artifacts delivered via `canvas_deliver(sourceSessionId)` draw visual lineage edges across the canvas with one-click parent jumps and family focus.
- **Lifecycle Guardrails & Cleanup**:
  - Configurable `maxConcurrentAcpSessions` guardrail (default `4`) to prevent runaway parallel runs.
  - Each engine shares a single lazily-started multiplexed subprocess across sessions (per-turn `session/cancel` never kills the shared host), and processes are cleanly released to `0 MB` on app exit or manual disconnect in Settings.
  - Optional **Auto-Resume on Restart** (`autoResumeAcpSessionsOnRestart`) resumes interrupted running canvas sessions while leaving approval-pending tasks safely paused.
  - Recover archived sessions from the **Archived Sessions Drawer**, and choose **`cascadeArtifacts`** (`keep` / `archive` / `delete`) when archiving or deleting a session card.

### 2. Canvas Deliverables & Living Graph 2.0

When **Auto-Deliver Canvas Artifacts** is enabled (or whenever an agent calls `canvas_deliver`), complex outputs land as standalone, versioned (`v1`, `v2`, …) sandboxed cards adjacent to their source session while chat stays concise:

- **5 Artifact Kinds**:
  - **`rich`** — Native `SchemaCard` composed from **18 built-in UI blocks**:
    - *Data*: `kpi`, `progress`, `sparkline` (`line` / `area` / `bar`), `bar_chart` (horizontal/vertical with before/after `compareValue` & auto delta `%`)
    - *Status*: `status_grid`, `table`, `checklist`, `timeline`, `log`, `callout`
    - *Diagrams & Whiteboards*: `flow`, `sketch`
    - *Media & Prose*: `media_compare` (interactive before/after `slider` & multi-column `gallery`), `image`, `markdown`
    - *Layout*: `row`, `grid`, `tabs`
  - **`graph` (Living Graph 2.0)** — Low-token incremental causal & architecture graphs driven by `canvas_graph_patch` (`upsert_group`, `add_node`, `update_node`, `add_edge`, `mark_milestone`) and `canvas_graph_read`:
    - Auto-directed `LR` / `TB` layout with automatic viewport fit and zoom/pan controls.
    - Hover/click **upstream & downstream causal path highlighting** across node states (`exploring`, `active`, `verified`, `rejected`, `blocked`, `decided`) and edge relations (`leads_to`, `supports`, `refutes`, `evolves_to`, `spawns`).
    - SQLite-persisted **step-by-step timeline replay** (`1x` / `2x` playback + scrubber) and **branch forking** to explore alternative hypotheses without overwriting `main`, all at `0 FPS` when idle.
  - **`pr`** — Structured Pull Request review cards with branch/base info, CI status, diff stats, and review checklists.
  - **`html`** — Self-contained interactive charts, diagrams, or UI prototypes rendered inside `html-sandbox`.
  - **`markdown`** — Full formatted documents, RFCs, and multi-section reports.
- **Session–Artifact Navigation & Lifecycle**:
  - Collapse or expand all linked artifact cards directly from their parent ACP session card header.
  - Click delivered artifact chips right inside an ACP timeline to locate and smoothly pan to the card (including off-screen locate toast highlights).
  - Restore hidden/archived deliverables anytime from the **Archived Artifacts Drawer**.
- **Automatic Locale Alignment (`ResolvedLocale`)**: Pulse Hub passes the active `zh-CN` / `en-US` locale in `[Pulse Hub Context]` and `canvas_context.appLocale`, aligning user-facing artifact titles, labels, and summaries while preserving code symbols, paths, and commands verbatim.
- **Zero-Permission `liveProposal` Promotion**: Any deliverable can include an optional `liveProposal` (`local_command`, `http_poll`, or `push` + controlled actions) to turn a static report into a live-updating widget. Proposals always land in a zero-permission `pending_approval` state until you explicitly review and approve permissions on canvas (and any later permission expansion automatically resets to `pending_approval`).

### 3. Event Bus & Deterministic Automation Rules

- **Unified Local Event Bus**: Every Push payload, host metric sample, HTTP poll, and CLI command flows through a typed `{ topic, payload, ts }` bus backed by SQLite state persistence and a loopback WebSocket feed (`127.0.0.1`).
- **Deterministic Rule Engine**: Create and hot-reload rules in **Settings → Alerts & Routing** or programmatically via `rule_list`, `rule_upsert`, and `rule_delete`:
  - Match exact topics or wildcards (e.g. `alerts.*`, `ci.build`) using `all` (AND) / `any` (OR) JSON path predicates (`eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `exists`).
  - Guard against alert storms with sustained-duration gating (`forSec`), per-rule `cooldownSec`, and SQLite-persisted deduplication (`dedupKeyTemplate` + `dedupTtlSec`).
  - Trigger **OS desktop notifications**, **canvas widget highlights**, **directional edge summon**, or **`routeToAcpSession`** to dispatch templated prompts automatically into a target ACP session card (subject to the global `autoRoutingPaused` safety switch).
- **Encrypted Secret Vault (`AES-256-GCM`)**: Store API tokens in local SQLite encrypted with an isolated master key file. Only the Rust proxy resolves `{{secret:key_name}}` into outbound headers — plaintext secrets never reach the WebView or widget code.

### 4. Human-in-the-Loop (HITL) Inbox

External and canvas agents can interact with you cleanly through the dedicated inbox tray without polluting persistent canvas layouts:

- **`ui_ask`** — Blocking `confirm`, `choice`, or structured `form` cards built with SchemaCard Rich Blocks, configurable urgency (`silent`, `normal`, `attention`), optional user comments, and timeouts.
- **`ui_present`** — Non-blocking, idempotent status, progress, or summary cards updated in place by `cardId`.

---

## Demos

### One-Click Auto-Layout & Multi-Canvas Switching

Switch between **Grid**, **Masonry**, **Focus**, and **Task Clusters (`cluster`)** auto-layouts with one click (preserving pinned, hidden, and archived cards), and switch across dedicated canvases from the bottom dock or keyboard (`⌘1–9`, `⌘[` / `⌘]`).

<div align="center">
  <img src="./assets/showcase/demo-layout-canvas.gif" alt="One-click auto-layout and multi-canvas switching demo" width="880" />
</div>

### Real-Time Push Pulse Beam & `0 FPS` Idle Budget

Incoming Push events trigger an on-demand Bezier pulse beam on the underlying canvas, update `canvas-worker` / `svg` / `schema` / `html-sandbox` cards live, and settle back to `0 FPS` as soon as the transition completes.

<div align="center">
  <img src="./assets/showcase/demo-push-pulse.gif" alt="Push data pulse beam and live widget update demo" width="880" />
</div>

### Targeted Card Remix (`✦ AI`) & Agent Drawer

Click **`✦ AI`** on any widget title bar to attach that card's context and topics to the quick Agent drawer for instant remixing — or press **`⌘N` / `Ctrl+N`** to spawn dedicated multi-engine ACP session cards on the canvas, and **`⌘K` / `Ctrl+K`** to open the global Command Palette.

<div align="center">
  <img src="./assets/showcase/demo-agent-remix.gif" alt="Targeted widget remix with AI button and Agent drawer demo" width="880" />
</div>

---

## Themes & Workbench UX

### Infinite Canvas & Desktop Ergonomics

- **Global Command Palette (`⌘K` / `Ctrl+K`)**: Instant bilingual fuzzy search across **Canvases**, **AI Conversations** (active & archived), **Deliverables & Process Graphs**, **Canvas Cards**, and **Quick Actions** (layout, themes, settings tabs, minimap, notifications, HITL inbox). Press `Enter` to jump/run or `⌘↵` / `Ctrl↵` to open Focus view.
- **Lightweight Canvas Minimap**: Bottom-right overview map showing card outlines, live viewport rectangle (click or drag to pan), and off-screen active/alert status indicators with click-to-focus.
- **Viewport-Pinned Floating Cards**: Pin any card (`pinned: true`) to fixed viewport coordinates above the canvas stage so critical monitors or timers stay anchored while you pan and zoom.
- **Four-Corner Resizing (`nw / ne / sw / se`)**: Resize any widget or ACP session card from all four corners with a live `W × H` dimension readout pill.
- **Directional Edge Summon**: Bind global shortcuts to slide out any chosen canvas from the **left, right, top, or bottom** edge of your screen (reusing a single window with zero extra memory overhead, optional auto-hide on blur, and edge-adapted layout).
- **Live Bilingual UI (`zh-CN` / `en-US`)**: Follow system locale or switch instantaneously between Simplified Chinese and English without restarting.

### 4 Design Token Themes

Press **`⌘,`** (`Ctrl+,` on Windows) or open **Command Palette (`⌘K`)** to switch live between **4 Design Token themes**. Every card — across `canvas-worker`, `svg`, `schema`, and `html-sandbox` — inherits `--ph-*` CSS variables and `meta.tokens` automatically:

| **Obsidian** *(Dark · Indigo Accent `#7c8cf8`)* | **Paper** *(Light · Editorial Cobalt `#2563eb`)* |
| :---: | :---: |
| <img src="./assets/showcase/theme-obsidian.png" alt="Obsidian Theme" width="420" /> | <img src="./assets/showcase/theme-paper.png" alt="Paper Theme" width="420" /> |
| **Nordic Slate** *(Cool Dark · Teal Accent `#2dd4bf`)* | **Studio Amber** *(Warm Dark · Amber Accent `#f59e0b`)* |
| <img src="./assets/showcase/theme-slate.png" alt="Nordic Slate Theme" width="420" /> | <img src="./assets/showcase/theme-amber.png" alt="Studio Amber Theme" width="420" /> |

Inside **Settings (`⌘,` / `Ctrl+,`)**, preferences are organized into 4 groups (8 tabs):
- **General & Interaction**: *General & Appearance* (language, themes, pulse beams, HTML sandbox LRU limit) · *Window & Shortcuts* (always-on-top, frameless glass, close-to-tray, global & 4-edge summon hotkeys, canvases).
- **AI & Automation**: *AI Assistant* (default engine, default working directory, default permission mode, concurrency limit, restart auto-resume, auto-deliver artifacts) · *Alerts & Routing* (OS notifications, quiet hours, deterministic event-routing rules).
- **Widgets & Extensions**: *Widget Gallery* (browse & one-click install all 19 built-in widgets) · *Plugins & Secrets* (`.pulsewidget` import/permissions review & `AES-256-GCM` secret vault).
- **System & Advanced**: *About & Updates* (version info & signed in-app updates) · *Developer & Local* (Developer Mode toggle for engine/FPS/ID diagnostics, local Push & MCP endpoints, test push trigger).

---

## Renderers & Built-In Widgets

### 4 Sandboxed Renderers

Every built-in, third-party, and AI-generated card uses the exact same [`Widget Package`](./docs/protocol-spec.md) contract and one of 4 sandboxed renderers:

| Renderer | Execution Model | Best For |
| :--- | :--- | :--- |
| `schema` | Native React `SchemaCard` with 18 declarative UI blocks | KPIs, comparison bar charts, sparklines, tables, timelines, checklists, callouts, flow/sketch diagrams, media diff sliders, tabs |
| `svg` | Declarative vector markup styled with `--ph-*` Design Tokens | Crisp gauges, rings, and lightweight theme-reactive indicators |
| `canvas-worker` | Isolated Web Worker + `OffscreenCanvas` (`≤ 8 ms` frame budget, `500 ms` watchdog kill-switch, `0 FPS` idle stop) | High-density waveforms, radar plots, precision dials, custom 2D visualizations |
| `html-sandbox` | Isolated `<iframe sandbox="allow-scripts">` with strict CSP & LRU concurrency limit (default `4` active) | Interactive mini-apps (Kanban, scratchpad, action decks) & rich HTML deliverable prototypes |

### Built-In Widget Catalog (19 Widgets)

All 19 built-in widgets live under [`widgets/`](./widgets) and are auto-discovered by [`src/features/widgets/catalog/builtinCatalog.ts`](./src/features/widgets/catalog/builtinCatalog.ts). Install any of them from **+ Add Card** or **Settings → Widget Gallery**, or copy any directory as a starter template.

> On first launch, Pulse Hub automatically seeds two live starter cards — **CPU Pulse Radar** (`com.pulsehub.pulse-radar`) and **System & Latency** (`com.pulsehub.service-metrics`) — along with a secondary **Focus Radar** canvas.

#### Selected Previews

| <img src="./assets/showcase/widget-pulse-radar.png" width="210" alt="CPU Pulse Radar" /> | <img src="./assets/showcase/widget-service-metrics.png" width="210" alt="System & Latency" /> | <img src="./assets/showcase/widget-git-status.png" width="210" alt="Git Repo Status" /> | <img src="./assets/showcase/widget-webhook-alerts.png" width="210" alt="Builds & Alerts" /> | <img src="./assets/showcase/widget-focus-clock.png" width="210" alt="Focus Timer" /> |
| :---: | :---: | :---: | :---: | :---: |
| **CPU Pulse Radar**<br /><sub>`canvas-worker`</sub> | **System & Latency**<br /><sub>`schema`</sub> | **Git Repo Status**<br /><sub>`schema`</sub> | **Builds & Alerts**<br /><sub>`schema`</sub> | **Focus Timer**<br /><sub>`canvas-worker`</sub> |

#### Developer Tools (8)

| Widget | Package ID | Renderer | Data Source & Features |
| :--- | :--- | :---: | :--- |
| **[AI Task Radar](./widgets/com.pulsehub.agent-radar)** | `com.pulsehub.agent-radar` | `schema` | `agent_monitor` + Push (`agent.tasks.status` / `agent.tasks.push`) — track running & waiting tasks across local AI tools |
| **[Agent Ops Review](./widgets/com.pulsehub.agent-ops)** | `com.pulsehub.agent-ops` | `schema` | `hub_analytics` (`hub.analytics.summary`) — zero-permission local rollup of AI turns, delivered outputs, routing health & tool hotspots |
| **[Git Repo Status](./widgets/com.pulsehub.git-status)** | `com.pulsehub.git-status` | `schema` | `local_command` (`git`) — inspect local branch and uncommitted changes safely |
| **[Local Dev Ports](./widgets/com.pulsehub.dev-ports)** | `com.pulsehub.dev-ports` | `schema` | `local_command` (`lsof`) + `ai_prompt` — view active local listening ports, processes, and PIDs |
| **[GitHub Dev Watcher](./widgets/com.pulsehub.github-dev-watcher)** | `com.pulsehub.github-dev-watcher` | `schema` | `http_poll` (`api.github.com`) + `notificationPresets` + `ai_prompt` — track PRs, CI health, and issue dependencies |
| **[GitHub Actions](./widgets/com.pulsehub.gh-actions)** | `com.pulsehub.gh-actions` | `schema` | `local_command` (`gh`) + `notificationPresets` + `ai_prompt` — watch recent workflow runs, branches, and durations |
| **[Docker Containers](./widgets/com.pulsehub.docker-monitor)** | `com.pulsehub.docker-monitor` | `schema` | `local_command` (`docker`) + `notificationPresets` + `ai_prompt` — track local containers, images, ports, and exits |
| **[Git Worktrees](./widgets/com.pulsehub.git-worktrees)** | `com.pulsehub.git-worktrees` | `schema` | `local_command` (`git`) + `ai_prompt` — inspect worktree paths and branches to spot stale checkouts |

#### System & Service Monitoring (5)

| Widget | Package ID | Renderer | Data Source & Features |
| :--- | :--- | :---: | :--- |
| **[Endpoint Uptime](./widgets/com.pulsehub.endpoint-uptime)** | `com.pulsehub.endpoint-uptime` | `schema` | `http_poll` + `notificationPresets` + `ai_prompt` — track HTTP status, latency sparkline, and failure streaks |
| **[Disk & Battery](./widgets/com.pulsehub.disk-power)** | `com.pulsehub.disk-power` | `svg` | `local_command` (`df`, `pmset`) + `notificationPresets` — vector gauges for free disk space and battery status |
| **[CPU Pulse Radar](./widgets/com.pulsehub.pulse-radar)** *(Starter)* | `com.pulsehub.pulse-radar` | `canvas-worker` | `system_metrics` (`cpu`) + Push — OffscreenCanvas waveform with alert threshold and `0 FPS` idle stop |
| **[System & Latency](./widgets/com.pulsehub.service-metrics)** *(Starter)* | `com.pulsehub.service-metrics` | `schema` | `system_metrics` (`cpu`, `memory`) + Push + Actions — core load, memory usage, and one-click health probes |
| **[Builds & Alerts](./widgets/com.pulsehub.webhook-alerts)** | `com.pulsehub.webhook-alerts` | `schema` | `http_poll` + Push (`ci.build`, `alerts.webhook`) — unified build status and webhook alert timeline |

#### Productivity & Interactive Tools (6)

| Widget | Package ID | Renderer | Data Source & Features |
| :--- | :--- | :---: | :--- |
| **[Quick Action Deck](./widgets/com.pulsehub.action-deck)** | `com.pulsehub.action-deck` | `html-sandbox` | Interactive HTML + `ai_prompt` + `http_webhook` + `bus_publish` — button matrix for one-click triggers |
| **[World Clock](./widgets/com.pulsehub.world-clock)** | `com.pulsehub.world-clock` | `schema` | `system_metrics` (30s tick) + `Intl.DateTimeFormat` — compare Local, UTC, team timezones, and release countdown |
| **[Tech News Feed](./widgets/com.pulsehub.tech-feed)** | `com.pulsehub.tech-feed` | `schema` | `http_poll` (`hn.algolia.com`) + `ai_prompt` — top Hacker News stories with one-click AI summary |
| **[Quick Scratchpad](./widgets/com.pulsehub.quick-scratchpad)** | `com.pulsehub.quick-scratchpad` | `html-sandbox` | Bus Action (`notes.updated`) + Push (`focus.timer`) — tabbed notes and quick copy inside an HTML sandbox |
| **[Mini Kanban Board](./widgets/com.pulsehub.mini-kanban)** | `com.pulsehub.mini-kanban` | `html-sandbox` | Bus Action (`kanban.updated`) + Push (`ci.build`) — interactive Todo / Doing / Done board |
| **[Focus Timer](./widgets/com.pulsehub.focus-clock)** | `com.pulsehub.focus-clock` | `canvas-worker` | Push (`focus.timer`, `system.pulse`) — high-contrast Pomodoro dial that freezes at `0 FPS` when idle |

---

## MCP Toolset Overview

Pulse Hub runs a local Streamable HTTP **MCP Server** (`http://127.0.0.1:4820/mcp`, Bearer Token authenticated; copy ready-to-use client config from **Settings → AI Assistant** or **Developer & Local**). All ACP sessions spawned by Pulse Hub automatically receive this MCP server, and external MCP clients can connect directly.

Current built-in MCP tools (**32 tools** across 8 domains, defined in [`crates/agent-workspace/src/mcp/mod.rs`](./crates/agent-workspace/src/mcp/mod.rs)):

| Domain | Tools | Purpose |
| :--- | :--- | :--- |
| **Canvas Context, Deliverables, Rich Patch & Living Graph (5)** | `canvas_context`, `canvas_deliver`, `canvas_rich_patch`, `canvas_graph_patch`, `canvas_graph_read` | Read AI-shared canvas context & `appLocale`; deliver/update `rich`, `graph`, `pr`, `html`, or `markdown` artifacts (with optional `liveProposal`); incrementally patch `rich` blocks; stream low-token Living Graph ops & read branch/historical projections |
| **Multi-Agent ACP Orchestration (7)** | `acp_list`, `acp_read`, `acp_spawn`, `acp_send`, `acp_cancel`, `acp_archive`, `acp_delete` | Discover sessions across canvases; inspect structured timelines; spawn child sessions with lineage & concurrency guardrails; queue FIFO prompts; cancel turns; archive/delete sessions with `cascadeArtifacts` |
| **Automation & Notification Rules (3)** | `rule_list`, `rule_upsert`, `rule_delete` | List, create/update (hot-reloaded immediately), and delete deterministic Event Bus rules with `forSec`, `cooldownSec`, `dedupKeyTemplate`, OS alerts, widget highlight, edge summon, and `routeToAcpSession` |
| **Wall-Clock Scheduled Triggers (3)** | `schedule_list`, `schedule_upsert`, `schedule_delete` | List, create/update, and delete local wall-clock triggers (`daily_time`, `weekdays_time`, 5-field `cron`, or `on_wake_once_daily`) with wake-up catch-up policies |
| **Human-in-the-Loop Inbox (2)** | `ui_ask`, `ui_present` | Present blocking `confirm` / `choice` / `form` SchemaCard prompts or non-blocking idempotent status/progress cards in the inbox tray |
| **Widget Package Management (6)** | `widget_list`, `widget_read`, `widget_verify`, `widget_write`, `widget_export`, `widget_delete` | Inspect installed packages & outer rendered geometry; validate & live-test packages inside real Worker / `html-sandbox` runtimes; install/update widgets; export `.pulsewidget` ZIPs; delete widgets (`confirmed: true`) |
| **Canvas & Layout Management (4)** | `canvas_list`, `canvas_create`, `canvas_layout`, `canvas_auto_layout` | List and create canvases; update card coordinates, inner sizes, visibility, and viewport `pinned` state; trigger `grid`, `masonry`, `focus`, or `cluster` auto-layout |
| **Event Bus & Topic Inspection (2)** | `topic_list`, `topic_inspect` | List active Event Bus topics with recent timestamps and inspect recent sanitized event samples |

---

## Connecting Data

Pulse Hub supports **four core ingestion sources** (plus declarative `agent_monitor` for local AI agent status and `hub_analytics` for zero-permission local agent ops rollups):

### Option A: Push From Any Script, CI, or Webhook

Copy your local Push URL and Bearer Token from **Settings (`⌘,`) → Developer & Local** (or click **Send Test Data**):

```bash
curl -X POST http://127.0.0.1:4820/api/v1/push/ci.build \
  -H "Authorization: Bearer <YOUR_LOCAL_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"value": 88, "status": "ok", "branch": "main"}'
```

### Option B: Native Host Metrics (`system_metrics`)

Collect CPU and memory metrics directly via Rust without an external daemon:

```json
{
  "id": "native-cpu",
  "type": "system_metrics",
  "intervalSec": 2,
  "topic": "system.pulse",
  "metrics": ["cpu", "memory"]
}
```

### Option C: Poll Any Local or Remote API (`http_poll`)

Poll local services (Ollama, Docker, Home Assistant) or remote APIs. Store tokens in **Settings (`⌘,`) → Plugins & Secrets** and reference them with `{{secret:key_name}}`:

```json
{
  "id": "ollama",
  "type": "http_poll",
  "url": "http://127.0.0.1:11434/api/ps",
  "intervalSec": 10,
  "topic": "ai.ollama",
  "headers": {
    "Authorization": "Bearer {{secret:ollama_token}}"
  }
}
```

> Declare every polled host in `permissions.network` (exact host/port, no `*` wildcards). Localhost & private LAN subnets (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) are allowed once declared; cloud metadata IP `169.254.169.254` is always blocked.

### Option D: Run Local CLI Tools (`local_command`)

Invoke CLI binaries such as `git`, `docker`, `gh`, or `lsof` directly without spinning up a wrapper server:

```json
{
  "id": "git-status",
  "type": "local_command",
  "command": "git",
  "args": ["status", "--porcelain=v1", "--branch"],
  "intervalSec": 30,
  "topic": "dev.git"
}
```

> Declare each binary name in `permissions.commands` (e.g. `["git"]`). Raw shells (`sh`, `bash`, `zsh`, `powershell`, `cmd`) are blocked by design.

### Sharing Widgets (`.pulsewidget`)

Every widget on your canvas is a portable `.pulsewidget` ZIP package:
- **Export**: Click **`↗`** on any widget title bar (or call MCP `widget_export`).
- **Import**: Open **Settings (`⌘,`) → Plugins & Secrets**, pick a `.pulsewidget` file, inspect its declared `permissions.network` and `permissions.commands`, and click **Authorize & Add**.

---

## Keyboard Shortcuts

Verified directly against [`src/features/canvas/engine/canvasShortcuts.ts`](./src/features/canvas/engine/canvasShortcuts.ts), [`src/features/search/model/commandPalette.ts`](./src/features/search/model/commandPalette.ts), [`src/app/useAppKeyboardShortcuts.ts`](./src/app/useAppKeyboardShortcuts.ts), and [`src/features/canvas/gestures/viewportFocus.ts`](./src/features/canvas/gestures/viewportFocus.ts):

| Shortcut / Gesture | Action |
| :--- | :--- |
| `⌘K` / `Ctrl+K` | Toggle **Global Command Palette** (search canvases, ACP sessions, deliverables, widgets, and quick actions) |
| `↑` / `↓`, `Enter`, `⌘↵` / `Ctrl↵`, `Esc` | Inside Command Palette: navigate results, jump/execute, open secondary **Focus** view, or close |
| `⌘N` / `Ctrl+N` | Open **New ACP Session** quick popover (with remembered cwd, engine, permissions & per-engine model defaults) |
| `⌘,` / `Ctrl+,` | Open / close **Settings** |
| `⌘1` – `⌘9` / `Ctrl+1` – `Ctrl+9` | Switch directly to canvas 1–9 (also works while focused in a canvas ACP card input/select) |
| `⌘[` / `⌘]` or `Ctrl+[` / `Ctrl+]` | Switch to previous / next canvas (cycles) |
| `Shift+1` | **Fit to View** — smoothly frame all visible canvas cards in the viewport |
| `Drag empty canvas` | Pan canvas directly (clicking empty space without dragging clears selection) |
| `Hold Space + Drag` or `Middle Mouse + Drag` | Override pan from anywhere on screen (even over interactive cards) |
| `Shift + Click` / `Shift + Drag` (empty canvas) | Toggle multi-card selection / additive marquee select (or toggle the bottom-left marquee button) |
| `Esc` | Blur a focused canvas ACP input/select, or exit marquee mode and clear active card selection |
| `Enter` / `Shift+Enter` (in ACP composer) | Send prompt / insert newline (IME composition-safe) |
| `Mouse Wheel` / `Trackpad Pinch` | Pan or zoom canvas (`Ctrl` / `⌘` + scroll zooms; scrollable card bodies scroll naturally first) |
| `Drag card title bar` | Move single card or selected group (snaps cleanly to the 20px grid) |
| `Drag any of the 4 card corners` (`nw`, `ne`, `sw`, `se`) | Resize any widget or ACP session card with a live `W × H` pill |
| `⌥⇧P` / `Alt+Shift+P` *(configurable)* | Open **Quick Capture** floating bar (one-shot clipboard read on press — dispatch to an ACP session or save as a canvas note) |
| Global & 4-Edge Summon Hotkeys *(configurable)* | Toggle floating window or slide out edge drawers from left/right/top/bottom (default edge combos: `⌘⌥←/→/↑/↓` or `Ctrl+Alt+Arrows` when enabled in **Settings → Window & Shortcuts**) |

---

## Getting Started

### Prerequisites

- **Rust** (latest stable)
- **Node.js** 22+ and **pnpm** 10+

### Download Prebuilt Installers

Download ready-to-run desktop installers from [GitHub Releases](https://github.com/One-h/pulse-hub/releases) (verified with `SHA256SUMS.txt`):
- **macOS**: Apple Silicon (`aarch64`) & Intel (`x86_64`) `.dmg`
- **Windows**: `x64` NSIS (`.exe`) & WiX (`.msi`)

> **First-launch note for unsigned macOS / Windows builds:** When a release is built without a paid Apple Developer ID or Authenticode certificate:
> - **macOS** Follow the [first-launch instructions](#quick-start-30s) only after verifying the download and trusting its source.
> - **Windows**: Click **More info → Run anyway** on the SmartScreen dialog.

### Build & Run Locally From Source

```bash
git clone https://github.com/One-h/pulse-hub.git
cd pulse-hub
pnpm install

# Terminal 1: start the Vite frontend dev server
pnpm dev

# Terminal 2: launch the Tauri v2 desktop app
cargo run --manifest-path src-tauri/Cargo.toml

# Or build standalone production installers (.app / .dmg / .exe / .msi)
pnpm tauri build
```

### Verification Commands

```bash
# Frontend typecheck, lint, schema sync, unit tests, browser smoke tests & production build
pnpm typecheck && pnpm lint && pnpm schema:check && pnpm test && pnpm test:browser && pnpm build

# Rust workspace format, clippy (zero warnings), and full test suite
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test --workspace
```

---

## Releases & Signed In-App Updates

**Optional Homebrew updates** Set the Actions secret `HOMEBREW_TAP_TOKEN` in this repository to a fine-grained personal access token scoped only to `One-h/homebrew-tap` with **Contents read and write** and permission to commit directly to `main`. After a stable release, the workflow downloads the published `SHA256SUMS.txt` and both DMGs and verifies them before updating `Casks/pulse-hub.rb`. The update is skipped for prereleases or when the token is absent. A failed tap update leaves the release intact. Check Actions for details.

Desktop packaging and release publication are handled by [`.github/workflows/release.yml`](./.github/workflows/release.yml) (accompanied by [`.github/workflows/release-cache-warm.yml`](./.github/workflows/release-cache-warm.yml) for warming `--release` Rust caches on dependency changes without slowing PR CI):

- **Multi-platform packaging**: Builds macOS `aarch64` & `x86_64` (`.dmg` + `.app.tar.gz`) and Windows `x64` (NSIS `.exe` + WiX `.msi`) along with `SHA256SUMS.txt`.
- **Automatic real changelog generation**: [`scripts/generate-release-notes.mjs`](./scripts/generate-release-notes.mjs) inspects Conventional Commits since the previous formal semver tag and generates structured release notes (*Features*, *Fixes*, *Performance*, *Refactoring*, *Other Changes*) for both the GitHub Release body and in-app updater notes.
- **Signed in-app auto-updater (Tauri v2 Updater)**:
  - **Prompt-first, Ed25519-verified upgrades**: Clients check `https://github.com/One-h/pulse-hub/releases/latest/download/latest.json`, notify you with the real changelog without silent restarts, and apply a verified one-click upgrade only when you confirm.
  - **Graceful fallback**: If `TAURI_SIGNING_PRIVATE_KEY` is not set, builds still pass and clients fall back to read-only GitHub Releases API checks that guide users to manual download.
  - **One-time signing setup** (never commit private keys to Git):
    1. Generate an Ed25519 updater keypair: `pnpm tauri signer generate -w ~/.tauri/pulse-hub.key`
    2. Add `TAURI_SIGNING_PRIVATE_KEY` (and optional `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) in GitHub **Actions Secrets**.
    3. Add the Base64 public key as `TAURI_UPDATER_PUBKEY` in GitHub **Actions Variables** (or `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`).
    4. Push a version tag (after bumping `package.json`, `Cargo.toml`, and `src-tauri/tauri.conf.json`):
       ```bash
       tag="v$(node -p 'require("./package.json").version')"
       git tag "$tag" && git push origin "$tag"
       ```
       The workflow publishes signed `.app.tar.gz.sig` / `-setup.exe.sig` artifacts alongside `latest.json`.
- **Recommended release flow (Ruleset-compatible, no extra secret required)**: Direct pushes to protected `refs/heads/main` are disabled to preserve the required `ci-gate` ruleset, and `verify-ci` always requires a green `ci.yml` push run on `main` HEAD:
  1. Bump version on a branch via [`scripts/bump-version.mjs`](./scripts/bump-version.mjs) (`node scripts/bump-version.mjs patch && node scripts/bump-version.mjs --check`), open a PR, pass `ci-gate`, and merge to `main`.
  2. Once the push `CI` run on `main` HEAD is green, trigger [`.github/workflows/release.yml`](./.github/workflows/release.yml) with `release_version=current` (or an explicit semver matching `main` HEAD):
     ```bash
     gh workflow run release.yml --ref main -f release_version=current
     ```
     The `prepare-release` job verifies all version manifests + `Cargo.lock`, confirms the remote tag does not exist yet, pushes only the annotated `v<version>` tag (never `refs/heads/main`), and continues into the 3-platform build and GitHub Release publication within the same workflow run.
  - When `release_version` requires a bump (`patch`, `minor`, `major`, or a higher semver), the workflow never pushes to `main`: if optional `secrets.RELEASE_TOKEN` is configured, it opens a `chore/release-v<version>` bump PR (skipping build/release); otherwise it prints a two-step release guide in the job summary and exits with an error.
- **Manual preview builds (`workflow_dispatch`)**: Run **Release Build** with `release_version` left empty (or `gh workflow run release.yml`) for downloadable Actions Artifacts; set `create_release=true` to publish a preview GitHub Release.
- **Manual tag push (compatible fallback)**: After merging a verified version bump PR to `main` and waiting for `main` CI to turn green, push an annotated `v*` tag matching `package.json`; `verify-ci` runs `node scripts/bump-version.mjs --check-tag <tag>` to reject mismatched tags before building.

---

## Contributing & Technical Docs

Interested in the architecture, protocol contracts, or contributing?

- [docs/architecture.md](./docs/architecture.md) — System architecture, dual mainlines (Widget Canvas & Agent Workspace) & `0 FPS` resource model
- [docs/layering.md](./docs/layering.md) — Crate & frontend layering specification, entry adapter rules, contracts & CI gates ([history](./docs/layering-history.md))
- [docs/protocol-spec.md](./docs/protocol-spec.md) — `Widget Package`, Push/Pull, MCP Tools & ACP protocol specs
- [docs/ui-copy-guidelines.md](./docs/ui-copy-guidelines.md) — UI copywriting rules & Developer Mode disclosure tiers
- [AGENTS.md](./AGENTS.md) — Engineering guardrails, security laws & performance budgets
- [CONTRIBUTING.md](./CONTRIBUTING.md) — Issue-driven worktree workflow, L1–L4 testing layers & PR gates

## License

[MIT](./LICENSE)
