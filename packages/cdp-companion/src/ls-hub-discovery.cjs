'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_TIMEOUT_MS = 12_000;
const MAX_HUB_FILE_BYTES = 64 * 1024;
const QUOTA_RPC_PATH = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';
const HUB_FILE_RE = /^hub_.*\.json$/i;

// Cache working transport ('https' | 'http') per hub instance so HTTPS failures fall back cleanly.
const cachedProtocolByHub = new Map();

function getDefaultDaemonDirs() {
  const home = os.homedir();
  return [
    path.join(home, '.gemini', 'antigravity', 'daemon'),
    path.join(home, '.gemini', 'antigravity-ide', 'daemon'),
  ];
}

function isValidPort(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;
}

/**
 * Checks whether a process ID is currently alive (`EPERM` counts as alive; `ESRCH` as dead).
 */
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

/**
 * Scans daemon directories for `hub_*.json`, filters by live PID, and sorts newest `mtimeMs` first.
 */
async function discoverLiveHubs(dirs = getDefaultDaemonDirs(), isPidAliveFn = isPidAlive) {
  const dirList = Array.isArray(dirs) ? dirs : typeof dirs === 'string' ? [dirs] : getDefaultDaemonDirs();
  const hubs = [];

  for (const dir of dirList) {
    if (typeof dir !== 'string' || !dir.trim()) continue;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        continue;
      }
      continue;
    }

    for (const entry of entries) {
      if (!entry.isFile() || !HUB_FILE_RE.test(entry.name)) continue;
      const filePath = path.join(dir, entry.name);
      let stat;
      try {
        stat = await fsp.lstat(filePath);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_HUB_FILE_BYTES) {
        continue;
      }

      let parsed;
      try {
        const raw = await fsp.readFile(filePath, 'utf8');
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const pid = Number(parsed.pid);
      if (!Number.isInteger(pid) || pid <= 0 || !isPidAliveFn(pid)) {
        continue;
      }

      const httpsPort = isValidPort(parsed.httpsPort) ? parsed.httpsPort : null;
      const httpPort = isValidPort(parsed.httpPort) ? parsed.httpPort : null;
      if (httpsPort === null && httpPort === null) {
        continue;
      }

      hubs.push({
        pid,
        httpsPort,
        httpPort,
        csrfToken: typeof parsed.csrfToken === 'string' ? parsed.csrfToken : '',
        lsVersion: typeof parsed.lsVersion === 'string' ? parsed.lsVersion : '',
        mtimeMs: Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : 0,
        filePath,
      });
    }
  }

  hubs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return hubs;
}

/**
 * Returns the Set of active loopback ports (`httpPort` and `httpsPort`) for all live hubs.
 */
async function getLiveHubPorts(dirs = getDefaultDaemonDirs(), isPidAliveFn = isPidAlive) {
  const hubs = await discoverLiveHubs(dirs, isPidAliveFn);
  const ports = new Set();
  for (const hub of hubs) {
    if (isValidPort(hub.httpsPort)) ports.add(hub.httpsPort);
    if (isValidPort(hub.httpPort)) ports.add(hub.httpPort);
  }
  return ports;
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

/**
 * Normalizes both Connect-RPC JSON and renderer protobuf-es `RetrieveUserQuotaSummary` responses.
 */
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

function defaultLoopbackPostJson({ protocol, port, pathName, csrfToken, body, timeoutMs }) {
  const transport = protocol === 'https' ? https : http;
  const options = {
    hostname: '127.0.0.1',
    port,
    path: pathName,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body, 'utf8'),
      'Connect-Protocol-Version': '1',
      'X-Codeium-Csrf-Token': csrfToken,
    },
    timeout: timeoutMs,
    ...(protocol === 'https' ? { rejectUnauthorized: false } : {}),
  };

  return new Promise((resolve, reject) => {
    const req = transport.request(options, (res) => {
      const chunks = [];
      let totalBytes = 0;
      const maxBytes = 1024 * 1024;

      res.on('data', (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes <= maxBytes) {
          chunks.push(chunk);
        }
      });

      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`HTTP ${res.statusCode || 0} from ${protocol}://127.0.0.1:${port}${pathName}`));
          return;
        }
        try {
          resolve(JSON.parse(text));
        } catch (err) {
          reject(new Error(`Invalid JSON from quota RPC: ${err.message}`));
        }
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Quota RPC timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function buildTransportOrder(hub) {
  const cacheKey = `${hub.pid}:${hub.httpsPort || ''}:${hub.httpPort || ''}`;
  const cached = cachedProtocolByHub.get(cacheKey);
  const candidates = [];

  if (cached === 'http' && isValidPort(hub.httpPort)) {
    candidates.push({ protocol: 'http', port: hub.httpPort });
    if (isValidPort(hub.httpsPort)) candidates.push({ protocol: 'https', port: hub.httpsPort });
  } else {
    if (isValidPort(hub.httpsPort)) candidates.push({ protocol: 'https', port: hub.httpsPort });
    if (isValidPort(hub.httpPort)) candidates.push({ protocol: 'http', port: hub.httpPort });
  }
  return { cacheKey, candidates };
}

/**
 * Fetches and normalizes live model quota summary from the newest live Antigravity Language Server hub.
 */
async function fetchLiveQuotaSummary(options = {}) {
  const dirs = options.dirs || getDefaultDaemonDirs();
  const isPidAliveFn = options.isPidAliveFn || isPidAlive;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const postJsonFn = options.postJsonFn || defaultLoopbackPostJson;

  const hubs = await discoverLiveHubs(dirs, isPidAliveFn);
  if (hubs.length === 0) return null;

  const body = JSON.stringify({
    metadata: {
      ideName: 'antigravity',
      extensionName: 'antigravity',
      locale: 'en',
    },
  });

  for (const hub of hubs) {
    const { cacheKey, candidates } = buildTransportOrder(hub);
    for (const candidate of candidates) {
      try {
        const raw = await postJsonFn({
          protocol: candidate.protocol,
          port: candidate.port,
          pathName: QUOTA_RPC_PATH,
          csrfToken: hub.csrfToken,
          body,
          timeoutMs,
        });
        cachedProtocolByHub.set(cacheKey, candidate.protocol);
        return normalizeQuotaSummary(raw, nowMs);
      } catch (err) {
        if (typeof options.onError === 'function') {
          options.onError(err, hub, candidate);
        }
      }
    }
  }

  return null;
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  QUOTA_RPC_PATH,
  getDefaultDaemonDirs,
  isPidAlive,
  discoverLiveHubs,
  getLiveHubPorts,
  getQuotaRingColor,
  formatResetCountdown,
  normalizeQuotaSummary,
  fetchLiveQuotaSummary,
  _clearProtocolCacheForTests: () => cachedProtocolByHub.clear(),
};
