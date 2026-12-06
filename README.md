<div align="center">
  <img src="./assets/icon.png" alt="Pulse Hub Icon" width="108" height="108" />
  <h1>Pulse Hub</h1>
  <p>
    <strong>Your lightweight desktop canvas for live metrics, webhooks, local tools, and AI-crafted widgets.</strong>
  </p>
  <p>
    <a href="#getting-started">Getting Started</a> •
    <a href="#using-pulse-hub">How to Use</a> •
    <a href="#connecting-data">Connecting Data</a> •
    <a href="#sharing-widgets">Sharing Widgets</a> •
    <a href="#themes--settings">Themes</a> •
    <a href="#keyboard-shortcuts">Shortcuts</a>
  </p>
</div>

---

## What Can You Do With Pulse Hub?

Pulse Hub sits quietly on your desktop as a floating information wall:
- **See live system & service status at a glance** — CPU, memory, CI builds, local Ollama/Docker status, or custom webhook alerts.
- **Create or redesign cards by chatting (`⌘K`)** — connect your existing local AI agent (**Antigravity `agy`**, **Claude Code**, **Codex**, or **OpenCode**) and ask it to build or restyle any widget on the fly.
- **Share widgets as one-click `.pulsewidget` files** — export any card you like and send it to teammates; they review its permissions and install it in seconds.
- **Stay whisper-quiet on battery** — idle cards drop to `0 FPS`, unfocused floating windows run in low-power mode, and hidden windows freeze automatically.

---

## Getting Started

### Prerequisites
- **Rust** (stable, 1.80+)
- **Node.js** 22+ and **pnpm** 10+

### Install & Launch

```bash
git clone https://github.com/One-h/pulse-hub.git
cd pulse-hub
pnpm install

# Terminal 1: start the frontend dev server
pnpm dev

# Terminal 2: launch the desktop app
cargo run --manifest-path src-tauri/Cargo.toml
```

On first launch, Pulse Hub automatically loads two live cards — **CPU Pulse Radar** and **System & Service Metrics** — showing your real host CPU and memory within 2–3 seconds with zero setup.

---

## Using Pulse Hub

### 1. Navigate the Canvas
- **Select Mode (`V`, default)**: Select & copy text inside card bodies, drag card title bars to move single or selected card groups, drag empty canvas to marquee-select multiple cards (`Shift+Click` toggles selection, click empty canvas or press `Esc` to clear).
- **Hand / Pan Mode (`H`)**: Grab & drag anywhere on the canvas (including over cards) to pan quickly across large canvases.
- **Temporary Pan**: Hold **`Space`** + drag in Select mode (when not typing in an input) or drag with the **middle mouse button** at any time.
- **Zoom**: Scroll with mouse wheel / trackpad, or use the bottom-left zoom controls (`−`, `100%`, `+`, `重置`).
- **Arrange Cards**: Drag any card's top title bar (or a selected group); cards track smoothly and snap cleanly to the 20px grid on release.

### 2. Build & Restyle Cards With Your AI Agent (`⌘K`)
1. Press **`⌘K`** (`Ctrl+K` on Windows) or click **`Agent ⌘K`** in the top dock.
2. Pulse Hub automatically connects to your installed local agent (`agy`, `Claude Code`, `Codex`, or `OpenCode`) — no manual connection step required.
3. Type what you want and press Enter. For example:
   - *"Create a compact card showing my local Docker containers updated every 10 seconds."*
   - *"Restyle the CPU Pulse Radar card into a circular ring gauge."*
   - *"Inspect the latest events on `ci.build` and build a build-status card."*

To switch your default agent or configure a custom ACP command, open **Settings (`⌘,`) → Agent (ACP)**.

---

## Connecting Data

Pulse Hub supports **four ways** to feed data into your cards:

### Option A: Push From Any Script, CI, or Webhook
Open **Settings (`⌘,`) → 本地服务** to copy your local Push URL and Bearer Token (or click **发送测试 Push 数据** to try it immediately):

```bash
curl -X POST http://127.0.0.1:4820/api/v1/push/ci.build \
  -H "Authorization: Bearer <YOUR_LOCAL_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"value": 88, "status": "ok", "branch": "main"}'
```

### Option B: Native Host Metrics (`system_metrics`)
Add a `system_metrics` source in a card's `manifest.json` — no background daemon or HTTP server needed:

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
Poll local services (Ollama, Docker, Home Assistant) or external APIs. Store API keys in **Settings (`⌘,`) → 插件与密钥** and reference them safely with `{{secret:key_name}}`:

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

> Declare every polled host in `permissions.network` (e.g. `["127.0.0.1:11434"]`). Local & LAN hosts are supported out of the box.

### Option D: Run Local CLI Tools (`local_command`)
Collect output directly from CLI tools like `git`, `docker`, or `nvidia-smi` without spinning up a wrapper server:

```json
{
  "id": "git-status",
  "type": "local_command",
  "command": "git",
  "args": ["--version"],
  "intervalSec": 30,
  "topic": "dev.git"
}
```

> Declare the binary name in `permissions.commands` (e.g. `["git"]`). Raw shells (`sh`, `bash`, `zsh`, `powershell`) are blocked for safety.

---

## Sharing Widgets

Every card on your canvas is a self-contained `.pulsewidget` package:
- **Export**: Hover over any card's title bar and click **`↗`** to export a `.pulsewidget` file.
- **Import**: Open **Settings (`⌘,`) → 插件与密钥**, pick a `.pulsewidget` file, review its declared network and command permissions, and click **批准权限并安装**.

See [widgets/com.pulsehub.pulse-radar](./widgets/com.pulsehub.pulse-radar) for a complete working example.

---

## Themes & Settings

Press **`⌘,`** (`Ctrl+,` on Windows) or click **`⚙ 设置`** to access:
- **外观主题**: Switch live between **Obsidian**, **Paper**, **Nordic Slate**, and **Studio Amber**. All cards inherit theme Design Tokens automatically (and can override colors if needed).
- **Agent (ACP)**: Pick your default local agent, copy the local MCP config for external clients, or terminate the background agent process immediately.
- **插件与密钥**: Import `.pulsewidget` packages and manage encrypted local secrets (`AES-256-GCM`).
- **本地服务**: View/copy your local Push & MCP endpoints and send test push events.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `V` | Switch to **Select** mode (marquee select, card text copy, drag cards) |
| `H` | Switch to **Hand / Pan** mode (drag anywhere to pan) |
| Hold `Space` + Drag | Temporarily pan canvas while in Select mode |
| Middle Mouse + Drag | Pan canvas in any mode |
| `Shift + Click` / Marquee | Add or toggle cards in multi-card selection |
| `Esc` | Clear active card selection |
| `⌘K` / `Ctrl+K` | Toggle Agent (ACP) drawer |
| `⌘,` / `Ctrl+,` | Open Settings |
| Mouse wheel / Pinch | Zoom canvas |
| Drag card title bar | Move single card or selected group (snaps to 20px grid) |

---

## Contributing & Technical Docs

Interested in the internals, protocol specs, or contributing?
- [docs/architecture.md](./docs/architecture.md) — System architecture & resource model
- [docs/protocol-spec.md](./docs/protocol-spec.md) — `Widget Package`, Push/Pull, MCP Tools & ACP specs
- [AGENTS.md](./AGENTS.md) — Engineering guardrails, module boundaries & security/performance budgets
- [CONTRIBUTING.md](./CONTRIBUTING.md) — Issue-driven worktree workflow, testing layers & PR gates

## License

[MIT](./LICENSE)
