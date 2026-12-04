import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import {
  MAX_CDP_STATUS_BYTES,
  getCdpStatusPath,
  getConfigDir,
  getInstallDir,
  readJsonSafe,
} from '@agide-appearance/shared';
import { evaluateCdpHealth, type CdpHealthSnapshot } from './cdp-health-pure';

export { evaluateCdpHealth, type CdpHealthSnapshot };

const execFileAsync = promisify(execFile);
const HEALTH_POLL_MS = 5000;

export type CompanionScriptName = 'install.ps1' | 'launch.ps1' | 'stop.ps1';

/**
 * Monitors `cdp-status.json` heartbeat & PID liveness, updates the CDP status bar item,
 * and locates/executes optional Windows PowerShell CDP companion scripts.
 */
export class CdpHealthController implements vscode.Disposable {
  private readonly statusBarItem: vscode.StatusBarItem;
  private readonly emitter = new vscode.EventEmitter<CdpHealthSnapshot>();
  public readonly onDidUpdate = this.emitter.event;

  private readonly disposables: vscode.Disposable[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  private snapshot: CdpHealthSnapshot = {
    state: 'disconnected',
    connected: false,
    mode: 'native',
    hasAgentTarget: false,
    ideRunningWithoutDebugPort: false,
    status: null,
    reason: 'Initializing CDP status check',
  };

  constructor(private readonly extensionUri: vscode.Uri) {
    this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 98);
    this.statusBarItem.name = 'CDP Companion Health';
    this.statusBarItem.command = 'agideAppearance.openPanel';

    this.disposables.push(
      this.statusBarItem,
      this.emitter,
      vscode.window.onDidChangeWindowState((state) => {
        if (state.focused) {
          void this.refreshNow();
        } else {
          this.stopTimer();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('agideAppearance')) {
          void this.refreshNow();
        }
      }),
    );
  }

  public getSnapshot(): CdpHealthSnapshot {
    return this.snapshot;
  }

  public start(): void {
    void this.refreshNow();
  }

  public async refreshNow(): Promise<CdpHealthSnapshot> {
    if (this.disposed) return this.snapshot;
    this.stopTimer();

    const raw = await readJsonSafe<unknown>(getCdpStatusPath(), MAX_CDP_STATUS_BYTES);
    this.snapshot = evaluateCdpHealth(raw);
    this.renderStatusBar();
    this.emitter.fire(this.snapshot);

    if (!this.disposed && vscode.window.state.focused) {
      this.timer = setTimeout(() => {
        void this.refreshNow();
      }, HEALTH_POLL_MS);
    }

    return this.snapshot;
  }

  public resolveScriptPath(
    scriptName: CompanionScriptName,
    options?: { preferBundled?: boolean },
  ): string | null {
    const candidates: string[] = [];

    const configuredPath = vscode.workspace
      .getConfiguration('agideAppearance')
      .get<string>('cdp.companionPath', '')
      .trim();

    if (configuredPath) {
      candidates.push(path.join(configuredPath, 'windows', scriptName));
      candidates.push(path.join(configuredPath, scriptName));
    }

    const installedCandidate = path.join(getInstallDir(), 'windows', scriptName);
    const bundledCandidate = path.join(
      this.extensionUri.fsPath,
      'companion',
      'windows',
      scriptName,
    );

    if (options?.preferBundled) {
      candidates.push(bundledCandidate);
      for (const folder of vscode.workspace.workspaceFolders ?? []) {
        candidates.push(
          path.join(folder.uri.fsPath, 'packages', 'cdp-companion', 'windows', scriptName),
        );
      }
      candidates.push(
        path.resolve(this.extensionUri.fsPath, '..', 'cdp-companion', 'windows', scriptName),
      );
      candidates.push(installedCandidate);
    } else {
      candidates.push(installedCandidate);
      candidates.push(bundledCandidate);
      for (const folder of vscode.workspace.workspaceFolders ?? []) {
        candidates.push(
          path.join(folder.uri.fsPath, 'packages', 'cdp-companion', 'windows', scriptName),
        );
      }
      candidates.push(
        path.resolve(this.extensionUri.fsPath, '..', 'cdp-companion', 'windows', scriptName),
      );
    }

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // Ignore inaccessible paths.
      }
    }

    return null;
  }

  private async installBundledCompanion(): Promise<void> {
    const installScript = this.resolveScriptPath('install.ps1', { preferBundled: true });
    if (!installScript) {
      return;
    }
    const ideExe = vscode.workspace
      .getConfiguration('agideAppearance')
      .get<string>('cdp.ideExecutablePath', '')
      .trim();
    const installArgs = ideExe ? ['-IdeExe', ideExe] : [];
    await this.runPowerShellScript(installScript, installArgs);
  }

  public async setupOrLaunchCompanion(): Promise<void> {
    if (process.platform !== 'win32') {
      vscode.window.showWarningMessage('The optional CDP companion currently supports Windows only.');
      return;
    }

    const installScript = this.resolveScriptPath('install.ps1', { preferBundled: true });
    const launchScript = this.resolveScriptPath('launch.ps1');
    if (!installScript && !launchScript) {
      vscode.window.showErrorMessage(
        'Could not locate %LOCALAPPDATA%\\antigravity-ide-appearance\\windows\\ or bundled companion/windows/{install,launch}.ps1.',
      );
      return;
    }

    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Antigravity IDE Appearance: Setting up CDP Companion...',
          cancellable: false,
        },
        async () => {
          await this.installBundledCompanion();
          const resolvedLaunch = this.resolveScriptPath('launch.ps1');
          if (!resolvedLaunch) {
            throw new Error('launch.ps1 not found after installation.');
          }
          await this.runPowerShellScript(resolvedLaunch, [
            '-WatchOnly',
            '-RestartDaemon',
            '-ConfigDir',
            getConfigDir(),
          ]);
        },
      );

      await this.refreshNow();
      vscode.window.showInformationMessage(
        this.snapshot.connected
          ? 'CDP companion restarted and attached to Antigravity IDE.'
          : 'CDP companion started. If Antigravity IDE is running without --remote-debugging-port=0, use "Appearance: Restart Antigravity IDE with Live Agent UI (CDP)" to enable live DOM enhancements.',
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`Failed to setup/launch CDP companion: ${msg}`);
    }
  }

  public async restartIdeWithCdp(): Promise<void> {
    if (process.platform !== 'win32') {
      vscode.window.showWarningMessage('The optional CDP companion currently supports Windows only.');
      return;
    }

    const choice = await vscode.window.showWarningMessage(
      'Save any unsaved files before restarting Antigravity IDE with live CDP Agent UI enabled?',
      { modal: true },
      'Restart with Live Agent UI',
    );
    if (choice !== 'Restart with Live Agent UI') {
      return;
    }

    const installScript = this.resolveScriptPath('install.ps1', { preferBundled: true });
    const launchScript = this.resolveScriptPath('launch.ps1');
    if (!installScript && !launchScript) {
      vscode.window.showErrorMessage(
        'Could not locate bundled companion/windows/{install,launch}.ps1 or %LOCALAPPDATA%\\antigravity-ide-appearance\\windows\\.',
      );
      return;
    }

    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Antigravity IDE Appearance: Restarting Antigravity IDE with Live Agent UI...',
          cancellable: false,
        },
        async () => {
          await this.installBundledCompanion();
          const resolvedLaunch = this.resolveScriptPath('launch.ps1');
          if (!resolvedLaunch) {
            throw new Error('launch.ps1 not found after installation.');
          }
          await this.launchPowerShellDetached(resolvedLaunch, [
            '-RestartIde',
            '-RestartDaemon',
            '-ConfigDir',
            getConfigDir(),
          ]);
        },
      );
      await this.refreshNow();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`Failed to restart Antigravity IDE with CDP: ${msg}`);
    }
  }

  public async stopCompanion(): Promise<void> {
    if (process.platform !== 'win32') {
      vscode.window.showWarningMessage('The optional CDP companion currently supports Windows only.');
      return;
    }

    const stopScript = this.resolveScriptPath('stop.ps1');
    if (!stopScript) {
      vscode.window.showWarningMessage('CDP companion stop.ps1 was not found.');
      return;
    }

    try {
      await this.runPowerShellScript(stopScript, ['-ConfigDir', getConfigDir()]);
      await this.refreshNow();
      vscode.window.showInformationMessage('CDP companion stopped.');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`Failed to stop CDP companion: ${msg}`);
    }
  }

  private async runPowerShellScript(scriptPath: string, scriptArgs: string[]): Promise<string> {
    const args = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      scriptPath,
      ...scriptArgs,
    ];
    try {
      const { stdout } = await execFileAsync('powershell.exe', args, {
        windowsHide: true,
        timeout: 30_000,
      });
      return stdout;
    } catch (err: unknown) {
      const execErr = err as {
        message?: string;
        stderr?: string | Buffer;
        stdout?: string | Buffer;
        killed?: boolean;
        signal?: string | null;
      };
      const stderrText =
        typeof execErr.stderr === 'string'
          ? execErr.stderr.trim()
          : Buffer.isBuffer(execErr.stderr)
            ? execErr.stderr.toString('utf8').trim()
            : '';
      const stdoutText =
        typeof execErr.stdout === 'string'
          ? execErr.stdout.trim()
          : Buffer.isBuffer(execErr.stdout)
            ? execErr.stdout.toString('utf8').trim()
            : '';
      const detail = stderrText || stdoutText;
      const timeoutNote = execErr.killed ? ' (timed out after 30s)' : '';
      const baseMsg = execErr.message || String(err);
      throw new Error(detail ? `${baseMsg}${timeoutNote}: ${detail}` : `${baseMsg}${timeoutNote}`);
    }
  }

  private async launchPowerShellDetached(scriptPath: string, scriptArgs: string[]): Promise<void> {
    const quoteWinArg = (val: string): string =>
      val.startsWith('-') && !/\s/.test(val) ? val : `"${val.replace(/"/g, '\\"')}"`;
    const quotedArgs = scriptArgs.map(quoteWinArg).join(' ');
    const argLine = `-NoProfile -ExecutionPolicy Bypass -File "${scriptPath.replace(/"/g, '\\"')}"${
      quotedArgs ? ` ${quotedArgs}` : ''
    }`;
    const psCommand = `Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList '${argLine.replace(/'/g, "''")}'`;
    const encoded = Buffer.from(psCommand, 'utf16le').toString('base64');
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        windowsHide: true,
        timeout: 15_000,
      },
    );
  }

  private renderStatusBar(): void {
    const vsCfg = vscode.workspace.getConfiguration('agideAppearance');
    const show = vsCfg.get<boolean>('statusBar.showCdpHealth', true);
    const cdpEnabled = vsCfg.get<boolean>('cdp.enabled', true);

    if (!show || !cdpEnabled) {
      this.statusBarItem.hide();
      return;
    }

    if (this.snapshot.state === 'attached' && this.snapshot.connected && this.snapshot.status) {
      const s = this.snapshot.status;
      const portLabel = s.cdpPort ? ` :${s.cdpPort}` : '';
      this.statusBarItem.text = `$(plug) CDP Connected${portLabel}`;
      this.statusBarItem.color = '#41c878';
      this.statusBarItem.tooltip = new vscode.MarkdownString(
        [
          '### Live Agent UI Active (CDP Connected)',
          `- **PID**: \`${s.pid}\``,
          `- **Port**: \`${s.cdpPort ?? 'detecting'}\``,
          `- **Targets**: ${s.attachedTargets.length}`,
          `- **Agent Target**: ${this.snapshot.hasAgentTarget ? 'attached' : 'pending'}`,
          `- **Modules**: ${s.activeModules.join(', ') || 'none'}`,
          s.lastError ? `- **Last Error**: ${s.lastError}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      );
    } else if (
      this.snapshot.state === 'waiting_for_ide_debug_port' ||
      this.snapshot.state === 'stale_debug_port'
    ) {
      this.statusBarItem.text = '$(warning) IDE No Debug Port';
      this.statusBarItem.color = '#e8b349';
      this.statusBarItem.tooltip = new vscode.MarkdownString(
        [
          '### IDE Running Without Debug Port',
          `_${this.snapshot.reason}_`,
          '',
          'Project identity, themes, Cosmic Model Preview, and quota telemetry work natively. Click to open Control Center and run **Restart IDE with Live Agent UI**.',
        ].join('\n'),
      );
    } else {
      this.statusBarItem.text = '$(circle-outline) Native Mode';
      this.statusBarItem.color = undefined;
      this.statusBarItem.tooltip = new vscode.MarkdownString(
        [
          '### Native Mode (CDP Companion Inactive)',
          `_${this.snapshot.reason}_`,
          '',
          'Project identity, themes, context budget, and swarm status work natively. Open the Control Center to launch the optional CDP companion for live Agent UI enhancements.',
        ].join('\n'),
      );
    }

    this.statusBarItem.show();
  }

  private stopTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.stopTimer();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
