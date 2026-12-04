import fs from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';
import {
  DEFAULT_CONFIG,
  MAX_CONFIG_BYTES,
  getConfigDir,
  getConfigPath,
  readJsonSafe,
  validateConfig,
  writeJsonAtomic,
  type AppearanceConfig,
  type ChromeConfig,
  type ModelAppearanceConfig,
  type ProjectStyle,
  type UtilitiesConfig,
} from '@agide-appearance/shared';

function cloneDefaultConfig(): AppearanceConfig {
  return structuredClone(DEFAULT_CONFIG);
}

/**
 * Manages reading, validating, watching, and atomically persisting `config.json`.
 */
export class ConfigManager implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<AppearanceConfig>();
  public readonly onDidChange = this.emitter.event;

  private currentConfig: AppearanceConfig = cloneDefaultConfig();
  private watcher: fs.FSWatcher | null = null;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  public getConfig(): AppearanceConfig {
    return this.currentConfig;
  }

  public async load(): Promise<AppearanceConfig> {
    const configPath = getConfigPath();
    const raw = await readJsonSafe<unknown>(configPath, MAX_CONFIG_BYTES);
    if (raw === null) {
      this.currentConfig = cloneDefaultConfig();
      this.ensureWatcher();
      return this.currentConfig;
    }

    const validated = validateConfig(raw);
    if (validated.ok) {
      this.currentConfig = validated.value;
    } else {
      this.currentConfig = cloneDefaultConfig();
    }

    this.ensureWatcher();
    return this.currentConfig;
  }

  public async updateConfig(
    mutator: (draft: AppearanceConfig) => AppearanceConfig | void,
  ): Promise<AppearanceConfig> {
    const latest = await this.readLatestFromDisk();
    const draft = structuredClone(latest);
    const maybeNext = mutator(draft);
    const candidate = maybeNext ?? draft;

    const validated = validateConfig(candidate);
    if (!validated.ok) {
      throw new Error(`Invalid configuration: ${validated.errors.join('; ')}`);
    }

    await writeJsonAtomic(getConfigPath(), validated.value);
    this.currentConfig = validated.value;
    this.ensureWatcher();
    this.emitter.fire(this.currentConfig);
    return this.currentConfig;
  }

  public getProjectStyle(workspaceKey: string): ProjectStyle | null {
    if (!workspaceKey) return null;
    return this.currentConfig.projects[workspaceKey] ?? null;
  }

  public async setActiveWorkspaceKey(workspaceKey: string | null): Promise<AppearanceConfig> {
    const normalized = workspaceKey && workspaceKey.trim() ? workspaceKey.trim() : null;
    if ((this.currentConfig.activeWorkspaceKey ?? null) === normalized) {
      return this.currentConfig;
    }
    return this.updateConfig((draft) => {
      draft.activeWorkspaceKey = normalized;
    });
  }

  public async setProjectStyle(workspaceKey: string, style: ProjectStyle): Promise<AppearanceConfig> {
    if (!workspaceKey) {
      throw new Error('Cannot save project style without an active workspace key');
    }
    return this.updateConfig((draft) => {
      draft.projects[workspaceKey] = style;
    });
  }

  public async resetProjectStyle(workspaceKey: string): Promise<AppearanceConfig> {
    if (!workspaceKey) {
      return this.currentConfig;
    }
    return this.updateConfig((draft) => {
      delete draft.projects[workspaceKey];
    });
  }

  public async updateChromeConfig(patch: Partial<ChromeConfig>): Promise<AppearanceConfig> {
    return this.updateConfig((draft) => {
      draft.chrome = { ...draft.chrome, ...patch };
    });
  }

  public async updateModelAppearanceConfig(
    patch: Partial<ModelAppearanceConfig>,
  ): Promise<AppearanceConfig> {
    return this.updateConfig((draft) => {
      draft.modelAppearance = { ...draft.modelAppearance, ...patch };
    });
  }

  public async updateUtilitiesConfig(patch: {
    contextBudget?: Partial<UtilitiesConfig['contextBudget']>;
    swarmBadge?: Partial<UtilitiesConfig['swarmBadge']>;
    modelBadge?: Partial<UtilitiesConfig['modelBadge']>;
    mirrorInJetski?: boolean;
  }): Promise<AppearanceConfig> {
    return this.updateConfig((draft) => {
      if (patch.contextBudget) {
        draft.utilities.contextBudget = {
          ...draft.utilities.contextBudget,
          ...patch.contextBudget,
        };
      }
      if (patch.swarmBadge) {
        draft.utilities.swarmBadge = {
          ...draft.utilities.swarmBadge,
          ...patch.swarmBadge,
        };
      }
      if (patch.modelBadge) {
        draft.utilities.modelBadge = {
          ...draft.utilities.modelBadge,
          ...patch.modelBadge,
        };
      }
      if (typeof patch.mirrorInJetski === 'boolean') {
        draft.utilities.mirrorInJetski = patch.mirrorInJetski;
      }
    });
  }

  private async readLatestFromDisk(): Promise<AppearanceConfig> {
    const raw = await readJsonSafe<unknown>(getConfigPath(), MAX_CONFIG_BYTES);
    if (raw === null) {
      return cloneDefaultConfig();
    }
    const validated = validateConfig(raw);
    return validated.ok ? validated.value : cloneDefaultConfig();
  }

  private ensureWatcher(): void {
    if (this.disposed || this.watcher) return;
    const configDir = getConfigDir();
    try {
      if (!fs.existsSync(configDir)) {
        return;
      }
      const targetName = path.basename(getConfigPath()).toLowerCase();
      this.watcher = fs.watch(configDir, (_eventType, filename) => {
        if (filename && filename.toString().toLowerCase() !== targetName) {
          return;
        }
        this.scheduleReload();
      });
      this.watcher.on('error', () => {
        this.watcher?.close();
        this.watcher = null;
      });
    } catch {
      this.watcher = null;
    }
  }

  private scheduleReload(): void {
    if (this.disposed) return;
    if (this.reloadTimer) {
      clearTimeout(this.reloadTimer);
    }
    this.reloadTimer = setTimeout(async () => {
      this.reloadTimer = null;
      const next = await this.readLatestFromDisk();
      if (JSON.stringify(next) !== JSON.stringify(this.currentConfig)) {
        this.currentConfig = next;
        this.emitter.fire(this.currentConfig);
      }
    }, 200);
  }

  public dispose(): void {
    this.disposed = true;
    if (this.reloadTimer) {
      clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
    this.watcher?.close();
    this.watcher = null;
    this.emitter.dispose();
  }
}
