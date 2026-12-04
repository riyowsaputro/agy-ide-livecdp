function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Merges a color customization `patch` into `existing` while clearing any stale keys
 * in `managedKeys` and preserving all unrelated user keys untouched.
 */
export function mergeColorCustomizations(
  existing: Record<string, unknown> | null | undefined,
  patch: Record<string, string | undefined> | null | undefined,
  managedKeys: readonly string[],
): Record<string, unknown> {
  const managed = new Set(managedKeys);
  const next: Record<string, unknown> = {};

  if (isPlainRecord(existing)) {
    for (const [key, value] of Object.entries(existing)) {
      if (!managed.has(key)) {
        next[key] = value;
      }
    }
  }

  if (isPlainRecord(patch)) {
    for (const [key, value] of Object.entries(patch)) {
      if (typeof value === 'string' && value.length > 0) {
        next[key] = value;
      }
    }
  }

  return next;
}

/**
 * Removes all keys listed in `managedKeys` from `existing`, preserving every
 * unrelated user customization key.
 */
export function stripManagedColorCustomizations(
  existing: Record<string, unknown> | null | undefined,
  managedKeys: readonly string[],
): Record<string, unknown> {
  if (!isPlainRecord(existing)) {
    return {};
  }

  const managed = new Set(managedKeys);
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(existing)) {
    if (!managed.has(key)) {
      next[key] = value;
    }
  }
  return next;
}
