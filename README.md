<div align="center">
  <img src="./assets/icon.png" alt="Pulse Hub Icon" width="108" height="108" />
  <h1>Pulse Hub</h1>
  <p>
    <strong>Your lightweight desktop canvas for live metrics, webhooks, local tools, and AI-crafted widgets.</strong>
  </p>
  <p>
    <a href="#demos">Demos</a> •
    <a href="#themes">Themes</a> •
    <a href="#example-widgets">Example Widgets</a> •
    <a href="#getting-started">Getting Started</a> •
    <a href="#using-pulse-hub">How to Use</a> •
    <a href="#connecting-data">Connecting Data</a> •
    <a href="#sharing-widgets">Sharing Widgets</a> •
    <a href="#keyboard-shortcuts">Shortcuts</a>
  </p>
  <br />
  <img src="./assets/showcase/hero-canvas.png" alt="Pulse Hub Hero Canvas Showcase" width="100%" />
  <p>
    <sub>
      Pulse Hub running all 6 built-in widgets across <code>canvas-worker</code>, <code>svg</code>, and <code>schema</code> renderers — automatically dropping to <code>0 FPS</code> when idle.
    </sub>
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

## Demos

### One-Click Auto-Layout & Multi-Canvas Switching

Switch between **Grid (`网格`)**, **Masonry (`瀑布`)**, and **Focus (`聚焦`)** layouts with one click, and hop across dedicated canvases (`默认画布` ↔ `专注雷达`) from the bottom dock.

<div align="center">
  <img src="./assets/showcase/demo-layout-canvas.gif" alt="One-click auto-layout and multi-canvas switching demo" width="880" />
</div>

### Real-Time Push Pulse Beam & `0 FPS` Idle Budget

Incoming Push events trigger an on-demand Bezier pulse beam on the underlying canvas, update `canvas-worker` / `svg` / `schema` cards live, and settle back to `0 FPS` as soon as the transition finishes.

<div align="center">
  <img src="./assets/showcase/demo-push-pulse.gif" alt="Push data pulse beam and live widget update demo" width="880" />
</div>

### Agent (`⌘K`) & Targeted Card Remix (`✦ AI`)

Click **`✦ AI`** on any widget title bar (or press **`⌘K`**) to attach that card's ID, renderer, and topics to the ACP Agent drawer, pick or type a redesign prompt, and manage local ACP agents + MCP settings.

<div align="center">
  <img src="./assets/showcase/demo-agent-remix.gif" alt="Agent Cmd+K and targeted card remix demo" width="880" />
</div>

---

## Themes

Press **`⌘,`** (`Ctrl+,` on Windows) or click **`⚙ 设置`** to switch live between **4 Design Token themes**. Every card — whether `canvas-worker`, `svg`, or `schema` — inherits `--ph-*` tokens and `meta.tokens` automatically (with optional per-card overrides):

| **Obsidian** *(Dark · Indigo Accent `#7c8cf8`)* | **Paper** *(Light · Editorial Cobalt `#2563eb`)* |
| :---: | :---: |
| <img src="./assets/showcase/theme-obsidian.png" alt="Obsidian Theme" width="420" /> | <img src="./assets/showcase/theme-paper.png" alt="Paper Theme" width="420" /> |
| **Nordic Slate** *(Cool Dark · Teal Accent `#2dd4bf`)* | **Studio Amber** *(Warm Dark · Amber Accent `#f59e0b`)* |
| <img src="./assets/showcase/theme-slate.png" alt="Nordic Slate Theme" width="420" /> | <img src="./assets/showcase/theme-amber.png" alt="Studio Amber Theme" width="420" /> |

Inside **Settings (`⌘,`)**, you can also configure:
- **外观与窗口**: Toggle Always-on-Top, Frameless Glass mode, and close-to-tray behavior.
- **托盘与快捷键**: Configure the global show/hide hotkey.
- **示例卡片**: Browse and one-click install any built-in example widget below.
- **Agent (ACP)**: Pick your default local agent, copy the local MCP config for external clients, or terminate the background agent process immediately (`0 MB`).
- **插件与密钥**: Import `.pulsewidget` packages and manage encrypted local secrets (`AES-256-GCM`).
- **本地服务**: View/copy your local Push & MCP endpoints and send test push events.

---

## Example Widgets

All built-in example widgets live under [`widgets/`](./widgets) and follow the exact same [`Widget Package`](./docs/protocol-spec.md) contract and sandbox rules as third-party or AI-generated widgets. You can install them from **`+ 添加卡片`** in the bottom-right dock or fork any folder as a starter template:

| Preview | Widget | Renderer | Data Source | Highlights |
| :---: | :--- | :---: | :--- | :--- |
| <img src="./assets/showcase/widget-pulse-radar.png" width="220" alt="CPU Pulse Radar" /> | **[CPU Pulse Radar](./widgets/com.pulsehub.pulse-radar)**<br /><sub>`com.pulsehub.pulse-radar`</sub> | `canvas-worker` | `system_metrics` (`cpu`) + Push | OffscreenCanvas waveform with configurable alert threshold and `0 FPS` idle stop |
| <img src="./assets/showcase/widget-service-metrics.png" width="220" alt="System & Service Metrics" /> | **[System & Service Metrics](./widgets/com.pulsehub.service-metrics)**<br /><sub>`com.pulsehub.service-metrics`</sub> | `schema` | `system_metrics` + Push + Actions | High-density host metrics card with one-click HTTP webhook probes (`总线探活` / `重置采样`) |
| <img src="./assets/showcase/widget-focus-clock.png" width="220" alt="Focus Timer & Clock" /> | **[Focus Timer & Clock](./widgets/com.pulsehub.focus-clock)**<br /><sub>`com.pulsehub.focus-clock`</sub> | `canvas-worker` | Push (`focus.timer`) | Precision dial & Pomodoro progress arc; animates on state updates and freezes at `0 FPS` |
| <img src="./assets/showcase/widget-memory-gauge.png" width="220" alt="Memory Ring Gauge" /> | **[Memory Ring Gauge](./widgets/com.pulsehub.memory-gauge)**<br /><sub>`com.pulsehub.memory-gauge`</sub> | `svg` | `system_metrics` (`memory`, `cpu`) | Vector dual-ring memory gauge driven by CSS `--ph-*` tokens for instant theme switching |
| <img src="./assets/showcase/widget-git-status.png" width="220" alt="Git Repository Status" /> | **[Git Repository Status](./widgets/com.pulsehub.git-status)**<br /><sub>`com.pulsehub.git-status`</sub> | `schema` | `local_command` (`git`) | Runs `git status --porcelain=v1 --branch` safely via command allowlist (no raw shell) |
| <img src="./assets/showcase/widget-webhook-alerts.png" width="220" alt="Webhook & Alert Feed" /> | **[Webhook & Alert Feed](./widgets/com.pulsehub.webhook-alerts)**<br /><sub>`com.pulsehub.webhook-alerts`</sub> | `schema` | `http_poll` + Push (`ci.build`, `alerts.webhook`) | Combines local gateway health polling with multi-topic CI & webhook alert timeline |

---

## Getting Started

### Prerequisites
- **Rust** (stable, 1.80+)
- **Node.js** 22+ and **pnpm** 10+

### Install & Launch

Download prebuilt desktop installers (`.dmg` for macOS Apple Silicon / Intel, `.exe` NSIS & `.msi` for Windows x64) from [GitHub Releases](https://github.com/One-h/pulse-hub/releases), or build locally from source:

> **Note for unsigned macOS / Windows builds:** If a release is not signed with a paid Apple Developer ID / Authenticode certificate, macOS users can allow the app via **System Settings → Privacy & Security → Open Anyway** (or `xattr -cr "/Applications/Pulse Hub.app"`), and Windows users can click **More info → Run anyway** on the SmartScreen prompt.

```bash
git clone https://github.com/One-h/pulse-hub.git
cd pulse-hub
pnpm install

# Terminal 1: start the frontend dev server
pnpm dev

# Terminal 2: launch the desktop app
cargo run --manifest-path src-tauri/Cargo.toml

# Or build a standalone production installer (.app / .dmg / .exe / .msi)
pnpm tauri build
```

On first launch, Pulse Hub automatically loads two live cards — **CPU Pulse Radar** and **System & Service Metrics** — showing your real host CPU and memory within 2–3 seconds with zero setup.

---

## Using Pulse Hub

### 1. Navigate the Canvas
- **Natural Default Interaction**: Interact directly inside cards (click buttons, type in inputs, scroll content, select text), drag any card's title bar to move (snaps cleanly to the 20px grid), drag its bottom-right handle to resize, or drag empty canvas space directly to pan (click empty space without dragging to clear selection).
- **Marquee Multi-Select**: Hold **`Shift + drag`** on empty canvas (or toggle the optional **`框选`** button in the bottom-left dock) to marquee-select multiple cards, **`Shift+Click`** cards to toggle selection, then drag any selected card's title bar to move the group together. Press **`Esc`** to exit marquee mode and clear selection.
- **Override Pan Anywhere**: Hold **`Space`** + drag (even starting over a card) or drag with the **middle mouse button** at any time to pan without triggering card interactions.
- **Zoom & Arrange**: Scroll with mouse wheel / trackpad, or use the bottom-left controls (`框选`, `−`, click `100%` to reset, `+`, `整理 ▾` for Grid / Masonry / Focus auto-layout, and `脉动`).

### 2. Build & Restyle Cards With Your AI Agent (`⌘K`)
1. Press **`⌘K`** (`Ctrl+K` on Windows) or click **`Agent ⌘K`** in the top dock (or **`✦ AI`** on any card).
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

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `V` | Switch to **Select** mode (marquee select, card text copy, drag cards) |
| `H` | Switch to **Hand / Pan** mode (drag anywhere to pan) |
| Hold `Space` + Drag | Temporarily pan canvas while in Select mode |
| Middle Mouse + Drag | Pan canvas in any mode |
| `Shift + Click` / Marquee | Add or toggle cards in multi-card selection |
| `Esc` | Clear active card selection |
| `⌘1` – `⌘9` / `Ctrl+1` – `Ctrl+9` | Switch directly to canvas 1–9 |
| `⌘[` / `⌘]` or `Ctrl+[` / `Ctrl+]` | Switch to previous / next canvas (cycles) |
| `⌘K` / `Ctrl+K` | Toggle Agent (ACP) drawer |
| `⌘,` / `Ctrl+,` | Open Settings |
| Mouse wheel / Pinch | Zoom canvas |
| Drag card title bar | Move single card or selected group (snaps to 20px grid) |

---

## Releases & CI Packaging

Pulse Hub uses [`.github/workflows/release.yml`](./.github/workflows/release.yml) to build macOS (Apple Silicon `aarch64` & Intel `x86_64` `.dmg`) and Windows (`x64` `.exe` / `.msi`) installers plus `SHA256SUMS.txt` without running on PRs or `main` pushes:

- **Manual test build (`workflow_dispatch`)**: Run the **Release Build** workflow from GitHub Actions (or `gh workflow run release.yml`) to produce downloadable Actions Artifacts; check `create_release` (`true`) if you also want a preview GitHub Release published.
- **Tagged release (`v*`)**: Bump versions if needed (`package.json`, `Cargo.toml`, `src-tauri/tauri.conf.json`), then push a version tag:
  ```bash
  git tag v0.1.0 && git push origin v0.1.0
  ```

---

## Contributing & Technical Docs

Interested in the internals, protocol specs, or contributing?
- [docs/architecture.md](./docs/architecture.md) — System architecture & resource model
- [docs/protocol-spec.md](./docs/protocol-spec.md) — `Widget Package`, Push/Pull, MCP Tools & ACP specs
- [AGENTS.md](./AGENTS.md) — Engineering guardrails, module boundaries & security/performance budgets
- [CONTRIBUTING.md](./CONTRIBUTING.md) — Issue-driven worktree workflow, testing layers & PR gates

## License

[MIT](./LICENSE)
