import { HEX_COLOR_RE, type ProjectStyle, type TintIntensity } from './schema';

export const MANAGED_COLOR_KEYS = [
  'titleBar.activeBackground',
  'titleBar.activeForeground',
  'titleBar.inactiveBackground',
  'titleBar.inactiveForeground',
  'activityBar.background',
  'activityBar.foreground',
  'statusBar.background',
  'statusBar.foreground',
  'statusBarItem.remoteBackground',
] as const;

export type ManagedColorKey = (typeof MANAGED_COLOR_KEYS)[number];

interface Rgb {
  r: number;
  g: number;
  b: number;
}

const DARK_BASE_HEX = '#181a20';
const LIGHT_BASE_HEX = '#f3f4f6';
const LIGHT_FG = '#ffffff';
const DARK_FG = '#111318';

const INTENSITY_WEIGHTS: Record<TintIntensity, number> = {
  subtle: 0.18,
  balanced: 0.38,
  vivid: 0.9,
};

function mixWithAccessibleContrast(baseHex: string, accentHex: string, weight: number): string {
  const clamped = Math.max(0, Math.min(1, weight));
  const bestContrast = (hex: string): number =>
    Math.max(contrastRatio(hex, LIGHT_FG), contrastRatio(hex, DARK_FG));

  const initial = mixHex(baseHex, accentHex, clamped);
  if (bestContrast(initial) >= 4.5) {
    return initial;
  }

  // Nudge weight away from the mid-luminance crossover until WCAG AA (>= 4.5) holds.
  for (let delta = 0.04; delta <= 0.5; delta += 0.04) {
    if (clamped - delta >= 0) {
      const darker = mixHex(baseHex, accentHex, clamped - delta);
      if (bestContrast(darker) >= 4.5) return darker;
    }
    if (clamped + delta <= 1) {
      const lighter = mixHex(baseHex, accentHex, clamped + delta);
      if (bestContrast(lighter) >= 4.5) return lighter;
    }
  }
  return initial;
}

function parseHex(hex: string): Rgb {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  if (!/^[\da-f]{6}$/i.test(clean)) {
    throw new Error(`Invalid hex color: ${hex}`);
  }
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function toHex(rgb: Rgb): string {
  const clampByte = (v: number): string =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0');
  return `#${clampByte(rgb.r)}${clampByte(rgb.g)}${clampByte(rgb.b)}`;
}

function mixHex(baseHex: string, accentHex: string, weight: number): string {
  const w = Math.max(0, Math.min(1, weight));
  const base = parseHex(baseHex);
  const accent = parseHex(accentHex);
  return toHex({
    r: base.r * (1 - w) + accent.r * w,
    g: base.g * (1 - w) + accent.g * w,
    b: base.b * (1 - w) + accent.b * w,
  });
}

function linearizeChannel(channel255: number): number {
  const srgb = channel255 / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

/** Computes WCAG 2.1 relative luminance in `[0, 1]` for a `#rrggbb` color. */
export function relativeLuminance(hex: string): number {
  const { r, g, b } = parseHex(hex);
  return (
    0.2126 * linearizeChannel(r) +
    0.7152 * linearizeChannel(g) +
    0.0722 * linearizeChannel(b)
  );
}

/** Computes WCAG 2.1 contrast ratio in `[1, 21]` between two `#rrggbb` colors. */
export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Selects `#ffffff` or `#111318` based on higher WCAG contrast against `bgHex`. */
export function pickContrastForeground(bgHex: string): typeof LIGHT_FG | typeof DARK_FG {
  const whiteContrast = contrastRatio(bgHex, LIGHT_FG);
  const darkContrast = contrastRatio(bgHex, DARK_FG);
  return whiteContrast >= darkContrast ? LIGHT_FG : DARK_FG;
}

/**
 * Generates VS Code `workbench.colorCustomizations` entries restricted to `MANAGED_COLOR_KEYS`
 * for the configured `tintTargets` and `intensity` (`subtle` | `balanced` | `vivid`).
 */
export function buildColorCustomizations(
  projectStyle: ProjectStyle | null | undefined,
  options?: { baseTheme?: 'dark' | 'light' },
): Partial<Record<ManagedColorKey, string>> {
  if (!projectStyle?.color || !HEX_COLOR_RE.test(projectStyle.color)) {
    return {};
  }
  const targets = new Set(projectStyle.tintTargets ?? []);
  if (targets.size === 0) {
    return {};
  }

  const baseHex = options?.baseTheme === 'light' ? LIGHT_BASE_HEX : DARK_BASE_HEX;
  const intensity: TintIntensity = projectStyle.intensity ?? 'balanced';
  const weight = INTENSITY_WEIGHTS[intensity] ?? INTENSITY_WEIGHTS.balanced;
  const accent = projectStyle.color.toLowerCase();

  const result: Partial<Record<ManagedColorKey, string>> = {};

  if (targets.has('titleBar')) {
    const activeBg = mixWithAccessibleContrast(baseHex, accent, weight);
    const inactiveBg = mixWithAccessibleContrast(baseHex, accent, weight * 0.72);
    result['titleBar.activeBackground'] = activeBg;
    result['titleBar.activeForeground'] = pickContrastForeground(activeBg);
    result['titleBar.inactiveBackground'] = inactiveBg;
    result['titleBar.inactiveForeground'] = pickContrastForeground(inactiveBg);
  }

  if (targets.has('activityBar')) {
    const activityBg = mixWithAccessibleContrast(baseHex, accent, Math.min(1, weight * 0.92));
    result['activityBar.background'] = activityBg;
    result['activityBar.foreground'] = pickContrastForeground(activityBg);
  }

  if (targets.has('statusBar')) {
    const statusBg = mixWithAccessibleContrast(baseHex, accent, weight);
    const remoteBg = mixWithAccessibleContrast(baseHex, accent, Math.min(1, weight * 1.12));
    result['statusBar.background'] = statusBg;
    result['statusBar.foreground'] = pickContrastForeground(statusBg);
    result['statusBarItem.remoteBackground'] = remoteBg;
  }

  return result;
}

/** Removes only keys managed by this extension from a `workbench.colorCustomizations` object. */
export function stripManagedColorKeys(
  existing: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!existing || typeof existing !== 'object') return {};
  const managed = new Set<string>(MANAGED_COLOR_KEYS);
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(existing)) {
    if (!managed.has(key)) {
      next[key] = value;
    }
  }
  return next;
}
