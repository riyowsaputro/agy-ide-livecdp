import os from 'node:os';
import path from 'node:path';

export const APP_FOLDER_NAME = 'antigravity-ide-appearance';
export const IDE_PROFILE_FOLDER_NAME = 'Antigravity IDE';

function getRoamingAppDataDir(): string {
  const envAppData = process.env.APPDATA?.trim();
  if (envAppData) return envAppData;
  if (process.platform === 'win32') {
    return path.join(os.homedir(), 'AppData', 'Roaming');
  }
  return path.join(os.homedir(), '.config');
}

function getLocalAppDataDir(): string {
  const envLocal = process.env.LOCALAPPDATA?.trim();
  if (envLocal) return envLocal;
  if (process.platform === 'win32') {
    return path.join(os.homedir(), 'AppData', 'Local');
  }
  return path.join(os.homedir(), '.local', 'share');
}

/** Returns the isolated config directory for Antigravity IDE Appearance. */
export function getConfigDir(): string {
  const override = process.env.AGIDE_APPEARANCE_CONFIG_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(getRoamingAppDataDir(), APP_FOLDER_NAME);
}

/** Returns the full path to `config.json`. */
export function getConfigPath(): string {
  return path.join(getConfigDir(), 'config.json');
}

/** Returns the full path to `cdp-status.json`. */
export function getCdpStatusPath(): string {
  return path.join(getConfigDir(), 'cdp-status.json');
}

/** Returns the isolated installation directory for the optional CDP companion. */
export function getInstallDir(): string {
  return path.join(getLocalAppDataDir(), APP_FOLDER_NAME);
}

/** Returns the Antigravity IDE user profile directory (`%APPDATA%\Antigravity IDE`). */
export function getIdeProfileDir(): string {
  return path.join(getRoamingAppDataDir(), IDE_PROFILE_FOLDER_NAME);
}

/** Returns the shared Antigravity agent app data directory. */
export function getAppDataDir(): string {
  const override = process.env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(os.homedir(), '.gemini', 'antigravity');
}

/** Returns the Antigravity brain directory containing per-conversation artifacts. */
export function getBrainDir(): string {
  const override = process.env.ANTIGRAVITY_BRAIN_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(getAppDataDir(), 'brain');
}

/** Returns the path to `conversation_summaries.db`. */
export function getConversationDbPath(): string {
  return path.join(getAppDataDir(), 'conversation_summaries.db');
}

function safeDecodeUri(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value.replace(/%3A/gi, ':').replace(/%20/gi, ' ');
  }
}

/**
 * Normalizes a workspace URI or filesystem path into a canonical `file:///...` key.
 * Windows drive paths (`file:///c%3A/...`, `file:///C:/...`, `C:\...`) normalize to
 * lowercased `file:///c:/...` with forward slashes, decoded drive colon, and no trailing slash
 * (except for drive roots like `file:///c:/`).
 */
export function normalizeWorkspaceKey(uriOrPath: string): string {
  const raw = String(uriOrPath ?? '').trim();
  if (!raw) return '';

  const nonFileScheme = raw.match(/^([a-z][a-z0-9+.-]*):\/\//i);
  if (nonFileScheme && nonFileScheme[1].toLowerCase() !== 'file') {
    const scheme = nonFileScheme[1].toLowerCase();
    const rest = raw.slice(nonFileScheme[0].length).replace(/\\/g, '/').replace(/\/+$/, '');
    return `${scheme}://${rest}`;
  }

  let rawPath: string;
  if (raw.toLowerCase().startsWith('file://')) {
    let rest = raw.slice('file://'.length);
    if (rest.toLowerCase().startsWith('localhost/')) {
      rest = rest.slice('localhost'.length);
    }
    rawPath = safeDecodeUri(rest.replace(/\\/g, '/'));
  } else {
    rawPath = raw.replace(/\\/g, '/');
    if (/^[a-z]:(?:\/|$)/i.test(rawPath)) {
      rawPath = `/${rawPath}`;
    }
  }

  let normalized = rawPath.replace(/\/+/g, '/');
  if (!normalized.startsWith('/')) {
    normalized = `/${normalized}`;
  }

  // Normalize Windows drive root e.g. `/C:` -> `/c:/` and lowercase Windows paths.
  if (/^\/[a-z]:(?:\/|$)/i.test(normalized)) {
    if (normalized.length === 3) {
      normalized = `${normalized}/`;
    }
    normalized = normalized.toLowerCase();
  }

  // Trim trailing slash unless it's root `/` or Windows drive root `/c:/`.
  if (normalized.length > 1 && !/^\/[a-z]:\/$/i.test(normalized)) {
    normalized = normalized.replace(/\/+$/, '');
  }

  // Re-encode URI-unsafe path chars (spaces -> %20) while keeping `/` and `:`.
  const encodedPath = encodeURI(normalized).replace(/#/g, '%23').replace(/\?/g, '%3F');
  return `file://${encodedPath}`;
}
