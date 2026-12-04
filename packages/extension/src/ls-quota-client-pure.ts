import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeQuotaSummary,
  type NormalizedQuotaSummary,
} from '@agide-appearance/shared';

export const HUB_FILE_RE = /^hub_.*\.json$/i;
export const MAX_HUB_FILE_BYTES = 64 * 1024;

export interface DaemonHubDescriptor {
  filePath: string;
  pid: number;
  httpsPort: number | null;
  httpPort: number | null;
  csrfToken: string;
  lsVersion: string | null;
  mtimeMs: number;
}

export interface LiveQuotaSnapshot {
  available: boolean;
  source: 'live' | 'offline';
  pid: number | null;
  lsVersion: string | null;
  summary: NormalizedQuotaSummary | null;
  error: string | null;
}

/**
 * Checks whether a process PID is alive via signal 0.
 * Treats `EPERM` (process exists, owned by another user/elevation) as alive
 * and `ESRCH` (no such process) as dead.
 */
export function isPidAlive(
  pid: number,
  killFn: (targetPid: number, signal: number) => void = process.kill,
): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    killFn(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code === 'EPERM';
  }
}

/** Returns the default Antigravity daemon directories checked for `hub_*.json`. */
export function getDefaultDaemonDirs(homeDir: string = os.homedir()): string[] {
  return [
    path.join(homeDir, '.gemini', 'antigravity', 'daemon'),
    path.join(homeDir, '.gemini', 'antigravity-ide', 'daemon'),
  ];
}

function parsePort(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (value < 1 || value > 65535) return null;
  return value;
}

/** Validates a parsed `hub_*.json` payload into a `DaemonHubDescriptor` or null. */
export function parseHubDescriptor(
  raw: unknown,
  filePath: string,
  mtimeMs: number,
): DaemonHubDescriptor | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  if (typeof obj.pid !== 'number' || !Number.isInteger(obj.pid) || obj.pid <= 0) {
    return null;
  }

  if (typeof obj.csrfToken !== 'string' || !obj.csrfToken.trim()) {
    return null;
  }

  const httpsPort = parsePort(obj.httpsPort);
  const httpPort = parsePort(obj.httpPort);
  if (httpsPort === null && httpPort === null) {
    return null;
  }

  const lsVersion =
    typeof obj.lsVersion === 'string' && obj.lsVersion.trim()
      ? obj.lsVersion.trim()
      : null;

  return {
    filePath,
    pid: obj.pid,
    httpsPort,
    httpPort,
    csrfToken: obj.csrfToken.trim(),
    lsVersion,
    mtimeMs: Number.isFinite(mtimeMs) ? mtimeMs : 0,
  };
}

/**
 * Discovers `hub_*.json` daemon descriptors across Antigravity daemon directories,
 * filtering strictly by live PID and sorting newest `mtimeMs` first.
 */
export async function discoverLiveDaemonHubs(options?: {
  daemonDirs?: readonly string[];
  homeDir?: string;
  isPidAliveFn?: (pid: number) => boolean;
}): Promise<DaemonHubDescriptor[]> {
  const dirs = options?.daemonDirs ?? getDefaultDaemonDirs(options?.homeDir);
  const checkPid = options?.isPidAliveFn ?? ((pid: number) => isPidAlive(pid));
  const hubs: DaemonHubDescriptor[] = [];

  for (const dir of dirs) {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isFile() || !HUB_FILE_RE.test(entry.name)) {
        continue;
      }

      const filePath = path.join(dir, entry.name);
      let stat: fs.Stats;
      try {
        stat = await fs.promises.lstat(filePath);
      } catch {
        continue;
      }

      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_HUB_FILE_BYTES) {
        continue;
      }

      let parsed: unknown;
      try {
        const raw = await fs.promises.readFile(filePath, 'utf8');
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }

      const descriptor = parseHubDescriptor(parsed, filePath, stat.mtimeMs);
      if (!descriptor) continue;
      if (!checkPid(descriptor.pid)) continue;

      hubs.push(descriptor);
    }
  }

  hubs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return hubs;
}

/** Builds a normalized live quota snapshot from a raw LS RPC JSON payload. */
export function normalizeQuotaResponse(
  raw: unknown,
  hub: Pick<DaemonHubDescriptor, 'pid' | 'lsVersion'>,
  nowMs: number = Date.now(),
): LiveQuotaSnapshot {
  return {
    available: true,
    source: 'live',
    pid: hub.pid,
    lsVersion: hub.lsVersion,
    summary: normalizeQuotaSummary(raw, nowMs),
    error: null,
  };
}

/** Builds an offline quota snapshot when no live LS hub responds. */
export function buildOfflineQuotaSnapshot(error: string | null = null): LiveQuotaSnapshot {
  return {
    available: false,
    source: 'offline',
    pid: null,
    lsVersion: null,
    summary: null,
    error,
  };
}
