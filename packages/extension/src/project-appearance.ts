import * as vscode from 'vscode';
import {
  CURATED_EMOJIS,
  ICON_KEYS,
  MANAGED_COLOR_KEYS,
  PALETTE_COLORS,
  buildColorCustomizations,
  normalizeWorkspaceKey,
  type ProjectStyle,
  type TintIntensity,
  type TintTarget,
} from '@agide-appearance/shared';
import {
  mergeColorCustomizations,
  stripManagedColorCustomizations,
} from './color-customizations';
import type { ConfigManager } from './config-manager';

export { mergeColorCustomizations, stripManagedColorCustomizations };

export interface WorkspaceIdentityInfo {
  workspaceKey: string;
  workspaceName: string;
  hasWorkspace: boolean;
}

const DEFAULT_TINT_TARGETS: TintTarget[] = ['titleBar', 'activityBar', 'statusBar'];

/**
 * Manages per-workspace project identity (color tinting + icon/emoji badge)
 * while preserving unrelated keys in `workbench.colorCustomizations`.
 */
export class ProjectAppearanceController implements vscode.Disposable {
  private readonly statusBarItem: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly configManager: ConfigManager) {
    this.statusBarItem = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      100,
    );
    this.statusBarItem.name = 'Project Appearance Identity';
    this.statusBarItem.command = 'agideAppearance.pickProjectAppearance';

    this.disposables.push(
      this.statusBarItem,
      this.configManager.onDidChange(() => {
        void this.applyCurrentWorkspaceAppearance();
      }),
      vscode.window.onDidChangeActiveColorTheme(() => {
        void this.applyCurrentWorkspaceAppearance();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        void this.applyCurrentWorkspaceAppearance();
      }),
    );
  }

  public getWorkspaceIdentity(): WorkspaceIdentityInfo {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (folder) {
      return {
        workspaceKey: normalizeWorkspaceKey(folder.uri.toString()),
        workspaceName: folder.name,
        hasWorkspace: true,
      };
    }

    const wsFile = vscode.workspace.workspaceFile;
    if (wsFile) {
      return {
        workspaceKey: normalizeWorkspaceKey(wsFile.toString()),
        workspaceName: vscode.workspace.name || 'Workspace',
        hasWorkspace: true,
      };
    }

    return {
      workspaceKey: '',
      workspaceName: 'No Workspace',
      hasWorkspace: false,
    };
  }

  public getCurrentStyle(): ProjectStyle | null {
    const { workspaceKey } = this.getWorkspaceIdentity();
    return this.configManager.getProjectStyle(workspaceKey);
  }

  public async applyCurrentWorkspaceAppearance(): Promise<void> {
    const identity = this.getWorkspaceIdentity();
    const style = this.configManager.getProjectStyle(identity.workspaceKey);
    this.updateStatusBar(identity, style);

    const extConfig = vscode.workspace.getConfiguration('agideAppearance');
    const autoTint = extConfig.get<boolean>('project.autoTint', true);
    if (!identity.hasWorkspace) {
      return;
    }

    if (style && style.color && autoTint) {
      await this.applyWorkbenchColors(style);
    } else if (!style || !style.color) {
      await this.clearWorkbenchColors();
    }
  }

  public async applyStyle(style: ProjectStyle): Promise<void> {
    const identity = this.getWorkspaceIdentity();
    if (!identity.hasWorkspace || !identity.workspaceKey) {
      vscode.window.showWarningMessage('Open a workspace folder before setting a project appearance.');
      return;
    }

    await this.configManager.setProjectStyle(identity.workspaceKey, style);
    await this.applyCurrentWorkspaceAppearance();
  }

  public async resetCurrentProject(): Promise<void> {
    const identity = this.getWorkspaceIdentity();
    if (identity.hasWorkspace && identity.workspaceKey) {
      await this.configManager.resetProjectStyle(identity.workspaceKey);
    }
    await this.clearWorkbenchColors();
    this.updateStatusBar(identity, null);
  }

  public async pickInteractive(): Promise<void> {
    const identity = this.getWorkspaceIdentity();
    if (!identity.hasWorkspace) {
      vscode.window.showWarningMessage('Open a workspace folder to pick a project appearance.');
      return;
    }

    const existing = this.getCurrentStyle();
    const defaultIntensity = vscode.workspace
      .getConfiguration('agideAppearance')
      .get<TintIntensity>('project.defaultIntensity', 'balanced');

    const colorItems: Array<vscode.QuickPickItem & { colorValue: string | null | 'custom' }> = [
      ...PALETTE_COLORS.map((hex, index) => ({
        label: `$(symbol-color) Palette ${index + 1} (${hex})`,
        description: existing?.color === hex ? 'Current' : undefined,
        colorValue: hex,
      })),
      {
        label: '$(edit) Custom Hex Color (#rrggbb)...',
        colorValue: 'custom',
      },
      {
        label: '$(circle-slash) No Color Tint',
        colorValue: null,
      },
    ];

    const pickedColor = await vscode.window.showQuickPick(colorItems, {
      title: `Project Color for ${identity.workspaceName}`,
      placeHolder: 'Choose a project tint color',
    });
    if (!pickedColor) return;

    let color: string | null = null;
    if (pickedColor.colorValue === 'custom') {
      const entered = await vscode.window.showInputBox({
        title: 'Custom Hex Color',
        prompt: 'Enter a 6-digit hex color (e.g. #329bff)',
        value: existing?.color ?? '#329bff',
        validateInput: (val) => (/^#[\da-f]{6}$/i.test(val.trim()) ? null : 'Expected #rrggbb'),
      });
      if (!entered) return;
      color = entered.trim().toLowerCase();
    } else {
      color = pickedColor.colorValue;
    }

    const kindPick = await vscode.window.showQuickPick(
      [
        { label: '$(symbol-misc) Icon (Codicon)', badgeKind: 'icon' as const },
        { label: '$(smiley) Emoji', badgeKind: 'emoji' as const },
      ],
      {
        title: 'Project Badge Style',
        placeHolder: 'Choose an icon or emoji badge',
      },
    );
    if (!kindPick) return;

    let icon = existing?.icon ?? 'folder';
    let emoji = existing?.emoji ?? '🚀';

    if (kindPick.badgeKind === 'icon') {
      const iconPick = await vscode.window.showQuickPick(
        ICON_KEYS.map((key) => ({
          label: `$(${key}) ${key}`,
          key,
        })),
        {
          title: 'Select Project Icon',
          placeHolder: 'Search 48 project icons',
        },
      );
      if (!iconPick) return;
      icon = iconPick.key;
    } else {
      const emojiPick = await vscode.window.showQuickPick(
        CURATED_EMOJIS.map((item) => ({
          label: item,
          emoji: item,
        })),
        {
          title: 'Select Project Emoji',
          placeHolder: 'Choose from curated emojis',
        },
      );
      if (!emojiPick) return;
      emoji = emojiPick.emoji;
    }

    const intensityPick = await vscode.window.showQuickPick(
      (['subtle', 'balanced', 'vivid'] as const).map((level) => ({
        label: level.charAt(0).toUpperCase() + level.slice(1),
        description: level === (existing?.intensity ?? defaultIntensity) ? 'Selected' : undefined,
        level,
      })),
      {
        title: 'Tint Intensity',
        placeHolder: 'Select workbench color tint intensity',
      },
    );
    if (!intensityPick) return;

    await this.applyStyle({
      name: existing?.name ?? identity.workspaceName,
      kind: kindPick.badgeKind,
      icon,
      emoji,
      color,
      tintTargets: existing?.tintTargets?.length ? existing.tintTargets : [...DEFAULT_TINT_TARGETS],
      intensity: intensityPick.level,
      ...(existing?.badgeText ? { badgeText: existing.badgeText } : {}),
    });
  }

  private getBaseThemeKind(): 'dark' | 'light' {
    const kind = vscode.window.activeColorTheme.kind;
    if (
      kind === vscode.ColorThemeKind.Light ||
      kind === vscode.ColorThemeKind.HighContrastLight
    ) {
      return 'light';
    }
    return 'dark';
  }

  private getTargetConfigurationScope(): vscode.ConfigurationTarget {
    if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
      return vscode.ConfigurationTarget.Workspace;
    }
    if (vscode.workspace.workspaceFile) {
      return vscode.ConfigurationTarget.Workspace;
    }
    return vscode.ConfigurationTarget.Global;
  }

  private readWorkspaceColorCustomizations(
    workbenchConfig: vscode.WorkspaceConfiguration,
  ): Record<string, unknown> {
    const inspected = workbenchConfig.inspect<Record<string, unknown>>('colorCustomizations');
    const target = this.getTargetConfigurationScope();
    const current =
      target === vscode.ConfigurationTarget.Workspace
        ? inspected?.workspaceValue
        : inspected?.globalValue;
    return current && typeof current === 'object' && !Array.isArray(current) ? current : {};
  }

  private async applyWorkbenchColors(style: ProjectStyle): Promise<void> {
    const workbenchConfig = vscode.workspace.getConfiguration('workbench');
    const existing = this.readWorkspaceColorCustomizations(workbenchConfig);
    const patch = buildColorCustomizations(style, { baseTheme: this.getBaseThemeKind() });
    const next = mergeColorCustomizations(existing, patch, MANAGED_COLOR_KEYS);
    if (JSON.stringify(existing) === JSON.stringify(next)) {
      return;
    }
    await workbenchConfig.update(
      'colorCustomizations',
      Object.keys(next).length > 0 ? next : undefined,
      this.getTargetConfigurationScope(),
    );
  }

  private async clearWorkbenchColors(): Promise<void> {
    const workbenchConfig = vscode.workspace.getConfiguration('workbench');
    const existing = this.readWorkspaceColorCustomizations(workbenchConfig);
    const next = stripManagedColorCustomizations(existing, MANAGED_COLOR_KEYS);
    if (JSON.stringify(existing) === JSON.stringify(next)) {
      return;
    }
    await workbenchConfig.update(
      'colorCustomizations',
      Object.keys(next).length > 0 ? next : undefined,
      this.getTargetConfigurationScope(),
    );
  }

  private updateStatusBar(identity: WorkspaceIdentityInfo, style: ProjectStyle | null): void {
    const show = vscode.workspace
      .getConfiguration('agideAppearance')
      .get<boolean>('statusBar.showProjectIdentity', true);

    if (!show) {
      this.statusBarItem.hide();
      return;
    }

    const label = style?.badgeText?.trim() || style?.name?.trim() || identity.workspaceName;
    if (style) {
      const badge = style.kind === 'emoji' ? style.emoji : `$(${style.icon || 'folder'})`;
      this.statusBarItem.text = `${badge} ${label}`;
      this.statusBarItem.tooltip = new vscode.MarkdownString(
        [
          `**Project Identity**: ${label}`,
          `- Color: \`${style.color ?? 'none'}\``,
          `- Intensity: \`${style.intensity ?? 'balanced'}\``,
          `- Targets: ${style.tintTargets.join(', ') || 'none'}`,
          '',
          '_Click to change project color & icon._',
        ].join('\n'),
      );
    } else {
      this.statusBarItem.text = `$(folder) ${label}`;
      this.statusBarItem.tooltip = 'Click to assign a project color & icon';
    }

    this.statusBarItem.show();
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
