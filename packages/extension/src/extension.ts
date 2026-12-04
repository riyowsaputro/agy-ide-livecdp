import * as vscode from 'vscode';
import type { SidebarMode } from '@agide-appearance/shared';
import { CdpHealthController } from './cdp-health';
import { ConfigManager } from './config-manager';
import { ProjectAppearanceController } from './project-appearance';
import { UtilitiesController } from './utilities-controller';
import { AppearanceWebviewProvider } from './webview/provider';

const SIDEBAR_MODE_ORDER: readonly SidebarMode[] = ['open', 'compact', 'hover'];

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const configManager = new ConfigManager();
  await configManager.load();

  const projectAppearance = new ProjectAppearanceController(configManager);
  const utilities = new UtilitiesController(configManager);
  const cdpHealth = new CdpHealthController(context.extensionUri);
  const webviewProvider = new AppearanceWebviewProvider(
    context.extensionUri,
    configManager,
    projectAppearance,
    utilities,
    cdpHealth,
  );

  const syncActiveWorkspaceKey = async (): Promise<void> => {
    const identity = projectAppearance.getWorkspaceIdentity();
    await configManager.setActiveWorkspaceKey(
      identity.hasWorkspace && identity.workspaceKey ? identity.workspaceKey : null,
    );
  };

  context.subscriptions.push(
    configManager,
    projectAppearance,
    utilities,
    cdpHealth,
    webviewProvider,
    vscode.window.registerWebviewViewProvider(
      AppearanceWebviewProvider.viewType,
      webviewProvider,
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    vscode.window.registerWebviewViewProvider(
      AppearanceWebviewProvider.agentModelsViewType,
      webviewProvider,
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void syncActiveWorkspaceKey();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('agideAppearance')) {
        void projectAppearance.applyCurrentWorkspaceAppearance();
      }
    }),
    vscode.commands.registerCommand('agideAppearance.openPanel', async () => {
      await vscode.commands.executeCommand('agideAppearance.controlCenter.focus');
    }),
    vscode.commands.registerCommand('agideAppearance.openModelsTab', async () => {
      webviewProvider.openTab('models');
      await vscode.commands.executeCommand('agideAppearance.controlCenter.focus');
    }),
    vscode.commands.registerCommand('agideAppearance.pickProjectAppearance', async () => {
      await projectAppearance.pickInteractive();
    }),
    vscode.commands.registerCommand('agideAppearance.resetProjectAppearance', async () => {
      await projectAppearance.resetCurrentProject();
      vscode.window.showInformationMessage('Reset project appearance for the current workspace.');
    }),
    vscode.commands.registerCommand('agideAppearance.toggleSidebarMode', async () => {
      const current = configManager.getConfig().chrome.sidebarMode;
      const idx = SIDEBAR_MODE_ORDER.indexOf(current);
      const next = SIDEBAR_MODE_ORDER[(idx + 1) % SIDEBAR_MODE_ORDER.length];
      await configManager.updateChromeConfig({ sidebarMode: next });
      const connected = cdpHealth.getSnapshot().connected;
      vscode.window.showInformationMessage(
        connected
          ? `Sidebar layout mode set to "${next}".`
          : `Sidebar layout mode saved as "${next}" (Native Mode: launch optional CDP companion to apply live DOM layout).`,
      );
    }),
    vscode.commands.registerCommand('agideAppearance.refreshUtilities', async () => {
      await Promise.all([utilities.refreshNow(), cdpHealth.refreshNow()]);
    }),
    vscode.commands.registerCommand('agideAppearance.setupCdpCompanion', async () => {
      await cdpHealth.setupOrLaunchCompanion();
    }),
    vscode.commands.registerCommand('agideAppearance.stopCdpCompanion', async () => {
      await cdpHealth.stopCompanion();
    }),
    vscode.commands.registerCommand('agideAppearance.restartIdeWithCdp', async () => {
      await cdpHealth.restartIdeWithCdp();
    }),
  );

  await syncActiveWorkspaceKey();
  await projectAppearance.applyCurrentWorkspaceAppearance();
  utilities.start();
  cdpHealth.start();
}

export function deactivate(): void {
  // All resources are cleaned up via context.subscriptions.
}
