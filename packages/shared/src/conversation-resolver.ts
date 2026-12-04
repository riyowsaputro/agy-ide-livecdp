import fs from 'node:fs';
import path from 'node:path';
import { getBrainDir, getConversationDbPath, normalizeWorkspaceKey } from './paths';

const SQLITE_BUSY_BACKOFF_MS = [30, 60, 120] as const;

export interface ResolvedConversation {
  conversationId: string;
  title: string;
  status: string;
  lastModifiedTime: string;
  childCount: number;
  source: 'sqlite' | 'brain-scan';
}

export type SqliteModule = typeof import('node:sqlite');
export type SqliteLoader = () => Promise<SqliteModule | null>;

export interface ResolveConversationOptions {
  dbPath?: string;
  brainDir?: string;
  sqliteLoader?: SqliteLoader;
  busyBackoffMs?: readonly number[];
}

interface RawSummaryRow {
  conversation_id: string;
  title: string;
  status: string;
  last_modified_time: string;
  workspace_uris: string;
  nesting_depth: number;
  parent_conversation_id: string;
}

async function defaultSqliteLoader(): Promise<SqliteModule | null> {
  try {
    return await import('node:sqlite');
  } catch {
    return null;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isSqliteBusyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { code?: unknown; errcode?: unknown; message?: unknown };
  if (anyErr.code === 'SQLITE_BUSY' || anyErr.errcode === 5) return true;
  if (typeof anyErr.message === 'string') {
    return /SQLITE_BUSY|database is locked/i.test(anyErr.message);
  }
  return false;
}

function parseWorkspaceUris(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

function parseTimestampForSort(raw: string): number {
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

async function queryFromSqlite(
  workspaceKey: string,
  dbPath: string,
  sqliteLoader: SqliteLoader,
  backoffMs: readonly number[],
): Promise<ResolvedConversation | null> {
  if (!fs.existsSync(dbPath)) return null;

  const sqliteMod = await sqliteLoader();
  if (!sqliteMod?.DatabaseSync) return null;

  let attempt = 0;
  while (true) {
    let db: InstanceType<SqliteModule['DatabaseSync']> | null = null;
    try {
      db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });
      const rows = db
        .prepare(
          `SELECT conversation_id, title, status, last_modified_time, workspace_uris, nesting_depth, parent_conversation_id
           FROM conversation_summaries
           ORDER BY last_modified_time DESC`,
        )
        .all() as unknown as RawSummaryRow[];

      const matching = rows.filter((row) => {
        if (!workspaceKey) return true;
        const uris = parseWorkspaceUris(row.workspace_uris);
        return uris.some((uri) => normalizeWorkspaceKey(uri) === workspaceKey);
      });

      if (matching.length === 0) {
        return null;
      }

      matching.sort((a, b) => {
        const aRoot = Number(a.nesting_depth) === 0 ? 0 : 1;
        const bRoot = Number(b.nesting_depth) === 0 ? 0 : 1;
        if (aRoot !== bRoot) return aRoot - bRoot;
        const timeDiff = parseTimestampForSort(b.last_modified_time) - parseTimestampForSort(a.last_modified_time);
        if (timeDiff !== 0) return timeDiff;
        return String(b.last_modified_time).localeCompare(String(a.last_modified_time));
      });

      const best = matching[0];
      const childCount = rows.reduce((count, row) => {
        return row.parent_conversation_id === best.conversation_id ? count + 1 : count;
      }, 0);

      return {
        conversationId: String(best.conversation_id),
        title: String(best.title ?? ''),
        status: String(best.status ?? ''),
        lastModifiedTime: String(best.last_modified_time ?? ''),
        childCount,
        source: 'sqlite',
      };
    } catch (err) {
      if (isSqliteBusyError(err) && attempt < backoffMs.length) {
        const waitMs = backoffMs[attempt];
        attempt += 1;
        await delay(waitMs);
        continue;
      }
      return null;
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close errors on read-only handles.
      }
    }
  }
}

async function scanBrainDirFallback(brainDir: string): Promise<ResolvedConversation | null> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(brainDir, { withFileTypes: true });
  } catch {
    return null;
  }

  let bestId: string | null = null;
  let bestMtime = -1;

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const logsDir = path.join(brainDir, entry.name, '.system_generated', 'logs');
    let logFiles: string[];
    try {
      logFiles = await fs.promises.readdir(logsDir);
    } catch {
      continue;
    }

    for (const file of logFiles) {
      if (!/^transcript.*\.jsonl$/i.test(file)) continue;
      try {
        const stat = await fs.promises.stat(path.join(logsDir, file));
        if (stat.isFile() && stat.mtimeMs > bestMtime) {
          bestMtime = stat.mtimeMs;
          bestId = entry.name;
        }
      } catch {
        // Ignore unreadable log files.
      }
    }
  }

  if (!bestId || bestMtime < 0) return null;

  return {
    conversationId: bestId,
    title: '',
    status: 'UNKNOWN',
    lastModifiedTime: new Date(bestMtime).toISOString(),
    childCount: 0,
    source: 'brain-scan',
  };
}

/**
 * Resolves the most recent active conversation for a workspace URI or path.
 * Prefers `conversation_summaries.db` via `node:sqlite` (read-only, 3x `SQLITE_BUSY` retry,
 * `nesting_depth = 0` preference), falling back to scanning `brainDir` transcript mtimes.
 */
export async function resolveActiveConversation(
  workspaceUriOrPath: string,
  options?: ResolveConversationOptions,
): Promise<ResolvedConversation | null> {
  const workspaceKey = normalizeWorkspaceKey(workspaceUriOrPath);
  const dbPath = options?.dbPath ?? getConversationDbPath();
  const brainDir = options?.brainDir ?? getBrainDir();
  const sqliteLoader = options?.sqliteLoader ?? defaultSqliteLoader;
  const backoffMs = options?.busyBackoffMs ?? SQLITE_BUSY_BACKOFF_MS;

  const fromSqlite = await queryFromSqlite(workspaceKey, dbPath, sqliteLoader, backoffMs);
  if (fromSqlite) {
    return fromSqlite;
  }

  return scanBrainDirFallback(brainDir);
}
