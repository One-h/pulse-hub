<div align="center">
  <img src="./assets/icon.png" alt="Pulse Hub Icon" width="112" height="112" />
  <h1>Pulse Hub</h1>
  <p>
    <strong>A lightweight, cross-platform desktop canvas hub powered by Push/Pull data pipelines, isolated Web Worker rendering, and Agent-crafted shareable widgets (ACP + MCP).</strong>
  </p>
  <p>
    <a href="#features">Features</a> •
    <a href="#architecture">Architecture</a> •
    <a href="#quick-start">Quick Start</a> •
    <a href="#widget-package">Widget Package</a> •
    <a href="#acp--mcp-agents">ACP &amp; MCP</a> •
    <a href="#security--performance">Security &amp; Budgets</a>
  </p>
</div>

---

## Why Pulse Hub?

Traditional dashboards live in heavy browser tabs, require manual frontend coding for every new data source, and waste battery polling or spinning 60fps loops in the background.

**Pulse Hub** takes a different approach:
- **Deterministic Fast Path (0 Token, 0 FPS Idle)**: Once a card is created, Pulse Hub runs it natively with Rust (`Tauri v2`) + isolated Frontend Web Workers (`OffscreenCanvas`). Idle animations automatically drop to **0 FPS**; unfocused floating walls throttle smoothly to **15 FPS**; hidden windows freeze to static `ImageBitmap` snapshots.
- **Agentic Slow Path (ACP + MCP)**: Press `⌘K` / `Ctrl+K` to talk to your existing local Agent (**Antigravity `agy`**, **Claude Code**, **Codex**, or **OpenCode**) with zero manual setup. Pulse Hub injects its local **MCP Server** automatically so the Agent can inspect live topics, author data logic & dynamic Canvas visuals, and hot-reload them straight onto your canvas.
- **One Unified Abstraction (`Widget Package`)**: Human-authored plugins and Agent-generated cards share the exact same `.pulsewidget` package format — export any card in one click and share it with others to install safely with explicit permission review.

---

## Features

- **3 Native Data Ingestion Modes + Push API**
  - **Push**: Local loopback HTTP Webhook (`POST /api/v1/push/:topic`) & WebSocket (`/api/v1/ws`) with Bearer Token auth.
  - **`system_metrics`**: Built-in cross-platform CPU & memory telemetry (`sysinfo`) — **zero extra daemons or ports**.
  - **`http_poll`**: Declarative scheduled polling for external & LAN/localhost APIs (Ollama, Docker, Home Assistant, GitHub) with `{{secret:key}}` header injection.
  - **`local_command`**: Declarative static command + args execution (e.g., `git`, `docker`, `nvidia-smi`) with strict whitelist, 5s timeout, and raw-shell (`sh`/`bash`/`powershell`) blocking.
- **Hybrid Canvas + Dual Frontend Worker Sandboxes**
  - Infinite pan/zoom/snap canvas with GPU CSS transforms and a global on-demand pulse beam layer.
  - Supports `schema`, `svg`, and `canvas-worker` (`OffscreenCanvas`) renderers.
  - Global **5-Worker LRU Pool** with `ImageBitmap` freeze/thaw, `≤ 8ms` frame budget auto-downgrade (`60 → 30 → 15 → 0 FPS`), and `500ms` heartbeat kill switch.
- **Multi-Theme Design Token System**
  - 4 built-in themes (**Obsidian**, **Paper**, **Nordic Slate**, **Studio Amber**) switchable live in Settings (`⌘,`).
  - Tokens (`colors`, `typography`, `spacing`, `radii`) are injected into both CSS variables (`--ph-*`) and Canvas Worker `meta.tokens` — widgets automatically adapt to your theme while still allowing explicit overrides.
- **Zero-Prompt Local Encrypted Secrets**
  - Secrets are encrypted at rest in SQLite with **AES-256-GCM** (separate restricted local master key), avoiding repetitive OS keychain popups on macOS/Windows while ensuring frontend & plugin scripts never see plaintext.

---

## Architecture

```mermaid
flowchart LR
    Push["Push: HTTP / WS"] --> Bus["core-bus (Rust)\nEvent Bus • Pull/Sys/Cmd Scheduler • SQLite • AES-256-GCM Proxy"]
    Pull["Pull: HTTP / system_metrics / local_command"] <--> Bus
    Bus <--> Proto["core-protocol (Rust)\nMCP Server + ACP Client"]
    Proto <== "ACP (stdio JSON-RPC)\nsession/new injects MCP" ==> Agent["Local Agent (On-Demand)\nagy • Claude • Codex • OpenCode"]
    Bus --> Canvas["canvas-runtime (WebView)\nHybrid Canvas • Logic Worker • OffscreenCanvas Pool"]
```

### Repository Layout

```text
pulse-hub/
├── crates/
│   ├── widget-pkg/       # Unified WidgetPackage schema, ZIP import/export & security validator
│   ├── core-bus/         # Axum Push/WS server, Pull/SysInfo/Command schedulers, SQLite, AES-GCM proxy
│   └── core-protocol/    # Streamable HTTP MCP Server (9 tools) & multiplexed ACP Client
├── src-tauri/            # Tauri v2 desktop shell (bootstrap, commands, state, main)
├── src/                  # React + TypeScript hybrid canvas, Worker sandboxes, Design Tokens
├── widgets/              # Built-in reference Widget Packages (Pulse Radar, Metrics, Focus Clock, Memory Gauge, Git Status, Webhook Feed)
├── schemas/              # Rust-exported JSON Schemas (single source of truth)
├── docs/                 # Architecture & Protocol Specs
└── tests/                # L1/L2 sandbox security & preemption tests
```

---

## Quick Start

### Prerequisites
- **Rust** (stable, 1.80+)
- **Node.js** 22+ & **pnpm** 10+
- *(Optional for Agent authoring)* Any local ACP-compatible agent:
  - Antigravity (`agy acp`)
  - Claude Code (`npm i -g @agentclientprotocol/claude-agent-acp`)
  - Codex (`npm i -g @agentclientprotocol/codex-acp`)
  - OpenCode (`opencode acp`)

### Run Locally

```bash
pnpm install

# Terminal 1: start Vite frontend
pnpm dev

# Terminal 2: launch Tauri v2 desktop app
cargo run --manifest-path src-tauri/Cargo.toml
```

### Push Data via `curl`

Find your local Push endpoint and token in **Settings (`⌘,`) → 本地服务**, then push any JSON payload:

```bash
curl -X POST http://127.0.0.1:4820/api/v1/push/system.pulse \
  -H "Authorization: Bearer <YOUR_LOCAL_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"value": 72, "status": "ok"}'
```

---

## Widget Package

Every card (built-in, hand-written, or Agent-generated) is a self-contained directory or `.pulsewidget` ZIP:

```text
my-widget/
├── manifest.json   # Metadata, topics, sources (http_poll | system_metrics | local_command), permissions
├── logic.js        # Optional pure onEvent(event, state, config) -> nextState (50ms Worker sandbox)
└── view.js         # setup/render(ctx, state, dt, meta) returning boolean (OffscreenCanvas Worker)
```

See [widgets/com.pulsehub.pulse-radar](./widgets/com.pulsehub.pulse-radar/manifest.json) for a working native CPU waveform card consuming `meta.tokens`.

---

## ACP & MCP Agents

Pulse Hub acts as both an **ACP Client** and a local **MCP Server** (`/mcp`):
1. Press `⌘K` / `Ctrl+K` — Pulse Hub silently connects your selected local ACP Agent and injects `pulse-hub` into `session/new.params.mcpServers`.
2. Ask the Agent in natural language to inspect live topics (`topic.inspect`), create/update widgets (`widget.write`), verify them (`widget.verify`), or rearrange the canvas (`canvas.layout`).
3. Idle Agent subprocesses are automatically reaped after 10 minutes (`0 MB` idle footprint).

---

## Security & Performance

| Guardrail | Hard Limit / Enforcement |
| :--- | :--- |
| **Idle Canvas Rendering** | `0 FPS` when `render()` returns `false` or window is hidden (`ImageBitmap` freeze) |
| **Unfocused Floating Wall** | Continues rendering live updates at `15 FPS` low-power cap |
| **Frame Budget & Kill Switch** | `≤ 8ms` target (`60 → 30 → 15 FPS` auto-downgrade), `500ms` Worker heartbeat kill |
| **Max Active Canvas Workers** | `5` concurrent Workers globally (LRU snapshot eviction) |
| **Sandbox Isolation** | Zero network/DOM/storage in Workers, frozen prototypes, `50ms` logic timeout, strict CSP |
| **Network & Command Policy** | Explicit manifest whitelists (no `*`), cloud metadata `169.254.169.254` blocked, raw shells forbidden |

---

## Documentation

- [AGENTS.md](./AGENTS.md) — Module boundaries, performance budgets & security guardrails
- [CONTRIBUTING.md](./CONTRIBUTING.md) — Commit conventions, L1–L4 testing layers & GitHub CI gates
- [docs/architecture.md](./docs/architecture.md) — System design, dual-path execution & resource state machine
- [docs/protocol-spec.md](./docs/protocol-spec.md) — `Widget Package` v1, Push/Pull API, MCP Tools & ACP handshake

## License

[MIT](./LICENSE)
