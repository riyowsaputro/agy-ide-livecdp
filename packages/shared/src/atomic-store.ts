import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const RENAME_BACKOFF_MS = [25, 50, 100, 200, 400] as const;
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const DEFAULT_MAX_READ_BYTES = 2 * 1024 * 1024;

const writeChains = new Map<string, Promise<void>>();

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type RenameFn = (src: string, dest: string) => Promise<void>;

/**
 * Renames `src` to `dest` with bounded 5-attempt exponential backoff on Windows
 * transient locking errors (`EPERM`, `EACCES`, `EBUSY`).
 */
export async function renameWithRetry(
  src: string,
  dest: string,
  renameFn: RenameFn = fs.promises.rename,
  backoffMs: readonly number[] = RENAME_BACKOFF_MS,
): Promise<void> {
  let attempt = 0;
  while (true) {
    try {
      await renameFn(src, dest);
      return;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (!code || !RETRYABLE_RENAME_CODES.has(code) || attempt >= backoffMs.length) {
        throw err;
      }
      const waitMs = backoffMs[attempt];
      attempt += 1;
      await delay(waitMs);
    }
  }
}

/**
 * Serializes writes per target path, writes to `<file>.<pid>.<nonce>.tmp`,
 * flushes with `fh.sync()`, closes the handle, and atomically renames into place.
 */
export function writeJsonAtomic(
  filePath: string,
  data: unknown,
  options?: { renameFn?: RenameFn; backoffMs?: readonly number[] },
): Promise<void> {
  const resolved = path.resolve(filePath);
  const previous = writeChains.get(resolved) ?? Promise.resolve();

  const current = previous
    .catch(() => undefined)
    .then(async () => {
      const dir = path.dirname(resolved);
      await fs.promises.mkdir(dir, { recursive: true });

      const nonce = crypto.randomBytes(6).toString('hex');
      const tmpPath = `${resolved}.${process.pid}.${nonce}.tmp`;
      const payload = `${JSON.stringify(data, null, 2)}\n`;

      let fh: fs.promises.FileHandle | null = null;
      try {
        fh = await fs.promises.open(tmpPath, 'w', 0o600);
        await fh.writeFile(payload, 'utf8');
        await fh.sync();
      } finally {
        if (fh) {
          await fh.close();
        }
      }

      try {
        await renameWithRetry(
          tmpPath,
          resolved,
          options?.renameFn ?? fs.promises.rename,
          options?.backoffMs ?? RENAME_BACKOFF_MS,
        );
      } catch (err) {
        await fs.promises.unlink(tmpPath).catch(() => undefined);
        throw err;
      }
    });

  const settled = current.finally(() => {
    if (writeChains.get(resolved) === settled) {
      writeChains.delete(resolved);
    }
  });

  writeChains.set(resolved, settled);
  return current;
}

/**
 * Safely reads and parses a JSON file using `lstat` guards (`isFile()`, not symlink,
 * and `size <= maxBytes`). Returns `null` on `ENOENT`, symlink/oversize rejection, or JSON parse failure.
 */
export async function readJsonSafe<T = unknown>(
  filePath: string,
  maxBytes: number = DEFAULT_MAX_READ_BYTES,
): Promise<T | null> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(filePath);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') return null;
    return null;
  }

  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) {
    return null;
  }

  try {
    const raw = await fs.promises.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
