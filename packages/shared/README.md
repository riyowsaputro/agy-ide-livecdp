# `@agide-appearance/shared`

Zero-runtime-dependency shared TypeScript library for **Antigravity IDE Appearance**, compiled to CommonJS (`dist/index.cjs`) via `build.mjs`.

- `paths.ts` — Isolated `%APPDATA%\antigravity-ide-appearance` / `%LOCALAPPDATA%\antigravity-ide-appearance` paths and Windows workspace URI normalization.
- `schema.ts` — Strict config/status validation, `CdpHealthState`, `ModelAppearanceConfig`, and curated icon/emoji/color palettes.
- `atomic-store.ts` — Serialized write queue with `fsync` and Windows `EPERM`/`EACCES`/`EBUSY` rename retry.
- `model-catalog.ts` — Provider detection, Gemini 4 periodic tiles (`1H`, `6C`, `10Ne`, `18Ar`), effort themes (`low`..`max`), and Connect-RPC / protobuf-es quota normalization.
- `conversation-resolver.ts`, `transcript-reader.ts`, `context-budget.ts`, `swarm-reader.ts` — Read-only `node:sqlite` + JSONL telemetry readers.
- `palette-and-colors.ts` — WCAG AA contrast calculation and managed `workbench.colorCustomizations` patch generation.
