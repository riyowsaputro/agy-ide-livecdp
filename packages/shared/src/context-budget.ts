import { parseModelInfo, type ParsedModelInfo, type ParsedTranscript } from './transcript-reader';

export type BudgetLevel = 'healthy' | 'moderate' | 'elevated' | 'saturated';

export interface BudgetLevelInfo {
  level: BudgetLevel;
  color: string;
}

export interface ContextBudgetSummary {
  apiTokens: number;
  effectiveTokens: number;
  kappa: number;
  ceiling: number;
  compactionThreshold: number;
  percent: number;
  level: BudgetLevel;
  color: string;
  nearCompaction: boolean;
  model: ParsedModelInfo | null;
}

export const KAPPA_MIN = 0.7;
export const KAPPA_MAX = 1.5;

export const BUDGET_COLORS: Record<BudgetLevel, string> = {
  healthy: '#6ba9ff',
  moderate: '#41c878',
  elevated: '#ffd647',
  saturated: '#ff666a',
};

/** Estimates token count from character length (~4 chars per token). */
export function estimateTokensFromChars(chars: number): number {
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  return Math.ceil(chars / 4);
}

/**
 * Computes calibration factor `kappa = clamp((apiTokens - baseline) / histEstimate, 0.7, 1.5)`.
 * Returns `1` when `histEstimate <= 0` or `apiTokens <= baseline`.
 */
export function computeKappa(apiTokens: number, baseline: number, histEstimate: number): number {
  if (!Number.isFinite(histEstimate) || histEstimate <= 0) return 1;
  if (!Number.isFinite(apiTokens) || !Number.isFinite(baseline) || apiTokens <= baseline) return 1;
  const raw = (apiTokens - baseline) / histEstimate;
  return Math.min(KAPPA_MAX, Math.max(KAPPA_MIN, raw));
}

/**
 * Determines context window ceiling from user override, inline `(200k)`/`(2M)` suffix,
 * or model family defaults (`1_000_000` Gemini 3+/4 & Claude, `128_000` GPT-OSS/GPT-4).
 */
export function getModelCeiling(
  model: string | null | undefined,
  ceilingOverride?: number | null,
): number {
  if (typeof ceilingOverride === 'number' && Number.isFinite(ceilingOverride) && ceilingOverride > 0) {
    return Math.round(ceilingOverride);
  }

  const raw = typeof model === 'string' ? model.trim() : '';
  if (raw) {
    const inlineMatch = raw.match(/\((\d+(?:\.\d+)?)\s*([km])\)/i);
    if (inlineMatch) {
      const value = Number.parseFloat(inlineMatch[1]);
      const unit = inlineMatch[2].toLowerCase();
      if (Number.isFinite(value) && value > 0) {
        return Math.round(value * (unit === 'm' ? 1_000_000 : 1_000));
      }
    }

    if (/gemini[-_\s]*(?:[3-9]|\d{2,})/i.test(raw) || /claude/i.test(raw)) {
      return 1_000_000;
    }

    if (/gpt[-_\s]*(?:oss|4)/i.test(raw)) {
      return 128_000;
    }
  }

  return 1_000_000;
}

/** Returns compaction threshold (`512_000` for Gemini 4, `256_000` for earlier models). */
export function getCompactionThreshold(model: string | null | undefined): number {
  const raw = typeof model === 'string' ? model.trim() : '';
  if (/gemini[-_\s]*4/i.test(raw)) {
    return 512_000;
  }
  return 256_000;
}

/** Classifies context utilization percentage into budget level and indicator color. */
export function getBudgetLevel(percent: number): BudgetLevelInfo {
  const pct = Number.isFinite(percent) ? percent : 0;
  if (pct < 17.5) return { level: 'healthy', color: BUDGET_COLORS.healthy };
  if (pct < 42.5) return { level: 'moderate', color: BUDGET_COLORS.moderate };
  if (pct < 80) return { level: 'elevated', color: BUDGET_COLORS.elevated };
  return { level: 'saturated', color: BUDGET_COLORS.saturated };
}

/** Computes calibrated context budget metrics from a parsed transcript. */
export function computeContextBudget(
  transcript: ParsedTranscript | null | undefined,
  options?: {
    model?: string | null;
    ceilingOverride?: number | null;
    baselineTokens?: number;
  },
): ContextBudgetSummary {
  const rawModel = options?.model ?? transcript?.latestModel?.rawModel ?? null;
  const model = rawModel ? parseModelInfo(rawModel) : null;

  const apiTokens = transcript?.activeContextTokens ?? 0;
  const histEstimate = estimateTokensFromChars(transcript?.histChars ?? 0);
  const pendingEstimate = estimateTokensFromChars(transcript?.pendingChars ?? 0);
  const baseline = options?.baselineTokens ?? 0;

  const kappa = computeKappa(apiTokens, baseline, histEstimate);
  const effectiveTokens = Math.max(0, Math.round(apiTokens + pendingEstimate * kappa));

  const ceiling = getModelCeiling(rawModel, options?.ceilingOverride);
  const compactionThreshold = getCompactionThreshold(rawModel);
  const percent = ceiling > 0 ? (effectiveTokens / ceiling) * 100 : 0;
  const { level, color } = getBudgetLevel(percent);

  return {
    apiTokens,
    effectiveTokens,
    kappa,
    ceiling,
    compactionThreshold,
    percent,
    level,
    color,
    nearCompaction: effectiveTokens >= compactionThreshold,
    model,
  };
}
