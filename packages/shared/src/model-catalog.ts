export type ModelProvider = 'google' | 'anthropic' | 'openai' | 'other';

export interface ElementBadge {
  number: string;
  symbol: string;
  color: string;
  subtitle: string;
}

export type EffortKey = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface EffortTheme {
  key: EffortKey;
  nativeLabel: string;
  displayLabel: string;
  accent: string;
  gradientStart: string;
  gradientEnd: string;
  glow: string;
}

export interface ProtobufTimestampLike {
  seconds?: number | string | bigint;
  nanos?: number;
}

export type QuotaResetInput = string | ProtobufTimestampLike | null | undefined;

export interface NormalizedQuotaBucket {
  bucketId: string;
  label: string;
  window: string;
  remainingFraction: number;
  percentLeft: number;
  color: string;
  resetTimeIso: string;
  resetText: string;
}

export interface NormalizedQuotaGroup {
  displayName: string;
  buckets: NormalizedQuotaBucket[];
}

export interface NormalizedQuotaSummary {
  fetchedAt: number;
  groups: NormalizedQuotaGroup[];
}

const ANTHROPIC_RE = /^\s*(?:Claude|Anthropic)\b/i;
const GOOGLE_RE = /^\s*(?:Gemini|Google|Orchestrator)\b/i;
const OPENAI_RE = /^\s*(?:GPT|OpenAI|o[134](?:\b|-))/i;
const ELEMENT_BADGE_RE = /^Gemini 4 (Hydrogen|Argon|Neon|Carbon)(?:$|\s*\()/i;

const ELEMENT_BADGES: Record<'hydrogen' | 'carbon' | 'neon' | 'argon', ElementBadge> = {
  hydrogen: {
    number: '1',
    symbol: 'H',
    color: '#78bfff',
    subtitle: 'Fast everyday tasks',
  },
  carbon: {
    number: '6',
    symbol: 'C',
    color: '#e4ae64',
    subtitle: 'Long, demanding projects',
  },
  neon: {
    number: '10',
    symbol: 'Ne',
    color: '#50c5b4',
    subtitle: 'Deep reasoning with fast turnaround',
  },
  argon: {
    number: '18',
    symbol: 'Ar',
    color: '#b796ee',
    subtitle: 'Complex engineering workflows',
  },
};

export const EFFORT_TIERS: Record<EffortKey, EffortTheme> = {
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

const WINDOW_LABELS: Record<string, string> = {
  weekly: 'Weekly limit',
  '5h': '5h limit',
  daily: 'Daily limit',
};

/** Detects the model provider family from a display model name. */
export function detectProvider(modelName: string): ModelProvider {
  if (typeof modelName !== 'string') return 'other';
  if (ANTHROPIC_RE.test(modelName)) return 'anthropic';
  if (GOOGLE_RE.test(modelName)) return 'google';
  if (OPENAI_RE.test(modelName)) return 'openai';
  return 'other';
}

/** Returns periodic-table badge metadata for Gemini 4 element models, or null. */
export function getElementBadge(modelName: string): ElementBadge | null {
  if (typeof modelName !== 'string') return null;
  const match = ELEMENT_BADGE_RE.exec(modelName.trim());
  if (!match) return null;
  const key = match[1].toLowerCase() as keyof typeof ELEMENT_BADGES;
  return ELEMENT_BADGES[key] ?? null;
}

/** Returns the cosmic effort theme for an effort key or alias, or null if unknown. */
export function getEffortTheme(effortKey: string): EffortTheme | null {
  if (typeof effortKey !== 'string') return null;
  const normalized = effortKey.trim().toLowerCase();
  if (normalized === 'extra' || normalized === 'extra high' || normalized === 'extra_high' || normalized === 'extra-high') {
    return EFFORT_TIERS.xhigh;
  }
  if (Object.prototype.hasOwnProperty.call(EFFORT_TIERS, normalized)) {
    return EFFORT_TIERS[normalized as EffortKey];
  }
  return null;
}

/** Maps a remaining percentage [0..100] to the quota ring status color. */
export function getQuotaRingColor(percentLeft: number): string {
  if (percentLeft < 10) return '#ed6a68';
  if (percentLeft < 30) return '#d8a548';
  return '#66a34f';
}

function parseResetTimeMs(resetTime: QuotaResetInput): number | null {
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

/** Formats a reset timestamp (ISO string or protobuf Timestamp) as 'Xd Yh', 'Xh Ym', or 'Xm'. */
export function formatResetCountdown(resetTime: QuotaResetInput, nowMs: number = Date.now()): string {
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

function extractRemainingFraction(bucket: Record<string, unknown>): number {
  let fraction = 0;
  if (typeof bucket.remainingFraction === 'number' && Number.isFinite(bucket.remainingFraction)) {
    fraction = bucket.remainingFraction;
  } else if (bucket.remaining && typeof bucket.remaining === 'object') {
    const rem = bucket.remaining as Record<string, unknown>;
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

function detectBucketWindow(bucket: Record<string, unknown>, bucketId: string): string {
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

/**
 * Normalizes a RetrieveUserQuotaSummary payload from either Connect-RPC JSON
 * or renderer protobuf-es shapes into a uniform structure for the UI.
 */
export function normalizeQuotaSummary(
  raw: unknown,
  nowMs: number = Date.now(),
): NormalizedQuotaSummary {
  const fetchedAt = Number.isFinite(nowMs) ? nowMs : Date.now();
  if (!raw || typeof raw !== 'object') {
    return { fetchedAt, groups: [] };
  }

  const rawObj = raw as Record<string, unknown>;
  const rawGroups = Array.isArray(rawObj.groups) ? rawObj.groups : [];
  const groups: NormalizedQuotaGroup[] = [];

  for (const g of rawGroups) {
    if (!g || typeof g !== 'object') continue;
    const groupObj = g as Record<string, unknown>;
    const displayName =
      typeof groupObj.displayName === 'string'
        ? groupObj.displayName
        : typeof groupObj.name === 'string'
          ? groupObj.name
          : '';
    const rawBuckets = Array.isArray(groupObj.buckets) ? groupObj.buckets : [];
    const buckets: NormalizedQuotaBucket[] = [];

    for (const b of rawBuckets) {
      if (!b || typeof b !== 'object') continue;
      const bucketObj = b as Record<string, unknown>;
      const bucketId =
        typeof bucketObj.bucketId === 'string'
          ? bucketObj.bucketId
          : typeof bucketObj.id === 'string'
            ? bucketObj.id
            : '';
      const window = detectBucketWindow(bucketObj, bucketId);
      const label =
        WINDOW_LABELS[window] ??
        (typeof bucketObj.label === 'string' && bucketObj.label.trim()
          ? bucketObj.label.trim()
          : bucketId || 'Quota limit');
      const remainingFraction = extractRemainingFraction(bucketObj);
      const percentLeft = Math.round(remainingFraction * 100);
      const color = getQuotaRingColor(percentLeft);

      const resetInput = (bucketObj.resetTime ?? bucketObj.resetTimeIso) as QuotaResetInput;
      const resetMs = parseResetTimeMs(resetInput);
      const resetTimeIso = resetMs !== null ? new Date(resetMs).toISOString() : '';
      const resetText = formatResetCountdown(resetInput, fetchedAt);

      buckets.push({
        bucketId,
        label,
        window,
        remainingFraction,
        percentLeft,
        color,
        resetTimeIso,
        resetText,
      });
    }

    groups.push({ displayName, buckets });
  }

  return { fetchedAt, groups };
}
