export const PALETTE_COLORS = [
  '#ebebeb',
  '#ff666a',
  '#ff914d',
  '#ffd647',
  '#41c878',
  '#329bff',
  '#b17afb',
  '#ff83c2',
] as const;

export const ICON_KEYS = [
  'folder',
  'code',
  'terminal',
  'rocket',
  'layers',
  'cpu',
  'database',
  'globe',
  'beaker',
  'flame',
  'zap',
  'sparkles',
  'compass',
  'anchor',
  'shield',
  'lock',
  'key',
  'box',
  'package',
  'puzzle',
  'wrench',
  'hammer',
  'sliders',
  'palette',
  'brush',
  'eye',
  'camera',
  'music',
  'book',
  'bookmark',
  'tag',
  'star',
  'heart',
  'sun',
  'moon',
  'cloud',
  'leaf',
  'tree',
  'bug',
  'ghost',
  'bot',
  'brain',
  'atom',
  'gem',
  'crown',
  'flag',
  'bell',
  'lightbulb',
] as const;

export const CURATED_EMOJIS = [
  '🚀',
  '⚡',
  '🔥',
  '✨',
  '🎨',
  '🛠️',
  '⚙️',
  '📦',
  '🧩',
  '🔮',
  '🧠',
  '🤖',
  '🌐',
  '💻',
  '🖥️',
  '📱',
  '🔒',
  '🔑',
  '🛡️',
  '🧪',
  '🔬',
  '📡',
  '🧭',
  '📚',
  '📝',
  '📌',
  '🏷️',
  '⭐',
  '🌟',
  '💎',
  '👑',
  '🎯',
  '🏁',
  '🌿',
  '🌳',
  '🌊',
  '☀️',
  '🌙',
  '🐛',
  '👻',
] as const;

export const HEX_COLOR_RE = /^#[\da-f]{6}$/i;
export const MAX_PROJECT_COUNT = 10_000;
export const MAX_CUSTOM_CSS_BYTES = 65_536;
export const MAX_EMOJI_CODEPOINTS = 16;
export const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
export const MAX_CDP_STATUS_BYTES = 16 * 1024;
export const CDP_STATUS_STALE_MS = 15_000;
export const MAX_MODEL_LIST_ITEMS = 200;
export const MAX_MODEL_ID_CHARS = 128;
export const MAX_WORKSPACE_KEY_CHARS = 512;

export type TintTarget = 'titleBar' | 'activityBar' | 'statusBar';
export type TintIntensity = 'subtle' | 'balanced' | 'vivid';
export type SidebarMode = 'open' | 'compact' | 'hover';
export type ProjectKind = 'icon' | 'emoji';
export type AnimationIntensity = 'off' | 'subtle' | 'cosmic';
export type CdpTargetType = 'workbench' | 'jetski' | 'antigravity-panel';
export type CdpHealthState =
  | 'attached'
  | 'waiting_for_ide_debug_port'
  | 'stale_debug_port'
  | 'disconnected';

export interface ProjectStyle {
  name?: string;
  kind: ProjectKind;
  icon: string;
  emoji: string;
  color: string | null;
  tintTargets: TintTarget[];
  intensity?: TintIntensity;
  badgeText?: string;
}

export interface ChromeConfig {
  enabled: boolean;
  sidebarMode: SidebarMode;
  compactWidthPx: number;
  hideNoise: boolean;
  jetskiEnhancements: boolean;
  customCss: string;
}

export interface ContextBudgetUtilityConfig {
  enabled: boolean;
  pollMs: number;
  ceilingOverride?: number | null;
}

export interface UtilitiesConfig {
  contextBudget: ContextBudgetUtilityConfig;
  swarmBadge: {
    enabled: boolean;
  };
  modelBadge: {
    enabled: boolean;
  };
  mirrorInJetski: boolean;
}

export interface ModelAppearanceConfig {
  enabled: boolean;
  elementBadges: boolean;
  providerIcons: boolean;
  effortColorAccents: boolean;
  animatedEffortSlider: boolean;
  usageRings: boolean;
  animationIntensity: AnimationIntensity;
  favorites: string[];
  hidden: string[];
  modelOrder: string[];
}

export interface AppearanceConfig {
  version: 1;
  activeWorkspaceKey?: string | null;
  projects: Record<string, ProjectStyle>;
  chrome: ChromeConfig;
  utilities: UtilitiesConfig;
  modelAppearance: ModelAppearanceConfig;
}

export interface CdpAttachedTarget {
  type: CdpTargetType;
  id: string;
  url: string;
}

export interface CdpStatus {
  version: 1;
  pid: number;
  startedAt: number;
  updatedAt: number;
  cdpPort: number | null;
  attachedTargets: CdpAttachedTarget[];
  activeModules: string[];
  lastError: string | null;
  ideRunningWithoutDebugPort?: boolean;
  hasAgentTarget?: boolean;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

export const DEFAULT_CONFIG: AppearanceConfig = {
  version: 1,
  activeWorkspaceKey: null,
  projects: {},
  chrome: {
    enabled: true,
    sidebarMode: 'open',
    compactWidthPx: 220,
    hideNoise: false,
    jetskiEnhancements: true,
    customCss: '',
  },
  utilities: {
    contextBudget: {
      enabled: true,
      pollMs: 2500,
      ceilingOverride: null,
    },
    swarmBadge: {
      enabled: true,
    },
    modelBadge: {
      enabled: true,
    },
    mirrorInJetski: true,
  },
  modelAppearance: {
    enabled: true,
    elementBadges: true,
    providerIcons: true,
    effortColorAccents: true,
    animatedEffortSlider: true,
    usageRings: true,
    animationIntensity: 'cosmic',
    favorites: [],
    hidden: [],
    modelOrder: [],
  },
};

const VALID_TINT_TARGETS = new Set<TintTarget>(['titleBar', 'activityBar', 'statusBar']);
const VALID_INTENSITIES = new Set<TintIntensity>(['subtle', 'balanced', 'vivid']);
const VALID_SIDEBAR_MODES = new Set<SidebarMode>(['open', 'compact', 'hover']);
const VALID_ANIMATION_INTENSITIES = new Set<AnimationIntensity>(['off', 'subtle', 'cosmic']);
const VALID_CDP_TARGET_TYPES = new Set<CdpTargetType>(['workbench', 'jetski', 'antigravity-panel']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateProjectStyle(
  key: string,
  raw: unknown,
  errors: string[],
): ProjectStyle | null {
  if (!isPlainObject(raw)) {
    errors.push(`projects["${key}"] must be an object`);
    return null;
  }

  const kind = raw.kind === undefined ? 'icon' : raw.kind;
  if (kind !== 'icon' && kind !== 'emoji') {
    errors.push(`projects["${key}"].kind must be "icon" or "emoji"`);
  }

  const icon = raw.icon === undefined ? 'folder' : raw.icon;
  if (typeof icon !== 'string' || icon.length === 0 || icon.length > 64) {
    errors.push(`projects["${key}"].icon must be a non-empty string (<= 64 chars)`);
  }

  const emoji = raw.emoji === undefined ? '🚀' : raw.emoji;
  if (typeof emoji !== 'string' || Array.from(emoji).length > MAX_EMOJI_CODEPOINTS) {
    errors.push(`projects["${key}"].emoji must be a string with <= ${MAX_EMOJI_CODEPOINTS} codepoints`);
  }

  let color: string | null = null;
  if (raw.color !== undefined && raw.color !== null) {
    if (typeof raw.color !== 'string' || !HEX_COLOR_RE.test(raw.color)) {
      errors.push(`projects["${key}"].color must match #rrggbb or be null`);
    } else {
      color = raw.color.toLowerCase();
    }
  }

  const rawTargets = raw.tintTargets === undefined ? ['titleBar', 'activityBar', 'statusBar'] : raw.tintTargets;
  const tintTargets: TintTarget[] = [];
  if (!Array.isArray(rawTargets)) {
    errors.push(`projects["${key}"].tintTargets must be an array`);
  } else {
    for (const item of rawTargets) {
      if (typeof item !== 'string' || !VALID_TINT_TARGETS.has(item as TintTarget)) {
        errors.push(`projects["${key}"].tintTargets contains invalid target "${String(item)}"`);
      } else if (!tintTargets.includes(item as TintTarget)) {
        tintTargets.push(item as TintTarget);
      }
    }
  }

  let intensity: TintIntensity = 'balanced';
  if (raw.intensity !== undefined) {
    if (typeof raw.intensity !== 'string' || !VALID_INTENSITIES.has(raw.intensity as TintIntensity)) {
      errors.push(`projects["${key}"].intensity must be subtle, balanced, or vivid`);
    } else {
      intensity = raw.intensity as TintIntensity;
    }
  }

  let name: string | undefined;
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string' || raw.name.length > 128) {
      errors.push(`projects["${key}"].name must be a string <= 128 chars`);
    } else {
      name = raw.name;
    }
  }

  let badgeText: string | undefined;
  if (raw.badgeText !== undefined) {
    if (typeof raw.badgeText !== 'string' || raw.badgeText.length > 64) {
      errors.push(`projects["${key}"].badgeText must be a string <= 64 chars`);
    } else {
      badgeText = raw.badgeText;
    }
  }

  return {
    ...(name !== undefined ? { name } : {}),
    kind: (kind === 'emoji' ? 'emoji' : 'icon'),
    icon: typeof icon === 'string' ? icon : 'folder',
    emoji: typeof emoji === 'string' ? emoji : '🚀',
    color,
    tintTargets,
    intensity,
    ...(badgeText !== undefined ? { badgeText } : {}),
  };
}

function validateModelIdList(field: string, raw: unknown, errors: string[]): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    errors.push(`modelAppearance.${field} must be an array`);
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item !== 'string') {
      errors.push(`modelAppearance.${field}[${i}] must be a string`);
      continue;
    }
    const trimmed = item.trim().slice(0, MAX_MODEL_ID_CHARS);
    if (trimmed && !seen.has(trimmed) && out.length < MAX_MODEL_LIST_ITEMS) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function validateModelAppearance(raw: unknown, errors: string[]): ModelAppearanceConfig {
  const defaults = DEFAULT_CONFIG.modelAppearance;
  if (raw === undefined) {
    return {
      ...defaults,
      favorites: [],
      hidden: [],
      modelOrder: [],
    };
  }
  if (!isPlainObject(raw)) {
    errors.push('modelAppearance must be an object');
    return {
      ...defaults,
      favorites: [],
      hidden: [],
      modelOrder: [],
    };
  }

  const boolFields = [
    'enabled',
    'elementBadges',
    'providerIcons',
    'effortColorAccents',
    'animatedEffortSlider',
    'usageRings',
  ] as const;
  const resolvedBools: Record<(typeof boolFields)[number], boolean> = {
    enabled: defaults.enabled,
    elementBadges: defaults.elementBadges,
    providerIcons: defaults.providerIcons,
    effortColorAccents: defaults.effortColorAccents,
    animatedEffortSlider: defaults.animatedEffortSlider,
    usageRings: defaults.usageRings,
  };
  for (const field of boolFields) {
    const val = raw[field];
    if (val === undefined) continue;
    if (typeof val !== 'boolean') {
      errors.push(`modelAppearance.${field} must be a boolean`);
    } else {
      resolvedBools[field] = val;
    }
  }

  let animationIntensity: AnimationIntensity = defaults.animationIntensity;
  if (raw.animationIntensity !== undefined) {
    if (
      typeof raw.animationIntensity !== 'string' ||
      !VALID_ANIMATION_INTENSITIES.has(raw.animationIntensity as AnimationIntensity)
    ) {
      errors.push('modelAppearance.animationIntensity must be off, subtle, or cosmic');
    } else {
      animationIntensity = raw.animationIntensity as AnimationIntensity;
    }
  }

  return {
    ...resolvedBools,
    animationIntensity,
    favorites: validateModelIdList('favorites', raw.favorites, errors),
    hidden: validateModelIdList('hidden', raw.hidden, errors),
    modelOrder: validateModelIdList('modelOrder', raw.modelOrder, errors),
  };
}

/** Validates and normalizes a raw configuration object against the v1 schema. */
export function validateConfig(raw: unknown): ValidationResult<AppearanceConfig> {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['Config root must be an object'] };
  }

  if (raw.version !== undefined && raw.version !== 1) {
    errors.push(`Unsupported config version: ${String(raw.version)}`);
  }

  let activeWorkspaceKey: string | null = null;
  if (raw.activeWorkspaceKey !== undefined && raw.activeWorkspaceKey !== null) {
    if (typeof raw.activeWorkspaceKey !== 'string') {
      errors.push('activeWorkspaceKey must be a string or null');
    } else {
      const trimmed = raw.activeWorkspaceKey.trim();
      if (trimmed.length > MAX_WORKSPACE_KEY_CHARS) {
        errors.push(`activeWorkspaceKey must be <= ${MAX_WORKSPACE_KEY_CHARS} chars`);
      } else if (trimmed.length > 0) {
        activeWorkspaceKey = trimmed;
      }
    }
  }

  const projects: Record<string, ProjectStyle> = {};
  if (raw.projects !== undefined) {
    if (!isPlainObject(raw.projects)) {
      errors.push('projects must be an object');
    } else {
      const entries = Object.entries(raw.projects);
      if (entries.length > MAX_PROJECT_COUNT) {
        errors.push(`projects exceeds max count of ${MAX_PROJECT_COUNT}`);
      } else {
        for (const [key, val] of entries) {
          if (!key) {
            errors.push('projects keys must be non-empty strings');
            continue;
          }
          const validated = validateProjectStyle(key, val, errors);
          if (validated) {
            projects[key] = validated;
          }
        }
      }
    }
  }

  const rawChrome = raw.chrome === undefined ? {} : raw.chrome;
  if (!isPlainObject(rawChrome)) {
    errors.push('chrome must be an object');
  }
  const chromeObj = isPlainObject(rawChrome) ? rawChrome : {};
  const enabled = chromeObj.enabled === undefined ? DEFAULT_CONFIG.chrome.enabled : chromeObj.enabled;
  if (typeof enabled !== 'boolean') errors.push('chrome.enabled must be a boolean');

  const sidebarMode = chromeObj.sidebarMode === undefined ? DEFAULT_CONFIG.chrome.sidebarMode : chromeObj.sidebarMode;
  if (typeof sidebarMode !== 'string' || !VALID_SIDEBAR_MODES.has(sidebarMode as SidebarMode)) {
    errors.push('chrome.sidebarMode must be open, compact, or hover');
  }

  const compactWidthPx =
    chromeObj.compactWidthPx === undefined ? DEFAULT_CONFIG.chrome.compactWidthPx : chromeObj.compactWidthPx;
  if (typeof compactWidthPx !== 'number' || !Number.isFinite(compactWidthPx) || compactWidthPx < 120 || compactWidthPx > 600) {
    errors.push('chrome.compactWidthPx must be a number between 120 and 600');
  }

  const hideNoise = chromeObj.hideNoise === undefined ? DEFAULT_CONFIG.chrome.hideNoise : chromeObj.hideNoise;
  if (typeof hideNoise !== 'boolean') errors.push('chrome.hideNoise must be a boolean');

  const jetskiEnhancements =
    chromeObj.jetskiEnhancements === undefined
      ? DEFAULT_CONFIG.chrome.jetskiEnhancements
      : chromeObj.jetskiEnhancements;
  if (typeof jetskiEnhancements !== 'boolean') errors.push('chrome.jetskiEnhancements must be a boolean');

  const customCss = chromeObj.customCss === undefined ? DEFAULT_CONFIG.chrome.customCss : chromeObj.customCss;
  if (typeof customCss !== 'string') {
    errors.push('chrome.customCss must be a string');
  } else if (Buffer.byteLength(customCss, 'utf8') > MAX_CUSTOM_CSS_BYTES) {
    errors.push(`chrome.customCss exceeds ${MAX_CUSTOM_CSS_BYTES} bytes`);
  }

  const rawUtilities = raw.utilities === undefined ? {} : raw.utilities;
  if (!isPlainObject(rawUtilities)) {
    errors.push('utilities must be an object');
  }
  const utilObj = isPlainObject(rawUtilities) ? rawUtilities : {};

  const rawContextBudget = utilObj.contextBudget === undefined ? {} : utilObj.contextBudget;
  if (!isPlainObject(rawContextBudget)) errors.push('utilities.contextBudget must be an object');
  const cbObj = isPlainObject(rawContextBudget) ? rawContextBudget : {};

  const cbEnabled = cbObj.enabled === undefined ? DEFAULT_CONFIG.utilities.contextBudget.enabled : cbObj.enabled;
  if (typeof cbEnabled !== 'boolean') errors.push('utilities.contextBudget.enabled must be a boolean');

  const cbPollMs = cbObj.pollMs === undefined ? DEFAULT_CONFIG.utilities.contextBudget.pollMs : cbObj.pollMs;
  if (typeof cbPollMs !== 'number' || !Number.isFinite(cbPollMs) || cbPollMs < 250 || cbPollMs > 60_000) {
    errors.push('utilities.contextBudget.pollMs must be between 250 and 60000');
  }

  let ceilingOverride: number | null = null;
  if (cbObj.ceilingOverride !== undefined && cbObj.ceilingOverride !== null) {
    if (
      typeof cbObj.ceilingOverride !== 'number' ||
      !Number.isFinite(cbObj.ceilingOverride) ||
      cbObj.ceilingOverride <= 0
    ) {
      errors.push('utilities.contextBudget.ceilingOverride must be a positive number or null');
    } else {
      ceilingOverride = Math.round(cbObj.ceilingOverride);
    }
  }

  const rawSwarmBadge = utilObj.swarmBadge === undefined ? {} : utilObj.swarmBadge;
  if (!isPlainObject(rawSwarmBadge)) errors.push('utilities.swarmBadge must be an object');
  const swarmEnabled =
    isPlainObject(rawSwarmBadge) && rawSwarmBadge.enabled !== undefined
      ? rawSwarmBadge.enabled
      : DEFAULT_CONFIG.utilities.swarmBadge.enabled;
  if (typeof swarmEnabled !== 'boolean') errors.push('utilities.swarmBadge.enabled must be a boolean');

  const rawModelBadge = utilObj.modelBadge === undefined ? {} : utilObj.modelBadge;
  if (!isPlainObject(rawModelBadge)) errors.push('utilities.modelBadge must be an object');
  const modelEnabled =
    isPlainObject(rawModelBadge) && rawModelBadge.enabled !== undefined
      ? rawModelBadge.enabled
      : DEFAULT_CONFIG.utilities.modelBadge.enabled;
  if (typeof modelEnabled !== 'boolean') errors.push('utilities.modelBadge.enabled must be a boolean');

  const mirrorInJetski =
    utilObj.mirrorInJetski === undefined ? DEFAULT_CONFIG.utilities.mirrorInJetski : utilObj.mirrorInJetski;
  if (typeof mirrorInJetski !== 'boolean') errors.push('utilities.mirrorInJetski must be a boolean');

  const modelAppearance = validateModelAppearance(raw.modelAppearance, errors);

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      version: 1,
      activeWorkspaceKey,
      projects,
      chrome: {
        enabled: enabled as boolean,
        sidebarMode: sidebarMode as SidebarMode,
        compactWidthPx: compactWidthPx as number,
        hideNoise: hideNoise as boolean,
        jetskiEnhancements: jetskiEnhancements as boolean,
        customCss: customCss as string,
      },
      utilities: {
        contextBudget: {
          enabled: cbEnabled as boolean,
          pollMs: cbPollMs as number,
          ceilingOverride,
        },
        swarmBadge: {
          enabled: swarmEnabled as boolean,
        },
        modelBadge: {
          enabled: modelEnabled as boolean,
        },
        mirrorInJetski: mirrorInJetski as boolean,
      },
      modelAppearance,
    },
  };
}

function parseTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return null;
}

/** Validates a raw `cdp-status.json` payload. */
export function validateCdpStatus(raw: unknown): ValidationResult<CdpStatus> {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['CDP status must be an object'] };
  }

  if (raw.version !== 1) {
    errors.push(`Unsupported CDP status version: ${String(raw.version)}`);
  }

  if (typeof raw.pid !== 'number' || !Number.isInteger(raw.pid) || raw.pid <= 0) {
    errors.push('pid must be a positive integer');
  }

  const startedAt = parseTimestampMs(raw.startedAt);
  if (startedAt === null) {
    errors.push('startedAt must be a valid timestamp');
  }

  const updatedAt = parseTimestampMs(raw.updatedAt);
  if (updatedAt === null) {
    errors.push('updatedAt must be a valid timestamp');
  }

  let cdpPort: number | null = null;
  if (raw.cdpPort !== undefined && raw.cdpPort !== null) {
    if (
      typeof raw.cdpPort !== 'number' ||
      !Number.isInteger(raw.cdpPort) ||
      raw.cdpPort < 1 ||
      raw.cdpPort > 65535
    ) {
      errors.push('cdpPort must be null or an integer between 1 and 65535');
    } else {
      cdpPort = raw.cdpPort;
    }
  }

  const attachedTargets: CdpAttachedTarget[] = [];
  if (raw.attachedTargets !== undefined) {
    if (!Array.isArray(raw.attachedTargets)) {
      errors.push('attachedTargets must be an array');
    } else {
      for (let i = 0; i < raw.attachedTargets.length; i += 1) {
        const t = raw.attachedTargets[i];
        if (!isPlainObject(t)) {
          errors.push(`attachedTargets[${i}] must be an object`);
          continue;
        }
        if (typeof t.type !== 'string' || !VALID_CDP_TARGET_TYPES.has(t.type as CdpTargetType)) {
          errors.push(`attachedTargets[${i}].type must be "workbench", "jetski", or "antigravity-panel"`);
        }
        if (typeof t.id !== 'string' || !t.id) {
          errors.push(`attachedTargets[${i}].id must be a non-empty string`);
        }
        if (typeof t.url !== 'string' || !t.url) {
          errors.push(`attachedTargets[${i}].url must be a non-empty string`);
        }
        if (
          typeof t.type === 'string' &&
          VALID_CDP_TARGET_TYPES.has(t.type as CdpTargetType) &&
          typeof t.id === 'string' &&
          typeof t.url === 'string'
        ) {
          attachedTargets.push({ type: t.type as CdpTargetType, id: t.id, url: t.url });
        }
      }
    }
  }

  const activeModules: string[] = [];
  if (raw.activeModules !== undefined) {
    if (!Array.isArray(raw.activeModules) || raw.activeModules.some((m) => typeof m !== 'string')) {
      errors.push('activeModules must be an array of strings');
    } else {
      activeModules.push(...(raw.activeModules as string[]));
    }
  }

  let lastError: string | null = null;
  if (raw.lastError !== undefined && raw.lastError !== null) {
    if (typeof raw.lastError !== 'string') {
      errors.push('lastError must be a string or null');
    } else {
      lastError = raw.lastError;
    }
  }

  let ideRunningWithoutDebugPort = false;
  if (raw.ideRunningWithoutDebugPort !== undefined) {
    if (typeof raw.ideRunningWithoutDebugPort !== 'boolean') {
      errors.push('ideRunningWithoutDebugPort must be a boolean');
    } else {
      ideRunningWithoutDebugPort = raw.ideRunningWithoutDebugPort;
    }
  }

  let hasAgentTarget = attachedTargets.some(
    (t) => t.type === 'antigravity-panel' || t.type === 'jetski',
  );
  if (raw.hasAgentTarget !== undefined) {
    if (typeof raw.hasAgentTarget !== 'boolean') {
      errors.push('hasAgentTarget must be a boolean');
    } else {
      hasAgentTarget = raw.hasAgentTarget;
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      version: 1,
      pid: raw.pid as number,
      startedAt: startedAt as number,
      updatedAt: updatedAt as number,
      cdpPort,
      attachedTargets,
      activeModules,
      lastError,
      ideRunningWithoutDebugPort,
      hasAgentTarget,
    },
  };
}

export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code === 'EPERM';
  }
}

/**
 * Checks whether a CDP companion status heartbeat is within the 15s freshness window
 * and its reported process PID is still alive.
 */
export function isCdpStatusFresh(
  status: CdpStatus | null | undefined,
  nowMs: number = Date.now(),
  isPidAliveFn: (pid: number) => boolean = defaultIsPidAlive,
): boolean {
  if (!status || typeof status !== 'object') return false;
  if (!Number.isInteger(status.pid) || status.pid <= 0) return false;
  if (!Number.isFinite(status.updatedAt)) return false;

  const ageMs = nowMs - status.updatedAt;
  if (ageMs >= CDP_STATUS_STALE_MS || status.updatedAt > nowMs + 5_000) {
    return false;
  }

  return Boolean(isPidAliveFn(status.pid));
}
