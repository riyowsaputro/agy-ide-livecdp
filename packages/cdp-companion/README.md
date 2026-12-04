# `@agide-appearance/cdp-companion`

Zero-dependency standalone CommonJS + PowerShell 5.1 CDP sidecar for **Antigravity IDE** (`2.9.0+`).

- `src/launcher.cjs` — Single-instance named pipe supervisor (`\\.\pipe\agide-app-*`) launching `Antigravity IDE.exe --remote-debugging-address=127.0.0.1 --remote-debugging-port=0` with clean environment variables.
- `src/daemon.cjs` — Polls `DevToolsActivePort`, attaches to `workbench.html`, `workbench-jetski-agent.html`, and `#jetski-frame` (`antigravity-panel`) via direct iframe + 2-hop `Target.setAutoAttach`, re-injects across navigations/reloads, syncs `config.json`, and writes a 5s `cdp-status.json` heartbeat.
- `src/ls-hub-discovery.cjs` — Live-PID filtered `hub_*.json` discovery and loopback Connect-RPC quota polling.
- `src/modules/` — Trusted-Types-safe (`0` `innerHTML`) hot-reloadable modules (`model-appearance.js`, `sidebar-layout.js`, `workbench-chrome.js`, `jetski-chrome.js`) with full `.destroy()` cleanup.
- `windows/` — PowerShell 5.1 `install.ps1`, `launch.ps1`, `stop.ps1`, and `uninstall.ps1`.
