import * as vscode from 'vscode';
import {
  computeContextBudget,
  readSwarmState,
  readTranscript,
  resolveActiveConversation,
  type ContextBudgetSummary,
  type ResolvedConversation,
  type SwarmState,
} from '@agide-appearance/shared';
import type { ConfigManager } from './config-manager';
import { LsQuotaClient } from './ls-quota-client';
import type { LiveQuotaSnapshot } from './ls-quota-client-pure';

export interface UtilitiesSnapshot {
  updatedAt: number;
  conversation: ResolvedConversation | null;
  budget: ContextBudgetSummary | null;
  swarm: SwarmState | null;
  quota: LiveQuotaSnapshot | null;
  sourceFile: string | null;
  truncated: boolean;
  pollingPaused: boolean;
  error: string | null;
}

const DEFAULT_POLL_MS = 4000;
const QUOTA_POLL_MS = 30_000;

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(tokens >= 10_000_000 ? 1 : 2)}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}k`;
  }
  return String(tokens);
}

/**
 * Polls active workspace conversation transcripts and swarm state on a focus-aware interval
 * and renders Context Budget + Model/Swarm items in the VS Code status bar.
 */
export class UtilitiesController implements vscode.Disposable {
  private readonly budgetItem: vscode.StatusBarItem;
  private readonly swarmModelItem: vscode.StatusBarItem;
  private readonly emitter = new vscode.EventEmitter<UtilitiesSnapshot>();
  public readonly onDidUpdate = this.emitter.event;

  private readonly disposables: vscode.Disposable[] = [];
  private readonly quotaClient = new LsQuotaClient();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private quotaTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = false;
  private quotaInFlight = false;
  private lastQuotaFetchAt = 0;
  private disposed = false;

  private snapshot: UtilitiesSnapshot = {
    updatedAt: 0,
    conversation: null,
    budget: null,
    swarm: null,
    quota: null,
    sourceFile: null,
    truncated: false,
    pollingPaused: false,
    error: null,
  };

  constructor(private readonly configManager: ConfigManager) {
    this.budgetItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.budgetItem.name = 'Context Budget';
    this.budgetItem.command = 'agideAppearance.openPanel';

    this.swarmModelItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
    this.swarmModelItem.name = 'Model & Swarm Status';
    this.swarmModelItem.command = 'agideAppearance.openModelsTab';

    this.disposables.push(
      this.budgetItem,
      this.swarmModelItem,
      this.emitter,
      vscode.window.onDidChangeWindowState((state) => {
        if (state.focused) {
          void this.refreshNow();
        } else {
          this.stopTimer();
          this.stopQuotaTimer();
          this.snapshot = { ...this.snapshot, pollingPaused: true };
          this.emitter.fire(this.snapshot);
        }
      }),
      this.configManager.onDidChange(() => {
        void this.refreshNow({ skipQuotaIfFresh: true });
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('agideAppearance')) {
          void this.refreshNow({ skipQuotaIfFresh: true });
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        void this.refreshNow();
      }),
    );
  }

  public getSnapshot(): UtilitiesSnapshot {
    return this.snapshot;
  }

  public start(): void {
    void this.refreshNow();
  }

  public async refreshNow(options?: { skipQuotaIfFresh?: boolean }): Promise<UtilitiesSnapshot> {
    if (this.disposed) return this.snapshot;
    if (this.inFlight) return this.snapshot;

    this.inFlight = true;
    this.stopTimer();

    const shouldFetchQuota =
      !options?.skipQuotaIfFresh || Date.now() - this.lastQuotaFetchAt >= QUOTA_POLL_MS;
    if (shouldFetchQuota) {
      this.stopQuotaTimer();
    }

    try {
      const workspaceTarget =
        vscode.workspace.workspaceFolders?.[0]?.uri.toString() ??
        vscode.workspace.workspaceFile?.toString() ??
        '';

      const cfg = this.configManager.getConfig();
      const [conversation, quota] = await Promise.all([
        resolveActiveConversation(workspaceTarget),
        shouldFetchQuota ? this.fetchQuotaSafe() : Promise.resolve(this.snapshot.quota),
      ]);

      if (!conversation) {
        this.snapshot = {
          updatedAt: Date.now(),
          conversation: null,
          budget: null,
          swarm: null,
          quota,
          sourceFile: null,
          truncated: false,
          pollingPaused: !vscode.window.state.focused,
          error: null,
        };
      } else {
        const [transcript, swarm] = await Promise.all([
          readTranscript(conversation.conversationId),
          readSwarmState(conversation.conversationId),
        ]);
        const budget = computeContextBudget(transcript, {
          ceilingOverride: cfg.utilities.contextBudget.ceilingOverride ?? null,
        });

        this.snapshot = {
          updatedAt: Date.now(),
          conversation,
          budget,
          swarm,
          quota,
          sourceFile: transcript?.sourceFile ?? null,
          truncated: transcript?.truncated ?? false,
          pollingPaused: !vscode.window.state.focused,
          error: null,
        };
      }
    } catch (err: unknown) {
      this.snapshot = {
        ...this.snapshot,
        updatedAt: Date.now(),
        pollingPaused: !vscode.window.state.focused,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      this.inFlight = false;
      this.renderStatusBar();
      this.emitter.fire(this.snapshot);
      this.scheduleNextPoll();
      this.scheduleNextQuotaPoll();
    }

    return this.snapshot;
  }

  public async refreshQuotaNow(): Promise<LiveQuotaSnapshot | null> {
    if (this.disposed || this.quotaInFlight) return this.snapshot.quota;
    this.stopQuotaTimer();

    try {
      const quota = await this.fetchQuotaSafe();
      this.snapshot = {
        ...this.snapshot,
        updatedAt: Date.now(),
        quota,
        pollingPaused: !vscode.window.state.focused,
      };
      this.renderStatusBar();
      this.emitter.fire(this.snapshot);
    } finally {
      this.scheduleNextQuotaPoll();
    }

    return this.snapshot.quota;
  }

  private async fetchQuotaSafe(): Promise<LiveQuotaSnapshot | null> {
    if (this.quotaInFlight) return this.snapshot.quota;
    this.quotaInFlight = true;
    try {
      const quota = await this.quotaClient.fetchQuota();
      this.lastQuotaFetchAt = Date.now();
      return quota;
    } catch {
      return this.snapshot.quota;
    } finally {
      this.quotaInFlight = false;
    }
  }

  private getPollIntervalMs(): number {
    const vsCfg = vscode.workspace.getConfiguration('agideAppearance');
    const inspected = vsCfg.inspect<number>('utilities.pollIntervalMs');
    const hasExplicitSetting =
      inspected?.workspaceValue !== undefined || inspected?.globalValue !== undefined;

    const raw = hasExplicitSetting
      ? vsCfg.get<number>('utilities.pollIntervalMs', DEFAULT_POLL_MS)
      : this.configManager.getConfig().utilities.contextBudget.pollMs || DEFAULT_POLL_MS;

    if (!Number.isFinite(raw)) return DEFAULT_POLL_MS;
    return Math.min(60_000, Math.max(250, Math.round(raw)));
  }

  private scheduleNextPoll(): void {
    if (this.disposed) return;
    if (!vscode.window.state.focused) return;
    if (!this.configManager.getConfig().utilities.contextBudget.enabled) return;

    const intervalMs = this.getPollIntervalMs();
    this.timer = setTimeout(() => {
      void this.refreshNow({ skipQuotaIfFresh: true });
    }, intervalMs);
  }

  private scheduleNextQuotaPoll(): void {
    if (this.disposed) return;
    if (!vscode.window.state.focused) return;
    if (this.quotaTimer) return;

    this.quotaTimer = setTimeout(() => {
      this.quotaTimer = null;
      void this.refreshQuotaNow();
    }, QUOTA_POLL_MS);
  }

  private stopTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private stopQuotaTimer(): void {
    if (this.quotaTimer) {
      clearTimeout(this.quotaTimer);
      this.quotaTimer = null;
    }
  }

  private renderStatusBar(): void {
    const vsCfg = vscode.workspace.getConfiguration('agideAppearance');
    const appCfg = this.configManager.getConfig();
    const showBudget =
      vsCfg.get<boolean>('statusBar.showContextBudget', true) &&
      appCfg.utilities.contextBudget.enabled;
    const showSwarmAndModel =
      vsCfg.get<boolean>('statusBar.showSwarmAndModel', true) &&
      (appCfg.utilities.modelBadge.enabled || appCfg.utilities.swarmBadge.enabled);

    const { conversation, budget, swarm, sourceFile } = this.snapshot;

    if (!showBudget) {
      this.budgetItem.hide();
    } else if (!budget || !conversation) {
      this.budgetItem.text = '$(pulse) Context: --';
      this.budgetItem.color = undefined;
      this.budgetItem.backgroundColor = undefined;
      this.budgetItem.tooltip = 'No active conversation transcript found for this workspace';
      this.budgetItem.show();
    } else {
      const pctText = `${budget.percent.toFixed(1)}%`;
      const tokensText = `${formatCompactTokens(budget.effectiveTokens)}/${formatCompactTokens(budget.ceiling)}`;
      const icon = budget.nearCompaction ? '$(warning)' : '$(pulse)';
      this.budgetItem.text = `${icon} ${pctText} · ${tokensText}`;
      this.budgetItem.color = budget.color;
      this.budgetItem.backgroundColor =
        budget.level === 'saturated'
          ? new vscode.ThemeColor('statusBarItem.errorBackground')
          : budget.level === 'elevated'
            ? new vscode.ThemeColor('statusBarItem.warningBackground')
            : undefined;

      const md = new vscode.MarkdownString(
        [
          `### Context Budget (${budget.level.toUpperCase()})`,
          `- **Conversation**: ${conversation.title || conversation.conversationId}`,
          `- **Effective Tokens**: ${budget.effectiveTokens.toLocaleString()} / ${budget.ceiling.toLocaleString()} (${pctText})`,
          `- **Last API Tokens**: ${budget.apiTokens.toLocaleString()} (κ = ${budget.kappa.toFixed(2)})`,
          `- **Compaction Threshold**: ${budget.compactionThreshold.toLocaleString()}${budget.nearCompaction ? ' ⚠️ **Near Compaction**' : ''}`,
          `- **Telemetry Source**: \`${sourceFile ?? conversation.source}\``,
        ].join('\n'),
      );
      this.budgetItem.tooltip = md;
      this.budgetItem.show();
    }

    if (!showSwarmAndModel) {
      this.swarmModelItem.hide();
    } else {
      const modelInfo = budget?.model;
      const modelLabel =
        appCfg.utilities.modelBadge.enabled && modelInfo
          ? `${modelInfo.displayName}${modelInfo.effort ? ` (${modelInfo.effort})` : ''}`
          : null;
      const swarmActive = swarm?.isSwarm && appCfg.utilities.swarmBadge.enabled;
      const swarmLabel = swarmActive
        ? `Swarm ${swarm.counts.working}/${swarm.counts.total}`
        : null;

      const parts = [modelLabel, swarmLabel].filter((p): p is string => Boolean(p));
      const quota = this.snapshot.quota;
      const hasLiveQuota = Boolean(
        quota?.available && quota.summary && quota.summary.groups.length > 0,
      );

      if (parts.length === 0 && !hasLiveQuota) {
        this.swarmModelItem.text = '$(hubot) Agent Idle';
        this.swarmModelItem.tooltip = 'No active model or swarm telemetry detected';
      } else {
        this.swarmModelItem.text =
          parts.length > 0 ? `$(hubot) ${parts.join(' · ')}` : '$(hubot) Agent Idle';
        const lines: string[] = [];
        if (modelInfo) {
          lines.push(`### Active Model`);
          lines.push(`- **Name**: ${modelInfo.displayName}`);
          lines.push(`- **Raw**: \`${modelInfo.rawModel}\``);
          lines.push(`- **Effort**: ${modelInfo.effort ?? 'default'}`);
        }
        if (swarm?.isSwarm) {
          lines.push('');
          lines.push(`### Swarm: ${swarm.title || swarm.swarmId || 'Active'}`);
          if (swarm.goal) lines.push(`> ${swarm.goal}`);
          lines.push(
            `- Working: **${swarm.counts.working}** · Waiting: **${swarm.counts.waiting}** · Stopped: **${swarm.counts.stopped}** · Killed: **${swarm.counts.killed}** (Board #${swarm.latestBoardSeq})`,
          );
          if (swarm.members.length > 0) {
            lines.push('');
            lines.push('| Member | Role | State | Model |');
            lines.push('| --- | --- | --- | --- |');
            for (const m of swarm.members) {
              lines.push(`| ${m.name} | ${m.role} | ${m.state} | ${m.model ?? '-'} |`);
            }
          }
        }
        if (hasLiveQuota && quota?.summary) {
          if (lines.length > 0) lines.push('');
          lines.push('### Live Model Quota');
          for (const group of quota.summary.groups) {
            if (group.displayName) {
              lines.push(`**${group.displayName}**`);
            }
            for (const bucket of group.buckets) {
              const resetSuffix = bucket.resetText ? ` (resets in ${bucket.resetText})` : '';
              lines.push(`- **${bucket.label}**: **${bucket.percentLeft}%** remaining${resetSuffix}`);
            }
          }
        }
        this.swarmModelItem.tooltip = new vscode.MarkdownString(lines.join('\n'));
      }
      this.swarmModelItem.show();
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.stopTimer();
    this.stopQuotaTimer();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
