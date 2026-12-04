'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_LOG_BYTES = 512 * 1024;

/**
 * Returns the configuration and state directory for Antigravity IDE Appearance.
 * Strictly isolated from Antigravity Desktop 2.0 (`antigravity-plugin`).
 */
function getConfigDir(env = process.env) {
  const override = env.AGIDE_APPEARANCE_CONFIG_DIR;
  if (typeof override === 'string' && override.trim().length > 0) {
    return path.resolve(override.trim());
  }
  const appData =
    typeof env.APPDATA === 'string' && env.APPDATA.trim().length > 0
      ? env.APPDATA.trim()
      : path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'antigravity-ide-appearance');
}

function getConfigPath(configDir = getConfigDir()) {
  return path.join(configDir, 'config.json');
}

function getStatusPath(configDir = getConfigDir()) {
  return path.join(configDir, 'cdp-status.json');
}

function getLogPath(configDir = getConfigDir()) {
  return path.join(configDir, 'companion.log');
}

function resolveLogTarget(targetPathOrDir) {
  if (typeof targetPathOrDir !== 'string' || targetPathOrDir.trim().length === 0) {
    return getLogPath(getConfigDir());
  }
  const trimmed = targetPathOrDir.trim();
  if (trimmed.toLowerCase().endsWith('.log')) {
    return path.resolve(trimmed);
  }
  try {
    const stat = fs.statSync(trimmed);
    if (stat.isDirectory()) {
      return getLogPath(trimmed);
    }
    return path.resolve(trimmed);
  } catch {
    return path.extname(trimmed) === '' ? getLogPath(trimmed) : path.resolve(trimmed);
  }
}

function formatLogPart(part) {
  if (part instanceof Error) {
    return part.stack || part.message || String(part);
  }
  if (typeof part === 'string') {
    return part;
  }
  if (part === null || part === undefined) {
    return String(part);
  }
  if (typeof part === 'object') {
    try {
      return JSON.stringify(part);
    } catch {
      return String(part);
    }
  }
  return String(part);
}

/**
 * Appends a timestamped diagnostic line to `companion.log`, rotating above 512 KB.
 * Never throws on I/O errors.
 */
function appendCompanionLog(targetPathOrDir, ...parts) {
  try {
    const logPath = resolveLogTarget(targetPathOrDir);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const body = parts
      .map(formatLogPart)
      .filter((s) => s.length > 0)
      .join(' ');
    let line = `[${new Date().toISOString()}] ${body}\n`;
    if (Buffer.byteLength(line, 'utf8') > MAX_LOG_BYTES) {
      line = line.slice(0, MAX_LOG_BYTES - 16) + '...[truncated]\n';
    }

    let currentSize = 0;
    try {
      const st = fs.statSync(logPath);
      currentSize = st.isFile() ? st.size : 0;
    } catch {
      currentSize = 0;
    }

    const lineBytes = Buffer.byteLength(line, 'utf8');
    if (currentSize > MAX_LOG_BYTES || (currentSize > 0 && currentSize + lineBytes > MAX_LOG_BYTES)) {
      const backupPath = `${logPath}.1`;
      try {
        fs.rmSync(backupPath, { force: true });
        fs.renameSync(logPath, backupPath);
      } catch {
        try {
          fs.truncateSync(logPath, 0);
        } catch {
          // ignore truncation fallback failure
        }
      }
    }

    fs.appendFileSync(logPath, line, 'utf8');
  } catch {
    // Diagnostic logging must never throw.
  }
}

/**
 * Returns the companion installation directory under %LOCALAPPDATA%.
 */
function getInstallDir(env = process.env) {
  const override = env.AGIDE_APPEARANCE_INSTALL_DIR;
  if (typeof override === 'string' && override.trim().length > 0) {
    return path.resolve(override.trim());
  }
  const localAppData =
    typeof env.LOCALAPPDATA === 'string' && env.LOCALAPPDATA.trim().length > 0
      ? env.LOCALAPPDATA.trim()
      : path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'antigravity-ide-appearance');
}

/**
 * Returns the target Antigravity IDE user profile directory where DevToolsActivePort lives.
 */
function getIdeProfileDir(env = process.env) {
  const override = env.AGIDE_PROFILE_DIR;
  if (typeof override === 'string' && override.trim().length > 0) {
    return path.resolve(override.trim());
  }
  const appData =
    typeof env.APPDATA === 'string' && env.APPDATA.trim().length > 0
      ? env.APPDATA.trim()
      : path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Antigravity IDE');
}

function getDevToolsActivePortPath(ideProfileDir = getIdeProfileDir()) {
  return path.join(ideProfileDir, 'DevToolsActivePort');
}

/**
 * Returns the target Antigravity IDE executable path.
 */
function getIdeExePath(env = process.env) {
  const override = env.AGIDE_EXE;
  if (typeof override === 'string' && override.trim().length > 0) {
    return path.resolve(override.trim());
  }
  const localAppData =
    typeof env.LOCALAPPDATA === 'string' && env.LOCALAPPDATA.trim().length > 0
      ? env.LOCALAPPDATA.trim()
      : path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'Programs', 'Antigravity IDE', 'Antigravity IDE.exe');
}

/**
 * Computes the isolated Windows named pipe for the single-instance supervisor.
 * Never uses the Desktop 2.0 `agpa-` prefix.
 */
function getPipeName(configDir = getConfigDir()) {
  const normalized = path.resolve(configDir).toLowerCase();
  const digest = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 24);
  return `\\\\.\\pipe\\agide-app-${digest}`;
}

/**
 * Normalizes a workspace URI or filesystem path into canonical `file:///c:/...` form.
 */
function normalizeWorkspaceKey(uriOrPath) {
  if (typeof uriOrPath !== 'string' || uriOrPath.trim().length === 0) {
    return '';
  }
  let raw = uriOrPath.trim();
  if (raw.startsWith('file://')) {
    try {
      const parsed = new URL(raw);
      let decoded = decodeURIComponent(parsed.pathname);
      if (/^\/[a-zA-Z]:/.test(decoded)) {
        decoded = decoded.slice(1);
      }
      raw = decoded;
    } catch {
      raw = raw.replace(/^file:\/+/i, '');
    }
  }
  let forward = raw.replace(/\\/g, '/');
  if (/^[a-zA-Z]:/.test(forward)) {
    forward = forward[0].toLowerCase() + forward.slice(1);
  }
  while (forward.length > 3 && forward.endsWith('/')) {
    forward = forward.slice(0, -1);
  }
  if (/^[a-z]:$/.test(forward)) {
    forward += '/';
  }
  if (!forward.startsWith('/')) {
    forward = '/' + forward;
  }
  return `file://${forward}`.toLowerCase();
}

module.exports = {
  MAX_LOG_BYTES,
  getConfigDir,
  getConfigPath,
  getStatusPath,
  getLogPath,
  appendCompanionLog,
  getInstallDir,
  getIdeProfileDir,
  getDevToolsActivePortPath,
  getIdeExePath,
  getPipeName,
  normalizeWorkspaceKey,
};
