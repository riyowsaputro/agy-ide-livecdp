import type {
  AnimationIntensity,
  ModelAppearanceConfig,
  SidebarMode,
  TintIntensity,
  TintTarget,
} from '@agide-appearance/shared';
import type { CdpHealthSnapshot } from '../cdp-health-pure';
import {
  EFFORT_TIERS,
  detectProvider,
  getElementBadge,
  getEffortTheme,
  getQuotaRingColor,
  type EffortKey,
  type ModelProvider,
  type NormalizedQuotaBucket,
} from '../../../shared/src/model-catalog';
import type {
  ExtensionToWebviewMessage,
  TabId,
  WebviewStatePayload,
  WebviewToExtensionMessage,
} from './protocol';

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewToExtensionMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const HEX_RE = /^#[\da-f]{6}$/i;
const vscodeApi = acquireVsCodeApi();

let latestState: WebviewStatePayload | null = null;
let activeTab: TabId = 'identity';
let mountedTab: TabId | null = null;
let activePatcher: ((state: WebviewStatePayload) => void) | null = null;
let headerBadgeEl: HTMLElement | null = null;
let tabBodyHostEl: HTMLElement | null = null;
const tabButtonMap = new Map<TabId, HTMLButtonElement>();

interface PreviewModelDef {
  id: string;
  name: string;
  defaultEffort: EffortKey;
  supportedEfforts: readonly EffortKey[];
  isNew?: boolean;
}

const PREVIEW_MODELS: readonly PreviewModelDef[] = [
  {
    id: 'gemini-4-neon',
    name: 'Gemini 4 Neon',
    defaultEffort: 'xhigh',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    isNew: true,
  },
  {
    id: 'gemini-4-carbon',
    name: 'Gemini 4 Carbon',
    defaultEffort: 'medium',
    supportedEfforts: ['low', 'medium', 'high'],
  },
  {
    id: 'gemini-4-hydrogen',
    name: 'Gemini 4 Hydrogen',
    defaultEffort: 'medium',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    id: 'orchestrator',
    name: 'Orchestrator',
    defaultEffort: 'xhigh',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    id: 'claude-opus-5-5',
    name: 'Claude Opus 5.5',
    defaultEffort: 'high',
    supportedEfforts: ['low', 'medium', 'high'],
    isNew: true,
  },
  {
    id: 'claude-sonnet-5-5',
    name: 'Claude Sonnet 5.5',
    defaultEffort: 'medium',
    supportedEfforts: ['low', 'medium', 'high'],
  },
];

const EFFORT_ORDER: readonly EffortKey[] = ['low', 'medium', 'high', 'xhigh', 'max'];

function clampEffortForModel(model: PreviewModelDef, key: EffortKey | undefined): EffortKey {
  const supported = model.supportedEfforts;
  if (key && supported.includes(key)) {
    return key;
  }
  const targetIdx = key ? EFFORT_ORDER.indexOf(key) : -1;
  if (targetIdx < 0) {
    return supported.includes(model.defaultEffort) ? model.defaultEffort : supported[0];
  }
  let best = supported[0];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const candidate of supported) {
    const dist = Math.abs(EFFORT_ORDER.indexOf(candidate) - targetIdx);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

const COSMIC_STARS: ReadonlyArray<{
  leftPct: number;
  topPct: number;
  sizePx: number;
  delayS: number;
  durationS: number;
}> = [
  { leftPct: 5, topPct: 28, sizePx: 1.5, delayS: 0.1, durationS: 2.3 },
  { leftPct: 11, topPct: 68, sizePx: 2, delayS: 0.7, durationS: 3.1 },
  { leftPct: 17, topPct: 35, sizePx: 1.5, delayS: 1.2, durationS: 2.6 },
  { leftPct: 24, topPct: 62, sizePx: 2, delayS: 0.4, durationS: 3.4 },
  { leftPct: 30, topPct: 24, sizePx: 1.5, delayS: 1.7, durationS: 2.8 },
  { leftPct: 37, topPct: 72, sizePx: 2.5, delayS: 0.9, durationS: 2.2 },
  { leftPct: 43, topPct: 42, sizePx: 1.5, delayS: 1.5, durationS: 3.2 },
  { leftPct: 49, topPct: 22, sizePx: 2, delayS: 0.3, durationS: 2.7 },
  { leftPct: 56, topPct: 66, sizePx: 1.5, delayS: 1.9, durationS: 2.5 },
  { leftPct: 62, topPct: 32, sizePx: 2, delayS: 0.6, durationS: 3.5 },
  { leftPct: 68, topPct: 70, sizePx: 1.5, delayS: 1.1, durationS: 2.4 },
  { leftPct: 74, topPct: 26, sizePx: 2.5, delayS: 0.2, durationS: 3.0 },
  { leftPct: 80, topPct: 58, sizePx: 1.5, delayS: 1.4, durationS: 2.9 },
  { leftPct: 86, topPct: 36, sizePx: 2, delayS: 0.8, durationS: 2.6 },
  { leftPct: 91, topPct: 64, sizePx: 1.5, delayS: 1.6, durationS: 3.3 },
  { leftPct: 96, topPct: 44, sizePx: 2, delayS: 0.5, durationS: 2.5 },
];

const SAMPLE_QUOTA_BUCKETS: ReadonlyArray<{ group: string; bucket: NormalizedQuotaBucket }> = [
  {
    group: 'Gemini & Claude Pool',
    bucket: {
      bucketId: 'sample-weekly',
      label: 'Weekly limit',
      window: 'weekly',
      remainingFraction: 0.78,
      percentLeft: 78,
      color: getQuotaRingColor(78),
      resetTimeIso: '',
      resetText: '4d 11h',
    },
  },
  {
    group: 'Gemini & Claude Pool',
    bucket: {
      bucketId: 'sample-5h',
      label: '5h limit',
      window: '5h',
      remainingFraction: 0.24,
      percentLeft: 24,
      color: getQuotaRingColor(24),
      resetTimeIso: '',
      resetText: '2h 18m',
    },
  },
];

let selectedPreviewModelId = 'gemini-4-neon';
const previewEffortMap: Record<string, EffortKey> = {
  'gemini-4-neon': 'xhigh',
  'gemini-4-carbon': 'medium',
  'gemini-4-hydrogen': 'medium',
  orchestrator: 'xhigh',
  'claude-opus-5-5': 'high',
  'claude-sonnet-5-5': 'medium',
};

// Draft UI state for Project Identity tab
let draftInitializedForWorkspace: string | null = null;
let lastSyncedProjectStyleJson: string | null = null;
let draftName = '';
let draftKind: 'icon' | 'emoji' = 'icon';
let draftIcon = 'folder';
let draftEmoji = '🚀';
let draftColor: string | null = '#329bff';
let draftHexInput = '#329bff';
let draftTargets: Set<TintTarget> = new Set(['titleBar', 'activityBar', 'statusBar']);
let draftIntensity: TintIntensity = 'balanced';

// Draft UI state for Chrome & Sidebar tab
let lastSyncedChromeJson: string | null = null;
let draftChromeEnabled = true;
let draftSidebarMode: SidebarMode = 'open';
let draftCompactWidthPx = 220;
let draftHideNoise = false;
let draftJetskiEnhancements = true;
let draftCustomCss = '';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options?: {
    className?: string;
    text?: string;
    attrs?: Record<string, string>;
  },
  children?: HTMLElement[],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (options?.className) {
    node.className = options.className;
  }
  if (options?.text !== undefined) {
    node.textContent = options.text;
  }
  if (options?.attrs) {
    for (const [k, v] of Object.entries(options.attrs)) {
      node.setAttribute(k, v);
    }
  }
  if (children) {
    node.replaceChildren(...children);
  }
  return node;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string>,
  children?: SVGElement[],
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
  }
  if (children) {
    node.replaceChildren(...children);
  }
  return node;
}

function createProviderSvg(provider: ModelProvider, accentColor?: string): SVGSVGElement {
  const color =
    accentColor ??
    (provider === 'google'
      ? '#78bfff'
      : provider === 'anthropic'
        ? '#e4ae64'
        : provider === 'openai'
          ? '#50c5b4'
          : '#c084fc');

  if (provider === 'anthropic') {
    return svgEl(
      'svg',
      { viewBox: '0 0 24 24', width: '15', height: '15', fill: 'none', stroke: color, 'stroke-width': '2' },
      [
        svgEl('path', { d: 'M14.5 4h-2.4l-6 16h2.4l1.4-3.8h5.2L16.5 20h2.4L14.5 4z' }),
        svgEl('path', { d: 'M10.7 13.8l1.8-5.1 1.8 5.1h-3.6z' }),
      ],
    );
  }

  if (provider === 'google') {
    return svgEl(
      'svg',
      { viewBox: '0 0 24 24', width: '15', height: '15', fill: color },
      [
        svgEl('path', {
          d: 'M12 2.5c1.1 5.2 4.3 8.4 9.5 9.5-5.2 1.1-8.4 4.3-9.5 9.5-1.1-5.2-4.3-8.4-9.5-9.5 5.2-1.1 8.4-4.3 9.5-9.5z',
        }),
      ],
    );
  }

  return svgEl(
    'svg',
    { viewBox: '0 0 24 24', width: '15', height: '15', fill: 'none', stroke: color, 'stroke-width': '1.8' },
    [
      svgEl('circle', { cx: '12', cy: '12', r: '3.2', fill: color }),
      svgEl('ellipse', { cx: '12', cy: '12', rx: '9.5', ry: '4.2', transform: 'rotate(-28 12 12)' }),
      svgEl('ellipse', { cx: '12', cy: '12', rx: '9.5', ry: '4.2', transform: 'rotate(28 12 12)' }),
    ],
  );
}

function createOrbitalSvg(color: string): SVGSVGElement {
  return svgEl(
    'svg',
    { viewBox: '0 0 24 24', width: '15', height: '15', fill: 'none', stroke: color, 'stroke-width': '1.8' },
    [
      svgEl('circle', { cx: '12', cy: '12', r: '2.6', fill: color }),
      svgEl('ellipse', { cx: '12', cy: '12', rx: '9', ry: '3.8', transform: 'rotate(-30 12 12)' }),
      svgEl('ellipse', { cx: '12', cy: '12', rx: '9', ry: '3.8', transform: 'rotate(30 12 12)' }),
    ],
  );
}

function createCheckSvg(): SVGSVGElement {
  return svgEl(
    'svg',
    {
      class: 'check-icon',
      viewBox: '0 0 20 20',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2.2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    },
    [svgEl('path', { d: 'M4.5 10.5l3.5 3.5 7.5-8' })],
  );
}

function createChevronSvg(): SVGSVGElement {
  return svgEl(
    'svg',
    {
      viewBox: '0 0 20 20',
      width: '12',
      height: '12',
      fill: 'none',
      stroke: 'rgba(220, 227, 240, 0.7)',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    },
    [svgEl('path', { d: 'M6 8l4 4 4-4' })],
  );
}

function createUsageRingSvg(percentLeft: number, color: string): SVGSVGElement {
  const radius = 9;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.min(100, Math.max(0, percentLeft));
  const dashOffset = circumference * (1 - clamped / 100);

  return svgEl('svg', { class: 'usage-ring-svg', viewBox: '0 0 24 24' }, [
    svgEl('circle', {
      cx: '12',
      cy: '12',
      r: String(radius),
      fill: 'none',
      stroke: 'rgba(255, 255, 255, 0.14)',
      'stroke-width': '2.6',
    }),
    svgEl('circle', {
      cx: '12',
      cy: '12',
      r: String(radius),
      fill: 'none',
      stroke: color,
      'stroke-width': '2.6',
      'stroke-linecap': 'round',
      'stroke-dasharray': circumference.toFixed(2),
      'stroke-dashoffset': dashOffset.toFixed(2),
    }),
  ]);
}

function createElementTile(modelName: string): HTMLElement | null {
  const badge = getElementBadge(modelName);
  if (!badge) return null;
  const tile = el('span', { className: 'element-tile', attrs: { title: badge.subtitle } }, [
    el('span', { className: 'element-num', text: badge.number }),
    el('span', { className: 'element-sym', text: badge.symbol }),
  ]);
  tile.style.color = badge.color;
  tile.style.borderColor = badge.color;
  return tile;
}

function syncDraftsFromState(state: WebviewStatePayload): {
  projectStyleChanged: boolean;
  chromeChanged: boolean;
} {
  let projectStyleChanged = false;
  const wsKey = state.workspace.workspaceKey || '__none__';
  const styleJson = JSON.stringify(state.projectStyle ?? null);
  if (draftInitializedForWorkspace !== wsKey || lastSyncedProjectStyleJson !== styleJson) {
    projectStyleChanged = true;
    draftInitializedForWorkspace = wsKey;
    lastSyncedProjectStyleJson = styleJson;
    const style = state.projectStyle;
    draftName = style?.badgeText ?? style?.name ?? state.workspace.workspaceName ?? '';
    draftKind = style?.kind ?? 'icon';
    draftIcon = style?.icon ?? 'folder';
    draftEmoji = style?.emoji ?? '🚀';
    draftColor = style?.color ?? null;
    draftHexInput = style?.color ?? '#329bff';
    draftTargets = new Set<TintTarget>(
      style?.tintTargets?.length ? style.tintTargets : ['titleBar', 'activityBar', 'statusBar'],
    );
    draftIntensity = style?.intensity ?? 'balanced';
  }

  let chromeChanged = false;
  const chromeJson = JSON.stringify(state.config.chrome);
  if (lastSyncedChromeJson !== chromeJson) {
    chromeChanged = true;
    lastSyncedChromeJson = chromeJson;
    draftChromeEnabled = state.config.chrome.enabled;
    draftSidebarMode = state.config.chrome.sidebarMode;
    draftCompactWidthPx = state.config.chrome.compactWidthPx;
    draftHideNoise = state.config.chrome.hideNoise;
    draftJetskiEnhancements = state.config.chrome.jetskiEnhancements;
    draftCustomCss = state.config.chrome.customCss;
  }

  return { projectStyleChanged, chromeChanged };
}

interface MountedTab {
  element: HTMLElement;
  patch: (state: WebviewStatePayload, changes: { projectStyleChanged: boolean; chromeChanged: boolean }) => void;
}

function applyHeaderCdpBadge(badge: HTMLElement, cdp: CdpHealthSnapshot): void {
  if (cdp.state === 'attached') {
    badge.className = 'badge connected';
    badge.textContent = 'CDP';
  } else if (cdp.state === 'waiting_for_ide_debug_port' || cdp.state === 'stale_debug_port') {
    badge.className = 'badge warning';
    badge.textContent = 'No Debug Port';
  } else {
    badge.className = 'badge native';
    badge.textContent = 'Native';
  }
}

function createCdpBannerSection(options: {
  title: string;
  showStopButton?: boolean;
  extraActionBtn?: HTMLElement;
}): { element: HTMLElement; patch: (cdp: CdpHealthSnapshot) => void } {
  const badge = el('span', { className: 'badge native', text: 'Native Mode' });
  const desc = el('div', { className: 'muted' });

  const restartBtn = el('button', {
    className: 'btn',
    text: 'Restart IDE with Live Agent UI',
    attrs: { type: 'button' },
  });
  restartBtn.addEventListener('click', () => {
    vscodeApi.postMessage({ type: 'restartIdeWithCdp' });
  });

  const setupBtn = el('button', {
    className: 'btn',
    text: 'Install / Launch CDP',
    attrs: { type: 'button' },
  });
  setupBtn.addEventListener('click', () => {
    vscodeApi.postMessage({ type: 'setupCdpCompanion' });
  });

  const actions: HTMLElement[] = [restartBtn, setupBtn];
  let stopBtn: HTMLButtonElement | null = null;
  if (options.showStopButton) {
    stopBtn = el('button', {
      className: 'btn btn-secondary',
      text: 'Stop CDP',
      attrs: { type: 'button' },
    });
    stopBtn.addEventListener('click', () => {
      vscodeApi.postMessage({ type: 'stopCdpCompanion' });
    });
    actions.push(stopBtn);
  }
  if (options.extraActionBtn) {
    actions.push(options.extraActionBtn);
  }

  const section = el('div', { className: 'section' }, [
    el('div', { className: 'row-between' }, [
      el('div', { className: 'section-title', text: options.title }),
      badge,
    ]),
    desc,
    el('div', { className: 'row' }, actions),
  ]);

  const patch = (cdp: CdpHealthSnapshot) => {
    if (cdp.state === 'attached') {
      const targetCount = cdp.status?.attachedTargets.length ?? 0;
      const pidSuffix = cdp.status
        ? ` · PID ${cdp.status.pid} · Port ${cdp.status.cdpPort ?? 'detecting'}`
        : '';
      badge.className = 'badge connected';
      badge.textContent = 'Live Agent UI Active';
      desc.textContent = `Live Agent UI Active (${targetCount} target(s))${pidSuffix}`;
      restartBtn.style.display = 'none';
      setupBtn.className = 'btn';
      setupBtn.textContent = 'Relaunch CDP';
      if (stopBtn) stopBtn.style.display = '';
    } else if (
      cdp.state === 'waiting_for_ide_debug_port' ||
      cdp.state === 'stale_debug_port'
    ) {
      badge.className = 'badge warning';
      badge.textContent = 'IDE Running Without Debug Port';
      desc.textContent =
        cdp.state === 'stale_debug_port'
          ? `IDE Running Without Debug Port — Stale debug port (${cdp.reason}). Restart Antigravity IDE to enable live Agent UI.`
          : 'IDE Running Without Debug Port — Preview & quota work natively. Restart Antigravity IDE to enable live Agent UI.';
      restartBtn.style.display = '';
      setupBtn.className = 'btn btn-secondary';
      setupBtn.textContent = 'Relaunch Daemon';
      if (stopBtn) stopBtn.style.display = '';
    } else {
      badge.className = 'badge native';
      badge.textContent = 'Native Mode';
      desc.textContent =
        'Native Mode — Preview & quota work natively. Restart Antigravity IDE with Live Agent UI or launch the CDP daemon.';
      restartBtn.style.display = '';
      setupBtn.className = 'btn btn-secondary';
      setupBtn.textContent = 'Install / Launch CDP';
      if (stopBtn) stopBtn.style.display = 'none';
    }
  };

  return { element: section, patch };
}

function mountIdentityTab(initialState: WebviewStatePayload): MountedTab {
  const container = el('div');

  const wsNameEl = el('div', { text: initialState.workspace.workspaceName });
  const wsKeyEl = el('div', {
    className: 'muted',
    text: initialState.workspace.hasWorkspace
      ? initialState.workspace.workspaceKey
      : 'Open a folder or workspace to persist per-project styling.',
  });

  const wsSection = el('div', { className: 'section' }, [
    el('div', { className: 'section-title', text: 'Active Workspace' }),
    wsNameEl,
    wsKeyEl,
  ]);
  container.appendChild(wsSection);

  const swatchRow = el('div', { className: 'swatches' });
  const swatchButtons = new Map<string, HTMLButtonElement>();
  const selectedColorText = el('div', { className: 'muted' });

  const hexInput = el('input', {
    attrs: {
      type: 'text',
      value: draftHexInput,
      placeholder: '#329bff',
      maxlength: '7',
    },
  });

  const syncColorUi = () => {
    for (const [hex, btn] of swatchButtons.entries()) {
      btn.classList.toggle('selected', draftColor?.toLowerCase() === hex.toLowerCase());
    }
    hexInput.value = draftHexInput;
    selectedColorText.textContent = draftColor
      ? `Selected color: ${draftColor}`
      : 'Selected color: none (badge only)';
  };

  for (const hex of initialState.catalog.paletteColors) {
    const btn = el('button', {
      className: 'swatch',
      attrs: { type: 'button', title: hex, 'aria-label': `Color ${hex}` },
    });
    btn.style.backgroundColor = hex;
    btn.addEventListener('click', () => {
      draftColor = hex;
      draftHexInput = hex;
      syncColorUi();
    });
    swatchButtons.set(hex, btn);
    swatchRow.appendChild(btn);
  }

  hexInput.addEventListener('input', () => {
    draftHexInput = hexInput.value.trim();
    if (HEX_RE.test(draftHexInput)) {
      draftColor = draftHexInput.toLowerCase();
    }
    for (const [hex, btn] of swatchButtons.entries()) {
      btn.classList.toggle('selected', draftColor?.toLowerCase() === hex.toLowerCase());
    }
    selectedColorText.textContent = draftColor
      ? `Selected color: ${draftColor}`
      : 'Selected color: none (badge only)';
  });

  const clearColorBtn = el('button', {
    className: 'btn btn-secondary',
    text: 'No Tint',
    attrs: { type: 'button' },
  });
  clearColorBtn.addEventListener('click', () => {
    draftColor = null;
    syncColorUi();
  });

  const colorSection = el('div', { className: 'section' }, [
    el('div', { className: 'section-title', text: 'Project Color' }),
    swatchRow,
    el('div', { className: 'row' }, [hexInput, clearColorBtn]),
    selectedColorText,
  ]);
  container.appendChild(colorSection);

  const iconModeBtn = el('button', {
    className: 'chip-btn',
    text: `Icons (${initialState.catalog.iconKeys.length})`,
    attrs: { type: 'button' },
  });
  const emojiModeBtn = el('button', {
    className: 'chip-btn',
    text: `Emojis (${initialState.catalog.curatedEmojis.length})`,
    attrs: { type: 'button' },
  });
  const pickerGrid = el('div', { className: 'picker-grid' });

  const rebuildPickerGrid = () => {
    const catalog = latestState?.catalog ?? initialState.catalog;
    iconModeBtn.classList.toggle('selected', draftKind === 'icon');
    emojiModeBtn.classList.toggle('selected', draftKind === 'emoji');
    pickerGrid.className = `picker-grid${draftKind === 'emoji' ? ' emoji-grid' : ''}`;

    const buttons: HTMLButtonElement[] = [];
    if (draftKind === 'icon') {
      for (const key of catalog.iconKeys) {
        const btn = el('button', {
          className: `chip-btn${draftIcon === key ? ' selected' : ''}`,
          text: key,
          attrs: { type: 'button', title: key },
        });
        btn.addEventListener('click', () => {
          draftIcon = key;
          rebuildPickerGrid();
        });
        buttons.push(btn);
      }
    } else {
      for (const emoji of catalog.curatedEmojis) {
        const btn = el('button', {
          className: `chip-btn${draftEmoji === emoji ? ' selected' : ''}`,
          text: emoji,
          attrs: { type: 'button', title: emoji },
        });
        btn.addEventListener('click', () => {
          draftEmoji = emoji;
          rebuildPickerGrid();
        });
        buttons.push(btn);
      }
    }
    pickerGrid.replaceChildren(...buttons);
  };

  iconModeBtn.addEventListener('click', () => {
    draftKind = 'icon';
    rebuildPickerGrid();
  });
  emojiModeBtn.addEventListener('click', () => {
    draftKind = 'emoji';
    rebuildPickerGrid();
  });

  const labelInput = el('input', {
    attrs: { type: 'text', placeholder: 'Status bar label', maxlength: '64' },
  });
  labelInput.value = draftName;
  labelInput.addEventListener('input', () => {
    draftName = labelInput.value;
  });

  const badgeSection = el('div', { className: 'section' }, [
    el('div', { className: 'section-title', text: 'Badge & Label' }),
    el('div', { className: 'row' }, [iconModeBtn, emojiModeBtn]),
    pickerGrid,
    el('div', { className: 'muted', text: 'Display label:' }),
    labelInput,
  ]);
  container.appendChild(badgeSection);

  const targetsRow = el('div', { className: 'row' });
  const targetDefs: Array<{ id: TintTarget; label: string }> = [
    { id: 'titleBar', label: 'Title Bar' },
    { id: 'activityBar', label: 'Activity Bar' },
    { id: 'statusBar', label: 'Status Bar' },
  ];
  const targetCheckboxes = new Map<TintTarget, HTMLInputElement>();
  for (const t of targetDefs) {
    const cb = el('input', { attrs: { type: 'checkbox' } });
    cb.checked = draftTargets.has(t.id);
    cb.addEventListener('change', () => {
      if (cb.checked) draftTargets.add(t.id);
      else draftTargets.delete(t.id);
    });
    targetCheckboxes.set(t.id, cb);
    targetsRow.appendChild(el('label', { className: 'check' }, [cb, el('span', { text: t.label })]));
  }

  const intensitySelect = el('select');
  for (const level of ['subtle', 'balanced', 'vivid'] as const) {
    const opt = el('option', { text: level.charAt(0).toUpperCase() + level.slice(1) });
    opt.value = level;
    intensitySelect.appendChild(opt);
  }
  intensitySelect.value = draftIntensity;
  intensitySelect.addEventListener('change', () => {
    draftIntensity = intensitySelect.value as TintIntensity;
  });

  const applyBtn = el('button', {
    className: 'btn',
    text: 'Apply Identity',
    attrs: { type: 'button' },
  });
  applyBtn.addEventListener('click', () => {
    const stateNow = latestState ?? initialState;
    const validColor = draftColor && HEX_RE.test(draftColor) ? draftColor.toLowerCase() : null;
    vscodeApi.postMessage({
      type: 'applyProjectStyle',
      style: {
        name: draftName.trim() || stateNow.workspace.workspaceName,
        kind: draftKind,
        icon: draftIcon,
        emoji: draftEmoji,
        color: validColor,
        tintTargets: Array.from(draftTargets),
        intensity: draftIntensity,
      },
    });
  });

  const resetBtn = el('button', {
    className: 'btn btn-secondary',
    text: 'Reset',
    attrs: { type: 'button' },
  });
  resetBtn.addEventListener('click', () => {
    draftInitializedForWorkspace = null;
    vscodeApi.postMessage({ type: 'resetProjectStyle' });
  });

  const targetsSection = el('div', { className: 'section' }, [
    el('div', { className: 'section-title', text: 'Tint Surfaces & Intensity' }),
    targetsRow,
    intensitySelect,
    el('div', { className: 'row' }, [applyBtn, resetBtn]),
  ]);
  container.appendChild(targetsSection);

  const syncAllDraftControls = () => {
    syncColorUi();
    rebuildPickerGrid();
    labelInput.value = draftName;
    for (const [id, cb] of targetCheckboxes.entries()) {
      cb.checked = draftTargets.has(id);
    }
    intensitySelect.value = draftIntensity;
  };

  syncAllDraftControls();
  applyBtn.disabled = !initialState.workspace.hasWorkspace;

  return {
    element: container,
    patch: (state, changes) => {
      wsNameEl.textContent = state.workspace.workspaceName;
      wsKeyEl.textContent = state.workspace.hasWorkspace
        ? state.workspace.workspaceKey
        : 'Open a folder or workspace to persist per-project styling.';
      applyBtn.disabled = !state.workspace.hasWorkspace;
      if (changes.projectStyleChanged) {
        syncAllDraftControls();
      }
    },
  };
}

function mountChromeTab(initialState: WebviewStatePayload): MountedTab {
  const container = el('div');

  const cdpBanner = createCdpBannerSection({
    title: 'CDP Companion Status',
    showStopButton: true,
  });
  container.appendChild(cdpBanner.element);

  const enabledCb = el('input', { attrs: { type: 'checkbox' } });
  enabledCb.addEventListener('change', () => {
    draftChromeEnabled = enabledCb.checked;
  });

  const modeSelect = el('select');
  for (const mode of ['open', 'compact', 'hover'] as const) {
    const opt = el('option', {
      text:
        mode === 'open'
          ? 'Open (Standard)'
          : mode === 'compact'
            ? 'Compact Width'
            : 'Hover Auto-Expand',
    });
    opt.value = mode;
    modeSelect.appendChild(opt);
  }
  modeSelect.addEventListener('change', () => {
    draftSidebarMode = modeSelect.value as SidebarMode;
  });

  const widthValueText = el('span', { className: 'muted', text: `${draftCompactWidthPx}px` });
  const widthSlider = el('input', {
    attrs: { type: 'range', min: '120', max: '600', step: '4' },
  });
  widthSlider.addEventListener('input', () => {
    draftCompactWidthPx = Number.parseInt(widthSlider.value, 10) || 220;
    widthValueText.textContent = `${draftCompactWidthPx}px`;
  });

  const hideNoiseCb = el('input', { attrs: { type: 'checkbox' } });
  hideNoiseCb.addEventListener('change', () => {
    draftHideNoise = hideNoiseCb.checked;
  });

  const jetskiCb = el('input', { attrs: { type: 'checkbox' } });
  jetskiCb.addEventListener('change', () => {
    draftJetskiEnhancements = jetskiCb.checked;
  });

  const cssArea = el('textarea', {
    attrs: { placeholder: '/* Custom CSS injected when CDP companion is connected */' },
  });
  cssArea.addEventListener('input', () => {
    draftCustomCss = cssArea.value;
  });

  const saveChromeBtn = el('button', {
    className: 'btn',
    text: 'Save Chrome & CSS',
    attrs: { type: 'button' },
  });
  saveChromeBtn.addEventListener('click', () => {
    vscodeApi.postMessage({
      type: 'saveChromeConfig',
      chrome: {
        enabled: draftChromeEnabled,
        sidebarMode: draftSidebarMode,
        compactWidthPx: draftCompactWidthPx,
        hideNoise: draftHideNoise,
        jetskiEnhancements: draftJetskiEnhancements,
        customCss: draftCustomCss,
      },
    });
  });

  const resetCssBtn = el('button', {
    className: 'btn btn-secondary',
    text: 'Reset CSS',
    attrs: { type: 'button' },
  });
  resetCssBtn.addEventListener('click', () => {
    draftCustomCss = '';
    cssArea.value = '';
    vscodeApi.postMessage({ type: 'resetCustomCss' });
  });

  const chromeSection = el('div', { className: 'section' }, [
    el('div', { className: 'section-title', text: 'Sidebar & Chrome Controls' }),
    el('label', { className: 'check' }, [
      enabledCb,
      el('span', { text: 'Enable CDP Chrome Modules' }),
    ]),
    el('div', { className: 'muted', text: 'Sidebar layout mode:' }),
    modeSelect,
    el('div', { className: 'row-between' }, [
      el('span', { className: 'muted', text: 'Compact width:' }),
      widthValueText,
    ]),
    widthSlider,
    el('label', { className: 'check' }, [
      hideNoiseCb,
      el('span', { text: 'Hide header & chrome noise' }),
    ]),
    el('label', { className: 'check' }, [
      jetskiCb,
      el('span', { text: 'Enable Jetski agent window enhancements' }),
    ]),
    el('div', { className: 'muted', text: 'Custom CSS:' }),
    cssArea,
    el('div', { className: 'row' }, [saveChromeBtn, resetCssBtn]),
  ]);
  container.appendChild(chromeSection);

  const syncChromeControls = () => {
    enabledCb.checked = draftChromeEnabled;
    modeSelect.value = draftSidebarMode;
    widthSlider.value = String(draftCompactWidthPx);
    widthValueText.textContent = `${draftCompactWidthPx}px`;
    hideNoiseCb.checked = draftHideNoise;
    jetskiCb.checked = draftJetskiEnhancements;
    cssArea.value = draftCustomCss;
  };

  cdpBanner.patch(initialState.cdpHealth);
  syncChromeControls();

  return {
    element: container,
    patch: (state, changes) => {
      cdpBanner.patch(state.cdpHealth);
      if (changes.chromeChanged) {
        syncChromeControls();
      }
    },
  };
}

function postModelPatch(patch: Partial<ModelAppearanceConfig>): void {
  if (latestState) {
    latestState = {
      ...latestState,
      config: {
        ...latestState.config,
        modelAppearance: {
          ...latestState.config.modelAppearance,
          ...patch,
        },
      },
    };
  }
  vscodeApi.postMessage({ type: 'updateModelAppearance', patch });
}

function getOrderedModels(ma: ModelAppearanceConfig): {
  visible: PreviewModelDef[];
  hidden: PreviewModelDef[];
} {
  const favSet = new Set(ma.favorites);
  const hiddenSet = new Set(ma.hidden);
  const visible: PreviewModelDef[] = [];
  const hidden: PreviewModelDef[] = [];

  for (const model of PREVIEW_MODELS) {
    if (hiddenSet.has(model.name)) {
      hidden.push(model);
    } else {
      visible.push(model);
    }
  }

  visible.sort((a, b) => {
    const aFav = favSet.has(a.name);
    const bFav = favSet.has(b.name);
    if (aFav !== bFav) return aFav ? -1 : 1;
    if (aFav && bFav) {
      return ma.favorites.indexOf(a.name) - ma.favorites.indexOf(b.name);
    }
    return 0;
  });

  return { visible, hidden };
}

function mountModelsTab(initialState: WebviewStatePayload): MountedTab {
  const container = el('div');
  let hiddenDrawerExpanded = false;

  const previewCard = el('div', { className: 'cosmic-preview anim-cosmic' });
  const modelList = el('div', { className: 'model-list' });
  previewCard.appendChild(modelList);

  // 2. Interactive Cosmic Thinking Effort Slider (mounted once; patched in place)
  const effortHeaderValue = el('span', { className: 'effort-label' });
  const effortHeader = el('div', { className: 'effort-header' }, [
    el('span', { text: 'Thinking effort' }),
    effortHeaderValue,
  ]);

  const fillEl = el('div', { className: 'cosmic-fill' });
  const starsLayer = el('div', { className: 'cosmic-stars' });
  for (const star of COSMIC_STARS) {
    const s = el('span', { className: 'cosmic-star' });
    s.style.left = `${star.leftPct}%`;
    s.style.top = `${star.topPct}%`;
    s.style.width = `${star.sizePx}px`;
    s.style.height = `${star.sizePx}px`;
    s.style.animationDelay = `${star.delayS}s`;
    s.style.animationDuration = `${star.durationS}s, ${(star.durationS * 1.8).toFixed(1)}s`;
    starsLayer.appendChild(s);
  }

  const trackEl = el('div', { className: 'cosmic-track' }, [fillEl, starsLayer]);
  const thumbEl = el('div', { className: 'cosmic-thumb' });

  const sliderWrap = el('div', {
    className: 'cosmic-slider',
    attrs: {
      role: 'slider',
      tabindex: '0',
      'aria-label': 'Thinking effort',
      'aria-valuemin': '0',
      'aria-valuemax': '3',
      'aria-valuenow': '0',
      'aria-valuetext': 'Medium',
    },
  }, [trackEl, thumbEl]);

  const stepsRow = el('div', { className: 'effort-steps' });
  const stepButtons = new Map<EffortKey, HTMLButtonElement>();
  let lastStepsSignature = '';

  const effortCard = el('div', { className: 'effort-card' }, [
    effortHeader,
    sliderWrap,
    stepsRow,
  ]);
  previewCard.appendChild(effortCard);

  // 3. Bottom Composer Pill Preview (mounted once; patched in place)
  const composerLeft = el('span', { className: 'composer-left' });
  const composerEffort = el('span', { className: 'effort-label' });
  const chevronWrap = el('span', { className: 'model-icon-wrap' });
  chevronWrap.appendChild(createChevronSvg());

  const composerPill = el('div', { className: 'composer-pill' }, [
    composerLeft,
    el('span', { className: 'composer-right' }, [composerEffort, chevronWrap]),
  ]);
  previewCard.appendChild(composerPill);

  // 4. Attached Usage Card (Live LS Quota or Sample Preview)
  const usageBadge = el('span', { className: 'usage-badge sample' });
  const usageList = el('div', { className: 'usage-list' });
  const usageCard = el('div', { className: 'usage-card' }, [
    el('div', { className: 'usage-header' }, [
      el('div', { className: 'section-title', text: 'Usage' }),
      usageBadge,
    ]),
    usageList,
  ]);
  previewCard.appendChild(usageCard);

  container.appendChild(
    el('div', { className: 'section' }, [
      el('div', { className: 'row-between' }, [
        el('div', { className: 'section-title', text: 'Cosmic Model Preview' }),
        el('span', { className: 'muted', text: 'Interactive' }),
      ]),
      previewCard,
    ]),
  );

  // 5. Controls Section (mounted once; patched in place)
  const masterCb = el('input', { attrs: { type: 'checkbox' } });
  masterCb.addEventListener('change', () => {
    postModelPatch({ enabled: masterCb.checked });
    if (latestState) patchModels(latestState);
  });

  const intensitySeg = el('div', { className: 'seg-group' });
  const intensityButtons = new Map<AnimationIntensity, HTMLButtonElement>();
  const intensityOptions: Array<{ id: AnimationIntensity; label: string }> = [
    { id: 'off', label: 'Off' },
    { id: 'subtle', label: 'Subtle' },
    { id: 'cosmic', label: 'Cosmic' },
  ];
  for (const opt of intensityOptions) {
    const btn = el('button', {
      className: 'seg-btn',
      text: opt.label,
      attrs: { type: 'button' },
    });
    btn.addEventListener('click', () => {
      postModelPatch({ animationIntensity: opt.id });
      if (latestState) patchModels(latestState);
    });
    intensityButtons.set(opt.id, btn);
    intensitySeg.appendChild(btn);
  }

  const toggleDefs: Array<{
    key: 'elementBadges' | 'providerIcons' | 'effortColorAccents' | 'animatedEffortSlider' | 'usageRings';
    label: string;
  }> = [
    { key: 'elementBadges', label: 'Periodic Element Badges (10Ne, 6C, 1H, 18Ar)' },
    { key: 'providerIcons', label: 'Glowing Provider Icons' },
    { key: 'effortColorAccents', label: 'Effort Color Accents' },
    { key: 'animatedEffortSlider', label: 'Animated Effort Slider & Starfield' },
    { key: 'usageRings', label: 'Usage Rings (Weekly & 5h Limits)' },
  ];

  const toggleCheckboxes = new Map<
    'elementBadges' | 'providerIcons' | 'effortColorAccents' | 'animatedEffortSlider' | 'usageRings',
    HTMLInputElement
  >();
  const toggleNodes: HTMLElement[] = [];
  for (const def of toggleDefs) {
    const cb = el('input', { attrs: { type: 'checkbox' } });
    cb.addEventListener('change', () => {
      postModelPatch({ [def.key]: cb.checked });
      if (latestState) patchModels(latestState);
    });
    toggleCheckboxes.set(def.key, cb);
    toggleNodes.push(
      el('label', { className: 'check' }, [cb, el('span', { text: def.label })]),
    );
  }

  const controlsSection = el('div', { className: 'section' }, [
    el('div', { className: 'section-title', text: 'Model Appearance Controls' }),
    el('label', { className: 'check' }, [
      masterCb,
      el('span', { text: 'Enable Model Appearance Studio' }),
    ]),
    el('div', { className: 'muted', text: 'Animation Intensity:' }),
    intensitySeg,
    ...toggleNodes,
  ]);
  container.appendChild(controlsSection);

  // 6. Live CDP Status Banner + Actions
  const refreshQuotaBtn = el('button', {
    className: 'btn btn-secondary',
    text: 'Refresh Quota',
    attrs: { type: 'button' },
  });
  refreshQuotaBtn.addEventListener('click', () => {
    vscodeApi.postMessage({ type: 'refreshUtilities' });
  });
  const cdpBanner = createCdpBannerSection({
    title: 'IDE Integration Mode',
    extraActionBtn: refreshQuotaBtn,
  });
  container.appendChild(cdpBanner.element);

  let lastModelListKey = '';
  let lastComposerLeftKey = '';
  let lastUsageSignature = '';

  const rebuildModelList = (state: WebviewStatePayload) => {
    const ma = state.config.modelAppearance;
    const { visible, hidden } = getOrderedModels(ma);
    const activeModel =
      visible.find((m) => m.id === selectedPreviewModelId) ??
      (hiddenDrawerExpanded ? hidden.find((m) => m.id === selectedPreviewModelId) : undefined) ??
      visible[0] ??
      PREVIEW_MODELS[0];
    selectedPreviewModelId = activeModel.id;

    const favSet = new Set(ma.favorites);
    const hiddenSet = new Set(ma.hidden);

    const buildRow = (model: PreviewModelDef): HTMLElement => {
      const isSelected = model.id === activeModel.id;
      const isFav = favSet.has(model.name);
      const isHidden = hiddenSet.has(model.name);
      const modelEffortKey = clampEffortForModel(
        model,
        previewEffortMap[model.id] ?? model.defaultEffort,
      );
      previewEffortMap[model.id] = modelEffortKey;
      const modelEffort = getEffortTheme(modelEffortKey) ?? EFFORT_TIERS.medium;
      const provider = detectProvider(model.name);
      const elemBadge = getElementBadge(model.name);

      const leftChildren: HTMLElement[] = [];
      if (ma.enabled && ma.providerIcons) {
        const iconWrap = el('span', {
          className: `model-icon-wrap${ma.animationIntensity === 'cosmic' ? ' glow' : ''}`,
        });
        const iconColor = elemBadge?.color;
        if (iconColor) iconWrap.style.color = iconColor;
        iconWrap.appendChild(createProviderSvg(provider, iconColor));
        leftChildren.push(iconWrap);
      }
      if (ma.enabled && ma.elementBadges) {
        const tile = createElementTile(model.name);
        if (tile) leftChildren.push(tile);
      }
      leftChildren.push(el('span', { className: 'model-name', text: model.name }));
      if (model.isNew) {
        leftChildren.push(el('span', { className: 'new-pill', text: 'New' }));
      }

      const effortLabel = el('span', {
        className: 'effort-label',
        text: modelEffort.displayLabel,
      });
      effortLabel.style.color =
        ma.enabled && ma.effortColorAccents ? modelEffort.accent : 'rgba(220, 227, 240, 0.72)';

      const favBtn = el('button', {
        className: `model-action-btn${isFav ? ' fav-active' : ''}`,
        text: isFav ? '★' : '☆',
        attrs: {
          type: 'button',
          title: isFav ? 'Remove from favorites' : 'Pin to favorites',
          'aria-label': isFav ? `Unfavorite ${model.name}` : `Favorite ${model.name}`,
        },
      });
      favBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextFavs = isFav
          ? ma.favorites.filter((name) => name !== model.name)
          : [...ma.favorites, model.name];
        const nextHidden = ma.hidden.filter((name) => name !== model.name);
        postModelPatch({ favorites: nextFavs, hidden: nextHidden });
        if (latestState) patchModels(latestState);
      });

      const hideBtn = el('button', {
        className: 'model-action-btn',
        text: isHidden ? 'Show' : 'Hide',
        attrs: {
          type: 'button',
          title: isHidden ? 'Unhide model' : 'Hide model into Other drawer',
          'aria-label': isHidden ? `Show ${model.name}` : `Hide ${model.name}`,
        },
      });
      hideBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextHidden = isHidden
          ? ma.hidden.filter((name) => name !== model.name)
          : [...ma.hidden, model.name];
        const nextFavs = isHidden ? ma.favorites : ma.favorites.filter((name) => name !== model.name);
        postModelPatch({ hidden: nextHidden, favorites: nextFavs });
        if (latestState) patchModels(latestState);
      });

      const rightChildren: HTMLElement[] = [effortLabel];
      if (isSelected) {
        const checkWrap = el('span', { className: 'model-icon-wrap' });
        checkWrap.appendChild(createCheckSvg());
        rightChildren.push(checkWrap);
      }
      rightChildren.push(favBtn, hideBtn);

      const rowEl = el(
        'div',
        {
          className: `model-row${isSelected ? ' selected' : ''}`,
          attrs: { role: 'button', tabindex: '0' },
        },
        [
          el('span', { className: 'model-left' }, leftChildren),
          el('span', { className: 'model-right' }, rightChildren),
        ],
      );
      const selectRow = () => {
        selectedPreviewModelId = model.id;
        previewEffortMap[model.id] = clampEffortForModel(
          model,
          previewEffortMap[model.id] ?? model.defaultEffort,
        );
        patchPreviewOnly(latestState ?? state);
      };
      rowEl.addEventListener('click', selectRow);
      rowEl.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectRow();
        }
      });
      return rowEl;
    };

    const children: HTMLElement[] = visible.map(buildRow);
    if (hidden.length > 0) {
      const toggleBtn = el(
        'button',
        {
          className: 'hidden-drawer-toggle',
          attrs: { type: 'button' },
        },
        [
          el('span', { text: `Other (${hidden.length})` }),
          el('span', { text: hiddenDrawerExpanded ? '▾' : '▸' }),
        ],
      );
      toggleBtn.addEventListener('click', () => {
        hiddenDrawerExpanded = !hiddenDrawerExpanded;
        lastModelListKey = '';
        rebuildModelList(latestState ?? state);
      });
      children.push(toggleBtn);
      if (hiddenDrawerExpanded) {
        for (const model of hidden) {
          children.push(buildRow(model));
        }
      }
    }

    modelList.replaceChildren(...children);
  };

  let draggingSlider = false;
  let dragPointerId: number | null = null;

  const rebuildStepsRowIfNeeded = (tiers: readonly EffortKey[]) => {
    const sig = tiers.join(',');
    if (sig === lastStepsSignature) return;
    lastStepsSignature = sig;
    stepButtons.clear();
    stepsRow.style.gridTemplateColumns = `repeat(${tiers.length}, 1fr)`;
    const buttons: HTMLButtonElement[] = [];
    for (const key of tiers) {
      const tier = EFFORT_TIERS[key];
      const stepBtn = el('button', {
        className: 'effort-step',
        text: tier.nativeLabel,
        attrs: { type: 'button' },
      });
      stepBtn.addEventListener('click', () => {
        const stateNow = latestState ?? initialState;
        const activeModel =
          PREVIEW_MODELS.find((m) => m.id === selectedPreviewModelId) ?? PREVIEW_MODELS[0];
        previewEffortMap[activeModel.id] = clampEffortForModel(activeModel, key);
        patchPreviewOnly(stateNow);
      });
      stepButtons.set(key, stepBtn);
      buttons.push(stepBtn);
    }
    stepsRow.replaceChildren(...buttons);
    sliderWrap.setAttribute('aria-valuemax', String(Math.max(0, tiers.length - 1)));
  };

  const patchSliderAndComposer = (state: WebviewStatePayload) => {
    const ma = state.config.modelAppearance;
    const activeModel =
      PREVIEW_MODELS.find((m) => m.id === selectedPreviewModelId) ?? PREVIEW_MODELS[0];
    const tiers = activeModel.supportedEfforts;
    rebuildStepsRowIfNeeded(tiers);

    const activeEffortKey = clampEffortForModel(
      activeModel,
      previewEffortMap[activeModel.id] ?? activeModel.defaultEffort,
    );
    previewEffortMap[activeModel.id] = activeEffortKey;
    const activeEffortTheme = getEffortTheme(activeEffortKey) ?? EFFORT_TIERS.high;
    const effortIndex = Math.max(0, tiers.indexOf(activeEffortKey));
    const snappedRatio = tiers.length <= 1 ? 0.5 : effortIndex / (tiers.length - 1);

    const animClass =
      !ma.enabled || ma.animationIntensity === 'off'
        ? 'anim-off'
        : ma.animationIntensity === 'subtle'
          ? 'anim-subtle'
          : 'anim-cosmic';
    const nextCardClass = `cosmic-preview ${animClass}${ma.enabled ? '' : ' disabled'}`;
    if (previewCard.className !== nextCardClass) {
      previewCard.className = nextCardClass;
    }

    effortHeaderValue.textContent = activeEffortTheme.displayLabel;
    effortHeaderValue.style.color =
      ma.enabled && ma.effortColorAccents ? activeEffortTheme.accent : '#e6ebf5';

    if (!draggingSlider) {
      sliderWrap.style.setProperty('--effort-ratio', snappedRatio.toFixed(4));
    }
    if (ma.enabled && ma.animatedEffortSlider) {
      fillEl.style.backgroundColor = '';
      fillEl.style.backgroundImage = `linear-gradient(90deg, ${activeEffortTheme.gradientStart}, ${activeEffortTheme.gradientEnd}, ${activeEffortTheme.accent}, ${activeEffortTheme.gradientEnd})`;
    } else {
      fillEl.style.backgroundImage = 'none';
      fillEl.style.backgroundColor =
        ma.enabled && ma.effortColorAccents ? activeEffortTheme.accent : '#6ba9ff';
    }

    const showStars = ma.enabled && ma.animatedEffortSlider && ma.animationIntensity !== 'off';
    starsLayer.style.display = showStars ? '' : 'none';

    thumbEl.style.boxShadow =
      ma.enabled && ma.animatedEffortSlider
        ? `0 0 10px ${activeEffortTheme.glow}, 0 0 3px #ffffff`
        : '0 0 3px rgba(255, 255, 255, 0.75)';

    sliderWrap.setAttribute('aria-valuemax', String(Math.max(0, tiers.length - 1)));
    sliderWrap.setAttribute('aria-valuenow', String(effortIndex));
    sliderWrap.setAttribute('aria-valuetext', activeEffortTheme.displayLabel);

    for (const [key, btn] of stepButtons.entries()) {
      const tier = EFFORT_TIERS[key];
      const isStepActive = key === activeEffortKey;
      btn.className = `effort-step${isStepActive ? ' active' : ''}`;
      btn.style.color =
        isStepActive && ma.enabled && ma.effortColorAccents ? tier.accent : '';
    }

    const composerKey = `${activeModel.id}|${ma.enabled}|${ma.elementBadges}|${ma.effortColorAccents}|${activeEffortTheme.accent}`;
    if (composerKey !== lastComposerLeftKey) {
      lastComposerLeftKey = composerKey;
      const composerLeftChildren: HTMLElement[] = [];
      const orbitalWrap = el('span', { className: 'model-icon-wrap' });
      orbitalWrap.appendChild(
        createOrbitalSvg(
          ma.enabled && ma.effortColorAccents ? activeEffortTheme.accent : '#78bfff',
        ),
      );
      composerLeftChildren.push(orbitalWrap);
      if (ma.enabled && ma.elementBadges) {
        const tile = createElementTile(activeModel.name);
        if (tile) composerLeftChildren.push(tile);
      }
      composerLeftChildren.push(el('span', { className: 'model-name', text: activeModel.name }));
      composerLeft.replaceChildren(...composerLeftChildren);
    }

    composerEffort.textContent = activeEffortTheme.displayLabel;
    composerEffort.style.color =
      ma.enabled && ma.effortColorAccents ? activeEffortTheme.accent : 'rgba(220, 227, 240, 0.8)';
  };

  const patchPreviewOnly = (state: WebviewStatePayload) => {
    const ma = state.config.modelAppearance;
    const modelListKey = JSON.stringify({
      selectedPreviewModelId,
      hiddenDrawerExpanded,
      efforts: previewEffortMap,
      enabled: ma.enabled,
      providerIcons: ma.providerIcons,
      elementBadges: ma.elementBadges,
      effortColorAccents: ma.effortColorAccents,
      animationIntensity: ma.animationIntensity,
      favorites: ma.favorites,
      hidden: ma.hidden,
    });
    if (modelListKey !== lastModelListKey) {
      lastModelListKey = modelListKey;
      rebuildModelList(state);
    }
    patchSliderAndComposer(state);
  };

  const updateEffortFromClientX = (clientX: number) => {
    const rect = sliderWrap.getBoundingClientRect();
    if (rect.width <= 0) return;
    const inset = 8;
    const usable = Math.max(1, rect.width - inset * 2);
    const ratio = Math.min(1, Math.max(0, (clientX - (rect.left + inset)) / usable));
    sliderWrap.style.setProperty('--effort-ratio', ratio.toFixed(4));

    const activeModel =
      PREVIEW_MODELS.find((m) => m.id === selectedPreviewModelId) ?? PREVIEW_MODELS[0];
    const tiers = activeModel.supportedEfforts;
    const idx = tiers.length <= 1 ? 0 : Math.round(ratio * (tiers.length - 1));
    const nextKey = tiers[idx];
    if (previewEffortMap[activeModel.id] !== nextKey) {
      previewEffortMap[activeModel.id] = nextKey;
      patchPreviewOnly(latestState ?? initialState);
    }
  };

  const endSliderDrag = () => {
    if (!draggingSlider) return;
    draggingSlider = false;
    sliderWrap.classList.remove('is-dragging');
    if (dragPointerId !== null) {
      try {
        if (sliderWrap.hasPointerCapture?.(dragPointerId)) {
          sliderWrap.releasePointerCapture?.(dragPointerId);
        }
      } catch {
        // Ignore if pointer capture already released
      }
      dragPointerId = null;
    }
    patchSliderAndComposer(latestState ?? initialState);
  };

  sliderWrap.addEventListener('pointerdown', (e: PointerEvent) => {
    e.preventDefault();
    draggingSlider = true;
    dragPointerId = e.pointerId;
    sliderWrap.classList.add('is-dragging');
    try {
      sliderWrap.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic PointerEvents without active pointer
    }
    updateEffortFromClientX(e.clientX);
  });
  sliderWrap.addEventListener('pointermove', (e: PointerEvent) => {
    if (!draggingSlider) return;
    updateEffortFromClientX(e.clientX);
  });
  sliderWrap.addEventListener('pointerup', endSliderDrag);
  sliderWrap.addEventListener('pointercancel', endSliderDrag);
  sliderWrap.addEventListener('lostpointercapture', endSliderDrag);

  sliderWrap.addEventListener('keydown', (e: KeyboardEvent) => {
    const activeModel =
      PREVIEW_MODELS.find((m) => m.id === selectedPreviewModelId) ?? PREVIEW_MODELS[0];
    const tiers = activeModel.supportedEfforts;
    const currentKey = clampEffortForModel(
      activeModel,
      previewEffortMap[activeModel.id] ?? activeModel.defaultEffort,
    );
    const effortIndex = Math.max(0, tiers.indexOf(currentKey));
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      nextIdx = Math.min(tiers.length - 1, effortIndex + 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      nextIdx = Math.max(0, effortIndex - 1);
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = tiers.length - 1;
    }
    if (nextIdx !== null) {
      e.preventDefault();
      previewEffortMap[activeModel.id] = tiers[nextIdx];
      patchPreviewOnly(latestState ?? initialState);
    }
  });

  const patchUsageCard = (state: WebviewStatePayload) => {
    const ma = state.config.modelAppearance;
    const liveGroups =
      state.quota?.available && state.quota.summary && state.quota.summary.groups.length > 0
        ? state.quota.summary.groups
        : null;

    const usageRowsData: Array<{ group: string; bucket: NormalizedQuotaBucket }> = [];
    if (liveGroups) {
      for (const group of liveGroups) {
        for (const bucket of group.buckets) {
          usageRowsData.push({ group: group.displayName, bucket });
        }
      }
    }
    const isLiveQuota = usageRowsData.length > 0;
    const displayRows = isLiveQuota ? usageRowsData : SAMPLE_QUOTA_BUCKETS;

    usageBadge.className = `usage-badge ${isLiveQuota ? 'live' : 'sample'}`;
    usageBadge.textContent = isLiveQuota
      ? `Live · PID ${state.quota?.pid ?? '?'}`
      : 'Sample Preview — LS offline';

    const sig = JSON.stringify({
      rings: ma.enabled && ma.usageRings,
      rows: displayRows,
    });
    if (sig === lastUsageSignature) return;
    lastUsageSignature = sig;

    const rowEls: HTMLElement[] = [];
    for (const item of displayRows) {
      const b = item.bucket;
      const leftParts: HTMLElement[] = [];
      if (ma.enabled && ma.usageRings) {
        const ringWrap = el('span', { className: 'usage-left' });
        ringWrap.appendChild(createUsageRingSvg(b.percentLeft, b.color));
        leftParts.push(ringWrap);
      }
      const metaChildren: HTMLElement[] = [
        el('span', { className: 'usage-title', text: b.label }),
      ];
      if (item.group) {
        metaChildren.push(el('span', { className: 'usage-sub', text: item.group }));
      }
      leftParts.push(el('div', { className: 'usage-meta' }, metaChildren));

      const pctEl = el('span', { className: 'usage-pct', text: `${b.percentLeft}%` });
      pctEl.style.color = b.color;
      const resetEl = el('span', {
        className: 'usage-reset',
        text: b.resetText ? `Resets in ${b.resetText}` : 'Reset pending',
      });

      rowEls.push(
        el('div', { className: 'usage-row' }, [
          el('div', { className: 'usage-left' }, leftParts),
          el('div', { className: 'usage-right' }, [pctEl, resetEl]),
        ]),
      );
    }
    usageList.replaceChildren(...rowEls);
  };

  const patchControls = (ma: ModelAppearanceConfig) => {
    masterCb.checked = ma.enabled;
    for (const [id, btn] of intensityButtons.entries()) {
      btn.className = `seg-btn${ma.animationIntensity === id ? ' active' : ''}`;
    }
    for (const [key, cb] of toggleCheckboxes.entries()) {
      cb.checked = ma[key];
    }
  };

  const patchModels = (state: WebviewStatePayload) => {
    patchPreviewOnly(state);
    patchUsageCard(state);
    patchControls(state.config.modelAppearance);
    cdpBanner.patch(state.cdpHealth);
  };

  patchModels(initialState);

  return {
    element: container,
    patch: (state) => {
      patchModels(state);
    },
  };
}

function mountAgentTab(initialState: WebviewStatePayload): MountedTab {
  const container = el('div');

  const refreshBtn = el('button', {
    className: 'btn btn-secondary',
    text: 'Refresh',
    attrs: { type: 'button' },
  });
  refreshBtn.addEventListener('click', () => {
    vscodeApi.postMessage({ type: 'refreshUtilities' });
  });

  const meterFill = el('div', { className: 'meter-fill' });
  const meterTrack = el('div', { className: 'meter-track' }, [meterFill]);
  const budgetDetailsEl = el('div', { className: 'muted' });
  const budgetStatusEl = el('div', { className: 'muted' });

  const budgetSection = el('div', { className: 'section' }, [
    el('div', { className: 'row-between' }, [
      el('div', { className: 'section-title', text: 'Context Budget' }),
      refreshBtn,
    ]),
    meterTrack,
    budgetDetailsEl,
    budgetStatusEl,
  ]);
  container.appendChild(budgetSection);

  const modelNameEl = el('div');
  const conversationInfoEl = el('div', { className: 'muted' });
  const modelSection = el('div', { className: 'section' }, [
    el('div', { className: 'section-title', text: 'Model & Conversation' }),
    modelNameEl,
    conversationInfoEl,
  ]);
  container.appendChild(modelSection);

  const swarmBodyEl = el('div', { className: 'section' });
  container.appendChild(swarmBodyEl);

  const pollCb = el('input', { attrs: { type: 'checkbox' } });
  const mirrorCb = el('input', { attrs: { type: 'checkbox' } });

  const sendToggleUpdate = () => {
    vscodeApi.postMessage({
      type: 'updateUtilitiesToggles',
      contextBudgetEnabled: pollCb.checked,
      mirrorInJetski: mirrorCb.checked,
    });
  };
  pollCb.addEventListener('change', sendToggleUpdate);
  mirrorCb.addEventListener('change', sendToggleUpdate);

  const togglesSection = el('div', { className: 'section' }, [
    el('div', { className: 'section-title', text: 'Telemetry Options' }),
    el('label', { className: 'check' }, [
      pollCb,
      el('span', { text: 'Enable Context Budget polling' }),
    ]),
    el('label', { className: 'check' }, [
      mirrorCb,
      el('span', { text: 'Mirror utilities in Jetski window (CDP)' }),
    ]),
  ]);
  container.appendChild(togglesSection);

  let lastSwarmJson = '';

  const patch = (state: WebviewStatePayload) => {
    const { budget, conversation, swarm, sourceFile, pollingPaused } = state.utilities;
    const pct = budget ? Math.min(100, Math.max(0, budget.percent)) : 0;
    meterFill.style.width = `${pct.toFixed(1)}%`;
    meterFill.style.backgroundColor = budget?.color ?? '#6ba9ff';

    budgetDetailsEl.textContent = budget
      ? `${budget.effectiveTokens.toLocaleString()} / ${budget.ceiling.toLocaleString()} tokens (${budget.percent.toFixed(1)}%) · κ=${budget.kappa.toFixed(2)} · Compaction @ ${budget.compactionThreshold.toLocaleString()}`
      : 'No transcript telemetry available yet.';

    budgetStatusEl.textContent = budget?.nearCompaction
      ? 'Warning: Effective context is at or above the compaction threshold.'
      : `Status: ${budget ? budget.level.toUpperCase() : 'IDLE'}${pollingPaused ? ' (paused while unfocused)' : ''}`;

    modelNameEl.textContent = budget?.model
      ? `${budget.model.displayName}${budget.model.effort ? ` (${budget.model.effort})` : ''}`
      : 'No active model detected';

    conversationInfoEl.textContent = conversation
      ? `Conversation: ${conversation.title || conversation.conversationId} (${sourceFile ?? conversation.source})`
      : 'No workspace conversation resolved.';

    const swarmJson = JSON.stringify(swarm ?? null);
    if (swarmJson !== lastSwarmJson) {
      lastSwarmJson = swarmJson;
      const children: HTMLElement[] = [
        el('div', { className: 'section-title', text: 'Active Swarm' }),
      ];
      if (!swarm || !swarm.isSwarm) {
        children.push(
          el('div', { className: 'muted', text: 'No active swarm for the current conversation.' }),
        );
      } else {
        children.push(
          el('div', {
            text: `${swarm.title || swarm.swarmId || 'Swarm'} · Board #${swarm.latestBoardSeq}`,
          }),
        );
        if (swarm.goal) {
          children.push(el('div', { className: 'muted', text: swarm.goal }));
        }
        const table = el('table');
        const thead = el('thead', undefined, [
          el('tr', undefined, [
            el('th', { text: 'Member' }),
            el('th', { text: 'Role' }),
            el('th', { text: 'State' }),
            el('th', { text: 'Model' }),
          ]),
        ]);
        const tbody = el('tbody');
        for (const member of swarm.members) {
          tbody.appendChild(
            el('tr', undefined, [
              el('td', { text: member.name }),
              el('td', { text: member.role }),
              el('td', { text: member.state }),
              el('td', { text: member.model ?? '-' }),
            ]),
          );
        }
        table.replaceChildren(thead, tbody);
        children.push(table);
      }
      swarmBodyEl.replaceChildren(...children);
    }

    pollCb.checked = state.config.utilities.contextBudget.enabled;
    mirrorCb.checked = state.config.utilities.mirrorInJetski;
  };

  patch(initialState);

  return {
    element: container,
    patch: (state) => {
      patch(state);
    },
  };
}

function render(forceTabMount = false): void {
  const root = document.getElementById('app');
  if (!root) return;

  if (!latestState) {
    mountedTab = null;
    activePatcher = null;
    headerBadgeEl = null;
    tabBodyHostEl = null;
    tabButtonMap.clear();
    root.replaceChildren(
      el('div', { className: 'muted', text: 'Loading Antigravity IDE Appearance...' }),
    );
    return;
  }

  const changes = syncDraftsFromState(latestState);

  if (!headerBadgeEl || !tabBodyHostEl) {
    headerBadgeEl = el('span', { className: 'badge native', text: 'Native' });
    const header = el('div', { className: 'header' }, [
      el('div', { className: 'title', text: 'Appearance Control Center' }),
      headerBadgeEl,
    ]);

    const tabDefs: Array<{ id: TabId; label: string }> = [
      { id: 'identity', label: 'Project Identity' },
      { id: 'chrome', label: 'Chrome & Sidebar' },
      { id: 'models', label: 'Models' },
      { id: 'agent', label: 'Agent & Context' },
    ];

    tabButtonMap.clear();
    const tabBar = el('div', { className: 'tabs' });
    for (const tab of tabDefs) {
      const btn = el('button', {
        className: `tab-btn${activeTab === tab.id ? ' active' : ''}`,
        text: tab.label,
        attrs: { type: 'button' },
      });
      btn.addEventListener('click', () => {
        if (activeTab !== tab.id) {
          activeTab = tab.id;
          render(true);
        }
      });
      tabButtonMap.set(tab.id, btn);
      tabBar.appendChild(btn);
    }

    tabBodyHostEl = el('div');
    root.replaceChildren(header, tabBar, tabBodyHostEl);
  }

  applyHeaderCdpBadge(headerBadgeEl, latestState.cdpHealth);
  for (const [id, btn] of tabButtonMap.entries()) {
    btn.classList.toggle('active', activeTab === id);
  }

  if (forceTabMount || mountedTab !== activeTab || !activePatcher) {
    let mounted: MountedTab;
    if (activeTab === 'identity') {
      mounted = mountIdentityTab(latestState);
    } else if (activeTab === 'chrome') {
      mounted = mountChromeTab(latestState);
    } else if (activeTab === 'models') {
      mounted = mountModelsTab(latestState);
    } else {
      mounted = mountAgentTab(latestState);
    }
    tabBodyHostEl.replaceChildren(mounted.element);
    mountedTab = activeTab;
    activePatcher = (state) => mounted.patch(state, changes);
  } else {
    activePatcher(latestState);
  }
}

window.addEventListener('message', (event: MessageEvent<ExtensionToWebviewMessage>) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'state') {
    latestState = msg.payload;
    render(false);
  } else if (msg.type === 'selectTab') {
    if (activeTab !== msg.tab) {
      activeTab = msg.tab;
      render(true);
    }
  }
});

render(true);
vscodeApi.postMessage({ type: 'ready' });
