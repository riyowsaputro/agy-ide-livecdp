import type {
  AppearanceConfig,
  ChromeConfig,
  ModelAppearanceConfig,
  ProjectStyle,
  SidebarMode,
  TintIntensity,
  TintTarget,
} from '@agide-appearance/shared';
import type { CdpHealthSnapshot } from '../cdp-health-pure';
import type { LiveQuotaSnapshot } from '../ls-quota-client-pure';
import type { WorkspaceIdentityInfo } from '../project-appearance';
import type { UtilitiesSnapshot } from '../utilities-controller';

export type TabId = 'identity' | 'chrome' | 'models' | 'agent';

export interface WebviewCatalog {
  paletteColors: readonly string[];
  iconKeys: readonly string[];
  curatedEmojis: readonly string[];
}

export interface WebviewStatePayload {
  workspace: WorkspaceIdentityInfo;
  projectStyle: ProjectStyle | null;
  config: AppearanceConfig;
  cdpHealth: CdpHealthSnapshot;
  utilities: UtilitiesSnapshot;
  quota: LiveQuotaSnapshot | null;
  catalog: WebviewCatalog;
}

export type ExtensionToWebviewMessage =
  | {
      type: 'state';
      payload: WebviewStatePayload;
    }
  | {
      type: 'selectTab';
      tab: TabId;
    };

export type WebviewToExtensionMessage =
  | { type: 'ready' }
  | {
      type: 'applyProjectStyle';
      style: {
        name?: string;
        kind: 'icon' | 'emoji';
        icon: string;
        emoji: string;
        color: string | null;
        tintTargets: TintTarget[];
        intensity: TintIntensity;
        badgeText?: string;
      };
    }
  | { type: 'resetProjectStyle' }
  | {
      type: 'saveChromeConfig';
      chrome: ChromeConfig;
    }
  | { type: 'resetCustomCss' }
  | { type: 'setupCdpCompanion' }
  | { type: 'stopCdpCompanion' }
  | { type: 'restartIdeWithCdp' }
  | { type: 'refreshUtilities' }
  | {
      type: 'updateUtilitiesToggles';
      contextBudgetEnabled: boolean;
      mirrorInJetski: boolean;
    }
  | {
      type: 'updateModelAppearance';
      patch: Partial<ModelAppearanceConfig>;
    }
  | { type: 'setSidebarMode'; mode: SidebarMode };

export interface PendingTabTracker {
  requestTab(viewType: string, tab: TabId): void;
  resolveView(viewType: string): void;
  disposeView(viewType: string): void;
  flushIfReady(viewType: string): TabId | null;
  markReady(viewType: string): TabId | null;
  peekPending(viewType: string): TabId | null;
  isReady(viewType: string): boolean;
}

/**
 * Pure per-view pending tab state machine ensuring cold-start tab selections
 * survive `resolveWebviewView()` and flush only after the webview posts `ready`.
 */
export function createPendingTabTracker(
  defaultTabs: Readonly<Record<string, TabId>> = {},
): PendingTabTracker {
  const pendingByView = new Map<string, TabId>();
  const readyViews = new Set<string>();

  return {
    requestTab(viewType: string, tab: TabId): void {
      pendingByView.set(viewType, tab);
    },
    resolveView(viewType: string): void {
      readyViews.delete(viewType);
    },
    disposeView(viewType: string): void {
      readyViews.delete(viewType);
    },
    flushIfReady(viewType: string): TabId | null {
      if (!readyViews.has(viewType)) {
        return null;
      }
      const pending = pendingByView.get(viewType) ?? null;
      if (pending) {
        pendingByView.delete(viewType);
      }
      return pending;
    },
    markReady(viewType: string): TabId | null {
      readyViews.add(viewType);
      const pending = pendingByView.get(viewType) ?? null;
      if (pending) {
        pendingByView.delete(viewType);
        return pending;
      }
      return defaultTabs[viewType] ?? null;
    },
    peekPending(viewType: string): TabId | null {
      return pendingByView.get(viewType) ?? null;
    },
    isReady(viewType: string): boolean {
      return readyViews.has(viewType);
    },
  };
}
