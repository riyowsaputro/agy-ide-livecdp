'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const {
  getConfigDir,
  getConfigPath,
  getStatusPath,
  getLogPath,
  appendCompanionLog,
  getDevToolsActivePortPath,
  getIdeProfileDir,
  normalizeWorkspaceKey,
} = require('./paths.cjs');
const {
  MAX_CONFIG_BYTES,
  writeJsonAtomic,
  readJsonSafe,
} = require('./atomic-store.cjs');
const { CdpConnection, validateLoopbackWsUrl } = require('./cdp-connection.cjs');
const { getLiveHubPorts, fetchLiveQuotaSummary } = require('./ls-hub-discovery.cjs');

const POLL_INTERVAL_MS = 1500;
const CONFIG_POLL_INTERVAL_MS = 1500;
const HEARTBEAT_INTERVAL_MS = 5000;
const QUOTA_POLL_INTERVAL_MS = 30_000;
const FETCH_TIMEOUT_MS = 2000;
const DESTROY_TIMEOUT_MS = 1500;

const MODEL_APPEARANCE_SPEC = {
  name: 'model-appearance',
  file: path.join(__dirname, 'modules', 'model-appearance.js'),
  globalKey: '__AGIDE_MODEL_APPEARANCE__',
};

const MODULE_SPECS = {
  workbench: [
    {
      name: 'workbench-chrome',
      file: path.join(__dirname, 'modules', 'workbench-chrome.js'),
      globalKey: '__AGIDE_WORKBENCH_CHROME__',
    },
    {
      name: 'sidebar-layout',
      file: path.join(__dirname, 'modules', 'sidebar-layout.js'),
      globalKey: '__AGIDE_SIDEBAR_LAYOUT__',
    },
    MODEL_APPEARANCE_SPEC,
  ],
  jetski: [
    {
      name: 'jetski-chrome',
      file: path.join(__dirname, 'modules', 'jetski-chrome.js'),
      globalKey: '__AGIDE_JETSKI_CHROME__',
    },
    MODEL_APPEARANCE_SPEC,
  ],
  'antigravity-panel': [MODEL_APPEARANCE_SPEC],
};

/**
 * Classifies a CDP target into `'workbench'`, `'jetski'`, or `null` if rejected.
 */
function classifyIdePageTarget(target) {
  if (!target || typeof target !== 'object') return null;
  if (target.type !== 'page') return null;
  if (typeof target.url !== 'string') return null;
  if (!target.url.startsWith('vscode-file://vscode-app/')) return null;

  let pathname;
  try {
    pathname = new URL(target.url).pathname;
  } catch {
    return null;
  }

  if (pathname.endsWith('/workbench.html')) return 'workbench';
  if (pathname.endsWith('/workbench-jetski-agent.html')) return 'jetski';
  return null;
}

/**
 * Strict target filter: ONLY `type === 'page'` with `vscode-file://vscode-app/`
 * matching `workbench.html` or `workbench-jetski-agent.html`.
 */
function isIdePageTarget(target) {
  return classifyIdePageTarget(target) !== null;
}

function toPortSet(liveHubPorts) {
  if (liveHubPorts instanceof Set) return liveHubPorts;
  if (Array.isArray(liveHubPorts)) return new Set(liveHubPorts);
  return new Set();
}

function isAllowedPanelUrl(url, liveHubPorts) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    return false;
  }
  const port = Number(parsed.port);
  if (!parsed.port || !Number.isInteger(port) || port < 1 || port > 65535) {
    return false;
  }
  const portSet = toPortSet(liveHubPorts);
  if (portSet.size > 0) {
    return portSet.has(port);
  }
  return (
    parsed.searchParams.get('extensionView') === 'true' &&
    parsed.searchParams.get('hostVariant') === 'antigravity-ide'
  );
}

/**
 * Classifies a direct `/json/list` target as `'antigravity-panel'` or `null`.
 */
function classifyDirectPanelTarget(target, liveHubPorts) {
  if (!target || typeof target !== 'object') return null;
  if (target.type !== 'iframe' && target.type !== 'page') return null;
  if (typeof target.url !== 'string') return null;
  return isAllowedPanelUrl(target.url, liveHubPorts) ? 'antigravity-panel' : null;
}

/**
 * Recursive OOPIF classifier (depths 0..3) for child frames under `workbench` or `jetski`.
 */
function classifyChildFrameTarget(targetInfo, parentType, liveHubPorts, depth) {
  if (!targetInfo || typeof targetInfo !== 'object') {
    return { action: 'ignore' };
  }
  if (typeof depth !== 'number' || !Number.isInteger(depth) || depth < 0 || depth > 3) {
    return { action: 'ignore' };
  }
  const url = typeof targetInfo.url === 'string' ? targetInfo.url : '';

  if (parentType === 'workbench') {
    if (depth <= 2 && url.startsWith('vscode-webview://')) {
      return { action: 'recurse', type: 'webview-host' };
    }
    return { action: 'ignore' };
  }

  if (parentType === 'jetski') {
    if (depth <= 2 && url.startsWith('vscode-webview://')) {
      return { action: 'recurse', type: 'webview-host' };
    }
    if (isAllowedPanelUrl(url, liveHubPorts)) {
      return { action: 'attach', type: 'antigravity-panel' };
    }
    return { action: 'ignore' };
  }

  if (parentType === 'webview-host') {
    if (depth >= 1 && depth <= 3 && isAllowedPanelUrl(url, liveHubPorts)) {
      return { action: 'attach', type: 'antigravity-panel' };
    }
    if (depth >= 1 && depth < 3 && url.startsWith('vscode-webview://')) {
      return { action: 'recurse', type: 'webview-host' };
    }
    return { action: 'ignore' };
  }

  return { action: 'ignore' };
}

/**
 * Verifies that a Runtime binding/execution context belongs to the trusted target frame & origin.
 */
function isTrustedBindingContext(ctx, frameId, expectedOrigin = 'vscode-file://vscode-app') {
  return Boolean(
    ctx &&
      ctx.auxData &&
      ctx.auxData.isDefault &&
      ctx.auxData.frameId === frameId &&
      ctx.origin === expectedOrigin
  );
}

/**
 * Parses Chrome/Electron `DevToolsActivePort` contents into `{ port, wsPath }`.
 */
function parseDevToolsActivePort(rawText) {
  if (typeof rawText !== 'string') return null;
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  const port = Number(lines[0]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  const wsPath = lines[1] || '/devtools/browser';
  return { port, wsPath };
}

const DEFAULT_MODEL_APPEARANCE = {
  enabled: true,
  elementBadges: true,
  providerIcons: true,
  effortColorAccents: true,
  animatedEffortSlider: true,
  usageRings: true,
  animationIntensity: 'cosmic',
  favorites: [],
  hidden: [],
  modelOrder: [],
};

function buildTargetPayload(config, quota = null) {
  const safeConfig = config && typeof config === 'object' ? config : {};
  const chrome = safeConfig.chrome && typeof safeConfig.chrome === 'object'
    ? { enabled: true, ...safeConfig.chrome }
    : { enabled: true };
  const utilities = safeConfig.utilities && typeof safeConfig.utilities === 'object'
    ? safeConfig.utilities
    : {};
  const modelAppearance = safeConfig.modelAppearance && typeof safeConfig.modelAppearance === 'object'
    ? { ...DEFAULT_MODEL_APPEARANCE, ...safeConfig.modelAppearance }
    : { ...DEFAULT_MODEL_APPEARANCE };
  let project = null;
  if (
    typeof safeConfig.activeWorkspaceKey === 'string' &&
    safeConfig.activeWorkspaceKey.trim().length > 0 &&
    safeConfig.projects &&
    typeof safeConfig.projects === 'object'
  ) {
    const rawKey = safeConfig.activeWorkspaceKey.trim();
    const normalizedKey = normalizeWorkspaceKey(rawKey);
    if (Object.prototype.hasOwnProperty.call(safeConfig.projects, rawKey)) {
      project = safeConfig.projects[rawKey] || null;
    } else if (normalizedKey && Object.prototype.hasOwnProperty.call(safeConfig.projects, normalizedKey)) {
      project = safeConfig.projects[normalizedKey] || null;
    } else if (normalizedKey) {
      for (const [k, v] of Object.entries(safeConfig.projects)) {
        if (normalizeWorkspaceKey(k) === normalizedKey) {
          project = v || null;
          break;
        }
      }
    }
  }
  return { chrome, utilities, project, modelAppearance, quota: quota || null };
}

function wrapModuleSource(source) {
  return `(function(){\n'use strict';\n${source}\n})();`;
}

async function evaluateInTarget(conn, expression, timeoutMs = 4000, sessionId = undefined) {
  const sendOpts = sessionId ? { timeoutMs, sessionId } : { timeoutMs };
  const result = await conn.send(
    'Runtime.evaluate',
    {
      expression,
      awaitPromise: false,
      returnByValue: true,
    },
    sendOpts
  );
  if (result && result.exceptionDetails) {
    const desc =
      result.exceptionDetails.exception?.description ||
      result.exceptionDetails.text ||
      'Runtime.evaluate exception';
    throw new Error(desc);
  }
  return result?.result?.value;
}

function defaultInspectIdeWithoutDebugPortWin32(exeBasename = 'Antigravity IDE.exe') {
  if (process.platform !== 'win32') {
    return Promise.resolve(false);
  }
  const psCommand =
    '$procs = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq $env:AGIDE_INSPECT_PROC_NAME }); ' +
    'if ($procs.Count -eq 0) { "0"; return }; ' +
    '$hasPort = $false; ' +
    'foreach ($p in $procs) { if ($null -ne $p.CommandLine -and $p.CommandLine -match "--remote-debugging-port(?:=|\\s|$)") { $hasPort = $true; break } }; ' +
    'if ($hasPort) { "0" } else { "1" }';
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psCommand],
      {
        env: { ...process.env, AGIDE_INSPECT_PROC_NAME: exeBasename },
        timeout: 3000,
        windowsHide: true,
      },
      (err, stdout) => {
        if (err) {
          resolve(false);
          return;
        }
        resolve(String(stdout || '').trim() === '1');
      }
    );
  });
}

function createDaemon(options = {}) {
  const configDir = options.configDir || getConfigDir();
  const configPath = options.configPath || getConfigPath(configDir);
  const statusPath = options.statusPath || getStatusPath(configDir);
  const logPath = options.logPath || getLogPath(configDir);
  const ideProfileDir = options.ideProfileDir || getIdeProfileDir();
  const activePortPath = options.activePortPath || getDevToolsActivePortPath(ideProfileDir);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const WebSocketImpl = options.WebSocketImpl || globalThis.WebSocket;
  const getLiveHubPortsFn = options.getLiveHubPortsFn || getLiveHubPorts;
  const fetchQuotaFn = options.fetchQuotaFn || fetchLiveQuotaSummary;
  const inspectIdeWithoutDebugPortFn =
    typeof options.inspectIdeWithoutDebugPortFn === 'function'
      ? options.inspectIdeWithoutDebugPortFn
      : () => defaultInspectIdeWithoutDebugPortWin32();
  const onLog =
    typeof options.onLog === 'function'
      ? options.onLog
      : options.onLog === null
        ? () => {}
        : (...args) => appendCompanionLog(logPath, '[daemon]', ...args);

  const startedAt = Date.now();
  const attached = new Map(); // targetId -> { id, type, url, conn, frameId, modules, defaultContexts, expectedOrigin, initialAttachDone, activeContextId, injectChain }
  const childSessions = new Map(); // sessionId -> { sessionId, parentSessionId, parentTargetId, parentType, parentDepth, type, depth, targetId, url, frameId, modules, defaultContexts, expectedOrigin, initialAttachDone, activeContextId, injectChain }
  const moduleSourceCache = new Map();

  let currentConfig = null;
  let currentQuota = null;
  let cachedLiveHubPorts = new Set();
  let lastConfigMtimeMs = -1;
  let lastCdpPort = null;
  let lastError = null;
  let ideRunningWithoutDebugPort = false;
  let lastIdeInspectAt = 0;
  let shuttingDown = false;
  let running = false;
  let pollInFlight = false;
  let quotaPollInFlight = false;

  let pollTimer = null;
  let configPollTimer = null;
  let heartbeatTimer = null;
  let quotaPollTimer = null;
  let configWatcher = null;
  let configDebounceTimer = null;

  function loadModuleSource(filePath) {
    if (!moduleSourceCache.has(filePath)) {
      moduleSourceCache.set(filePath, fs.readFileSync(filePath, 'utf8'));
    }
    return moduleSourceCache.get(filePath);
  }

  function isTargetIdAttached(targetId, ignoreSessionId = null) {
    if (!targetId) return false;
    if (attached.has(targetId)) return true;
    for (const session of childSessions.values()) {
      if (ignoreSessionId && session.sessionId === ignoreSessionId) continue;
      if (session.targetId === targetId && session.type === 'antigravity-panel') {
        return true;
      }
    }
    return false;
  }

  function removeChildSessionsForParent(parentTargetId) {
    for (const [sid, session] of childSessions.entries()) {
      if (session.parentTargetId === parentTargetId) {
        childSessions.delete(sid);
      }
    }
  }

  function removeChildSessionTree(sessionId) {
    const queue = [sessionId];
    while (queue.length > 0) {
      const sid = queue.shift();
      childSessions.delete(sid);
      for (const [childSid, session] of childSessions.entries()) {
        if (session.parentSessionId === sid) {
          queue.push(childSid);
        }
      }
    }
  }

  function closeAllAttachedTargets() {
    for (const entry of attached.values()) {
      try {
        entry.conn.close();
      } catch {
        // ignore close error
      }
    }
    attached.clear();
    childSessions.clear();
  }

  function getActiveModulesList() {
    const names = new Set();
    for (const entry of attached.values()) {
      for (const modName of entry.modules) {
        names.add(modName);
      }
    }
    for (const session of childSessions.values()) {
      if (session.type !== 'antigravity-panel') continue;
      for (const modName of session.modules) {
        names.add(modName);
      }
    }
    return Array.from(names);
  }

  function buildStatusSnapshot(stopped = false) {
    const attachedTargets = [];
    if (!stopped) {
      for (const entry of attached.values()) {
        attachedTargets.push({
          type: entry.type,
          id: entry.id,
          url: entry.url,
        });
      }
      for (const session of childSessions.values()) {
        if (session.type === 'antigravity-panel') {
          attachedTargets.push({
            type: session.type,
            id: session.targetId,
            url: session.url,
          });
        }
      }
    }
    const hasAgentTarget =
      !stopped &&
      attachedTargets.some((t) => t.type === 'antigravity-panel' || t.type === 'jetski');
    return {
      version: 1,
      pid: process.pid,
      startedAt,
      updatedAt: Date.now(),
      cdpPort: stopped ? null : lastCdpPort,
      attachedTargets,
      activeModules: stopped ? [] : getActiveModulesList(),
      hasAgentTarget,
      ideRunningWithoutDebugPort: stopped ? false : ideRunningWithoutDebugPort,
      lastError,
      ...(stopped ? { stopped: true } : {}),
    };
  }

  async function writeStatusHeartbeat(stopped = false) {
    try {
      await writeJsonAtomic(statusPath, buildStatusSnapshot(stopped));
    } catch (err) {
      lastError = err ? err.message : String(err);
      onLog('status write failed', lastError);
    }
  }

  async function injectModulesForScope(conn, scope, sessionId = undefined) {
    const specs = MODULE_SPECS[scope.type] || [];
    const payloadJson = JSON.stringify(buildTargetPayload(currentConfig, currentQuota));
    const injectedNames = [];
    for (const spec of specs) {
      const source = loadModuleSource(spec.file);
      await evaluateInTarget(conn, wrapModuleSource(source), 4000, sessionId);
      await evaluateInTarget(
        conn,
        `globalThis[${JSON.stringify(spec.globalKey)}]?.update(${payloadJson});`,
        4000,
        sessionId
      );
      injectedNames.push(spec.name);
    }
    scope.modules = injectedNames;
  }

  function queueReinject(entry, session = null) {
    const scope = session || entry;
    if (!scope || !entry || !entry.conn.isOpen || shuttingDown) {
      return Promise.resolve();
    }
    const sessionId = session ? session.sessionId : undefined;
    scope.injectChain = (scope.injectChain || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (shuttingDown || !entry.conn.isOpen) return;
        if (session && childSessions.get(session.sessionId) !== session) return;
        if (!session && attached.get(entry.id) !== entry) return;
        try {
          await injectModulesForScope(entry.conn, scope, sessionId);
          onLog(`Re-injected modules on ${scope.type} (${scope.id || scope.targetId})`);
        } catch (err) {
          lastError = `Re-inject failed for ${scope.type} (${scope.id || scope.targetId}): ${err.message}`;
          onLog(lastError);
        }
      });
    return scope.injectChain;
  }

  async function pushConfigToTarget(entry) {
    if (!entry || !entry.conn.isOpen || shuttingDown) return;
    const specs = MODULE_SPECS[entry.type] || [];
    const payloadJson = JSON.stringify(buildTargetPayload(currentConfig, currentQuota));
    for (const spec of specs) {
      if (!entry.modules.includes(spec.name)) continue;
      try {
        await evaluateInTarget(
          entry.conn,
          `globalThis[${JSON.stringify(spec.globalKey)}]?.update(${payloadJson});`
        );
      } catch (err) {
        lastError = `Failed updating ${spec.name} on ${entry.type}: ${err.message}`;
        onLog(lastError);
      }
    }
  }

  async function pushConfigToChildSession(parentEntry, session) {
    if (!parentEntry || !parentEntry.conn.isOpen || !session || shuttingDown) return;
    if (session.type !== 'antigravity-panel') return;
    const specs = MODULE_SPECS[session.type] || [];
    const payloadJson = JSON.stringify(buildTargetPayload(currentConfig, currentQuota));
    for (const spec of specs) {
      if (!session.modules.includes(spec.name)) continue;
      try {
        await evaluateInTarget(
          parentEntry.conn,
          `globalThis[${JSON.stringify(spec.globalKey)}]?.update(${payloadJson});`,
          4000,
          session.sessionId
        );
      } catch (err) {
        lastError = `Failed updating ${spec.name} on ${session.type}: ${err.message}`;
        onLog(lastError);
      }
    }
  }

  async function pushConfigToAllTargets() {
    for (const entry of attached.values()) {
      await pushConfigToTarget(entry);
    }
    for (const session of childSessions.values()) {
      if (session.type !== 'antigravity-panel') continue;
      const parentEntry = attached.get(session.parentTargetId);
      if (parentEntry) {
        await pushConfigToChildSession(parentEntry, session);
      }
    }
  }

  async function attachAndInjectChildSession(entry, sessionEntry, targetInfo) {
    let expectedOrigin = '';
    try {
      expectedOrigin = new URL(targetInfo.url).origin;
    } catch {
      childSessions.delete(sessionEntry.sessionId);
      return;
    }
    sessionEntry.type = 'antigravity-panel';
    sessionEntry.url = targetInfo.url;
    sessionEntry.expectedOrigin = expectedOrigin;

    try {
      await entry.conn.send('Page.enable', {}, { sessionId: sessionEntry.sessionId });
      const frameTree = await entry.conn.send('Page.getFrameTree', {}, { sessionId: sessionEntry.sessionId });
      sessionEntry.frameId = frameTree?.frameTree?.frame?.id || null;
      await entry.conn.send('Runtime.enable', {}, { sessionId: sessionEntry.sessionId });

      await injectModulesForScope(entry.conn, sessionEntry, sessionEntry.sessionId);
      sessionEntry.initialAttachDone = true;
      onLog(`Attached antigravity-panel (${sessionEntry.targetId}) via OOPIF session ${sessionEntry.sessionId}`);
      await writeStatusHeartbeat(false);
    } catch (err) {
      lastError = `Attach failed for antigravity-panel (${sessionEntry.sessionId}): ${err.message}`;
      onLog(lastError);
      childSessions.delete(sessionEntry.sessionId);
    }
  }

  async function recurseWebviewHostSession(entry, sessionEntry) {
    sessionEntry.type = 'webview-host';
    try {
      await entry.conn.send(
        'Target.setAutoAttach',
        { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
        { sessionId: sessionEntry.sessionId }
      );
    } catch (err) {
      lastError = `Child autoAttach failed (${sessionEntry.sessionId}): ${err.message}`;
      onLog(lastError);
    }
  }

  async function handleChildTargetAttached(entry, params, outerSessionId) {
    if (shuttingDown || !entry.conn.isOpen) return;
    const childSessionId = params?.sessionId;
    const targetInfo = params?.targetInfo;
    if (typeof childSessionId !== 'string' || !childSessionId || !targetInfo) return;
    if (childSessions.has(childSessionId)) return;

    const resolvedTargetId = targetInfo.targetId || childSessionId;
    if (isTargetIdAttached(resolvedTargetId, childSessionId)) {
      return;
    }

    const parentSession = outerSessionId ? childSessions.get(outerSessionId) : null;
    if (outerSessionId && !parentSession) return;
    const parentType = parentSession ? parentSession.type : entry.type;
    const depth = parentSession ? parentSession.depth : 0;
    if (depth > 3) return;

    const url = typeof targetInfo.url === 'string' ? targetInfo.url : '';
    if (depth >= 1 || url.startsWith('http://') || url.startsWith('https://')) {
      try {
        cachedLiveHubPorts = await getLiveHubPortsFn();
      } catch {
        // keep cached ports
      }
    }

    const decision = classifyChildFrameTarget(targetInfo, parentType, cachedLiveHubPorts, depth);
    const sessionEntry = {
      sessionId: childSessionId,
      parentSessionId: outerSessionId || null,
      parentTargetId: entry.id,
      parentType,
      parentDepth: depth,
      type: 'pending',
      depth: depth + 1,
      targetId: resolvedTargetId,
      url,
      frameId: null,
      modules: [],
      defaultContexts: new Map(),
      expectedOrigin: '',
      initialAttachDone: false,
      activeContextId: null,
      injectChain: Promise.resolve(),
    };

    if (decision.action === 'recurse' && decision.type === 'webview-host') {
      childSessions.set(childSessionId, sessionEntry);
      await recurseWebviewHostSession(entry, sessionEntry);
      return;
    }

    if (decision.action === 'attach' && decision.type === 'antigravity-panel') {
      childSessions.set(childSessionId, sessionEntry);
      await attachAndInjectChildSession(entry, sessionEntry, targetInfo);
      return;
    }

    if (
      (url === '' || url === 'about:blank') &&
      (parentType === 'workbench' || parentType === 'jetski' || parentType === 'webview-host')
    ) {
      childSessions.set(childSessionId, sessionEntry);
    }
  }

  async function handleChildTargetInfoChanged(entry, params) {
    if (shuttingDown || !entry.conn.isOpen) return;
    const targetInfo = params?.targetInfo;
    if (!targetInfo || typeof targetInfo.targetId !== 'string' || !targetInfo.targetId) return;

    const matchingSessions = [];
    for (const session of childSessions.values()) {
      if (session.parentTargetId === entry.id && session.targetId === targetInfo.targetId) {
        matchingSessions.push(session);
      }
    }
    if (matchingSessions.length === 0) return;

    const nextUrl = typeof targetInfo.url === 'string' ? targetInfo.url : '';
    for (const session of matchingSessions) {
      session.url = nextUrl || session.url;
      if (session.type !== 'pending') continue;

      if (isTargetIdAttached(targetInfo.targetId, session.sessionId)) {
        childSessions.delete(session.sessionId);
        continue;
      }

      if (nextUrl.startsWith('http://') || nextUrl.startsWith('https://')) {
        try {
          cachedLiveHubPorts = await getLiveHubPortsFn();
        } catch {
          // keep cached ports
        }
      }

      const decision = classifyChildFrameTarget(
        targetInfo,
        session.parentType,
        cachedLiveHubPorts,
        session.parentDepth
      );
      if (decision.action === 'recurse' && decision.type === 'webview-host') {
        await recurseWebviewHostSession(entry, session);
      } else if (decision.action === 'attach' && decision.type === 'antigravity-panel') {
        await attachAndInjectChildSession(entry, session, targetInfo);
      }
    }
  }

  async function attachToTarget(target, type) {
    if (shuttingDown || isTargetIdAttached(target.id)) return;
    if (typeof target.webSocketDebuggerUrl !== 'string') return;

    let validatedWsUrl;
    try {
      validatedWsUrl = validateLoopbackWsUrl(target.webSocketDebuggerUrl);
    } catch (err) {
      lastError = err.message;
      return;
    }

    const conn = new CdpConnection(validatedWsUrl, {
      WebSocketImpl,
      connectTimeoutMs: 4000,
      requestTimeoutMs: 5000,
    });

    let expectedOrigin = 'vscode-file://vscode-app';
    if (type === 'antigravity-panel') {
      try {
        expectedOrigin = new URL(target.url).origin;
      } catch {
        expectedOrigin = '';
      }
    }

    const entry = {
      id: target.id,
      type,
      url: target.url,
      conn,
      frameId: null,
      modules: [],
      defaultContexts: new Map(),
      expectedOrigin,
      initialAttachDone: false,
      activeContextId: null,
      injectChain: Promise.resolve(),
    };
    attached.set(target.id, entry);

    conn.on('close', () => {
      attached.delete(target.id);
      removeChildSessionsForParent(target.id);
    });
    conn.on('error', (err) => {
      lastError = err.message;
    });

    conn.on('Page.frameNavigated', (params, sessionId) => {
      const targetScope = sessionId ? childSessions.get(sessionId) : entry;
      if (!targetScope) return;
      if (sessionId && targetScope.type !== 'antigravity-panel') return;
      const frame = params && params.frame;
      if (!frame || frame.parentId) return;
      if (frame.id) {
        targetScope.frameId = frame.id;
      }
      if (frame.url) {
        targetScope.url = frame.url;
      }
      if (targetScope.initialAttachDone) {
        queueReinject(entry, sessionId ? targetScope : null).catch(() => {});
      }
    });

    conn.on('Runtime.executionContextCreated', (params, sessionId) => {
      const ctx = params && params.context;
      if (!ctx || typeof ctx.id !== 'number') return;
      const targetScope = sessionId ? childSessions.get(sessionId) : entry;
      if (!targetScope) return;
      targetScope.defaultContexts.set(ctx.id, ctx);
      if (sessionId && targetScope.type !== 'antigravity-panel') return;

      if (
        ctx.auxData &&
        ctx.auxData.isDefault &&
        targetScope.frameId &&
        ctx.auxData.frameId === targetScope.frameId
      ) {
        if (!targetScope.initialAttachDone) {
          targetScope.activeContextId = ctx.id;
        } else if (ctx.id !== targetScope.activeContextId) {
          targetScope.activeContextId = ctx.id;
          queueReinject(entry, sessionId ? targetScope : null).catch(() => {});
        }
      }
    });
    conn.on('Runtime.executionContextDestroyed', (params, sessionId) => {
      if (params && typeof params.executionContextId === 'number') {
        const targetScope = sessionId ? childSessions.get(sessionId) : entry;
        if (targetScope) {
          targetScope.defaultContexts.delete(params.executionContextId);
        }
      }
    });
    conn.on('Runtime.bindingCalled', (params, sessionId) => {
      const targetScope = sessionId ? childSessions.get(sessionId) : entry;
      if (!targetScope) return;
      const ctx = targetScope.defaultContexts.get(params?.executionContextId);
      const scopeOrigin = targetScope.expectedOrigin || 'vscode-file://vscode-app';
      if (!isTrustedBindingContext(ctx, targetScope.frameId, scopeOrigin)) {
        return;
      }
      // Trusted binding handler point (reserved for future verified host callbacks)
    });

    if (type === 'workbench' || type === 'jetski') {
      conn.on('Target.attachedToTarget', (params, outerSessionId) => {
        handleChildTargetAttached(entry, params, outerSessionId).catch(() => {});
      });
      conn.on('Target.targetInfoChanged', (params) => {
        handleChildTargetInfoChanged(entry, params).catch(() => {});
      });
      conn.on('Target.detachedFromTarget', (params) => {
        const sid = params?.sessionId;
        if (typeof sid === 'string' && childSessions.has(sid)) {
          removeChildSessionTree(sid);
          writeStatusHeartbeat(false).catch(() => {});
        }
      });
    }

    try {
      await conn.connect();
      await conn.send('Page.enable');
      const frameTree = await conn.send('Page.getFrameTree');
      entry.frameId = frameTree?.frameTree?.frame?.id || null;
      await conn.send('Runtime.enable');

      await injectModulesForScope(conn, entry);
      entry.initialAttachDone = true;

      if (type === 'workbench' || type === 'jetski') {
        await conn.send('Target.setAutoAttach', {
          autoAttach: true,
          waitForDebuggerOnStart: false,
          flatten: true,
        });
      }

      lastError = null;
      onLog(`Attached ${type} target (${target.id})`);
      await writeStatusHeartbeat(false);
    } catch (err) {
      lastError = `Attach failed for ${type} (${target.id}): ${err.message}`;
      onLog(lastError);
      attached.delete(target.id);
      removeChildSessionsForParent(target.id);
      conn.close();
    }
  }

  async function reloadConfigIfChanged(force = false) {
    let stat = null;
    try {
      stat = await fsp.stat(configPath);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        if (currentConfig !== null || force) {
          currentConfig = null;
          lastConfigMtimeMs = -1;
          await pushConfigToAllTargets();
        }
        return;
      }
      return;
    }

    if (!force && stat.mtimeMs === lastConfigMtimeMs) {
      return;
    }
    const parsed = await readJsonSafe(configPath, MAX_CONFIG_BYTES);
    lastConfigMtimeMs = stat.mtimeMs;
    if (parsed && typeof parsed === 'object') {
      currentConfig = parsed;
      await pushConfigToAllTargets();
    }
  }

  async function pollQuotaOnce() {
    if (shuttingDown || quotaPollInFlight) return;
    quotaPollInFlight = true;
    try {
      const nextQuota = await fetchQuotaFn();
      if (nextQuota) {
        currentQuota = nextQuota;
        await pushConfigToAllTargets();
      }
    } catch (err) {
      onLog('quota poll failed:', err ? err.message : String(err));
    } finally {
      quotaPollInFlight = false;
    }
  }

  function startConfigWatcher() {
    if (configWatcher) return;
    try {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      const baseName = path.basename(configPath);
      configWatcher = fs.watch(path.dirname(configPath), (_eventType, filename) => {
        if (shuttingDown) return;
        if (filename && String(filename) !== baseName) return;
        if (configDebounceTimer) clearTimeout(configDebounceTimer);
        configDebounceTimer = setTimeout(() => {
          configDebounceTimer = null;
          reloadConfigIfChanged(true).catch(() => {});
        }, 75);
      });
      if (typeof configWatcher.unref === 'function') {
        configWatcher.unref();
      }
    } catch (err) {
      onLog('fs.watch unavailable, relying on mtimeMs poll:', err.message);
    }
  }

  async function refreshIdeRunningState() {
    const now = Date.now();
    if (now - lastIdeInspectAt < 4000) return;
    lastIdeInspectAt = now;
    try {
      ideRunningWithoutDebugPort = Boolean(await inspectIdeWithoutDebugPortFn());
    } catch {
      ideRunningWithoutDebugPort = false;
    }
  }

  async function pollOnce() {
    if (shuttingDown || pollInFlight) return;
    pollInFlight = true;
    try {
      let portRaw;
      try {
        portRaw = await fsp.readFile(activePortPath, 'utf8');
      } catch (err) {
        lastCdpPort = null;
        closeAllAttachedTargets();
        if (err && err.code === 'ENOENT') {
          await refreshIdeRunningState();
          await writeStatusHeartbeat(false);
          return;
        }
        lastError = err.message;
        onLog('Failed reading DevToolsActivePort:', lastError);
        await refreshIdeRunningState();
        await writeStatusHeartbeat(false);
        return;
      }

      const parsedPort = parseDevToolsActivePort(portRaw);
      if (!parsedPort) {
        lastCdpPort = null;
        closeAllAttachedTargets();
        lastError = 'Invalid DevToolsActivePort contents';
        await refreshIdeRunningState();
        await writeStatusHeartbeat(false);
        return;
      }

      let targets;
      try {
        const res = await fetchImpl(`http://127.0.0.1:${parsedPort.port}/json/list`, {
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} from /json/list`);
        }
        targets = await res.json();
      } catch (err) {
        lastCdpPort = null;
        closeAllAttachedTargets();
        lastError = err.message;
        onLog(`Failed polling CDP /json/list on port ${parsedPort.port}:`, lastError);
        await refreshIdeRunningState();
        await writeStatusHeartbeat(false);
        return;
      }

      if (!Array.isArray(targets)) {
        lastCdpPort = null;
        closeAllAttachedTargets();
        lastError = 'Invalid /json/list payload';
        await refreshIdeRunningState();
        await writeStatusHeartbeat(false);
        return;
      }

      // Only mark CDP port active AFTER /json/list fetch succeeds!
      lastCdpPort = parsedPort.port;
      lastError = null;
      ideRunningWithoutDebugPort = false;

      // Refresh live LS hub ports before classifying targets
      try {
        cachedLiveHubPorts = await getLiveHubPortsFn();
      } catch {
        // keep cached ports
      }

      const validTargets = new Map();
      for (const target of targets) {
        if (!target || !target.id) continue;
        const ideKind = classifyIdePageTarget(target);
        if (ideKind) {
          validTargets.set(target.id, { target, kind: ideKind });
          continue;
        }
        const panelKind = classifyDirectPanelTarget(target, cachedLiveHubPorts);
        if (panelKind) {
          // Keep existing direct target in validTargets; skip only if already attached via childSessions
          const attachedAsChild = !attached.has(target.id) && isTargetIdAttached(target.id);
          if (!attachedAsChild) {
            validTargets.set(target.id, { target, kind: panelKind });
          }
        }
      }

      // Close stale targets no longer listed
      for (const [id, entry] of attached.entries()) {
        if (!validTargets.has(id)) {
          attached.delete(id);
          removeChildSessionsForParent(id);
          entry.conn.close();
        }
      }

      // Attach new matching IDE & panel targets (deduplicated by targetId)
      for (const [id, { target, kind }] of validTargets.entries()) {
        if (!attached.has(id) && !isTargetIdAttached(id)) {
          await attachToTarget(target, kind);
        }
      }
      await writeStatusHeartbeat(false);
    } finally {
      pollInFlight = false;
    }
  }

  async function start() {
    if (running) return;
    running = true;
    shuttingDown = false;

    await reloadConfigIfChanged(true);
    startConfigWatcher();
    await writeStatusHeartbeat(false);
    await pollOnce();
    pollQuotaOnce().catch(() => {});

    pollTimer = setInterval(() => {
      pollOnce().catch(() => {});
    }, POLL_INTERVAL_MS);

    configPollTimer = setInterval(() => {
      reloadConfigIfChanged(false).catch(() => {});
    }, CONFIG_POLL_INTERVAL_MS);

    heartbeatTimer = setInterval(() => {
      writeStatusHeartbeat(false).catch(() => {});
    }, HEARTBEAT_INTERVAL_MS);

    quotaPollTimer = setInterval(() => {
      pollQuotaOnce().catch(() => {});
    }, QUOTA_POLL_INTERVAL_MS);
  }

  async function stop() {
    if (shuttingDown) return;
    shuttingDown = true;

    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (configPollTimer) {
      clearInterval(configPollTimer);
      configPollTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (quotaPollTimer) {
      clearInterval(quotaPollTimer);
      quotaPollTimer = null;
    }
    if (configDebounceTimer) {
      clearTimeout(configDebounceTimer);
      configDebounceTimer = null;
    }
    if (configWatcher) {
      try {
        configWatcher.close();
      } catch {
        // ignore
      }
      configWatcher = null;
    }

    const destroyJobs = [];
    for (const entry of attached.values()) {
      if (!entry.conn.isOpen) continue;
      const specs = MODULE_SPECS[entry.type] || [];
      for (const spec of specs) {
        destroyJobs.push(
          evaluateInTarget(
            entry.conn,
            `globalThis[${JSON.stringify(spec.globalKey)}]?.destroy();`,
            DESTROY_TIMEOUT_MS
          ).catch(() => {})
        );
      }
    }
    for (const session of childSessions.values()) {
      if (session.type !== 'antigravity-panel') continue;
      const parentEntry = attached.get(session.parentTargetId);
      if (!parentEntry || !parentEntry.conn.isOpen) continue;
      const specs = MODULE_SPECS[session.type] || [];
      for (const spec of specs) {
        destroyJobs.push(
          evaluateInTarget(
            parentEntry.conn,
            `globalThis[${JSON.stringify(spec.globalKey)}]?.destroy();`,
            DESTROY_TIMEOUT_MS,
            session.sessionId
          ).catch(() => {})
        );
      }
    }

    if (destroyJobs.length > 0) {
      await Promise.race([
        Promise.allSettled(destroyJobs),
        new Promise((resolve) => setTimeout(resolve, DESTROY_TIMEOUT_MS)),
      ]);
    }

    for (const entry of attached.values()) {
      entry.conn.close();
    }
    attached.clear();
    childSessions.clear();

    await writeStatusHeartbeat(true);
    running = false;
  }

  return {
    start,
    stop,
    pollOnce,
    pollQuotaOnce,
    reloadConfigIfChanged,
    getStatus: () => buildStatusSnapshot(shuttingDown),
  };
}

function runCli() {
  const args = process.argv.slice(2);
  let configDir = getConfigDir();
  let ideProfileDir = getIdeProfileDir();
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--config-dir' && args[i + 1]) {
      configDir = args[i + 1];
      i++;
    } else if ((args[i] === '--profile-dir' || args[i] === '--ide-profile-dir') && args[i + 1]) {
      ideProfileDir = args[i + 1];
      i++;
    }
  }

  const daemon = createDaemon({ configDir, ideProfileDir });
  let exiting = false;

  const shutdown = async () => {
    if (exiting) return;
    exiting = true;
    await daemon.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('message', (msg) => {
    if (msg && msg.type === 'shutdown') {
      shutdown();
    }
  });
  if (process.stdin && typeof process.stdin.on === 'function') {
    process.stdin.resume();
    process.stdin.on('end', () => {
      shutdown();
    });
  }

  daemon.start().catch(async (err) => {
    appendCompanionLog(getLogPath(configDir), '[daemon] fatal error:', err);
    console.error('[cdp-companion daemon] fatal error:', err);
    await daemon.stop();
    process.exit(1);
  });
}

if (require.main === module) {
  runCli();
}

module.exports = {
  POLL_INTERVAL_MS,
  CONFIG_POLL_INTERVAL_MS,
  HEARTBEAT_INTERVAL_MS,
  QUOTA_POLL_INTERVAL_MS,
  FETCH_TIMEOUT_MS,
  MODULE_SPECS,
  classifyIdePageTarget,
  isIdePageTarget,
  classifyDirectPanelTarget,
  classifyChildFrameTarget,
  isTrustedBindingContext,
  parseDevToolsActivePort,
  buildTargetPayload,
  evaluateInTarget,
  createDaemon,
};
