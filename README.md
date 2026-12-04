# Antigravity IDE Appearance

A hybrid **VS Code `.vsix` extension** and **optional zero-dependency CDP companion** for **Antigravity IDE** (`2.9.0+` / VS Code `1.104+` on Windows) — bringing per-project visual identity, live context-budget & swarm telemetry, Language Server quota tracking, and a cosmic animated Model Selector & Thinking Effort UI without patching IDE installation files.

Inspired by [`Riccardo-Vecchi/antigravity-plugin`](https://github.com/Riccardo-Vecchi/antigravity-plugin) (built for Antigravity Desktop 2.x), re-architected natively for Antigravity IDE's VS Code workbench, Secondary Side Bar, and `#jetski-frame` / Agent Manager surfaces.

---

## Preview

| Live Agent Model Selector & Cosmic Effort Slider (CDP Mode) | Appearance Control Center — Models Studio (Native Mode) |
| :---: | :---: |
| ![Live Agent Model Selector & Cosmic Thinking Effort Slider](./docs/previews/agent-model-selector.png) | ![Appearance Control Center Models Studio & Usage Rings](./docs/previews/control-center-models.png) |

*Left: Periodic element badges (`10Ne`, `6C`, `1H`), compact typography, and real-time draggable cosmic `Thinking effort` slider injected live inside Antigravity IDE's main agent window. Right: Native `.vsix` studio preview, quota rings, and animation controls.*

---

## Features & Operating Modes

| Capability | Native Mode (`.vsix` only) | Live CDP Mode (`.vsix` + CDP Companion) |
| :--- | :---: | :---: |
| **Per-Project Identity** (8 accent colors, 48 icons, 40 emojis, non-destructive `workbench.colorCustomizations` tinting) | Yes | Yes |
| **Bundled Themes** (`Antigravity Appearance Dark` & `Antigravity Appearance Light`) | Yes | Yes |
| **Context Budget & Swarm Telemetry** (`conversation_summaries.db` via `node:sqlite`, `transcript*.jsonl` calibration, `.system_generated/swarm/` status) | Yes | Yes |
| **Live Usage Quota** (Weekly & 5h limit rings + reset countdowns via local Language Server Connect-RPC) | Yes | Yes |
| **Cosmic Model Studio** (Activity Bar Control Center + right Secondary Side Bar **Model Appearance** view with interactive preview) | Yes | Yes |
| **Live Agent Window Model Selector** (`10Ne` / `6C` / `1H` / `18Ar` periodic tiles, glowing provider SVGs, React-safe favorites/hide drawer, `View Usage` ring popover) | — | Yes |
| **Real-Time Draggable `Thinking effort` Slider** (React fiber non-closing setter, per-model 3/4 dynamic tiers, animated cosmic nebula & starfield) | — | Yes |
| **Workspace Chrome & Sidebar Layout** (`open` / `compact` / `hover` sidebar, noise dimming, custom CSS, Jetski pill) | — | Yes |

---

## Architecture

```mermaid
flowchart TD
    IDE["Antigravity IDE 2.9.0 (VS Code 1.107 / Electron 39)"]
    WB["workbench.html"]
    JSK["workbench-jetski-agent.html"]
    PNL["antigravity.panel -> #jetski-frame (127.0.0.1:hubPort)"]

    subgraph VSIX["packages/extension (Native .vsix)"]
        EXT["Extension Host + Webview Studio"]
        LSQ["ls-quota-client (hub_*.json Connect-RPC)"]
        UTIL["utilities-controller (node:sqlite + transcripts + swarm)"]
    end

    subgraph Shared["packages/shared"]
        CORE["Schemas, Model Catalog, Context Budget, Atomic Store"]
    end

    subgraph State["%APPDATA%/antigravity-ide-appearance/"]
        CFG["config.json (written by .vsix)"]
        STAT["cdp-status.json (5s heartbeat by daemon)"]
        LOG["companion.log (bounded 512 KB)"]
    end

    subgraph CDP["packages/cdp-companion (Optional Windows Sidecar)"]
        LNCH["launcher.cjs (\\\\.\\pipe\\agide-app-*)"]
        DMN["daemon.cjs (2-hop OOPIF + Direct Iframe + Reload Hook)"]
        MODS["Trusted-Types-Safe Modules (model-appearance, sidebar-layout, chrome)"]
    end

    CORE --> VSIX
    EXT -- "Atomic Write" --> CFG
    EXT -- "Read Heartbeat" --> STAT
    LSQ --> EXT
    UTIL --> EXT

    LNCH -- "--remote-debugging-port=0" --> IDE
    LNCH --> DMN
    DMN -- "Watch mtimeMs" --> CFG
    DMN -- "Atomic Write" --> STAT
    DMN --> MODS
    MODS --> WB
    MODS --> JSK
    MODS --> PNL
```

### Single-Writer State Contract
- **`config.json`** — Written atomically **only** by the `.vsix` extension (`ConfigManager`); watched (`fs.watch` + `1500ms` `mtimeMs` poll) by the CDP daemon.
- **`cdp-status.json`** — Written atomically **only** by the CDP daemon (`5s` heartbeat); validated by the `.vsix` extension (`attached` vs `waiting_for_ide_debug_port` vs `stale_debug_port` vs `disconnected`).

---

## Project Structure

```text
.
├── .editorconfig
├── .gitignore
├── CHANGELOG.md
├── LICENSE                         # MIT
├── README.md
├── package.json                    # npm workspaces & monorepo scripts
├── tsconfig.base.json              # Strict TypeScript base config
├── docs/
│   └── previews/                   # Live IDE preview screenshots for README
│       ├── agent-model-selector.png
│       └── control-center-models.png
├── scripts/
│   ├── clean.mjs                   # Removes dist/, staged companion/, and stray .vsix files
│   └── package-vsix.mjs            # Builds dist/antigravity-ide-appearance-<version>.vsix
├── packages/
│   ├── shared/                     # @agide-appearance/shared (zero runtime dependencies)
│   │   ├── build.mjs
│   │   ├── package.json
│   │   ├── README.md
│   │   ├── tsconfig.json
│   │   └── src/
│   │       ├── atomic-store.ts     # Serialized write queue + Windows EPERM/EBUSY retry
│   │       ├── context-budget.ts   # Calibrated token & compaction-threshold engine
│   │       ├── conversation-resolver.ts # Read-only node:sqlite + brain/ mtime fallback
│   │       ├── index.ts
│   │       ├── model-catalog.ts    # Providers, 1H/6C/10Ne/18Ar tiles, effort tiers, quota rings
│   │       ├── palette-and-colors.ts # WCAG AA contrast & workbench.colorCustomizations builder
│   │       ├── paths.ts            # Isolated config/install/brain paths & URI normalizer
│   │       ├── schema.ts           # Validated schemas & CdpHealthState types
│   │       ├── swarm-reader.ts     # Disk-backed .system_generated/swarm/ reader
│   │       └── transcript-reader.ts # LRU JSONL transcript & model/effort parser
│   ├── extension/                  # Native VS Code / Antigravity IDE .vsix extension
│   │   ├── .vscodeignore
│   │   ├── esbuild.mjs             # Bundles dist/ + stages companion/ for .vsix packaging
│   │   ├── LICENSE
│   │   ├── package.json            # Manifest, themes, Activity Bar & Secondary Side Bar views
│   │   ├── README.md
│   │   ├── tsconfig.json
│   │   ├── media/
│   │   │   └── appearance-icon.svg
│   │   ├── themes/
│   │   │   ├── antigravity-appearance-dark.json
│   │   │   └── antigravity-appearance-light.json
│   │   └── src/
│   │       ├── cdp-health-pure.ts  # Pure CDP health state evaluator
│   │       ├── cdp-health.ts       # Heartbeat monitor + detached PowerShell launcher/restart
│   │       ├── color-customizations.ts # Non-destructive workspace color merge/strip
│   │       ├── config-manager.ts   # Single-writer config.json manager
│   │       ├── extension.ts        # Activation, views, and command registration
│   │       ├── ls-quota-client-pure.ts # Live PID hub_*.json filter & quota normalizer
│   │       ├── ls-quota-client.ts  # Loopback Connect-RPC RetrieveUserQuotaSummary client
│   │       ├── project-appearance.ts # Workspace tinting & Project Identity status bar
│   │       ├── utilities-controller.ts # Focus-aware context budget, model/effort & swarm bar
│   │       └── webview/
│   │           ├── client.ts       # Trusted-DOM (0 innerHTML) 4-tab studio & cosmic preview
│   │           ├── protocol.ts     # Webview message types & cold-start pendingTab tracker
│   │           └── provider.ts     # Strict nonce CSP provider & compact CSS
│   └── cdp-companion/              # Zero-dependency standalone CJS + PowerShell 5.1 sidecar
│       ├── package.json
│       ├── README.md
│       ├── src/
│       │   ├── atomic-store.cjs
│       │   ├── cdp-connection.cjs  # Native Node 22+ loopback WebSocket + sessionId multiplexing
│       │   ├── daemon.cjs          # Target polling, 2-hop OOPIF + direct iframe, reload hook
│       │   ├── launcher.cjs        # Single-instance named pipe supervisor & IDE launcher
│       │   ├── ls-hub-discovery.cjs # Live hub_*.json discovery & quota poller
│       │   ├── paths.cjs           # Isolated paths & bounded companion.log writer
│       │   └── modules/
│       │       ├── jetski-chrome.js # Trusted-Types-safe Jetski pane polish & badge pill
│       │       ├── model-appearance.js # Fiber-synced draggable effort slider, tiles & usage rings
│       │       ├── sidebar-layout.js # Open / compact / hover-intent sidebar controller
│       │       └── workbench-chrome.js # Scoped workbench CSS, noise dimming & titlebar badge
│       └── windows/
│           ├── install.ps1         # Fast Electron fuse verification, install & Start Menu shortcut
│           ├── launch.ps1          # Launches/restarts IDE with --remote-debugging-port=0
│           ├── stop.ps1            # Detaches modules cleanly & stops daemon
│           └── uninstall.ps1       # Clean uninstall (preserves config unless -PurgeConfig)
├── tests/
│   ├── cdp-companion.test.mjs
│   ├── extension.test.mjs
│   └── shared.test.mjs
└── dist/                           # Packaged .vsix output directory (gitignored)
```

---

## Requirements

- **OS**: Windows 10 / 11 (x64)
- **Node.js**: `>= 22.13.0` (built-in `WebSocket`, `fetch`, and `node:sqlite`)
- **IDE**: Antigravity IDE (`2.9.0+`, VS Code `1.104+` compatible) with `antigravity-ide` CLI on `PATH`

---

## Quick Start

### 1. Install, Build & Package
From the repository root:

```powershell
npm install
npm run verify
npm run package:vsix
```

This builds `packages/shared/dist/index.cjs`, bundles the extension into `packages/extension/dist/`, runs all unit & parity tests, and outputs `dist/antigravity-ide-appearance-0.3.1.vsix`.

### 2. Install into Antigravity IDE
```powershell
antigravity-ide --install-extension ".\dist\antigravity-ide-appearance-0.3.1.vsix" --force
```

Then run **`Developer: Reload Window`** inside Antigravity IDE:
- Open **Appearance** in the left Activity Bar (or **Model Appearance** in the right Secondary Side Bar alongside the Agent panel).

### 3. Enable Live Agent UI (Optional CDP Mode)
The `.vsix` bundles the CDP companion, so you can activate live Agent injection in one click from the UI:
1. Save any open files.
2. Click **`Restart IDE with Live Agent UI`** in the Appearance panel (or run **`Appearance: Restart Antigravity IDE with Live Agent UI (CDP)`** from the Command Palette).

Or manage the companion directly from PowerShell:
```powershell
# Install to %LOCALAPPDATA%\antigravity-ide-appearance + create Start Menu shortcut
powershell -ExecutionPolicy Bypass -File ".\packages\cdp-companion\windows\install.ps1"

# Launch or restart Antigravity IDE with --remote-debugging-port=0
powershell -ExecutionPolicy Bypass -File ".\packages\cdp-companion\windows\launch.ps1" -RestartIde -RestartDaemon

# Cleanly detach all injected CSS/UI and stop daemon (without restarting the IDE)
powershell -ExecutionPolicy Bypass -File ".\packages\cdp-companion\windows\stop.ps1"
```

---

## Commands & Configuration

### Commands
| Command ID | Command Palette Title |
| :--- | :--- |
| `agideAppearance.openPanel` | `Appearance: Open Control Center` |
| `agideAppearance.openModelsTab` | `Appearance: Open Model Appearance Studio` |
| `agideAppearance.pickProjectAppearance` | `Appearance: Pick Project Color & Icon` |
| `agideAppearance.resetProjectAppearance` | `Appearance: Reset Project Appearance` |
| `agideAppearance.toggleSidebarMode` | `Appearance: Cycle Sidebar Layout Mode (CDP)` |
| `agideAppearance.refreshUtilities` | `Appearance: Refresh Context Budget & Swarm Status` |
| `agideAppearance.setupCdpCompanion` | `Appearance: Install / Launch Optional CDP Companion` |
| `agideAppearance.stopCdpCompanion` | `Appearance: Stop Optional CDP Companion` |
| `agideAppearance.restartIdeWithCdp` | `Appearance: Restart Antigravity IDE with Live Agent UI (CDP)` |

### Settings
| Setting | Default | Description |
| :--- | :--- | :--- |
| `agideAppearance.project.autoTint` | `true` | Auto-apply saved project colors to `workbench.colorCustomizations` on open. |
| `agideAppearance.project.defaultIntensity` | `"balanced"` | Default tint intensity (`subtle`, `balanced`, `vivid`). |
| `agideAppearance.statusBar.showProjectIdentity` | `true` | Show active project icon/emoji & label in the status bar. |
| `agideAppearance.statusBar.showContextBudget` | `true` | Show calibrated context-budget utilization in the status bar. |
| `agideAppearance.statusBar.showSwarmAndModel` | `true` | Show active model, effort, quota tooltip, and swarm status. |
| `agideAppearance.statusBar.showCdpHealth` | `true` | Show CDP companion status (`Native Mode` vs `CDP Connected`). |
| `agideAppearance.utilities.pollIntervalMs` | `4000` | Focused polling interval (`250`–`60000` ms) for transcript & swarm telemetry. |
| `agideAppearance.cdp.enabled` | `true` | Enable CDP status monitoring and Chrome/Sidebar controls. |
| `agideAppearance.cdp.companionPath` | `""` | Custom directory containing `windows/{install,launch,stop}.ps1`. |
| `agideAppearance.cdp.ideExecutablePath` | `""` | Custom path to `Antigravity IDE.exe`. |

---

## Security, Integrity & Isolation

- **Zero Disk Patching**: Never modifies `Antigravity IDE\resources\app\product.json`, `workbench.html`, or any checksummed IDE file. Stopping the companion calls `.destroy()` on every target to remove injected DOM/CSS cleanly.
- **Trusted Types & Strict CSP**: Zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `<script` literals across all CDP browser modules and the extension Webview client — only `style.textContent`, `document.createElement`, `document.createElementNS`, and `textContent`.
- **Origin & Frame Scoping**: Loopback-only CDP (`127.0.0.1`), target classification restricted to `vscode-file://vscode-app/` (`workbench.html`, `workbench-jetski-agent.html`) and verified live `hub_*.json` `#jetski-frame` OOPIF targets, with `isDefault && frameId && origin` binding validation.
- **Desktop 2.0 Isolation**: Uses `%APPDATA%\antigravity-ide-appearance`, `%LOCALAPPDATA%\antigravity-ide-appearance`, pipe `\\.\pipe\agide-app-*`, and shortcut `Antigravity IDE (Appearance).lnk` — never touching Antigravity Desktop 2.0's `%APPDATA%\antigravity-plugin`.

---

## Development & Verification

```powershell
# Typecheck + build + all unit & parity tests
npm run verify

# Build .vsix into dist/
npm run package:vsix

# Clean generated dist/, companion/ staging, and stray .vsix files
npm run clean

# Validate PowerShell 5.1 syntax
Get-ChildItem "packages\cdp-companion\windows\*.ps1" | ForEach-Object {
  $e = $null
  [System.Management.Automation.Language.Parser]::ParseFile($_.FullName, [ref]$null, [ref]$e) | Out-Null
  if ($e.Count -gt 0) { throw "Parse error in $($_.Name)" }
}
```

---

## License & Acknowledgments

- Licensed under the **MIT License** — see [LICENSE](./LICENSE).
- Inspired by [`Riccardo-Vecchi/antigravity-plugin`](https://github.com/Riccardo-Vecchi/antigravity-plugin).
- *Disclaimer: Unofficial community project; not affiliated with or endorsed by Google, Anthropic, or OpenAI. All product names and trademarks belong to their respective owners.*
