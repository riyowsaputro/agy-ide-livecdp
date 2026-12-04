'use strict';

const VERSION = 3;
const GLOBAL_KEY = '__AGIDE_MODEL_APPEARANCE__';
const STYLE_ATTR = 'data-agide-appearance';
const STYLE_VALUE = 'model-appearance';
const UI_ATTR = 'data-agide-model-ui';
const BRIDGE_ATTR = 'data-agide-effort-bridge';
const INTENSITY_ATTR = 'data-agide-animation-intensity';
const SVG_NS = 'http://www.w3.org/2000/svg';
const STOP_INSET_PX = 8;

const ELEMENT_BADGES = {
  Hydrogen: { number: '1', symbol: 'H', color: '#78bfff', subtitle: 'Fast everyday tasks' },
  Carbon: { number: '6', symbol: 'C', color: '#e4ae64', subtitle: 'Long, demanding projects' },
  Neon: { number: '10', symbol: 'Ne', color: '#50c5b4', subtitle: 'Deep reasoning with fast turnaround' },
  Argon: { number: '18', symbol: 'Ar', color: '#b796ee', subtitle: 'Complex engineering workflows' },
};

const GEMINI_ELEMENT_RE = /^Gemini 4 (Hydrogen|Argon|Neon|Carbon)(?:$|\s*\()/i;
const EFFORT_SUFFIX_RE = /^(.*?)\s*\((low|medium|high|xhigh|max)(?:\s+thinking)?\)\s*$/i;
const EFFORT_TAIL_RE = /^(.*?)\s+(Extra High|Extra|Medium|High|Low|Max)(?:\s*[·•|/,-]?\s*\d+[KMGT]\+?)?$/i;
const NATIVE_EFFORT_WITH_CTX_RE = /^\(?\s*(Extra High|Extra|Medium|High|Low|Max)\s*\)?(?:\s*(?:[·•|/,-]|\s)\s*\d+[KMGT]\+?|\s*\(\s*\d+[KMGT]\+?\s*\))?$/i;
const EFFORT_KEY_RE = /^[a-z][a-z0-9_-]{0,31}$/;

const EFFORT_TIERS = {
  low: {
    key: 'low',
    nativeLabel: 'Low',
    displayLabel: 'Low',
    accent: '#38bdf8',
    gradientStart: '#0c4a6e',
    gradientEnd: '#38bdf8',
    glow: 'rgba(56,189,248,0.55)',
  },
  medium: {
    key: 'medium',
    nativeLabel: 'Medium',
    displayLabel: 'Medium',
    accent: '#6ba9ff',
    gradientStart: '#1e3a8a',
    gradientEnd: '#60a5fa',
    glow: 'rgba(107,169,255,0.55)',
  },
  high: {
    key: 'high',
    nativeLabel: 'High',
    displayLabel: 'High',
    accent: '#a78bfa',
    gradientStart: '#3b0764',
    gradientEnd: '#8b5cf6',
    glow: 'rgba(167,139,250,0.6)',
  },
  xhigh: {
    key: 'xhigh',
    nativeLabel: 'Extra',
    displayLabel: 'Extra High',
    accent: '#c084fc',
    gradientStart: '#3b0764',
    gradientEnd: '#c084fc',
    glow: 'rgba(192,132,252,0.75)',
  },
  max: {
    key: 'max',
    nativeLabel: 'Max',
    displayLabel: 'Max',
    accent: '#fb7185',
    gradientStart: '#4c0519',
    gradientEnd: '#fb7185',
    glow: 'rgba(251,113,133,0.7)',
  },
};

const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'];

// 16 deterministic star seeds for the cosmic slider fill overlay.
const STAR_SEEDS = [
  { x: 6, y: 26, size: 2.0, dur: 2.2, delay: 0.1, dx: 5, dy: -2 },
  { x: 13, y: 68, size: 1.5, dur: 2.9, delay: 0.5, dx: 4, dy: 2 },
  { x: 20, y: 38, size: 2.5, dur: 1.9, delay: 0.9, dx: 6, dy: -1 },
  { x: 27, y: 74, size: 1.5, dur: 3.1, delay: 0.3, dx: 3, dy: 1 },
  { x: 34, y: 24, size: 2.0, dur: 2.5, delay: 1.2, dx: 5, dy: 2 },
  { x: 41, y: 58, size: 2.5, dur: 2.0, delay: 0.7, dx: 4, dy: -2 },
  { x: 48, y: 32, size: 1.5, dur: 2.8, delay: 1.4, dx: 6, dy: 1 },
  { x: 54, y: 72, size: 2.0, dur: 2.3, delay: 0.2, dx: 4, dy: -1 },
  { x: 61, y: 22, size: 2.5, dur: 1.8, delay: 1.0, dx: 5, dy: 2 },
  { x: 68, y: 60, size: 1.5, dur: 3.0, delay: 0.6, dx: 3, dy: -2 },
  { x: 74, y: 40, size: 2.0, dur: 2.4, delay: 1.3, dx: 6, dy: 1 },
  { x: 80, y: 76, size: 2.0, dur: 2.7, delay: 0.4, dx: 4, dy: -1 },
  { x: 85, y: 28, size: 2.5, dur: 2.1, delay: 0.8, dx: 5, dy: 2 },
  { x: 90, y: 54, size: 1.5, dur: 2.6, delay: 1.1, dx: 3, dy: -2 },
  { x: 94, y: 36, size: 2.0, dur: 2.0, delay: 1.5, dx: 4, dy: 1 },
  { x: 97, y: 66, size: 1.5, dur: 3.2, delay: 0.25, dx: 3, dy: -1 },
];

function detectProvider(modelName) {
  if (typeof modelName !== 'string') return 'other';
  if (/^\s*(?:Claude|Anthropic)\b/i.test(modelName)) return 'anthropic';
  if (/^\s*(?:Gemini|Google|Orchestrator)\b/i.test(modelName)) return 'google';
  if (/^\s*(?:GPT|OpenAI|o[134](?:\b|-))/i.test(modelName)) return 'openai';
  return 'other';
}

function getElementBadge(modelName) {
  if (typeof modelName !== 'string') return null;
  const match = modelName.trim().match(GEMINI_ELEMENT_RE);
  if (!match) return null;
  const key = match[1][0].toUpperCase() + match[1].slice(1).toLowerCase();
  return ELEMENT_BADGES[key] || null;
}

function normalizeEffortKey(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned === 'extra' || cleaned === 'extra high' || cleaned === 'extra_high' || cleaned === 'extra-high') {
    return 'xhigh';
  }
  if (Object.prototype.hasOwnProperty.call(EFFORT_TIERS, cleaned)) return cleaned;
  return null;
}

function getEffortTheme(effortKey) {
  const normalized = normalizeEffortKey(effortKey);
  if (normalized && EFFORT_TIERS[normalized]) {
    return EFFORT_TIERS[normalized];
  }
  return null;
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function ratioFromClientX(clientX, rect) {
  if (!rect || !Number.isFinite(rect.width) || rect.width <= 0 || !Number.isFinite(clientX)) {
    return 0.5;
  }
  const usable = Math.max(1, rect.width - STOP_INSET_PX * 2);
  return clamp((clientX - (rect.left + STOP_INSET_PX)) / usable, 0, 1);
}

function idxFromRatio(ratio, len) {
  if (!Number.isFinite(len) || len <= 1) return 0;
  return Math.round(clamp(Number(ratio) || 0, 0, 1) * (len - 1));
}

function ratioForIndex(idx, len) {
  if (!Number.isFinite(len) || len <= 1) return 0.5;
  return clamp((Number(idx) || 0) / (len - 1), 0, 1);
}

function normalizeBaseSlug(raw) {
  return String(raw || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function parseModelLabelParts(rawLabel) {
  const raw = typeof rawLabel === 'string' ? rawLabel.trim() : '';
  if (!raw) return { base: '', effort: null };
  const parenMatch = raw.match(EFFORT_SUFFIX_RE);
  if (parenMatch) {
    return {
      base: parenMatch[1].trim(),
      effort: normalizeEffortKey(parenMatch[2]),
    };
  }
  const tailMatch = raw.match(EFFORT_TAIL_RE);
  if (tailMatch) {
    return {
      base: tailMatch[1].trim(),
      effort: normalizeEffortKey(tailMatch[2]),
    };
  }
  return { base: raw, effort: null };
}

function isNativeEffortSpanText(raw) {
  if (typeof raw !== 'string') return false;
  const cleaned = raw.trim();
  if (!cleaned) return false;
  if (normalizeEffortKey(cleaned)) return true;
  return NATIVE_EFFORT_WITH_CTX_RE.test(cleaned);
}

function textEndsWithEffort(text, effortKey) {
  if (typeof text !== 'string' || !effortKey) return false;
  const m = text.trim().match(/(?:^|\s)(Extra High|Extra|Medium|High|Low|Max)(?:\s*[·•|/,-]?\s*\d+[KMGT]\+?)?$/i);
  return Boolean(m && normalizeEffortKey(m[1]) === effortKey);
}

function findReactFiber(node) {
  if (!node || typeof node !== 'object') return null;
  const fiberKey = Object.keys(node).find((k) => k.startsWith('__reactFiber$'));
  return fiberKey ? node[fiberKey] : null;
}

function isModelSelectorCtxObj(obj) {
  return Boolean(
    obj &&
      typeof obj === 'object' &&
      'selectedModel' in obj &&
      Array.isArray(obj.modelOptions) &&
      obj.effortIndex &&
      typeof obj.effortIndex.get === 'function'
  );
}

function findOptionByValue(options, val) {
  if (!Array.isArray(options) || val === undefined || val === null) {
    return typeof val === 'object' && val !== null ? val : null;
  }
  const targetVal = typeof val === 'object' ? val.value : val;
  if (targetVal === undefined || targetVal === null) {
    return typeof val === 'object' ? val : null;
  }
  return options.find((o) => o && o.value === targetVal) || (typeof val === 'object' ? val : null);
}

function getOptionParts(opt) {
  if (!opt || typeof opt !== 'object') return { base: '', effort: null };
  const rawLabel = String(opt.label || opt.name || opt.displayName || '').trim();
  const parsed = parseModelLabelParts(rawLabel);
  const effort = normalizeEffortKey(opt.effort || opt.thinkingEffort || parsed.effort);
  const base = String(opt.base || opt.baseModel || parsed.base || rawLabel).trim();
  return { base, effort };
}

function readTriggerSelectionText(trigger) {
  if (!trigger) return '';
  const aria = trigger.getAttribute?.('aria-label') || '';
  const ariaMatch = aria.match(/current:\s*(.+)$/i);
  return (ariaMatch ? ariaMatch[1] : String(trigger.textContent || '')).trim();
}

function collectEffortEntries(effortIndex, targetOpt, targetBase, modelOptions) {
  const optionByTier = new Map();
  let matchedEffort = null;
  if (!effortIndex || typeof effortIndex.entries !== 'function') {
    return { optionByTier, matchedEffort };
  }

  let matchedMap = null;
  const targetVal = targetOpt && targetOpt.value !== undefined ? targetOpt.value : null;

  if (targetVal !== null) {
    for (const [, inner] of effortIndex.entries()) {
      if (!inner || typeof inner.entries !== 'function') continue;
      for (const [rawKey, entry] of inner.entries()) {
        const entryVal = typeof entry === 'object' && entry !== null ? entry.value : entry;
        if (entryVal === targetVal) {
          matchedMap = inner;
          matchedEffort = normalizeEffortKey(rawKey);
          break;
        }
      }
      if (matchedMap) break;
    }
  }

  if (!matchedMap && targetBase) {
    const targetSlug = normalizeBaseSlug(targetBase);
    for (const [slugKey, inner] of effortIndex.entries()) {
      if (!inner || typeof inner.entries !== 'function') continue;
      if (normalizeBaseSlug(slugKey) === targetSlug) {
        matchedMap = inner;
        break;
      }
    }
  }

  if (matchedMap) {
    for (const [rawKey, entry] of matchedMap.entries()) {
      const tierKey = normalizeEffortKey(rawKey);
      if (!tierKey || !EFFORT_ORDER.includes(tierKey)) continue;
      const opt = typeof entry === 'object' && entry !== null ? entry : findOptionByValue(modelOptions, entry);
      if (opt) optionByTier.set(tierKey, opt);
    }
  }

  return { optionByTier, matchedEffort };
}

function resolveModelSelectorContext(trigger) {
  const startFiber = findReactFiber(trigger);
  if (!startFiber) return null;

  let cursor = startFiber;
  let hops = 0;
  let ctx = null;
  let ctxHop = -1;
  const setterCandidates = [];

  while (cursor && hops < 60) {
    const props = cursor.memoizedProps;
    if (!ctx && props && typeof props === 'object') {
      if (isModelSelectorCtxObj(props.value)) {
        ctx = props.value;
        ctxHop = hops;
      } else if (isModelSelectorCtxObj(props)) {
        ctx = props;
        ctxHop = hops;
      }
    }
    if (props && typeof props === 'object' && typeof props.setSelectedModel === 'function') {
      setterCandidates.push({ fn: props.setSelectedModel, hop: hops });
    }
    cursor = cursor.return;
    hops += 1;
  }

  if (!ctx) return null;

  let liveSetSelectedModel = null;
  for (const cand of setterCandidates) {
    if (cand.hop > ctxHop && cand.fn !== ctx.setSelectedModel) {
      liveSetSelectedModel = cand.fn;
      break;
    }
  }
  if (!liveSetSelectedModel) {
    for (const cand of setterCandidates) {
      if (cand.fn !== ctx.setSelectedModel) {
        liveSetSelectedModel = cand.fn;
        break;
      }
    }
  }
  if (!liveSetSelectedModel && typeof ctx.setSelectedModel === 'function') {
    liveSetSelectedModel = ctx.setSelectedModel;
  }

  const selectedOpt = findOptionByValue(ctx.modelOptions, ctx.selectedModel);
  const selectedParts = getOptionParts(selectedOpt);
  const triggerParsed = parseModelLabelParts(readTriggerSelectionText(trigger));
  const selectedLabel = String(selectedOpt?.label || selectedOpt?.name || selectedOpt?.displayName || '');

  const isOrchestrator = Boolean(
    ctx.orchestratorPick &&
      ctx.orchestratorPick.model !== undefined &&
      ctx.orchestratorPick.model !== null &&
      typeof ctx.orchestratorPick.select === 'function' &&
      Array.isArray(ctx.orchestratorPlanners) &&
      (/^\s*Orchestrator\b/i.test(selectedLabel) ||
        /^\s*Orchestrator\b/i.test(triggerParsed.base) ||
        selectedOpt?.isOrchestrator === true)
  );

  if (isOrchestrator) {
    const plannerOpt =
      findOptionByValue(ctx.orchestratorPlanners, ctx.orchestratorPick.model) ||
      findOptionByValue(ctx.modelOptions, ctx.orchestratorPick.model);
    const plannerParts = getOptionParts(plannerOpt);
    const fallbackBase = triggerParsed.base.replace(/^\s*Orchestrator\s*/i, '').trim();
    const base = plannerParts.base || fallbackBase;
    const baseSlug = normalizeBaseSlug(base);

    const optionByTier = new Map();
    if (baseSlug) {
      for (const p of ctx.orchestratorPlanners) {
        if (!p || typeof p !== 'object') continue;
        const parts = getOptionParts(p);
        if (parts.effort && EFFORT_ORDER.includes(parts.effort) && normalizeBaseSlug(parts.base) === baseSlug) {
          optionByTier.set(parts.effort, p);
        }
      }
    }
    if (optionByTier.size === 0) {
      const fromIndex = collectEffortEntries(ctx.effortIndex, plannerOpt, base, ctx.orchestratorPlanners);
      for (const [k, v] of fromIndex.optionByTier.entries()) {
        optionByTier.set(k, v);
      }
    }

    const tiers = Array.from(optionByTier.keys()).sort(
      (a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b)
    );
    const activeEffort =
      plannerParts.effort ||
      triggerParsed.effort ||
      (tiers.includes('medium') ? 'medium' : tiers[0] || null);

    return {
      source: 'fiber',
      isOrchestrator: true,
      base,
      tiers,
      activeEffort,
      optionByTier,
      ctx,
      liveSetSelectedModel,
      commit(tierKey) {
        const targetOpt = optionByTier.get(tierKey);
        if (!targetOpt) return false;
        ctx.orchestratorPick.select(targetOpt.value !== undefined ? targetOpt.value : targetOpt);
        return true;
      },
    };
  }

  const base = selectedParts.base || triggerParsed.base;
  const baseSlug = normalizeBaseSlug(base);
  const { optionByTier, matchedEffort } = collectEffortEntries(
    ctx.effortIndex,
    selectedOpt,
    base,
    ctx.modelOptions
  );

  if (optionByTier.size === 0 && baseSlug) {
    for (const opt of ctx.modelOptions) {
      if (!opt || typeof opt !== 'object') continue;
      const parts = getOptionParts(opt);
      if (parts.effort && EFFORT_ORDER.includes(parts.effort) && normalizeBaseSlug(parts.base) === baseSlug) {
        optionByTier.set(parts.effort, opt);
      }
    }
  }

  const tiers = Array.from(optionByTier.keys()).sort(
    (a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b)
  );
  const activeEffort =
    matchedEffort ||
    selectedParts.effort ||
    triggerParsed.effort ||
    (tiers.includes('medium') ? 'medium' : tiers[0] || null);

  return {
    source: 'fiber',
    isOrchestrator: false,
    base,
    tiers,
    activeEffort,
    optionByTier,
    ctx,
    liveSetSelectedModel,
    commit(tierKey) {
      const targetOpt = optionByTier.get(tierKey);
      if (!targetOpt || typeof liveSetSelectedModel !== 'function') return false;
      liveSetSelectedModel(targetOpt);
      return true;
    },
  };
}

function getQuotaRingColor(percentLeft) {
  if (percentLeft < 10) return '#ed6a68';
  if (percentLeft < 30) return '#d8a548';
  return '#66a34f';
}

function parseResetTimeMs(resetTime) {
  if (typeof resetTime === 'string') {
    if (!resetTime.trim()) return null;
    const ms = Date.parse(resetTime);
    return Number.isFinite(ms) ? ms : null;
  }
  if (resetTime && typeof resetTime === 'object') {
    const rawSec = resetTime.seconds;
    if (rawSec === undefined || rawSec === null) return null;
    const sec =
      typeof rawSec === 'bigint'
        ? Number(rawSec)
        : typeof rawSec === 'string'
          ? (rawSec.trim() ? Number(rawSec) : NaN)
          : typeof rawSec === 'number'
            ? rawSec
            : NaN;
    if (!Number.isFinite(sec)) return null;
    const nanos =
      typeof resetTime.nanos === 'number' && Number.isFinite(resetTime.nanos)
        ? resetTime.nanos
        : 0;
    const ms = sec * 1000 + nanos / 1_000_000;
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function formatResetCountdown(resetTime, nowMs = Date.now()) {
  const targetMs = parseResetTimeMs(resetTime);
  if (targetMs === null || !Number.isFinite(nowMs)) return '';
  const totalMins = Math.max(1, Math.ceil((targetMs - nowMs) / 60_000));
  if (totalMins >= 24 * 60) {
    const days = Math.floor(totalMins / (24 * 60));
    const hours = Math.floor((totalMins % (24 * 60)) / 60);
    return `${days}d ${hours}h`;
  }
  if (totalMins >= 60) {
    const hours = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    return `${hours}h ${mins}m`;
  }
  return `${totalMins}m`;
}

const WINDOW_LABELS = {
  weekly: 'Weekly limit',
  '5h': '5h limit',
  daily: 'Daily limit',
};

function detectBucketWindow(bucket, bucketId) {
  const candidates = [
    typeof bucket.window === 'string' ? bucket.window : '',
    bucketId,
    typeof bucket.label === 'string' ? bucket.label : '',
  ];
  for (const raw of candidates) {
    const lower = raw.trim().toLowerCase();
    if (!lower) continue;
    if (lower === 'weekly' || lower.includes('weekly') || lower.includes('week') || lower.includes('7d')) {
      return 'weekly';
    }
    if (
      lower === '5h' ||
      lower.includes('5h') ||
      lower.includes('5_h') ||
      lower.includes('5-hour') ||
      lower.includes('5 hour') ||
      lower.includes('five_hour')
    ) {
      return '5h';
    }
    if (lower === 'daily' || lower.includes('daily') || lower.includes('24h') || lower.includes('day')) {
      return 'daily';
    }
  }
  if (typeof bucket.window === 'string' && bucket.window.trim()) {
    return bucket.window.trim();
  }
  return 'other';
}

function extractRemainingFraction(bucket) {
  let fraction = 0;
  if (typeof bucket.remainingFraction === 'number' && Number.isFinite(bucket.remainingFraction)) {
    fraction = bucket.remainingFraction;
  } else if (bucket.remaining && typeof bucket.remaining === 'object') {
    const rem = bucket.remaining;
    if (rem.case === 'remainingFraction' && typeof rem.value === 'number' && Number.isFinite(rem.value)) {
      fraction = rem.value;
    } else if (rem.case === 'isExhausted' || rem.case === 'exhausted') {
      fraction = 0;
    }
  } else if (bucket.isExhausted === true) {
    fraction = 0;
  }
  return Math.min(1, Math.max(0, fraction));
}

function normalizeQuotaSummary(raw, nowMs = Date.now()) {
  const fetchedAt = Number.isFinite(nowMs) ? nowMs : Date.now();
  if (!raw || typeof raw !== 'object') {
    return { fetchedAt, groups: [] };
  }

  const rawGroups = Array.isArray(raw.groups)
    ? raw.groups
    : Array.isArray(raw.response?.groups)
      ? raw.response.groups
      : [];

  const groups = [];
  for (const g of rawGroups) {
    if (!g || typeof g !== 'object') continue;
    const displayName =
      typeof g.displayName === 'string'
        ? g.displayName
        : typeof g.name === 'string'
          ? g.name
          : '';
    const rawBuckets = Array.isArray(g.buckets) ? g.buckets : [];
    const buckets = [];

    for (const b of rawBuckets) {
      if (!b || typeof b !== 'object') continue;
      const bucketId =
        typeof b.bucketId === 'string'
          ? b.bucketId
          : typeof b.id === 'string'
            ? b.id
            : '';
      const windowKey = detectBucketWindow(b, bucketId);
      const label =
        WINDOW_LABELS[windowKey] ??
        (typeof b.label === 'string' && b.label.trim()
          ? b.label.trim()
          : bucketId || 'Quota limit');
      const remainingFraction = extractRemainingFraction(b);
      const percentLeft = Math.round(remainingFraction * 100);
      const color = getQuotaRingColor(percentLeft);

      const resetInput = b.resetTime ?? b.resetTimeIso;
      const resetMs = parseResetTimeMs(resetInput);
      const resetTimeIso = resetMs !== null ? new Date(resetMs).toISOString() : '';
      const resetText = formatResetCountdown(resetInput, fetchedAt);

      buckets.push({
        bucketId,
        label,
        window: windowKey,
        remainingFraction,
        percentLeft,
        color,
        resetTimeIso,
        resetText,
      });
    }

    groups.push({ displayName, buckets });
  }

  return {
    fetchedAt,
    groups,
  };
}

function normalizeModelAppearanceConfig(payload) {
  const raw = payload && typeof payload === 'object' ? payload.modelAppearance : null;
  const cfg = raw && typeof raw === 'object' ? raw : {};
  const intensity =
    cfg.animationIntensity === 'off' || cfg.animationIntensity === 'subtle' || cfg.animationIntensity === 'cosmic'
      ? cfg.animationIntensity
      : 'cosmic';

  return {
    enabled: cfg.enabled !== false,
    elementBadges: cfg.elementBadges !== false,
    providerIcons: cfg.providerIcons !== false,
    effortColorAccents: cfg.effortColorAccents !== false,
    animatedEffortSlider: cfg.animatedEffortSlider !== false,
    usageRings: cfg.usageRings !== false,
    animationIntensity: intensity,
    favorites: Array.isArray(cfg.favorites) ? cfg.favorites.filter((x) => typeof x === 'string') : [],
    hidden: Array.isArray(cfg.hidden) ? cfg.hidden.filter((x) => typeof x === 'string') : [],
    modelOrder: Array.isArray(cfg.modelOrder) ? cfg.modelOrder.filter((x) => typeof x === 'string') : [],
  };
}

function buildModelAppearanceCss(cfg) {
  const safeCfg = cfg || normalizeModelAppearanceConfig({});
  if (!safeCfg.enabled) return '';

  const intensity = safeCfg.animationIntensity || 'cosmic';
  const lines = [
    '/* Antigravity IDE Appearance: model-appearance v3 */',
    '@keyframes agide-nebula-flow {',
    '  0% { background-position: 0% 50%; }',
    '  50% { background-position: 100% 50%; }',
    '  100% { background-position: 0% 50%; }',
    '}',
    '@keyframes agide-star-twinkle {',
    '  0%, 100% { opacity: 0.25; transform: scale(0.75); }',
    '  50% { opacity: 1; transform: scale(1.25); }',
    '}',
    '@keyframes agide-star-drift {',
    '  0% { transform: translate3d(0, 0, 0); }',
    '  50% { transform: translate3d(var(--agide-dx, 4px), var(--agide-dy, -2px), 0); }',
    '  100% { transform: translate3d(0, 0, 0); }',
    '}',
    '@keyframes agide-thumb-pulse {',
    '  0%, 100% { box-shadow: 0 0 6px var(--agide-effort-glow, rgba(192,132,252,0.7)), 0 0 12px var(--agide-effort-glow, rgba(192,132,252,0.35)); }',
    '  50% { box-shadow: 0 0 10px var(--agide-effort-glow, rgba(192,132,252,0.85)), 0 0 16px var(--agide-effort-glow, rgba(192,132,252,0.45)); }',
    '}',
    '@keyframes agide-orbit-spin {',
    '  from { transform: rotate(0deg); }',
    '  to { transform: rotate(360deg); }',
    '}',
    `html[${BRIDGE_ATTR}] [role="menu"]:not([${UI_ATTR}]) { opacity: 0 !important; pointer-events: none !important; }`,
    '[data-agide-native-effort="1"] { display: none !important; }',
    '[data-agide-model-groups="1"] { display: flex !important; flex-direction: column !important; }',
    '[data-agide-model-hidden="true"] { display: none !important; }',
    '[data-testid="model-selector-trigger"][data-agide-trigger="1"] { border: 1px solid color-mix(in srgb, var(--agide-effort-accent, #a78bfa) 48%, rgba(255,255,255,0.16)) !important; box-shadow: 0 0 8px color-mix(in srgb, var(--agide-effort-accent, #a78bfa) 22%, transparent), inset 0 0 5px rgba(56, 189, 248, 0.08) !important; transition: border-color 180ms ease, box-shadow 180ms ease; }',
    '.agide-trigger-orbit { width: 13px; height: 13px; flex: 0 0 auto; margin-right: 0; color: #a78bfa; filter: drop-shadow(0 0 4px rgba(167,139,250,0.65)); animation: agide-orbit-spin 14s linear infinite; }',
    '.agide-element-tile { display: inline-flex; align-items: baseline; justify-content: center; gap: 1px; min-width: 20px; height: 16px; padding: 0 3px; margin-right: 0; border-radius: 4px; font-size: 9.5px; font-weight: 700; line-height: 14px; flex: 0 0 auto; border: 1px solid color-mix(in srgb, var(--agide-el-color, #50c5b4) 55%, transparent); background: color-mix(in srgb, var(--agide-el-color, #50c5b4) 18%, transparent); color: var(--agide-el-color, #50c5b4); box-shadow: 0 0 6px color-mix(in srgb, var(--agide-el-color, #50c5b4) 24%, transparent); }',
    '.agide-element-num { font-size: 7px; font-weight: 600; opacity: 0.88; transform: translateY(-1.5px); }',
    '.agide-element-sym { font-size: 9.5px; font-weight: 700; letter-spacing: -0.02em; }',
    '.agide-provider-icon { width: 14px; height: 14px; flex: 0 0 auto; margin-right: 0; filter: drop-shadow(0 0 4px var(--agide-provider-glow, rgba(120,191,255,0.55))); }',
    '.agide-effort-pill { display: inline-flex; align-items: center; margin-left: 0; padding: 0 5px; height: 16px; line-height: 15px; border-radius: 999px; font-size: 10.5px; font-weight: 600; white-space: nowrap; flex-shrink: 0; color: var(--agide-effort-accent, #6ba9ff); background: color-mix(in srgb, var(--agide-effort-accent, #6ba9ff) 16%, transparent); border: 1px solid color-mix(in srgb, var(--agide-effort-accent, #6ba9ff) 36%, transparent); }',
    '[data-testid="model-selector-panel"] [role="menuitem"], [data-testid="model-selector-panel"] [role="menuitemradio"], [data-testid="model-selector-panel"] [data-testid="model-selector-item"], [data-testid="model-selector-panel"] [data-testid="model-selector-effort-group-row"], [data-testid="model-selector-panel"] [data-testid="model-selector-orchestrator"], [data-testid="model-selector-panel"] [data-testid="model-selector-plan-locked-item"] { min-height: 28px; padding: 4px 8px; gap: 6px; font-size: 11.5px; line-height: 16px; align-items: center; border-radius: 6px; }',
    '[data-testid="model-selector-panel"] [data-agide-row-label="1"] { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; }',
    '[data-testid="model-selector-panel"] [data-agide-effort-tier], [data-testid="model-selector-panel"] span.opacity-70 { font-size: 10.5px; font-weight: 600; white-space: nowrap; flex-shrink: 0; }',
    '.agide-effort-card { margin: 4px 2px 2px; padding: 5px 9px; border-radius: 8px; border: 1px solid color-mix(in srgb, var(--agide-effort-accent, #c084fc) 32%, rgba(255,255,255,0.12)); background: rgba(15, 17, 26, 0.86); }',
    '.agide-effort-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; font-size: 11px; line-height: 14px; }',
    '.agide-effort-title { font-weight: 600; opacity: 0.9; }',
    '.agide-effort-value { font-weight: 700; padding: 0 6px; line-height: 14px; border-radius: 999px; font-size: 10.5px; white-space: nowrap; flex-shrink: 0; color: var(--agide-effort-accent, #c084fc); background: color-mix(in srgb, var(--agide-effort-accent, #c084fc) 18%, transparent); border: 1px solid color-mix(in srgb, var(--agide-effort-accent, #c084fc) 45%, transparent); }',
    '.agide-effort-track { position: relative; height: 16px; border-radius: 999px; background: rgba(255,255,255,0.08); cursor: grab; outline: none; display: flex; align-items: center; touch-action: none; user-select: none; }',
    '.agide-effort-card.is-dragging .agide-effort-track, .agide-effort-track.is-dragging { cursor: grabbing; }',
    '.agide-effort-track:focus-visible { box-shadow: 0 0 0 2px var(--agide-effort-accent, #c084fc); }',
    '.agide-effort-fill { position: absolute; left: 0; top: 0; bottom: 0; width: min(100%, calc(14px + (100% - 14px) * var(--effort-ratio, 0.5))); border-radius: 999px; overflow: hidden; pointer-events: none; background: linear-gradient(90deg, var(--agide-effort-start, #3b0764), var(--agide-effort-end, #c084fc), var(--agide-effort-start, #3b0764)); background-size: 200% 100%; animation: agide-nebula-flow 5.5s ease-in-out infinite; transition: width 160ms cubic-bezier(0.2, 0, 0, 1); }',
    '.agide-star { position: absolute; border-radius: 50%; background: #ffffff; pointer-events: none; animation: agide-star-twinkle var(--agide-dur, 2.4s) ease-in-out var(--agide-delay, 0s) infinite, agide-star-drift calc(var(--agide-dur, 2.4s) * 1.4) ease-in-out var(--agide-delay, 0s) infinite; }',
    '.agide-effort-stops { position: absolute; inset: 0; z-index: 1; pointer-events: none; }',
    '.agide-effort-stop { position: absolute; left: calc(8px + (100% - 16px) * var(--stop-ratio, 0.5)); top: 50%; width: 4px; height: 4px; border-radius: 50%; transform: translate(-50%, -50%); background: rgba(255,255,255,0.48); }',
    '.agide-effort-thumb { position: absolute; z-index: 2; left: calc(8px + (100% - 16px) * var(--effort-ratio, 0.5)); top: 50%; width: 14px; height: 14px; border-radius: 50%; transform: translate(-50%, -50%); background: #ffffff; border: 2px solid var(--agide-effort-accent, #c084fc); pointer-events: none; animation: agide-thumb-pulse 2.4s ease-in-out infinite; transition: left 160ms cubic-bezier(0.2, 0, 0, 1); }',
    '.is-dragging .agide-effort-fill, .is-dragging .agide-effort-thumb { transition: none !important; }',
    '.agide-effort-labels { display: flex; align-items: center; justify-content: space-between; gap: 4px; margin-top: 3px; }',
    '.agide-effort-step-btn { border: 0; background: transparent; padding: 0 2px; font-size: 9.5px; line-height: 12px; font-weight: 500; color: rgba(255,255,255,0.58); cursor: pointer; white-space: nowrap; }',
    '.agide-effort-step-btn:hover { color: rgba(255,255,255,0.92); }',
    '.agide-effort-step-btn[data-active="true"] { color: var(--agide-effort-accent, #c084fc); font-weight: 700; }',
    '.agide-other-toggle { order: 1500; margin: 2px; padding: 4px 8px; min-height: 26px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.08); background: rgba(255,255,255,0.04); color: inherit; font-size: 11px; display: flex; align-items: center; justify-content: space-between; cursor: pointer; }',
    '[data-testid="model-selector-view-usage"][data-agide-usage-enhanced="1"] { min-height: 28px; padding: 4px 8px; font-size: 11.5px; line-height: 16px; border-radius: 6px; }',
    '.agide-usage-trigger { order: 2500; width: calc(100% - 4px); margin: 2px; padding: 5px 8px; min-height: 28px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.04); color: inherit; font-size: 11.5px; font-weight: 500; display: flex; align-items: center; justify-content: space-between; cursor: pointer; }',
    '.agide-usage-popover { position: fixed; z-index: 2147483647; min-width: 248px; max-width: 320px; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.14); background: rgba(14, 16, 24, 0.96); box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55); font-size: 12px; display: flex; flex-direction: column; gap: 10px; }',
    '.agide-usage-offline-badge { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; color: #94a3b8; background: rgba(148,163,184,0.14); border: 1px solid rgba(148,163,184,0.3); }',
    '.agide-usage-group-title { font-size: 11px; font-weight: 700; opacity: 0.78; margin-bottom: 4px; text-transform: uppercase; letter-spacing: 0.04em; }',
    '.agide-usage-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 3px 0; }',
    '.agide-usage-meta { display: flex; flex-direction: column; gap: 1px; }',
    '.agide-usage-label { font-weight: 600; }',
    '.agide-usage-reset { font-size: 11px; opacity: 0.72; }',
    '.agide-usage-ring-wrap { display: inline-flex; align-items: center; gap: 6px; }',
    '.agide-usage-ring-svg { width: 28px; height: 28px; transform: rotate(-90deg); }',
    '.agide-usage-ring-arc { transition: stroke-dashoffset 400ms ease, stroke 250ms ease; }',
    '.agide-usage-pct { font-size: 11px; font-weight: 700; min-width: 32px; text-align: right; }',
  ];

  if (intensity === 'subtle') {
    lines.push(
      `html[${INTENSITY_ATTR}="subtle"] .agide-trigger-orbit { animation-duration: 28s; }`,
      `html[${INTENSITY_ATTR}="subtle"] .agide-effort-fill { animation-duration: 10s; }`,
      `html[${INTENSITY_ATTR}="subtle"] .agide-star { opacity: 0.45; }`
    );
  }

  if (intensity === 'off') {
    lines.push(
      '.agide-trigger-orbit, .agide-effort-fill, .agide-star, .agide-effort-thumb { animation: none !important; transition: none !important; }',
      '.agide-star { opacity: 0.35; }'
    );
  }

  lines.push(
    '@media (prefers-reduced-motion: reduce) {',
    '  .agide-trigger-orbit, .agide-effort-fill, .agide-star, .agide-effort-thumb, .agide-usage-ring-arc {',
    '    animation: none !important;',
    '    transition: none !important;',
    '  }',
    '}'
  );

  return lines.join('\n');
}

function createSvgElement(doc, tag, attrs = {}) {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function createOrbitIcon(doc) {
  const svg = createSvgElement(doc, 'svg', {
    viewBox: '0 0 16 16',
    width: '13',
    height: '13',
    class: 'agide-trigger-orbit',
    'aria-hidden': 'true',
  });
  svg.setAttribute(UI_ATTR, 'trigger-orbit');
  svg.appendChild(createSvgElement(doc, 'circle', {
    cx: '8',
    cy: '8',
    r: '2.2',
    fill: 'currentColor',
  }));
  svg.appendChild(createSvgElement(doc, 'ellipse', {
    cx: '8',
    cy: '8',
    rx: '6.2',
    ry: '2.6',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.2',
  }));
  svg.appendChild(createSvgElement(doc, 'circle', {
    cx: '13.5',
    cy: '8',
    r: '1.1',
    fill: '#38bdf8',
  }));
  return svg;
}

function createProviderSvgIcon(doc, provider) {
  const glowMap = {
    google: 'rgba(120, 191, 255, 0.65)',
    anthropic: 'rgba(228, 174, 100, 0.65)',
    openai: 'rgba(80, 197, 180, 0.65)',
    other: 'rgba(167, 139, 250, 0.55)',
  };
  const colorMap = {
    google: '#78bfff',
    anthropic: '#e4ae64',
    openai: '#50c5b4',
    other: '#a78bfa',
  };
  const svg = createSvgElement(doc, 'svg', {
    viewBox: '0 0 16 16',
    width: '14',
    height: '14',
    class: 'agide-provider-icon',
    'aria-hidden': 'true',
  });
  svg.setAttribute(UI_ATTR, 'provider-icon');
  svg.setAttribute('data-provider', provider);
  if (svg.style && typeof svg.style.setProperty === 'function') {
    svg.style.setProperty('--agide-provider-glow', glowMap[provider] || glowMap.other);
  }
  const fill = colorMap[provider] || colorMap.other;

  if (provider === 'google') {
    // 4-point Gemini star
    svg.appendChild(createSvgElement(doc, 'path', {
      d: 'M8 1.2L9.7 6.3L14.8 8L9.7 9.7L8 14.8L6.3 9.7L1.2 8L6.3 6.3Z',
      fill,
    }));
  } else if (provider === 'anthropic') {
    // Claude sunburst rays
    svg.appendChild(createSvgElement(doc, 'circle', { cx: '8', cy: '8', r: '2.3', fill }));
    const rays = [
      'M8 1.5V4', 'M8 12V14.5', 'M1.5 8H4', 'M12 8H14.5',
      'M3.4 3.4L5.2 5.2', 'M10.8 10.8L12.6 12.6',
      'M12.6 3.4L10.8 5.2', 'M5.2 10.8L3.4 12.6',
    ];
    for (const d of rays) {
      svg.appendChild(createSvgElement(doc, 'path', {
        d,
        stroke: fill,
        'stroke-width': '1.5',
        'stroke-linecap': 'round',
      }));
    }
  } else if (provider === 'openai') {
    // OpenAI geometric ring glyph
    svg.appendChild(createSvgElement(doc, 'circle', {
      cx: '8',
      cy: '8',
      r: '5.5',
      fill: 'none',
      stroke: fill,
      'stroke-width': '1.4',
    }));
    svg.appendChild(createSvgElement(doc, 'path', {
      d: 'M8 3.2L12.1 5.6V10.4L8 12.8L3.9 10.4V5.6Z',
      fill: 'none',
      stroke: fill,
      'stroke-width': '1.2',
    }));
  } else {
    svg.appendChild(createSvgElement(doc, 'circle', {
      cx: '8',
      cy: '8',
      r: '4.5',
      fill: 'none',
      stroke: fill,
      'stroke-width': '1.5',
    }));
    svg.appendChild(createSvgElement(doc, 'circle', { cx: '8', cy: '8', r: '1.8', fill }));
  }

  return svg;
}

function createElementTile(doc, badge, roleAttr) {
  const tile = doc.createElement('span');
  tile.className = 'agide-element-tile';
  tile.setAttribute(UI_ATTR, roleAttr);
  tile.setAttribute('data-element', badge.symbol);
  if (tile.style && typeof tile.style.setProperty === 'function') {
    tile.style.setProperty('--agide-el-color', badge.color);
  }
  const num = doc.createElement('span');
  num.className = 'agide-element-num';
  num.textContent = badge.number;
  const sym = doc.createElement('span');
  sym.className = 'agide-element-sym';
  sym.textContent = badge.symbol;
  tile.appendChild(num);
  tile.appendChild(sym);
  return tile;
}

function createQuotaRingSvg(doc, percentLeft, color) {
  const radius = 13;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, Number(percentLeft) || 0));
  const offset = circumference * (1 - clamped / 100);

  const svg = createSvgElement(doc, 'svg', {
    viewBox: '0 0 36 36',
    width: '28',
    height: '28',
    class: 'agide-usage-ring-svg',
    'aria-hidden': 'true',
  });
  svg.appendChild(createSvgElement(doc, 'circle', {
    cx: '18',
    cy: '18',
    r: String(radius),
    fill: 'none',
    stroke: 'rgba(255,255,255,0.16)',
    'stroke-width': '3.5',
  }));
  svg.appendChild(createSvgElement(doc, 'circle', {
    cx: '18',
    cy: '18',
    r: String(radius),
    fill: 'none',
    stroke: color,
    'stroke-width': '3.5',
    'stroke-linecap': 'round',
    'stroke-dasharray': circumference.toFixed(2),
    'stroke-dashoffset': offset.toFixed(2),
    class: 'agide-usage-ring-arc',
  }));
  return svg;
}

function createModelAppearanceController(doc = typeof document !== 'undefined' ? document : null) {
  let styleEl = null;
  let observer = null;
  let destroyed = false;
  let lastPayload = {};
  let lastCss = null;
  let otherExpanded = false;
  let usageOpen = false;
  let cachedFiberQuota = null;
  let fiberFetchPending = false;
  let lastFiberFetchAt = 0;
  let syncScheduled = false;
  let domReadyHooked = false;
  const boundListenersByNode = new WeakMap();
  const trackedNodes = new Set();
  const sliderStateByPanel = new WeakMap();
  const activeSliderStates = new Set();

  function resetAllDragStates() {
    for (const st of activeSliderStates) {
      st.isDragging = false;
      st.pointerId = null;
      if (st.card && st.card.classList) {
        st.card.classList.remove('is-dragging');
      }
      if (st.track && st.track.classList) {
        st.track.classList.remove('is-dragging');
      }
    }
  }

  function registerListener(target, type, fn, opts) {
    if (!target || typeof target.addEventListener !== 'function') return;
    let map = boundListenersByNode.get(target);
    if (!map) {
      map = new Map();
      boundListenersByNode.set(target, map);
    }
    if (map.has(type)) return;
    target.addEventListener(type, fn, opts);
    map.set(type, { fn, opts });
    trackedNodes.add(target);
  }

  function pruneDisconnectedListeners() {
    for (const node of trackedNodes) {
      if (node && node.isConnected === false) {
        const map = boundListenersByNode.get(node);
        if (map && typeof node.removeEventListener === 'function') {
          for (const [type, entry] of map.entries()) {
            try {
              node.removeEventListener(type, entry.fn, entry.opts);
            } catch {
              // ignore detached target
            }
          }
          map.clear();
        }
        trackedNodes.delete(node);
      }
    }
  }

  function clearAllListeners() {
    for (const node of trackedNodes) {
      const map = boundListenersByNode.get(node);
      if (map && typeof node.removeEventListener === 'function') {
        for (const [type, entry] of map.entries()) {
          try {
            node.removeEventListener(type, entry.fn, entry.opts);
          } catch {
            // ignore detached target
          }
        }
        map.clear();
      }
    }
    trackedNodes.clear();
  }

  function onDomReady() {
    domReadyHooked = false;
    if (destroyed) return;
    update(lastPayload);
  }

  function ensureStyleElement() {
    if (!doc || !doc.head) return null;
    if (styleEl && styleEl.isConnected) return styleEl;
    const existing = doc.head.querySelector(`style[${STYLE_ATTR}="${STYLE_VALUE}"]`);
    if (existing) {
      styleEl = existing;
      return styleEl;
    }
    const created = doc.createElement('style');
    created.setAttribute(STYLE_ATTR, STYLE_VALUE);
    doc.head.appendChild(created);
    styleEl = created;
    return styleEl;
  }

  function clearEffortAccentsInRoot(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const nativeEffortEls = Array.from(root.querySelectorAll('[data-agide-native-effort]'));
    for (const el of nativeEffortEls) {
      el.removeAttribute('data-agide-native-effort');
    }
    const tierEls = Array.from(root.querySelectorAll('[data-agide-effort-tier]'));
    for (const el of tierEls) {
      el.removeAttribute('data-agide-effort-tier');
      if (el.style) {
        el.style.color = '';
        if (typeof el.style.removeProperty === 'function') {
          el.style.removeProperty('--agide-effort-accent');
        }
      }
    }
  }

  function removeOwnedNodes(root = doc) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    resetAllDragStates();
    const owned = Array.from(root.querySelectorAll(`[${UI_ATTR}]`));
    for (const node of owned) {
      if (node && node.parentNode) {
        node.parentNode.removeChild(node);
      }
    }
    const triggerEls = Array.from(root.querySelectorAll('[data-agide-trigger]'));
    for (const el of triggerEls) {
      el.removeAttribute('data-agide-trigger');
      if (el.style && typeof el.style.removeProperty === 'function') {
        el.style.removeProperty('--agide-effort-accent');
      }
    }
    const hiddenEls = Array.from(root.querySelectorAll('[data-agide-model-hidden]'));
    for (const el of hiddenEls) {
      el.removeAttribute('data-agide-model-hidden');
      if (el.style) el.style.order = '';
    }
    const favEls = Array.from(root.querySelectorAll('[data-agide-model-favorite]'));
    for (const el of favEls) {
      el.removeAttribute('data-agide-model-favorite');
      if (el.style) el.style.order = '';
    }
    const groupEls = Array.from(root.querySelectorAll('[data-agide-model-groups]'));
    for (const el of groupEls) {
      el.removeAttribute('data-agide-model-groups');
    }
    const rowLabelEls = Array.from(root.querySelectorAll('[data-agide-row-label]'));
    for (const el of rowLabelEls) {
      el.removeAttribute('data-agide-row-label');
    }
    const usageEnhancedEls = Array.from(root.querySelectorAll('[data-agide-usage-enhanced]'));
    for (const el of usageEnhancedEls) {
      el.removeAttribute('data-agide-usage-enhanced');
    }
    clearEffortAccentsInRoot(root);
    for (const row of findModelRows(root)) {
      if (row.style && row.style.order) {
        row.style.order = '';
      }
    }
  }

  function readNodeTextExcludingUi(node) {
    if (!node) return '';
    const children = node.childNodes ? Array.from(node.childNodes) : [];
    if (children.length === 0) return String(node.textContent || '');
    const parts = [];
    for (const child of children) {
      if (child.nodeType === 3) {
        parts.push(child.nodeValue || child.textContent || '');
      } else if (child.nodeType === 1 && !child.getAttribute?.(UI_ATTR)) {
        parts.push(readNodeTextExcludingUi(child));
      }
    }
    return parts.join('');
  }

  function parseTriggerSelection(trigger) {
    if (!trigger) return { base: '', effort: null };
    const aria = trigger.getAttribute('aria-label') || '';
    const ariaMatch = aria.match(/current:\s*(.+)$/i);
    const rawLabel = (ariaMatch ? ariaMatch[1] : readNodeTextExcludingUi(trigger)).trim();
    const parenMatch = rawLabel.match(EFFORT_SUFFIX_RE);
    if (parenMatch) {
      return {
        base: parenMatch[1].trim(),
        effort: normalizeEffortKey(parenMatch[2]),
      };
    }
    const effortTailMatch = rawLabel.match(/^(.*?)\s+(Extra High|Extra|Medium|High|Low|Max)(?:\s+\d+[KMGT]?)?$/i);
    if (effortTailMatch) {
      return {
        base: effortTailMatch[1].trim(),
        effort: normalizeEffortKey(effortTailMatch[2]),
      };
    }
    return { base: rawLabel, effort: null };
  }

  function getTriggers() {
    if (!doc || typeof doc.querySelectorAll !== 'function') return [];
    return Array.from(doc.querySelectorAll('[data-testid="model-selector-trigger"]'));
  }

  function resolveTriggerForPanel(panel) {
    const triggers = getTriggers();
    if (triggers.length === 0) return null;
    const expanded = triggers.find((t) => t.getAttribute?.('aria-expanded') === 'true');
    if (expanded) return expanded;
    if (panel && panel.parentNode && typeof panel.parentNode.querySelector === 'function') {
      const sibling = panel.parentNode.querySelector('[data-testid="model-selector-trigger"]');
      if (sibling) return sibling;
    }
    return triggers[0];
  }

  function readVisibleNonUiText(node) {
    if (!node) return '';
    if (node.nodeType === 1) {
      if (node.getAttribute?.(UI_ATTR)) return '';
      if (node.getAttribute?.('data-agide-native-effort') === '1') return '';
    }
    const children = node.childNodes ? Array.from(node.childNodes) : [];
    if (children.length === 0) return String(node.textContent || '');
    const parts = [];
    for (const child of children) {
      if (child.nodeType === 3) {
        parts.push(child.nodeValue || child.textContent || '');
      } else if (child.nodeType === 1) {
        parts.push(readVisibleNonUiText(child));
      }
    }
    return parts.join('');
  }

  function findTrailingChevronSvg(trigger) {
    if (!trigger) return null;
    const directChildren = trigger.children ? Array.from(trigger.children) : [];
    const directSvgs = directChildren.filter(
      (c) => c && String(c.tagName || '').toUpperCase() === 'SVG' && !c.getAttribute?.(UI_ATTR)
    );
    if (directSvgs.length > 0) return directSvgs[directSvgs.length - 1];
    const allSvgs = Array.from(trigger.querySelectorAll?.('svg') || []).filter(
      (s) => !s.getAttribute?.(UI_ATTR)
    );
    if (allSvgs.length === 0) return null;
    let node = allSvgs[allSvgs.length - 1];
    while (node && node.parentNode && node.parentNode !== trigger) {
      node = node.parentNode;
    }
    return node && node.parentNode === trigger ? node : null;
  }

  function syncTriggers(cfg) {
    const triggers = getTriggers();
    for (const trigger of triggers) {
      const parsed = parseTriggerSelection(trigger);
      const fiberCtx = resolveModelSelectorContext(trigger);
      const base = fiberCtx && !fiberCtx.isOrchestrator && fiberCtx.base ? fiberCtx.base : parsed.base;
      const effort = (fiberCtx && fiberCtx.activeEffort) || parsed.effort;
      const badge = cfg.elementBadges ? getElementBadge(base) : null;
      const effortTheme = effort ? getEffortTheme(effort) : null;

      // Subtle cosmic border/glow accent on ALL closed/open triggers
      trigger.setAttribute('data-agide-trigger', '1');
      if (trigger.style && typeof trigger.style.setProperty === 'function') {
        trigger.style.setProperty(
          '--agide-effort-accent',
          (cfg.effortColorAccents && effortTheme && effortTheme.accent) || '#a78bfa'
        );
      }

      const existingOrbit = trigger.querySelector?.(`[${UI_ATTR}="trigger-orbit"]`);
      if (cfg.providerIcons) {
        if (!existingOrbit) {
          const orbit = createOrbitIcon(doc);
          trigger.insertBefore(orbit, trigger.firstChild || null);
        }
      } else if (existingOrbit && existingOrbit.parentNode) {
        existingOrbit.parentNode.removeChild(existingOrbit);
      }

      const existingTile = trigger.querySelector?.(`[${UI_ATTR}="trigger-element"]`);
      if (badge) {
        if (!existingTile || existingTile.getAttribute('data-element') !== badge.symbol) {
          if (existingTile && existingTile.parentNode) existingTile.parentNode.removeChild(existingTile);
          const tile = createElementTile(doc, badge, 'trigger-element');
          const orbit = trigger.querySelector?.(`[${UI_ATTR}="trigger-orbit"]`);
          const anchor = orbit ? orbit.nextSibling : trigger.firstChild;
          trigger.insertBefore(tile, anchor || null);
        }
      } else if (existingTile && existingTile.parentNode) {
        existingTile.parentNode.removeChild(existingTile);
      }

      const existingPill = trigger.querySelector?.(`[${UI_ATTR}="trigger-effort"]`);
      if (cfg.effortColorAccents && effortTheme) {
        const spans = Array.from(trigger.querySelectorAll('span'));
        for (const sp of spans) {
          if (sp.getAttribute?.(UI_ATTR)) continue;
          const txt = String(sp.textContent || '').trim();
          if (isNativeEffortSpanText(txt)) {
            sp.setAttribute('data-agide-native-effort', '1');
          } else if (sp.getAttribute?.('data-agide-native-effort') === '1') {
            sp.removeAttribute('data-agide-native-effort');
          }
        }

        const remainingVisible = readVisibleNonUiText(trigger).trim();
        if (textEndsWithEffort(remainingVisible, effortTheme.key)) {
          if (existingPill && existingPill.parentNode) {
            existingPill.parentNode.removeChild(existingPill);
          }
        } else {
          const chevronAnchor = findTrailingChevronSvg(trigger);
          let pill = existingPill;
          if (!pill) {
            pill = doc.createElement('span');
            pill.className = 'agide-effort-pill';
            pill.setAttribute(UI_ATTR, 'trigger-effort');
            trigger.insertBefore(pill, chevronAnchor || null);
          } else if (chevronAnchor && pill.nextSibling !== chevronAnchor) {
            trigger.insertBefore(pill, chevronAnchor);
          }
          pill.textContent = effortTheme.displayLabel;
          pill.setAttribute('data-agide-effort-tier', effortTheme.key);
          if (pill.style && typeof pill.style.setProperty === 'function') {
            pill.style.setProperty('--agide-effort-accent', effortTheme.accent);
            pill.style.color = effortTheme.accent;
          }
        }
      } else {
        if (existingPill && existingPill.parentNode) {
          existingPill.parentNode.removeChild(existingPill);
        }
        const nativeEffortEls = Array.from(trigger.querySelectorAll?.('[data-agide-native-effort]') || []);
        for (const el of nativeEffortEls) {
          el.removeAttribute('data-agide-native-effort');
        }
      }
    }
  }

  const ROW_SELECTOR = [
    '[data-testid="model-selector-item"]',
    '[data-testid="model-selector-effort-group"]',
    '[data-testid="model-selector-effort-group-row"]',
    '[data-testid="model-selector-orchestrator"]',
    '[data-testid="model-selector-plan-locked-item"]',
  ].join(', ');

  function getModelRowLabel(row) {
    if (!row) return '';
    const directLabel = row.getAttribute('data-model-label') || row.getAttribute('data-model-base');
    if (directLabel) return directLabel.trim();
    const nested = row.querySelector?.(ROW_SELECTOR);
    if (nested) {
      const lbl = nested.getAttribute('data-model-label') || nested.getAttribute('data-model-base');
      if (lbl) return lbl.trim();
    }
    return readNodeTextExcludingUi(row).trim();
  }

  function findModelRows(panel) {
    if (!panel || typeof panel.querySelectorAll !== 'function') return [];
    const seen = new Set();
    const rows = [];
    const candidates = Array.from(panel.querySelectorAll(ROW_SELECTOR));
    for (const node of candidates) {
      const row = node.closest?.('[role="menuitem"]') || node;
      if (!seen.has(row)) {
        seen.add(row);
        rows.push(row);
      }
    }
    return rows;
  }

  function decoratePanelRows(panel, cfg) {
    const rows = findModelRows(panel);
    if (rows.length === 0) return;

    const containers = new Map();
    for (const row of rows) {
      const container = row.parentNode;
      if (!container) continue;
      if (!containers.has(container)) {
        containers.set(container, { hiddenCount: 0 });
      }
      if (typeof container.setAttribute === 'function') {
        container.setAttribute('data-agide-model-groups', '1');
      }
    }

    const favIndexMap = new Map(cfg.favorites.map((name, idx) => [name, idx]));
    const orderIndexMap = new Map(cfg.modelOrder.map((name, idx) => [name, idx]));
    const hiddenSet = new Set(cfg.hidden);

    for (const row of rows) {
      const label = getModelRowLabel(row);
      const provider = detectProvider(label);

      const existingIcon = row.querySelector?.(`[${UI_ATTR}="provider-icon"]`);
      if (cfg.providerIcons) {
        const nativeIcon = row.querySelector?.(`[data-testid="model-selector-icon"]:not([${UI_ATTR}])`);
        if (!nativeIcon && !existingIcon) {
          const icon = createProviderSvgIcon(doc, provider);
          row.insertBefore(icon, row.firstChild || null);
        }
      } else if (existingIcon && existingIcon.parentNode) {
        existingIcon.parentNode.removeChild(existingIcon);
      }

      const existingTile = row.querySelector?.(`[${UI_ATTR}="row-element"]`);
      if (cfg.elementBadges) {
        const badge = getElementBadge(label);
        if (badge && !existingTile) {
          const tile = createElementTile(doc, badge, 'row-element');
          const icon = row.querySelector?.(`[${UI_ATTR}="provider-icon"]`);
          const anchor = icon ? icon.nextSibling : row.firstChild;
          row.insertBefore(tile, anchor || null);
        } else if (!badge && existingTile && existingTile.parentNode) {
          existingTile.parentNode.removeChild(existingTile);
        }
      } else if (existingTile && existingTile.parentNode) {
        existingTile.parentNode.removeChild(existingTile);
      }

      if (cfg.effortColorAccents) {
        const effortNodes = Array.from(row.querySelectorAll?.('span.opacity-70, [data-effort]') || []);
        for (const el of effortNodes) {
          const key = normalizeEffortKey(el.getAttribute?.('data-effort') || el.textContent || '');
          if (!key) continue;
          const theme = getEffortTheme(key);
          el.setAttribute('data-agide-effort-tier', theme.key);
          if (el.style) el.style.color = theme.accent;
        }
      } else {
        clearEffortAccentsInRoot(row);
      }

      const rowSpans = Array.from(row.querySelectorAll?.('span') || []);
      for (const sp of rowSpans) {
        if (sp.getAttribute?.(UI_ATTR)) continue;
        if (sp.getAttribute?.('data-agide-effort-tier')) continue;
        if (sp.classList?.contains('opacity-70')) continue;
        const txt = String(sp.textContent || '').trim();
        if (!txt || normalizeEffortKey(txt)) continue;
        if (/^(new|beta|preview)$/i.test(txt)) continue;
        if (label && (txt === label || label.startsWith(txt) || txt.startsWith(label))) {
          sp.setAttribute('data-agide-row-label', '1');
          break;
        }
      }

      if (row.style) {
        if (hiddenSet.has(label)) {
          const containerStats = row.parentNode ? containers.get(row.parentNode) : null;
          if (containerStats) containerStats.hiddenCount += 1;
          row.style.order = '2000';
          row.setAttribute('data-agide-model-hidden', otherExpanded ? 'false' : 'true');
          row.removeAttribute('data-agide-model-favorite');
        } else {
          row.removeAttribute('data-agide-model-hidden');
          if (favIndexMap.has(label)) {
            row.style.order = String(-1000 + favIndexMap.get(label));
            row.setAttribute('data-agide-model-favorite', 'true');
          } else if (orderIndexMap.has(label)) {
            row.style.order = String(orderIndexMap.get(label));
            row.removeAttribute('data-agide-model-favorite');
          } else {
            row.style.order = '0';
            row.removeAttribute('data-agide-model-favorite');
          }
        }
      }
    }

    for (const [container, stats] of containers.entries()) {
      let toggleBtn = container.querySelector?.(`[${UI_ATTR}="other-drawer-toggle"]`);
      if (stats.hiddenCount > 0) {
        if (!toggleBtn) {
          toggleBtn = doc.createElement('button');
          toggleBtn.type = 'button';
          toggleBtn.className = 'agide-other-toggle';
          toggleBtn.setAttribute(UI_ATTR, 'other-drawer-toggle');
          registerListener(toggleBtn, 'click', (ev) => {
            ev.stopPropagation?.();
            otherExpanded = !otherExpanded;
            syncDom();
          });
          container.appendChild(toggleBtn);
        }
        const labelSpan = doc.createElement('span');
        labelSpan.textContent = `Other (${stats.hiddenCount})`;
        const chevSpan = doc.createElement('span');
        chevSpan.textContent = otherExpanded ? '▾' : '▸';
        toggleBtn.replaceChildren(labelSpan, chevSpan);
      } else if (toggleBtn && toggleBtn.parentNode) {
        toggleBtn.parentNode.removeChild(toggleBtn);
      }
    }

    // Color or clean effort options in submenus
    const options = Array.from(doc.querySelectorAll('[data-testid="model-selector-effort-option"]'));
    for (const opt of options) {
      if (!cfg.effortColorAccents) {
        opt.removeAttribute('data-agide-effort-tier');
        if (opt.style) opt.style.color = '';
        continue;
      }
      const key = normalizeEffortKey(opt.getAttribute('data-effort') || opt.textContent || '');
      if (!key) continue;
      const theme = getEffortTheme(key);
      opt.setAttribute('data-agide-effort-tier', theme.key);
      if (opt.style) opt.style.color = theme.accent;
    }
  }

  function isEffortGroupTestId(testId) {
    return (
      testId === 'model-selector-effort-group' ||
      testId === 'model-selector-effort-group-row'
    );
  }

  function isContextWindowSubmenuNode(node) {
    if (!node) return false;
    if (node.getAttribute?.('data-testid') === 'model-selector-context-window-submenu') return true;
    if (node.closest?.('[data-testid="model-selector-context-window-submenu"]')) return true;
    if (
      node.hasAttribute?.('aria-haspopup') &&
      !isEffortGroupTestId(node.getAttribute?.('data-testid')) &&
      !node.querySelector?.('[data-testid="model-selector-effort-group"], [data-testid="model-selector-effort-group-row"]')
    ) {
      return true;
    }
    return false;
  }

  function findActiveEffortGroup(panel, activeBase) {
    if (!panel) return null;
    const groups = Array.from(
      panel.querySelectorAll('[data-testid="model-selector-effort-group-row"], [data-testid="model-selector-effort-group"]')
    );
    for (const g of groups) {
      if (isContextWindowSubmenuNode(g)) continue;
      const base = (g.getAttribute('data-model-base') || g.getAttribute('data-model-label') || '').trim();
      if (activeBase && base && base.toLowerCase() === activeBase.toLowerCase()) {
        return g;
      }
    }
    return groups.find((g) => !isContextWindowSubmenuNode(g)) || null;
  }

  function findEffortOptionElement(effortKey) {
    if (!doc) return null;
    const options = Array.from(doc.querySelectorAll(`[data-testid="model-selector-effort-option"][data-effort="${effortKey}"]`));
    for (const opt of options) {
      if (isContextWindowSubmenuNode(opt)) continue;
      return opt;
    }
    return null;
  }

  function dispatchHoverAndFocus(target) {
    if (!target) return;
    if (typeof target.focus === 'function') {
      try {
        target.focus();
      } catch {
        // ignore focus error
      }
    }
    if (typeof target.dispatchEvent !== 'function') return;
    const PointerCtor = typeof PointerEvent === 'function' ? PointerEvent : null;
    const MouseCtor = typeof MouseEvent === 'function' ? MouseEvent : null;
    for (const evType of ['pointerenter', 'mouseenter', 'pointermove']) {
      if (evType.startsWith('pointer') && PointerCtor) {
        target.dispatchEvent(new PointerCtor(evType, { bubbles: true }));
      } else if (MouseCtor) {
        target.dispatchEvent(new MouseCtor(evType, { bubbles: true }));
      } else if (typeof CustomEvent === 'function') {
        target.dispatchEvent(new CustomEvent(evType, { bubbles: true }));
      }
    }
  }

  function dispatchArrowRight(target) {
    if (!target || typeof target.dispatchEvent !== 'function') return;
    const EventCtor = typeof KeyboardEvent === 'function' ? KeyboardEvent : null;
    if (EventCtor) {
      target.dispatchEvent(new EventCtor('keydown', { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, bubbles: true }));
      target.dispatchEvent(new EventCtor('keyup', { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, bubbles: true }));
    } else if (typeof CustomEvent === 'function') {
      target.dispatchEvent(new CustomEvent('keydown', { bubbles: true, detail: { key: 'ArrowRight' } }));
      target.dispatchEvent(new CustomEvent('keyup', { bubbles: true, detail: { key: 'ArrowRight' } }));
    }
  }

  async function delegateEffortSelection(targetEffortKey, sourcePanel = null) {
    if (!doc || !EFFORT_KEY_RE.test(targetEffortKey)) return false;
    const panel = sourcePanel || doc.querySelector('[data-testid="model-selector-panel"]');
    const trigger = resolveTriggerForPanel(panel);
    if (!panel) return false;

    const before = parseTriggerSelection(trigger);
    const group = findActiveEffortGroup(panel, before.base);
    if (!group || isContextWindowSubmenuNode(group)) return false;

    const row =
      group.getAttribute?.('data-testid') === 'model-selector-effort-group-row'
        ? group
        : group.closest?.('[data-testid="model-selector-effort-group-row"]') ||
          group.querySelector?.('[data-testid="model-selector-effort-group-row"]') ||
          group.closest?.('[role="menuitem"]') ||
          group;

    if (
      isContextWindowSubmenuNode(row) &&
      !row.querySelector?.('[data-testid="model-selector-effort-group"], [data-testid="model-selector-effort-group-row"]')
    ) {
      return false;
    }

    doc.documentElement?.setAttribute(BRIDGE_ATTR, '');
    try {
      let opt = findEffortOptionElement(targetEffortKey);
      if (!opt) {
        dispatchHoverAndFocus(row);
        if (group !== row) {
          dispatchHoverAndFocus(group);
        }
        dispatchArrowRight(row);
        if (group !== row && !findEffortOptionElement(targetEffortKey)) {
          dispatchArrowRight(group);
        }
        for (let attempt = 0; attempt < 10 && !opt; attempt++) {
          await new Promise((r) => setTimeout(r, 20));
          opt = findEffortOptionElement(targetEffortKey);
        }
      }
      if (!opt) return false;

      const current = parseTriggerSelection(trigger);
      if (before.base && current.base && current.base !== before.base) {
        return false;
      }

      const clickable = opt.closest?.('[role="menuitemradio"]') || opt;
      if (typeof clickable.click === 'function') {
        clickable.click();
        return true;
      }
      return false;
    } finally {
      doc.documentElement?.removeAttribute(BRIDGE_ATTR);
    }
  }

  function applySliderVisual(sliderState, ratio, tierKey) {
    const { card, track } = sliderState;
    if (!card) return;
    const theme = getEffortTheme(tierKey) || EFFORT_TIERS.medium;
    const tiers = sliderState.tiers;
    const activeIdx = Math.max(0, tiers.indexOf(theme.key));
    const clampedRatio = clamp(Number(ratio), 0, 1);

    card.setAttribute('data-agide-effort-tier', theme.key);
    if (card.style && typeof card.style.setProperty === 'function') {
      card.style.setProperty('--agide-effort-accent', theme.accent);
      card.style.setProperty('--agide-effort-start', theme.gradientStart);
      card.style.setProperty('--agide-effort-end', theme.gradientEnd);
      card.style.setProperty('--agide-effort-glow', theme.glow);
      card.style.setProperty('--effort-ratio', String(clampedRatio));
    }

    const valSpan = card.querySelector?.(`[${UI_ATTR}="effort-slider-value"]`);
    if (valSpan) {
      valSpan.textContent = theme.displayLabel;
      if (valSpan.style) valSpan.style.color = theme.accent;
    }

    if (track) {
      track.setAttribute('aria-valuenow', String(activeIdx));
      track.setAttribute('aria-valuetext', theme.displayLabel);
    }

    const stepBtns = Array.from(card.querySelectorAll?.('.agide-effort-step-btn') || []);
    for (const btn of stepBtns) {
      const isAct = btn.getAttribute('data-effort-step') === theme.key;
      btn.setAttribute('data-active', isAct ? 'true' : 'false');
    }
  }

  function rebuildSliderTiers(sliderState) {
    const { card, track, tiers } = sliderState;
    if (!card || !track) return;
    const sig = tiers.join(',');
    if (sliderState.tiersSignature === sig) return;
    sliderState.tiersSignature = sig;

    track.setAttribute('aria-valuemax', String(Math.max(0, tiers.length - 1)));

    const stops = track.querySelector?.(`[${UI_ATTR}="effort-slider-stops"]`);
    if (stops) {
      const stopNodes = tiers.map((t, idx) => {
        const dot = doc.createElement('span');
        dot.className = 'agide-effort-dot agide-effort-stop';
        dot.setAttribute('data-effort-stop', t);
        if (dot.style && typeof dot.style.setProperty === 'function') {
          dot.style.setProperty('--stop-ratio', String(ratioForIndex(idx, tiers.length)));
        }
        return dot;
      });
      stops.replaceChildren(...stopNodes);
    }

    const labelsRow = card.querySelector?.(`[${UI_ATTR}="effort-slider-labels"]`);
    if (labelsRow) {
      const labelNodes = tiers.map((t) => {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'agide-effort-step-btn';
        btn.setAttribute('data-effort-step', t);
        btn.textContent = getEffortTheme(t)?.nativeLabel || t;
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation?.();
          ev.preventDefault?.();
          const idx = Math.max(0, sliderState.tiers.indexOf(t));
          sliderState.activeKey = t;
          sliderState.previewKey = t;
          sliderState.lastCommittedKey = t;
          applySliderVisual(sliderState, ratioForIndex(idx, sliderState.tiers.length), t);
          if (typeof sliderState.commitFn === 'function') {
            Promise.resolve(sliderState.commitFn(t)).catch(() => {});
          }
        });
        return btn;
      });
      labelsRow.replaceChildren(...labelNodes);
    }
  }

  function syncEffortSlider(panel, cfg) {
    const existingState = sliderStateByPanel.get(panel);
    if (existingState && existingState.isDragging) {
      return;
    }

    const existing = panel.querySelector?.(`[${UI_ATTR}="effort-slider-card"]`);
    const trigger = resolveTriggerForPanel(panel);
    const fiberCtx = resolveModelSelectorContext(trigger);
    const selection = parseTriggerSelection(trigger);
    const activeGroup = fiberCtx ? null : findActiveEffortGroup(panel, selection.base);

    const hasValidFiberTiers = Boolean(fiberCtx && fiberCtx.tiers.length >= 2);
    const shouldRender = Boolean(cfg.animatedEffortSlider && (hasValidFiberTiers || (!fiberCtx && activeGroup)));

    if (!shouldRender) {
      if (existingState) {
        existingState.isDragging = false;
        existingState.pointerId = null;
      }
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      return;
    }

    const tiers = hasValidFiberTiers ? fiberCtx.tiers : EFFORT_ORDER;
    const rawActive = hasValidFiberTiers ? fiberCtx.activeEffort : selection.effort;
    const activeKey = tiers.includes(rawActive)
      ? rawActive
      : tiers.includes('medium')
        ? 'medium'
        : tiers[0];
    const activeIdx = Math.max(0, tiers.indexOf(activeKey));

    let sliderState = existingState;
    if (!sliderState) {
      sliderState = {
        tiers,
        activeKey,
        isDragging: false,
        pointerId: null,
        dragRatio: ratioForIndex(activeIdx, tiers.length),
        previewKey: activeKey,
        lastCommittedKey: activeKey,
        lastPointerUpAt: 0,
        panel,
        card: null,
        track: null,
        tiersSignature: '',
        isFiberBacked: hasValidFiberTiers,
        commitFn: null,
      };
      sliderStateByPanel.set(panel, sliderState);
      activeSliderStates.add(sliderState);
    }

    sliderState.tiers = tiers;
    sliderState.activeKey = activeKey;
    sliderState.previewKey = activeKey;
    sliderState.lastCommittedKey = activeKey;
    sliderState.dragRatio = ratioForIndex(activeIdx, tiers.length);
    sliderState.isFiberBacked = hasValidFiberTiers;
    sliderState.commitFn = hasValidFiberTiers
      ? (tierKey) => fiberCtx.commit(tierKey)
      : (tierKey) => delegateEffortSelection(tierKey, panel);

    let card = existing;
    if (!card) {
      card = doc.createElement('div');
      card.className = 'agide-effort-card';
      card.setAttribute(UI_ATTR, 'effort-slider-card');

      for (const evType of ['pointerdown', 'mousedown', 'click']) {
        registerListener(card, evType, (ev) => {
          ev.stopPropagation?.();
        });
      }

      const header = doc.createElement('div');
      header.className = 'agide-effort-header';
      const title = doc.createElement('span');
      title.className = 'agide-effort-title';
      title.textContent = 'Thinking effort';
      const valSpan = doc.createElement('span');
      valSpan.className = 'agide-effort-value';
      valSpan.setAttribute(UI_ATTR, 'effort-slider-value');
      header.appendChild(title);
      header.appendChild(valSpan);

      const track = doc.createElement('div');
      track.className = 'agide-effort-track';
      track.setAttribute(UI_ATTR, 'effort-slider-track');
      track.setAttribute('role', 'slider');
      track.setAttribute('tabindex', '0');
      track.setAttribute('aria-label', 'Thinking effort');
      track.setAttribute('aria-valuemin', '0');
      track.setAttribute('aria-valuemax', String(Math.max(0, tiers.length - 1)));

      const fill = doc.createElement('div');
      fill.className = 'agide-effort-fill';
      fill.setAttribute(UI_ATTR, 'effort-slider-fill');

      for (const seed of STAR_SEEDS) {
        const star = doc.createElement('span');
        star.className = 'agide-star';
        if (star.style) {
          star.style.left = `${seed.x}%`;
          star.style.top = `${seed.y}%`;
          star.style.width = `${seed.size}px`;
          star.style.height = `${seed.size}px`;
          if (typeof star.style.setProperty === 'function') {
            star.style.setProperty('--agide-dur', `${seed.dur}s`);
            star.style.setProperty('--agide-delay', `${seed.delay}s`);
            star.style.setProperty('--agide-dx', `${seed.dx}px`);
            star.style.setProperty('--agide-dy', `${seed.dy}px`);
          }
        }
        fill.appendChild(star);
      }

      const stops = doc.createElement('div');
      stops.className = 'agide-effort-stops';
      stops.setAttribute(UI_ATTR, 'effort-slider-stops');

      const thumb = doc.createElement('div');
      thumb.className = 'agide-effort-thumb';
      thumb.setAttribute(UI_ATTR, 'effort-slider-thumb');

      track.appendChild(fill);
      track.appendChild(stops);
      track.appendChild(thumb);

      const labelsRow = doc.createElement('div');
      labelsRow.className = 'agide-effort-labels';
      labelsRow.setAttribute(UI_ATTR, 'effort-slider-labels');

      const finishDrag = (commitFinal, clientX) => {
        if (!sliderState.isDragging) return;
        const pid = sliderState.pointerId;
        if (pid !== null && pid !== undefined && typeof track.releasePointerCapture === 'function') {
          try {
            track.releasePointerCapture(pid);
          } catch {
            // ignore release error
          }
        }
        sliderState.isDragging = false;
        sliderState.pointerId = null;
        card.classList?.remove('is-dragging');
        track.classList?.remove('is-dragging');

        const liveTiers = sliderState.tiers;
        let finalKey = sliderState.previewKey || sliderState.activeKey;
        if (commitFinal && Number.isFinite(clientX)) {
          const rect = typeof track.getBoundingClientRect === 'function' ? track.getBoundingClientRect() : null;
          if (rect && rect.width > 0) {
            const ratio = ratioFromClientX(clientX, rect);
            const idx = idxFromRatio(ratio, liveTiers.length);
            finalKey = liveTiers[idx] || finalKey;
          }
        }

        const snapKey = commitFinal ? finalKey : sliderState.activeKey;
        const snapIdx = Math.max(0, liveTiers.indexOf(snapKey));
        const snapRatio = ratioForIndex(snapIdx, liveTiers.length);
        sliderState.dragRatio = snapRatio;
        sliderState.previewKey = snapKey;

        if (commitFinal && snapKey && snapKey !== sliderState.lastCommittedKey) {
          sliderState.lastCommittedKey = snapKey;
          sliderState.activeKey = snapKey;
          if (typeof sliderState.commitFn === 'function') {
            Promise.resolve(sliderState.commitFn(snapKey)).catch(() => {});
          }
        }

        applySliderVisual(sliderState, snapRatio, snapKey);
        scheduleSync();
      };

      registerListener(track, 'pointerdown', (ev) => {
        ev.stopPropagation?.();
        ev.preventDefault?.();
        if (typeof ev.button === 'number' && ev.button !== 0) return;
        const rect = typeof track.getBoundingClientRect === 'function' ? track.getBoundingClientRect() : null;
        if (!rect || rect.width <= 0) return;

        sliderState.isDragging = true;
        sliderState.pointerId = ev.pointerId ?? null;
        if (ev.pointerId !== undefined && typeof track.setPointerCapture === 'function') {
          try {
            track.setPointerCapture(ev.pointerId);
          } catch {
            // ignore capture error
          }
        }
        card.classList?.add('is-dragging');
        track.classList?.add('is-dragging');

        const liveTiers = sliderState.tiers;
        const ratio = ratioFromClientX(ev.clientX, rect);
        const idx = idxFromRatio(ratio, liveTiers.length);
        const tierKey = liveTiers[idx] || sliderState.activeKey;
        sliderState.dragRatio = ratio;
        sliderState.previewKey = tierKey;
        applySliderVisual(sliderState, ratio, tierKey);

        if (sliderState.isFiberBacked && tierKey !== sliderState.lastCommittedKey) {
          sliderState.lastCommittedKey = tierKey;
          sliderState.activeKey = tierKey;
          if (typeof sliderState.commitFn === 'function') {
            Promise.resolve(sliderState.commitFn(tierKey)).catch(() => {});
          }
        }
      });

      registerListener(track, 'mousedown', (ev) => {
        ev.stopPropagation?.();
        ev.preventDefault?.();
      });

      registerListener(track, 'pointermove', (ev) => {
        if (!sliderState.isDragging) return;
        if (
          sliderState.pointerId !== null &&
          ev.pointerId !== undefined &&
          ev.pointerId !== sliderState.pointerId
        ) {
          return;
        }
        const rect = typeof track.getBoundingClientRect === 'function' ? track.getBoundingClientRect() : null;
        if (!rect || rect.width <= 0) return;

        const liveTiers = sliderState.tiers;
        const ratio = ratioFromClientX(ev.clientX, rect);
        const idx = idxFromRatio(ratio, liveTiers.length);
        const tierKey = liveTiers[idx] || sliderState.previewKey;
        sliderState.dragRatio = ratio;

        const changed = tierKey !== sliderState.previewKey;
        sliderState.previewKey = tierKey;
        applySliderVisual(sliderState, ratio, tierKey);

        if (changed && sliderState.isFiberBacked && tierKey !== sliderState.lastCommittedKey) {
          sliderState.lastCommittedKey = tierKey;
          sliderState.activeKey = tierKey;
          if (typeof sliderState.commitFn === 'function') {
            Promise.resolve(sliderState.commitFn(tierKey)).catch(() => {});
          }
        }
      });

      registerListener(track, 'pointerup', (ev) => {
        if (!sliderState.isDragging) return;
        if (
          sliderState.pointerId !== null &&
          ev.pointerId !== undefined &&
          ev.pointerId !== sliderState.pointerId
        ) {
          return;
        }
        ev.stopPropagation?.();
        ev.preventDefault?.();
        sliderState.lastPointerUpAt = Date.now();
        finishDrag(true, ev.clientX);
      });

      for (const cancelEv of ['pointercancel', 'lostpointercapture', 'blur']) {
        registerListener(track, cancelEv, () => {
          if (!sliderState.isDragging) return;
          finishDrag(false, NaN);
        });
      }

      registerListener(track, 'click', (ev) => {
        ev.stopPropagation?.();
        ev.preventDefault?.();
        if (sliderState.lastPointerUpAt && Date.now() - sliderState.lastPointerUpAt < 80) {
          return;
        }
        if (sliderState.isDragging) {
          if (sliderState.pointerId !== null && sliderState.pointerId !== undefined && typeof track.releasePointerCapture === 'function') {
            try {
              track.releasePointerCapture(sliderState.pointerId);
            } catch {
              // ignore release error
            }
          }
          sliderState.isDragging = false;
          sliderState.pointerId = null;
          card.classList?.remove('is-dragging');
          track.classList?.remove('is-dragging');
        }
        const rect = typeof track.getBoundingClientRect === 'function' ? track.getBoundingClientRect() : null;
        if (!rect || rect.width <= 0) return;
        const liveTiers = sliderState.tiers;
        const ratio = ratioFromClientX(ev.clientX, rect);
        const idx = idxFromRatio(ratio, liveTiers.length);
        const tierKey = liveTiers[idx];
        if (!tierKey) return;
        sliderState.activeKey = tierKey;
        sliderState.previewKey = tierKey;
        sliderState.lastCommittedKey = tierKey;
        applySliderVisual(sliderState, ratioForIndex(idx, liveTiers.length), tierKey);
        if (typeof sliderState.commitFn === 'function') {
          Promise.resolve(sliderState.commitFn(tierKey)).catch(() => {});
        }
      });

      registerListener(track, 'keydown', (ev) => {
        const liveTiers = sliderState.tiers;
        const curIdx = Math.max(0, liveTiers.indexOf(sliderState.activeKey));
        let nextIdx = curIdx;
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') nextIdx = Math.min(liveTiers.length - 1, curIdx + 1);
        else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') nextIdx = Math.max(0, curIdx - 1);
        else if (ev.key === 'Home') nextIdx = 0;
        else if (ev.key === 'End') nextIdx = liveTiers.length - 1;
        else return;
        ev.stopPropagation?.();
        ev.preventDefault?.();
        if (nextIdx !== curIdx) {
          const nextKey = liveTiers[nextIdx];
          sliderState.activeKey = nextKey;
          sliderState.previewKey = nextKey;
          sliderState.lastCommittedKey = nextKey;
          applySliderVisual(sliderState, ratioForIndex(nextIdx, liveTiers.length), nextKey);
          if (typeof sliderState.commitFn === 'function') {
            Promise.resolve(sliderState.commitFn(nextKey)).catch(() => {});
          }
        }
      });

      card.appendChild(header);
      card.appendChild(track);
      card.appendChild(labelsRow);
      panel.appendChild(card);

      sliderState.card = card;
      sliderState.track = track;
      sliderState.tiersSignature = '';
    } else {
      sliderState.card = card;
      sliderState.track = card.querySelector?.(`[${UI_ATTR}="effort-slider-track"]`) || sliderState.track;
    }

    rebuildSliderTiers(sliderState);
    applySliderVisual(sliderState, sliderState.dragRatio, activeKey);
  }

  function tryFetchFiberQuota() {
    if (fiberFetchPending || !doc) return;
    const now = Date.now();
    if (now - lastFiberFetchAt < 15_000) return;
    lastFiberFetchAt = now;

    const anchor =
      doc.querySelector('[data-testid="settings-button"]') ||
      doc.querySelector('[data-testid="model-selector-trigger"]') ||
      doc.body;
    if (!anchor) return;

    const fiberKey = Object.keys(anchor).find((k) => k.startsWith('__reactFiber$'));
    if (!fiberKey) return;

    let cursor = anchor[fiberKey];
    let depth = 0;
    let service = null;
    while (cursor && depth < 180) {
      let dep = cursor.dependencies?.firstContext;
      let depCount = 0;
      while (dep && depCount < 32) {
        const memoVal = dep.memoizedValue;
        const candidate = memoVal?.core?.cloudCodeService || memoVal?.cloudCodeService;
        if (candidate && typeof candidate.retrieveUserQuotaSummary === 'function') {
          service = candidate;
          break;
        }
        dep = dep.next;
        depCount += 1;
      }
      if (service) break;
      cursor = cursor.return;
      depth += 1;
    }

    if (!service) return;
    fiberFetchPending = true;
    Promise.resolve(service.retrieveUserQuotaSummary(undefined, true))
      .then((res) => {
        if (destroyed) return;
        cachedFiberQuota = normalizeQuotaSummary(res, Date.now());
        if (usageOpen) syncDom();
      })
      .catch(() => {})
      .finally(() => {
        fiberFetchPending = false;
      });
  }

  function resolveQuotaGroups() {
    const pushed = lastPayload && lastPayload.quota;
    if (pushed && Array.isArray(pushed.groups) && pushed.groups.length > 0) {
      return pushed.groups;
    }
    if (cachedFiberQuota && Array.isArray(cachedFiberQuota.groups) && cachedFiberQuota.groups.length > 0) {
      return cachedFiberQuota.groups;
    }
    tryFetchFiberQuota();
    return [];
  }

  function positionUsagePopover(triggerBtn, popover) {
    if (!popover || !popover.style) return;
    const vw =
      (typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth > 0
        ? window.innerWidth
        : doc?.documentElement?.clientWidth) || 1280;
    const vh =
      (typeof window !== 'undefined' && typeof window.innerHeight === 'number' && window.innerHeight > 0
        ? window.innerHeight
        : doc?.documentElement?.clientHeight) || 800;

    const popRect = typeof popover.getBoundingClientRect === 'function' ? popover.getBoundingClientRect() : null;
    const popW = popRect && popRect.width > 0 ? popRect.width : 260;
    const popH = popRect && popRect.height > 0 ? popRect.height : 180;
    const trigRect = typeof triggerBtn?.getBoundingClientRect === 'function' ? triggerBtn.getBoundingClientRect() : null;

    let left = 8;
    let top = 8;
    if (trigRect && (trigRect.width > 0 || trigRect.height > 0)) {
      const rightSpace = vw - trigRect.right - 8;
      left = rightSpace >= popW ? trigRect.right + 8 : trigRect.left;
      top = trigRect.top;
    }

    const clampedLeft = Math.max(8, Math.min(left, Math.max(8, vw - popW - 8)));
    const clampedTop = Math.max(8, Math.min(top, Math.max(8, vh - popH - 8)));

    popover.style.position = 'fixed';
    popover.style.zIndex = '2147483647';
    popover.style.left = `${Math.round(clampedLeft)}px`;
    popover.style.top = `${Math.round(clampedTop)}px`;
  }

  function syncUsageUi(panel, cfg) {
    const nativeUsageRow = panel.querySelector?.('[data-testid="model-selector-view-usage"]');
    const existingTrigger = panel.querySelector?.(`[${UI_ATTR}="usage-trigger"]`);
    const existingPopover = panel.querySelector?.(`[${UI_ATTR}="usage-popover"]`);

    if (!cfg.usageRings) {
      if (nativeUsageRow) nativeUsageRow.removeAttribute?.('data-agide-usage-enhanced');
      if (existingTrigger?.parentNode) existingTrigger.parentNode.removeChild(existingTrigger);
      if (existingPopover?.parentNode) existingPopover.parentNode.removeChild(existingPopover);
      return;
    }

    let triggerBtn = null;
    if (nativeUsageRow) {
      if (existingTrigger?.parentNode) existingTrigger.parentNode.removeChild(existingTrigger);
      nativeUsageRow.setAttribute('data-agide-usage-enhanced', '1');
      registerListener(nativeUsageRow, 'click', (ev) => {
        ev.stopPropagation?.();
        ev.preventDefault?.();
        usageOpen = !usageOpen;
        syncDom();
      });
      triggerBtn = nativeUsageRow;
    } else {
      triggerBtn = existingTrigger;
      if (!triggerBtn) {
        triggerBtn = doc.createElement('button');
        triggerBtn.type = 'button';
        triggerBtn.className = 'agide-usage-trigger';
        triggerBtn.setAttribute(UI_ATTR, 'usage-trigger');
        const lbl = doc.createElement('span');
        lbl.textContent = 'View Usage';
        const arrow = doc.createElement('span');
        arrow.textContent = '>';
        triggerBtn.appendChild(lbl);
        triggerBtn.appendChild(arrow);
        registerListener(triggerBtn, 'click', (ev) => {
          ev.stopPropagation?.();
          ev.preventDefault?.();
          usageOpen = !usageOpen;
          syncDom();
        });
        panel.appendChild(triggerBtn);
      }
    }

    if (!usageOpen) {
      if (existingPopover?.parentNode) existingPopover.parentNode.removeChild(existingPopover);
      return;
    }

    let popover = existingPopover;
    if (!popover) {
      popover = doc.createElement('div');
      popover.className = 'agide-usage-popover';
      popover.setAttribute(UI_ATTR, 'usage-popover');
      for (const evType of ['pointerdown', 'mousedown', 'click']) {
        registerListener(popover, evType, (ev) => {
          ev.stopPropagation?.();
        });
      }
      panel.appendChild(popover);
    }

    const groups = resolveQuotaGroups();
    if (groups.length === 0) {
      popover.setAttribute('data-agide-quota-status', 'offline');
      const section = doc.createElement('div');
      const title = doc.createElement('div');
      title.className = 'agide-usage-group-title';
      title.textContent = 'Quota status';
      section.appendChild(title);

      const row = doc.createElement('div');
      row.className = 'agide-usage-row';
      const meta = doc.createElement('div');
      meta.className = 'agide-usage-meta';
      const lbl = doc.createElement('span');
      lbl.className = 'agide-usage-label';
      lbl.textContent = 'Live quota unavailable';
      meta.appendChild(lbl);

      const badge = doc.createElement('span');
      badge.className = 'agide-usage-offline-badge';
      badge.textContent = 'Offline';

      row.appendChild(meta);
      row.appendChild(badge);
      section.appendChild(row);
      popover.replaceChildren(section);
      positionUsagePopover(triggerBtn, popover);
      return;
    }

    popover.setAttribute('data-agide-quota-status', 'live');
    const children = [];
    for (const group of groups) {
      const section = doc.createElement('div');
      const title = doc.createElement('div');
      title.className = 'agide-usage-group-title';
      title.textContent = group.displayName || 'Models';
      section.appendChild(title);

      const buckets = Array.isArray(group.buckets) ? group.buckets : [];
      for (const b of buckets) {
        const row = doc.createElement('div');
        row.className = 'agide-usage-row';

        const meta = doc.createElement('div');
        meta.className = 'agide-usage-meta';
        const lbl = doc.createElement('span');
        lbl.className = 'agide-usage-label';
        lbl.textContent = b.label || 'Limit';
        const reset = doc.createElement('span');
        reset.className = 'agide-usage-reset';
        reset.textContent = b.resetText ? `Resets in ${b.resetText}` : 'Active';
        meta.appendChild(lbl);
        meta.appendChild(reset);

        const ringWrap = doc.createElement('div');
        ringWrap.className = 'agide-usage-ring-wrap';
        const color = b.color || getQuotaRingColor(b.percentLeft);
        ringWrap.appendChild(createQuotaRingSvg(doc, b.percentLeft, color));
        const pct = doc.createElement('span');
        pct.className = 'agide-usage-pct';
        pct.textContent = `${b.percentLeft ?? 0}%`;
        if (pct.style) pct.style.color = color;
        ringWrap.appendChild(pct);

        row.appendChild(meta);
        row.appendChild(ringWrap);
        section.appendChild(row);
      }
      children.push(section);
    }
    popover.replaceChildren(...children);
    positionUsagePopover(triggerBtn, popover);
  }

  function syncDom() {
    if (destroyed || !doc || !doc.head || !doc.body) return;
    pruneDisconnectedListeners();
    const cfg = normalizeModelAppearanceConfig(lastPayload);
    if (!cfg.enabled) {
      removeOwnedNodes(doc);
      return;
    }

    if (doc.documentElement) {
      doc.documentElement.setAttribute(INTENSITY_ATTR, cfg.animationIntensity);
    }

    syncTriggers(cfg);

    const panels = Array.from(doc.querySelectorAll?.('[data-testid="model-selector-panel"]') || []);
    for (const panel of panels) {
      decoratePanelRows(panel, cfg);
      syncEffortSlider(panel, cfg);
      syncUsageUi(panel, cfg);
    }
  }

  function scheduleSync() {
    if (destroyed || syncScheduled) return;
    syncScheduled = true;
    const flush = () => {
      syncScheduled = false;
      syncDom();
    };
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(flush);
    } else {
      Promise.resolve().then(flush);
    }
  }

  function ensureObserver() {
    if (observer || !doc || typeof MutationObserver !== 'function' || !doc.body) return;
    observer = new MutationObserver((mutations) => {
      if (destroyed) return;
      for (const m of mutations) {
        const target = m.target;
        if (target === styleEl) continue;
        if (target && (target.getAttribute?.(UI_ATTR) || target.closest?.(`[${UI_ATTR}]`))) {
          continue;
        }
        if (m.type === 'attributes' && typeof m.attributeName === 'string' && m.attributeName.startsWith('data-agide-')) {
          continue;
        }
        scheduleSync();
        break;
      }
    });
    observer.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-label', 'data-model-label', 'data-effort', 'aria-expanded', 'class'],
      characterData: true,
    });
  }

  function update(payload) {
    if (destroyed || !doc) return;
    lastPayload = payload && typeof payload === 'object' ? payload : {};

    if (!doc.head || !doc.body) {
      if (!domReadyHooked && typeof doc.addEventListener === 'function') {
        domReadyHooked = true;
        doc.addEventListener('DOMContentLoaded', onDomReady, { once: true });
      }
      return;
    }

    const cfg = normalizeModelAppearanceConfig(lastPayload);
    const css = buildModelAppearanceCss(cfg);

    if (!css) {
      if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
      styleEl = null;
      lastCss = null;
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      removeOwnedNodes(doc);
      doc.documentElement?.removeAttribute(INTENSITY_ATTR);
      doc.documentElement?.removeAttribute(BRIDGE_ATTR);
      return;
    }

    const el = ensureStyleElement();
    if (el && css !== lastCss) {
      el.textContent = css;
      lastCss = css;
    }
    ensureObserver();
    syncDom();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    resetAllDragStates();
    activeSliderStates.clear();
    if (domReadyHooked && doc && typeof doc.removeEventListener === 'function') {
      try {
        doc.removeEventListener('DOMContentLoaded', onDomReady, { once: true });
      } catch {
        // ignore
      }
      domReadyHooked = false;
    }
    clearAllListeners();
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (styleEl && styleEl.parentNode) {
      styleEl.parentNode.removeChild(styleEl);
    }
    styleEl = null;
    lastCss = null;
    if (doc) {
      removeOwnedNodes(doc);
      doc.documentElement?.removeAttribute(BRIDGE_ATTR);
      doc.documentElement?.removeAttribute(INTENSITY_ATTR);
    }
    if (typeof globalThis !== 'undefined' && globalThis[GLOBAL_KEY] === api) {
      try {
        delete globalThis[GLOBAL_KEY];
      } catch {
        globalThis[GLOBAL_KEY] = null;
      }
    }
  }

  const api = {
    version: VERSION,
    get destroyed() {
      return destroyed;
    },
    update,
    destroy,
    delegateEffortSelection,
  };
  return api;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const prev = globalThis[GLOBAL_KEY];
  if (prev && (prev.version !== VERSION || prev.destroyed) && typeof prev.destroy === 'function') {
    try {
      prev.destroy();
    } catch {
      // ignore cleanup error from older version
    }
  }
  if (!globalThis[GLOBAL_KEY] || globalThis[GLOBAL_KEY].version !== VERSION || globalThis[GLOBAL_KEY].destroyed) {
    globalThis[GLOBAL_KEY] = createModelAppearanceController(document);
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    VERSION,
    GLOBAL_KEY,
    STOP_INSET_PX,
    ELEMENT_BADGES,
    EFFORT_TIERS,
    EFFORT_ORDER,
    STAR_SEEDS,
    detectProvider,
    getElementBadge,
    normalizeEffortKey,
    getEffortTheme,
    ratioFromClientX,
    idxFromRatio,
    ratioForIndex,
    resolveModelSelectorContext,
    getQuotaRingColor,
    formatResetCountdown,
    normalizeQuotaSummary,
    normalizeModelAppearanceConfig,
    buildModelAppearanceCss,
    createModelAppearanceController,
  };
}
