# Changelog

All notable changes to **Antigravity IDE Appearance** are documented in this file.

## [0.3.1] - 2026-12-04

### Added
- Fiber-first real-time model & effort resolver (`resolveModelSelectorContext`) in `model-appearance.js` supporting dynamic per-model tiers (`low..xhigh` for Gemini 4 Neon/Hydrogen/Orchestrator planner, `low..high` for Gemini 4 Carbon & Claude Opus/Sonnet) without closing the dropdown menu.
- Continuous pointer drag loop (`pointerdown` / `setPointerCapture` / `pointermove` / `pointerup` / `pointercancel`) with `MutationObserver` `isDragging` guard and `Home` / `End` keyboard navigation across both live CDP and the native `.vsix` preview.
- Centralized packaging scripts (`scripts/package-vsix.mjs`, `scripts/clean.mjs`) outputting `.vsix` builds to `dist/`.

### Changed
- Tightened model selection typography (`11.5px` rows, `10.5px` effort pills, `min-height: 28px`, ellipsis truncation) and slimmed `.agide-effort-card` height (`~62px`, `STOP_INSET_PX = 8` dot/thumb alignment).
- Fixed trigger effort text duplication (`HighHigh`) and placed `.agide-effort-pill` before the trailing chevron SVG.
- Enhanced native `[data-testid="model-selector-view-usage"]` in place instead of rendering a duplicate `View Usage` button.

## [0.3.0] - 2026-12-04

### Added
- Native **Model Appearance → Cosmic Model Preview** view in `contributes.viewsContainers.secondarySidebar` alongside the Agent panel.
- Bundled `cdp-companion` inside the packaged `.vsix`, bounded `%APPDATA%\antigravity-ide-appearance\companion.log`, `--restart-daemon`, and one-click `agideAppearance.restartIdeWithCdp` using detached `Start-Process`.
- Dual `#jetski-frame` (`antigravity-panel`) discovery (`classifyDirectPanelTarget` + recursive `Target.setAutoAttach` + `Target.targetInfoChanged`) and `Page.frameNavigated` reload re-injection.
- Explicit `CdpHealthState` reporting (`attached`, `waiting_for_ide_debug_port`, `stale_debug_port`, `disconnected`).

### Fixed
- Cold-start `openModelsTab` race via `createPendingTabTracker()` flushing on `'ready'`.
- Replaced full Webview DOM teardowns on 4–5s status polls with smooth in-place patching.
- Replaced `install.ps1` byte-by-byte fuse loop with chunked `.NET` scanning (`< 2s`).

## [0.2.0] - 2026-12-04

### Added
- Animated Model Appearance UI (`model-catalog.ts`, `model-appearance.js`, and Control Center **Models** tab): cosmic orbital trigger icon, periodic-table atomic badges (`1H`, `6C`, `10Ne`, `18Ar`), glowing SVG provider icons, starry animated effort slider, and live Language Server Connect-RPC `Weekly` / `5h` quota rings (`ls-quota-client.ts`, `ls-hub-discovery.cjs`).

## [0.1.0] - 2026-12-04

### Added
- Initial hybrid monorepo (`packages/shared`, `packages/extension`, `packages/cdp-companion`): per-workspace color/icon identity, bundled dark/light themes, calibrated context budget & swarm status bar indicators, and Trusted-Types-safe workbench/sidebar/Jetski CDP modules.
