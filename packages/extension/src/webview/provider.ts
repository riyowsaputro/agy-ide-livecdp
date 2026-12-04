import crypto from 'node:crypto';
import * as vscode from 'vscode';
import { CURATED_EMOJIS, ICON_KEYS, PALETTE_COLORS } from '@agide-appearance/shared';
import type { CdpHealthController } from '../cdp-health';
import type { ConfigManager } from '../config-manager';
import type { ProjectAppearanceController } from '../project-appearance';
import type { UtilitiesController } from '../utilities-controller';
import {
  createPendingTabTracker,
  type ExtensionToWebviewMessage,
  type TabId,
  type WebviewStatePayload,
  type WebviewToExtensionMessage,
} from './protocol';

/**
 * Provides both the Activity Bar Control Center (`agideAppearance.controlCenter`)
 * and Secondary Side Bar Cosmic Model Preview (`agideAppearance.agentModelsView`)
 * with strict CSP and bidirectional state synchronization.
 */
export class AppearanceWebviewProvider
  implements vscode.WebviewViewProvider, vscode.Disposable
{
  public static readonly viewType = 'agideAppearance.controlCenter';
  public static readonly agentModelsViewType = 'agideAppearance.agentModelsView';

  private readonly views = new Map<string, vscode.WebviewView>();
  private readonly tabTracker = createPendingTabTracker({
    [AppearanceWebviewProvider.viewType]: 'identity',
    [AppearanceWebviewProvider.agentModelsViewType]: 'models',
  });
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly configManager: ConfigManager,
    private readonly projectAppearance: ProjectAppearanceController,
    private readonly utilities: UtilitiesController,
    private readonly cdpHealth: CdpHealthController,
  ) {
    this.disposables.push(
      this.configManager.onDidChange(() => {
        this.postState();
      }),
      this.utilities.onDidUpdate(() => {
        this.postState();
      }),
      this.cdpHealth.onDidUpdate(() => {
        this.postState();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this.postState();
      }),
    );
  }

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    const viewType = webviewView.viewType || AppearanceWebviewProvider.viewType;
    this.views.set(viewType, webviewView);
    this.tabTracker.resolveView(viewType);

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
    };

    webviewView.webview.html = this.buildHtml(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(
      (message: WebviewToExtensionMessage) => {
        void this.handleMessage(webviewView, message);
      },
      undefined,
      this.disposables,
    );

    webviewView.onDidDispose(
      () => {
        if (this.views.get(viewType) === webviewView) {
          this.views.delete(viewType);
        }
        this.tabTracker.disposeView(viewType);
      },
      undefined,
      this.disposables,
    );

    this.postStateToView(webviewView);
  }

  public openTab(tab: TabId): void {
    const targetViewType = AppearanceWebviewProvider.viewType;
    this.tabTracker.requestTab(targetViewType, tab);
    const controlView = this.views.get(targetViewType);
    if (controlView) {
      controlView.show?.(true);
      const immediateTab = this.tabTracker.flushIfReady(targetViewType);
      if (immediateTab) {
        void controlView.webview.postMessage({
          type: 'selectTab',
          tab: immediateTab,
        } satisfies ExtensionToWebviewMessage);
      }
    }
  }

  private buildStateMessage(): ExtensionToWebviewMessage {
    const utilitiesSnap = this.utilities.getSnapshot();
    const payload: WebviewStatePayload = {
      workspace: this.projectAppearance.getWorkspaceIdentity(),
      projectStyle: this.projectAppearance.getCurrentStyle(),
      config: this.configManager.getConfig(),
      cdpHealth: this.cdpHealth.getSnapshot(),
      utilities: utilitiesSnap,
      quota: utilitiesSnap.quota,
      catalog: {
        paletteColors: PALETTE_COLORS,
        iconKeys: ICON_KEYS,
        curatedEmojis: CURATED_EMOJIS,
      },
    };

    return {
      type: 'state',
      payload,
    };
  }

  private postStateToView(webviewView: vscode.WebviewView): void {
    void webviewView.webview.postMessage(this.buildStateMessage());
  }

  public postState(): void {
    if (this.views.size === 0) return;
    const message = this.buildStateMessage();
    for (const view of this.views.values()) {
      void view.webview.postMessage(message);
    }
  }

  private async handleMessage(
    webviewView: vscode.WebviewView,
    message: WebviewToExtensionMessage,
  ): Promise<void> {
    if (!message || typeof message !== 'object') return;
    const viewType = webviewView.viewType || AppearanceWebviewProvider.viewType;

    try {
      switch (message.type) {
        case 'ready': {
          this.postStateToView(webviewView);
          const tabToSelect = this.tabTracker.markReady(viewType);
          if (tabToSelect) {
            void webviewView.webview.postMessage({
              type: 'selectTab',
              tab: tabToSelect,
            } satisfies ExtensionToWebviewMessage);
          }
          break;
        }
        case 'applyProjectStyle': {
          await this.projectAppearance.applyStyle(message.style);
          this.postState();
          break;
        }
        case 'resetProjectStyle': {
          await this.projectAppearance.resetCurrentProject();
          this.postState();
          break;
        }
        case 'saveChromeConfig': {
          await this.configManager.updateChromeConfig(message.chrome);
          this.postState();
          break;
        }
        case 'resetCustomCss': {
          await this.configManager.updateChromeConfig({ customCss: '' });
          this.postState();
          break;
        }
        case 'setSidebarMode': {
          await this.configManager.updateChromeConfig({ sidebarMode: message.mode });
          this.postState();
          break;
        }
        case 'setupCdpCompanion': {
          await this.cdpHealth.setupOrLaunchCompanion();
          this.postState();
          break;
        }
        case 'stopCdpCompanion': {
          await this.cdpHealth.stopCompanion();
          this.postState();
          break;
        }
        case 'restartIdeWithCdp': {
          await this.cdpHealth.restartIdeWithCdp();
          this.postState();
          break;
        }
        case 'refreshUtilities': {
          await Promise.all([this.utilities.refreshNow(), this.cdpHealth.refreshNow()]);
          this.postState();
          break;
        }
        case 'updateUtilitiesToggles': {
          await this.configManager.updateUtilitiesConfig({
            contextBudget: { enabled: message.contextBudgetEnabled },
            mirrorInJetski: message.mirrorInJetski,
          });
          await this.utilities.refreshNow();
          this.postState();
          break;
        }
        case 'updateModelAppearance': {
          await this.configManager.updateModelAppearanceConfig(message.patch);
          this.postState();
          break;
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`Appearance Control Center error: ${msg}`);
    }
  }

  private buildHtml(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview.js'),
    );
    const csp = `default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';`;

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Appearance Control Center</title>
  <style>
    :root {
      color-scheme: light dark;
    }
    * {
      box-sizing: border-box;
    }
    body {
      margin: 0;
      padding: 12px;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: transparent;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 10px;
    }
    .title {
      font-weight: 600;
      font-size: 13px;
      letter-spacing: 0.02em;
    }
    .tabs {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 4px;
      margin-bottom: 12px;
      background: var(--vscode-editorWidget-background, rgba(128, 128, 128, 0.12));
      padding: 3px;
      border-radius: 6px;
      border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.25));
    }
    .tab-btn {
      border: none;
      background: transparent;
      color: var(--vscode-descriptionForeground);
      padding: 6px 4px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .tab-btn.active {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    .section {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-bottom: 14px;
      padding: 10px;
      border-radius: 6px;
      border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.22));
      background: var(--vscode-editorWidget-background, rgba(128, 128, 128, 0.06));
    }
    .section-title {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--vscode-descriptionForeground);
    }
    .row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .row-between {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .muted {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      word-break: break-word;
    }
    .swatches {
      display: grid;
      grid-template-columns: repeat(8, 1fr);
      gap: 6px;
    }
    .swatch {
      height: 24px;
      border-radius: 5px;
      border: 2px solid transparent;
      cursor: pointer;
    }
    .swatch.selected {
      border-color: var(--vscode-focusBorder);
      box-shadow: 0 0 0 1px var(--vscode-editor-background);
    }
    .picker-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 4px;
      max-height: 180px;
      overflow-y: auto;
      padding: 2px;
    }
    .emoji-grid {
      grid-template-columns: repeat(8, 1fr);
    }
    .chip-btn {
      border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.3));
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border-radius: 4px;
      padding: 5px 4px;
      font-size: 11px;
      cursor: pointer;
      text-align: center;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .chip-btn.selected {
      border-color: var(--vscode-focusBorder);
      background: var(--vscode-list-activeSelectionBackground);
      color: var(--vscode-list-activeSelectionForeground);
    }
    input[type="text"],
    select,
    textarea {
      width: 100%;
      padding: 5px 8px;
      border-radius: 4px;
      border: 1px solid var(--vscode-input-border, rgba(128, 128, 128, 0.35));
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      font-family: inherit;
      font-size: 12px;
    }
    textarea {
      font-family: var(--vscode-editor-font-family, monospace);
      min-height: 92px;
      resize: vertical;
    }
    .btn {
      border: none;
      border-radius: 4px;
      padding: 6px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    .btn:hover {
      background: var(--vscode-button-hoverBackground);
    }
    .btn-secondary {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    .btn-secondary:hover {
      background: var(--vscode-button-secondaryHoverBackground);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.3));
    }
    .badge.connected {
      color: #41c878;
      border-color: rgba(65, 200, 120, 0.5);
      background: rgba(65, 200, 120, 0.12);
    }
    .badge.warning {
      color: #e8b349;
      border-color: rgba(232, 179, 73, 0.5);
      background: rgba(232, 179, 73, 0.14);
    }
    .badge.native {
      color: var(--vscode-descriptionForeground);
    }
    .model-action-btn {
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.05);
      color: rgba(220, 227, 240, 0.72);
      border-radius: 4px;
      padding: 1px 5px;
      font-size: 10px;
      line-height: 14px;
      cursor: pointer;
    }
    .model-action-btn:hover {
      background: rgba(255, 255, 255, 0.14);
      color: #ffffff;
    }
    .model-action-btn.fav-active {
      color: #ffd647;
      border-color: rgba(255, 214, 71, 0.45);
      background: rgba(255, 214, 71, 0.12);
    }
    .hidden-drawer-toggle {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      border: none;
      background: transparent;
      color: rgba(220, 227, 240, 0.7);
      padding: 5px 9px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .hidden-drawer-toggle:hover {
      color: #ffffff;
    }
    .meter-track {
      width: 100%;
      height: 10px;
      border-radius: 999px;
      background: rgba(128, 128, 128, 0.22);
      overflow: hidden;
    }
    .meter-fill {
      height: 100%;
      border-radius: 999px;
      transition: width 180ms ease;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 11px;
    }
    th, td {
      text-align: left;
      padding: 5px 4px;
      border-bottom: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.2));
    }
    th {
      color: var(--vscode-descriptionForeground);
      font-weight: 600;
    }
    label.check {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      cursor: pointer;
    }

    /* Model Appearance Studio (Cosmic Preview & Controls) */
    @keyframes agide-nebula-flow {
      0% { background-position: 0% 50%; }
      50% { background-position: 100% 50%; }
      100% { background-position: 0% 50%; }
    }
    @keyframes agide-star-twinkle {
      0%, 100% { opacity: 0.22; transform: scale(0.75); }
      50% { opacity: 1; transform: scale(1.25); }
    }
    @keyframes agide-star-drift {
      0% { transform: translate(0px, 0px); }
      50% { transform: translate(4px, -2px); }
      100% { transform: translate(0px, 0px); }
    }
    @keyframes agide-icon-pulse {
      0%, 100% { filter: drop-shadow(0 0 3px currentColor); }
      50% { filter: drop-shadow(0 0 7px currentColor); }
    }

    .cosmic-preview {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 12px;
      border-radius: 12px;
      background:
        radial-gradient(circle at 85% 15%, rgba(192, 132, 252, 0.14), transparent 45%),
        radial-gradient(circle at 12% 88%, rgba(80, 197, 180, 0.11), transparent 42%),
        linear-gradient(160deg, #0b0e17 0%, #111524 100%);
      border: 1px solid rgba(255, 255, 255, 0.1);
      color: #e6ebf5;
      overflow: hidden;
    }
    .cosmic-preview.disabled {
      opacity: 0.58;
    }
    .cosmic-preview.anim-off *,
    .cosmic-preview.anim-off *::before,
    .cosmic-preview.anim-off *::after {
      animation: none !important;
    }
    .cosmic-preview.anim-subtle .cosmic-fill {
      animation-duration: 9s;
    }
    .cosmic-preview.anim-subtle .cosmic-star {
      animation-duration: 5.5s;
    }
    .cosmic-preview.anim-subtle .model-icon-wrap.glow {
      animation: none;
    }

    .model-list {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .model-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      width: 100%;
      min-height: 28px;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid transparent;
      background: transparent;
      color: #dce3f0;
      font-family: inherit;
      font-size: 11.5px;
      line-height: 16px;
      cursor: pointer;
      text-align: left;
      transition: background 140ms ease, border-color 140ms ease;
    }
    .model-row:hover {
      background: rgba(255, 255, 255, 0.05);
    }
    .model-row.selected {
      background: rgba(255, 255, 255, 0.08);
      border-color: rgba(255, 255, 255, 0.12);
    }
    .model-left {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex: 1;
    }
    .model-icon-wrap {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 14px;
      height: 14px;
      flex-shrink: 0;
    }
    .model-icon-wrap.glow {
      animation: agide-icon-pulse 3.2s ease-in-out infinite;
    }
    .element-tile {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 16px;
      border-radius: 4px;
      border: 1px solid currentColor;
      background: rgba(255, 255, 255, 0.04);
      flex-shrink: 0;
      font-weight: 700;
      line-height: 1;
    }
    .element-num {
      position: absolute;
      top: 1px;
      left: 2px;
      font-size: 5.5px;
      opacity: 0.85;
    }
    .element-sym {
      font-size: 8.5px;
      margin-top: 2px;
      letter-spacing: -0.02em;
    }
    .model-name {
      font-weight: 500;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .new-pill {
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.02em;
      color: #a5f3fc;
      background: rgba(56, 189, 248, 0.16);
      border: 1px solid rgba(56, 189, 248, 0.35);
      flex-shrink: 0;
    }
    .model-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .effort-label {
      font-size: 10.5px;
      font-weight: 600;
      white-space: nowrap;
    }
    .check-icon {
      width: 13px;
      height: 13px;
      color: #e6ebf5;
    }

    .effort-card {
      display: flex;
      flex-direction: column;
      gap: 5px;
      padding: 7px 9px;
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.035);
      border: 1px solid rgba(255, 255, 255, 0.08);
    }
    .effort-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
    }
    .cosmic-slider {
      position: relative;
      height: 18px;
      display: flex;
      align-items: center;
      cursor: grab;
      touch-action: none;
      user-select: none;
    }
    .cosmic-slider.is-dragging {
      cursor: grabbing;
    }
    .cosmic-slider.is-dragging .cosmic-fill,
    .cosmic-slider.is-dragging .cosmic-thumb {
      transition: none;
    }
    .cosmic-track {
      position: relative;
      width: 100%;
      height: 10px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.09);
      overflow: hidden;
      border: 1px solid rgba(255, 255, 255, 0.08);
    }
    .cosmic-fill {
      position: absolute;
      inset: 0 auto 0 0;
      width: min(100%, calc(14px + (100% - 14px) * var(--effort-ratio, 0.5)));
      border-radius: 999px;
      background-size: 200% 200%;
      animation: agide-nebula-flow 4.2s ease infinite;
      transition: width 160ms ease;
    }
    .cosmic-stars {
      position: absolute;
      inset: 0;
      pointer-events: none;
      overflow: hidden;
      border-radius: 999px;
    }
    .cosmic-star {
      position: absolute;
      border-radius: 999px;
      background: #ffffff;
      box-shadow: 0 0 4px rgba(255, 255, 255, 0.9);
      animation: agide-star-twinkle 2.6s ease-in-out infinite, agide-star-drift 5s ease-in-out infinite;
    }
    .cosmic-thumb {
      position: absolute;
      width: 13px;
      height: 13px;
      left: calc(7px + (100% - 14px) * var(--effort-ratio, 0.5));
      border-radius: 999px;
      background: #ffffff;
      transform: translateX(-50%);
      pointer-events: none;
      transition: left 160ms ease, box-shadow 160ms ease;
    }
    .effort-steps {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 2px;
    }
    .effort-step {
      border: none;
      background: transparent;
      color: rgba(220, 227, 240, 0.58);
      font-family: inherit;
      font-size: 10px;
      font-weight: 600;
      padding: 2px 0;
      cursor: pointer;
      text-align: center;
    }
    .effort-step.active {
      color: #ffffff;
    }

    .composer-pill {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 9px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.12);
      font-size: 11px;
    }
    .composer-left {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex: 1;
    }
    .composer-right {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-shrink: 0;
    }

    .usage-card {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 10px;
      border-radius: 10px;
      background: rgba(15, 19, 32, 0.92);
      border: 1px solid rgba(255, 255, 255, 0.1);
      color: #e6ebf5;
    }
    .usage-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .usage-badge {
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 10px;
      font-weight: 600;
      border: 1px solid rgba(255, 255, 255, 0.14);
    }
    .usage-badge.live {
      color: #66a34f;
      background: rgba(102, 163, 79, 0.14);
      border-color: rgba(102, 163, 79, 0.45);
    }
    .usage-badge.sample {
      color: #d8a548;
      background: rgba(216, 165, 72, 0.12);
      border-color: rgba(216, 165, 72, 0.4);
    }
    .usage-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .usage-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .usage-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .usage-ring-svg {
      width: 24px;
      height: 24px;
      transform: rotate(-90deg);
      flex-shrink: 0;
    }
    .usage-meta {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .usage-title {
      font-size: 12px;
      font-weight: 600;
      color: #edf2fa;
    }
    .usage-sub {
      font-size: 10px;
      color: rgba(220, 227, 240, 0.65);
    }
    .usage-right {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      flex-shrink: 0;
    }
    .usage-pct {
      font-size: 12px;
      font-weight: 700;
    }
    .usage-reset {
      font-size: 10px;
      color: rgba(220, 227, 240, 0.65);
    }

    .seg-group {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 4px;
      background: rgba(128, 128, 128, 0.14);
      padding: 3px;
      border-radius: 6px;
    }
    .seg-btn {
      border: none;
      background: transparent;
      color: var(--vscode-descriptionForeground);
      padding: 5px 6px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .seg-btn.active {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }

    @media (prefers-reduced-motion: reduce) {
      .cosmic-fill,
      .cosmic-star,
      .model-icon-wrap.glow,
      .cosmic-thumb {
        animation: none !important;
        transition: none !important;
      }
    }
  </style>
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`;
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
