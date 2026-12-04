import fs from 'node:fs';
import path from 'node:path';
import { getBrainDir } from './paths';

export const MAX_TRANSCRIPT_BYTES = 32 * 1024 * 1024;
export const TRANSCRIPT_LRU_CAPACITY = 16;

export type TranscriptEventType =
  | 'USER_INPUT'
  | 'PLANNER_RESPONSE'
  | 'CHECKPOINT'
  | 'SYSTEM_MESSAGE'
  | 'GENERIC';

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh';

export interface ParsedModelInfo {
  rawModel: string;
  displayName: string;
  effort: EffortLevel | null;
}

export interface TranscriptTurn {
  stepIndex: number;
  source: string;
  type: TranscriptEventType;
  status: string;
  createdAt: string;
  model: string | null;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  activeTokens: number;
  charCount: number;
}

export interface ParsedTranscript {
  conversationId: string;
  filePath: string;
  sourceFile: 'transcript_full.jsonl' | 'transcript.jsonl';
  truncated: boolean;
  turns: TranscriptTurn[];
  latestModel: ParsedModelInfo | null;
  activeContextTokens: number;
  lastApiStepIndex: number | null;
  lastCheckpointStepIndex: number | null;
  histChars: number;
  pendingChars: number;
}

const KNOWN_TYPES = new Set<TranscriptEventType>([
  'USER_INPUT',
  'PLANNER_RESPONSE',
  'CHECKPOINT',
  'SYSTEM_MESSAGE',
  'GENERIC',
]);

const UPPERCASE_TOKENS = new Set(['gpt', 'oss', 'ai', 'llm', 'api']);

const transcriptCache = new Map<string, ParsedTranscript>();

export function buildTranscriptCacheKey(stat: Pick<fs.Stats, 'mtimeMs' | 'ctimeMs' | 'size' | 'ino'>, filePath = ''): string {
  const base = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
  return filePath ? `${filePath}:${base}` : base;
}

export function clearTranscriptCache(): void {
  transcriptCache.clear();
}

/**
 * Parses a raw model string (e.g. `gemini-4-hydrogen-high`) into `{ rawModel, displayName, effort }`.
 */
export function parseModelInfo(rawModel: string | null | undefined): ParsedModelInfo | null {
  const raw = typeof rawModel === 'string' ? rawModel.trim() : '';
  if (!raw) return null;

  const effortMatch = raw.match(/-(low|medium|high|xhigh)$/i);
  const effort = effortMatch ? (effortMatch[1].toLowerCase() as EffortLevel) : null;
  const base = effortMatch ? raw.slice(0, effortMatch.index) : raw;

  const displayName = base
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase();
      if (UPPERCASE_TOKENS.has(lower)) return lower.toUpperCase();
      if (/^\d+[a-z]*$/i.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');

  return {
    rawModel: raw,
    displayName: displayName || raw,
    effort,
  };
}

function estimateTurnChars(record: Record<string, unknown>): number {
  let chars = 0;
  if (typeof record.content === 'string') chars += record.content.length;
  if (typeof record.thinking === 'string') chars += record.thinking.length;
  if (typeof record.error === 'string') chars += record.error.length;
  if (Array.isArray(record.tool_calls) && record.tool_calls.length > 0) {
    try {
      chars += JSON.stringify(record.tool_calls).length;
    } catch {
      chars += record.tool_calls.length * 64;
    }
  }
  return chars;
}

function setLruCache(key: string, value: ParsedTranscript): void {
  if (transcriptCache.has(key)) {
    transcriptCache.delete(key);
  }
  transcriptCache.set(key, value);
  while (transcriptCache.size > TRANSCRIPT_LRU_CAPACITY) {
    const oldestKey = transcriptCache.keys().next().value;
    if (oldestKey === undefined) break;
    transcriptCache.delete(oldestKey);
  }
}

function getLruCache(key: string): ParsedTranscript | undefined {
  const hit = transcriptCache.get(key);
  if (!hit) return undefined;
  transcriptCache.delete(key);
  transcriptCache.set(key, hit);
  return hit;
}

/** Parses raw JSONL transcript content into structured turns and token telemetry. */
export function parseTranscriptContent(
  content: string,
  meta: {
    conversationId: string;
    filePath: string;
    sourceFile: 'transcript_full.jsonl' | 'transcript.jsonl';
    truncated: boolean;
  },
): ParsedTranscript {
  const lines = content.split(/\r?\n/);
  const turns: TranscriptTurn[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
    const rec = obj as Record<string, unknown>;

    const rawType = typeof rec.type === 'string' ? rec.type : 'GENERIC';
    const type: TranscriptEventType = KNOWN_TYPES.has(rawType as TranscriptEventType)
      ? (rawType as TranscriptEventType)
      : 'GENERIC';

    const inputTokens = typeof rec.input_tokens === 'number' && Number.isFinite(rec.input_tokens) ? rec.input_tokens : 0;
    const cacheReadTokens =
      typeof rec.cache_read_tokens === 'number' && Number.isFinite(rec.cache_read_tokens) ? rec.cache_read_tokens : 0;
    const outputTokens =
      typeof rec.output_tokens === 'number' && Number.isFinite(rec.output_tokens) ? rec.output_tokens : 0;

    const activeTokens =
      type === 'PLANNER_RESPONSE' && (inputTokens > 0 || cacheReadTokens > 0 || outputTokens > 0)
        ? inputTokens + cacheReadTokens + outputTokens
        : 0;

    turns.push({
      stepIndex: typeof rec.step_index === 'number' && Number.isFinite(rec.step_index) ? rec.step_index : turns.length,
      source: typeof rec.source === 'string' ? rec.source : '',
      type,
      status: typeof rec.status === 'string' ? rec.status : '',
      createdAt: typeof rec.created_at === 'string' ? rec.created_at : '',
      model: typeof rec.model === 'string' && rec.model.trim() ? rec.model.trim() : null,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      activeTokens,
      charCount: estimateTurnChars(rec),
    });
  }

  let lastCheckpointIdx = -1;
  let lastApiIdx = -1;
  let latestRawModel: string | null = null;

  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    if (turn.model) {
      latestRawModel = turn.model;
    }
    if (turn.type === 'CHECKPOINT') {
      lastCheckpointIdx = i;
    }
    if (turn.type === 'PLANNER_RESPONSE' && turn.activeTokens > 0) {
      lastApiIdx = i;
    }
  }

  // If a checkpoint occurred after the latest API response, previous API tokens are stale.
  const effectiveApiIdx = lastApiIdx > lastCheckpointIdx ? lastApiIdx : -1;
  const activeContextTokens = effectiveApiIdx >= 0 ? turns[effectiveApiIdx].activeTokens : 0;

  let histChars = 0;
  let pendingChars = 0;
  const segmentStart = lastCheckpointIdx >= 0 ? lastCheckpointIdx + 1 : 0;

  for (let i = segmentStart; i < turns.length; i += 1) {
    if (effectiveApiIdx >= 0 && i <= effectiveApiIdx) {
      histChars += turns[i].charCount;
    } else {
      pendingChars += turns[i].charCount;
    }
  }

  return {
    conversationId: meta.conversationId,
    filePath: meta.filePath,
    sourceFile: meta.sourceFile,
    truncated: meta.truncated,
    turns,
    latestModel: parseModelInfo(latestRawModel),
    activeContextTokens,
    lastApiStepIndex: effectiveApiIdx >= 0 ? turns[effectiveApiIdx].stepIndex : null,
    lastCheckpointStepIndex: lastCheckpointIdx >= 0 ? turns[lastCheckpointIdx].stepIndex : null,
    histChars,
    pendingChars,
  };
}

async function readTailBounded(filePath: string, size: number, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (size <= maxBytes) {
    const text = await fs.promises.readFile(filePath, 'utf8');
    return { text, truncated: false };
  }

  const startOffset = size - maxBytes;
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, startOffset);
    let text = buf.subarray(0, bytesRead).toString('utf8');
    const firstNewline = text.indexOf('\n');
    if (firstNewline >= 0) {
      text = text.slice(firstNewline + 1);
    }
    return { text, truncated: true };
  } finally {
    await fh.close();
  }
}

/**
 * Reads and parses `transcript_full.jsonl` (falling back to `transcript.jsonl`)
 * for a conversation, capped at 32 MB and cached in an LRU of size 16.
 */
export async function readTranscript(
  conversationId: string,
  options?: { brainDir?: string; maxBytes?: number },
): Promise<ParsedTranscript | null> {
  if (!conversationId) return null;
  const brainDir = options?.brainDir ?? getBrainDir();
  const maxBytes = options?.maxBytes ?? MAX_TRANSCRIPT_BYTES;
  const logsDir = path.join(brainDir, conversationId, '.system_generated', 'logs');

  const candidates: Array<'transcript_full.jsonl' | 'transcript.jsonl'> = [
    'transcript_full.jsonl',
    'transcript.jsonl',
  ];

  for (const sourceFile of candidates) {
    const filePath = path.join(logsDir, sourceFile);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(filePath);
    } catch {
      continue;
    }

    if (!stat.isFile() || stat.isSymbolicLink()) continue;

    const cacheKey = buildTranscriptCacheKey(stat, filePath);
    const cached = getLruCache(cacheKey);
    if (cached) {
      return cached;
    }

    try {
      const { text, truncated } = await readTailBounded(filePath, stat.size, maxBytes);
      const parsed = parseTranscriptContent(text, {
        conversationId,
        filePath,
        sourceFile,
        truncated,
      });
      setLruCache(cacheKey, parsed);
      return parsed;
    } catch {
      continue;
    }
  }

  return null;
}
