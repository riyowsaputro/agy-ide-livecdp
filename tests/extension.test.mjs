import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const extDir = path.join(rootDir, 'packages', 'extension');
const require = createRequire(import.meta.url);
const shared = require('../packages/shared/dist/index.cjs');

const {
  mergeColorCustomizations,
  stripManagedColorCustomizations,
} = await import('../packages/extension/src/color-customizations.ts');

const { evaluateCdpHealth } = await import('../packages/extension/src/cdp-health-pure.ts');
const { createPendingTabTracker } = await import('../packages/extension/src/webview/protocol.ts');

const {
  isPidAlive,
  discoverLiveDaemonHubs,
  normalizeQuotaResponse,
  buildOfflineQuotaSnapshot,
} = await import('../packages/extension/src/ls-quota-client-pure.ts');

test('color-customizations: mergeColorCustomizations preserves unrelated keys and clears stale managed keys', () => {
  const existing = {
    'editor.background': '#101216',
    '[Default Dark Modern]': {
      'editorCursor.foreground': '#ff00ff',
    },
    'titleBar.activeBackground': '#old000',
    'statusBar.background': '#old111',
    'statusBar.foreground': '#old222',
  };

  const patch = shared.buildColorCustomizations(
    {
      kind: 'icon',
      icon: 'rocket',
      emoji: '🚀',
      color: '#329bff',
      tintTargets: ['titleBar'],
      intensity: 'balanced',
    },
    { baseTheme: 'dark' },
  );

  const merged = mergeColorCustomizations(existing, patch, shared.MANAGED_COLOR_KEYS);

  // Unrelated keys remain intact
  assert.equal(merged['editor.background'], '#101216');
  assert.deepEqual(merged['[Default Dark Modern]'], {
    'editorCursor.foreground': '#ff00ff',
  });

  // New managed keys for titleBar are applied
  assert.equal(merged['titleBar.activeBackground'], patch['titleBar.activeBackground']);
  assert.equal(merged['titleBar.activeForeground'], patch['titleBar.activeForeground']);

  // Stale managed keys from unchecked tintTargets (statusBar) are removed
  assert.equal('statusBar.background' in merged, false);
  assert.equal('statusBar.foreground' in merged, false);
});

test('color-customizations: stripManagedColorCustomizations removes only managed keys', () => {
  const existing = {
    'editor.lineHighlightBackground': '#20242c',
    'terminal.background': '#0e1014',
    'titleBar.activeBackground': '#234567',
    'activityBar.background': '#345678',
    'statusBar.background': '#456789',
    'statusBarItem.remoteBackground': '#56789a',
  };

  const stripped = stripManagedColorCustomizations(existing, shared.MANAGED_COLOR_KEYS);
  assert.deepEqual(stripped, {
    'editor.lineHighlightBackground': '#20242c',
    'terminal.background': '#0e1014',
  });
  assert.deepEqual(stripManagedColorCustomizations(null, shared.MANAGED_COLOR_KEYS), {});
});

test('cdp-health: evaluates attached, waiting_for_ide_debug_port, stale_debug_port, and disconnected states', () => {
  const now = 1_700_000_000_000;
  const validPayload = {
    version: 1,
    pid: process.pid,
    startedAt: now - 10_000,
    updatedAt: now - 2_000,
    cdpPort: 9222,
    attachedTargets: [
      { type: 'workbench', id: 'wb-1', url: 'vscode-file://vscode-app/workbench.html' },
    ],
    activeModules: ['workbench-chrome', 'sidebar-layout'],
    lastError: null,
  };

  // Null -> disconnected
  const missing = evaluateCdpHealth(null, { nowMs: now });
  assert.equal(missing.connected, false);
  assert.equal(missing.state, 'disconnected');
  assert.equal(missing.mode, 'native');

  // Invalid schema -> disconnected
  const invalid = evaluateCdpHealth({ version: 99, pid: -1 }, { nowMs: now });
  assert.equal(invalid.connected, false);
  assert.equal(invalid.state, 'disconnected');
  assert.equal(invalid.mode, 'native');

  // Fresh + live PID + workbench target -> attached (hasAgentTarget: false)
  const connected = evaluateCdpHealth(validPayload, { nowMs: now });
  assert.equal(connected.connected, true);
  assert.equal(connected.state, 'attached');
  assert.equal(connected.mode, 'cdp');
  assert.equal(connected.hasAgentTarget, false);
  assert.equal(connected.ideRunningWithoutDebugPort, false);
  assert.equal(connected.status?.cdpPort, 9222);

  // Fresh + live PID + agent target -> attached (hasAgentTarget: true)
  const connectedWithAgent = evaluateCdpHealth(
    {
      ...validPayload,
      attachedTargets: [
        ...validPayload.attachedTargets,
        { type: 'antigravity-panel', id: 'panel-1', url: 'http://127.0.0.1:51001/panel' },
      ],
    },
    { nowMs: now },
  );
  assert.equal(connectedWithAgent.connected, true);
  assert.equal(connectedWithAgent.state, 'attached');
  assert.equal(connectedWithAgent.hasAgentTarget, true);

  // 0 attached targets -> NEVER connected: true
  const zeroTargets = evaluateCdpHealth(
    { ...validPayload, attachedTargets: [] },
    { nowMs: now },
  );
  assert.equal(zeroTargets.connected, false);
  assert.equal(zeroTargets.state, 'waiting_for_ide_debug_port');
  assert.equal(zeroTargets.mode, 'native');

  // cdpPort null -> NEVER connected: true
  const nullPort = evaluateCdpHealth(
    { ...validPayload, cdpPort: null, ideRunningWithoutDebugPort: true },
    { nowMs: now },
  );
  assert.equal(nullPort.connected, false);
  assert.equal(nullPort.state, 'waiting_for_ide_debug_port');
  assert.equal(nullPort.ideRunningWithoutDebugPort, true);

  // lastError present (even with targets) -> stale_debug_port, NEVER connected: true
  const stalePort = evaluateCdpHealth(
    { ...validPayload, lastError: 'fetch failed' },
    { nowMs: now },
  );
  assert.equal(stalePort.connected, false);
  assert.equal(stalePort.state, 'stale_debug_port');
  assert.equal(stalePort.mode, 'native');

  // Stale (>= 15,000ms) -> disconnected
  const stale = evaluateCdpHealth(validPayload, {
    nowMs: now - 2_000 + shared.CDP_STATUS_STALE_MS,
    isPidAliveFn: () => true,
  });
  assert.equal(stale.connected, false);
  assert.equal(stale.state, 'disconnected');
  assert.equal(stale.mode, 'native');

  // Dead PID -> disconnected
  const deadPid = evaluateCdpHealth(
    { ...validPayload, pid: 999_999_999 },
    { nowMs: now, isPidAliveFn: () => false },
  );
  assert.equal(deadPid.connected, false);
  assert.equal(deadPid.state, 'disconnected');
  assert.equal(deadPid.mode, 'native');
});

test('webview cold-start pendingTab tracker preserves openModelsTab across resolveView and flushes on ready', () => {
  const CONTROL = 'agideAppearance.controlCenter';
  const AGENT_MODELS = 'agideAppearance.agentModelsView';
  const tracker = createPendingTabTracker({
    [CONTROL]: 'identity',
    [AGENT_MODELS]: 'models',
  });

  // 1. Cold start: command queues 'models' before controlCenter resolves
  tracker.requestTab(CONTROL, 'models');
  assert.equal(tracker.peekPending(CONTROL), 'models');

  // 2. resolveView MUST NOT clear pendingTab
  tracker.resolveView(CONTROL);
  assert.equal(tracker.peekPending(CONTROL), 'models');
  assert.equal(tracker.isReady(CONTROL), false);
  assert.equal(tracker.flushIfReady(CONTROL), null);
  assert.equal(tracker.peekPending(CONTROL), 'models');

  // 3. Secondary sidebar agentModelsView booting does NOT disturb controlCenter's pendingTab
  tracker.resolveView(AGENT_MODELS);
  assert.equal(tracker.markReady(AGENT_MODELS), 'models');
  assert.equal(tracker.peekPending(CONTROL), 'models');

  // 4. controlCenter posts 'ready' -> flushes 'models' and clears pending
  assert.equal(tracker.markReady(CONTROL), 'models');
  assert.equal(tracker.peekPending(CONTROL), null);
  assert.equal(tracker.isReady(CONTROL), true);

  // 5. Warm start: requestTab while already ready flushes immediately via flushIfReady
  tracker.requestTab(CONTROL, 'chrome');
  assert.equal(tracker.flushIfReady(CONTROL), 'chrome');
  assert.equal(tracker.peekPending(CONTROL), null);
});

test('bundle integrity & manifest: dist bundles, companion bundle, 0.3.1 secondarySidebar, and zero innerHTML', () => {
  const extBundlePath = path.join(extDir, 'dist', 'extension.js');
  const webviewBundlePath = path.join(extDir, 'dist', 'webview.js');

  assert.equal(fs.existsSync(extBundlePath), true, 'dist/extension.js must exist');
  assert.equal(fs.existsSync(webviewBundlePath), true, 'dist/webview.js must exist');

  const companionFiles = [
    path.join(extDir, 'companion', 'package.json'),
    path.join(extDir, 'companion', 'src', 'launcher.cjs'),
    path.join(extDir, 'companion', 'src', 'daemon.cjs'),
    path.join(extDir, 'companion', 'src', 'modules', 'model-appearance.js'),
    path.join(extDir, 'companion', 'windows', 'install.ps1'),
    path.join(extDir, 'companion', 'windows', 'launch.ps1'),
    path.join(extDir, 'companion', 'windows', 'stop.ps1'),
  ];
  for (const filePath of companionFiles) {
    assert.equal(fs.existsSync(filePath), true, `bundled companion file must exist: ${filePath}`);
  }

  const extCode = fs.readFileSync(extBundlePath, 'utf8');
  const webviewCode = fs.readFileSync(webviewBundlePath, 'utf8');

  assert.ok(extCode.length > 1000, 'dist/extension.js should be non-trivial');
  assert.ok(webviewCode.length > 500, 'dist/webview.js should be non-trivial');
  assert.ok(extCode.includes('activate'), 'extension bundle should export activate');
  assert.ok(extCode.includes('deactivate'), 'extension bundle should export deactivate');
  assert.equal(webviewCode.includes('require("vscode")'), false, 'webview bundle must not require vscode');

  const clientSrc = fs.readFileSync(path.join(extDir, 'src', 'webview', 'client.ts'), 'utf8');
  const unsafeDomMatches = clientSrc.match(/innerHTML|outerHTML|insertAdjacentHTML|<script/gi) ?? [];
  assert.equal(unsafeDomMatches.length, 0, 'webview client must have 0 unsafe DOM/XSS patterns');

  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'antigravity-ide-appearance');
  assert.equal(manifest.version, '0.3.1');
  assert.equal(manifest.main, './dist/extension.js');
  assert.equal(manifest.contributes.commands.length, 9);
  assert.ok(
    manifest.contributes.commands.some((c) => c.command === 'agideAppearance.openModelsTab'),
    'manifest must contribute agideAppearance.openModelsTab',
  );
  assert.ok(
    manifest.contributes.commands.some((c) => c.command === 'agideAppearance.restartIdeWithCdp'),
    'manifest must contribute agideAppearance.restartIdeWithCdp',
  );
  assert.equal(
    manifest.contributes.viewsContainers.secondarySidebar?.[0]?.id,
    'antigravity-appearance-agent',
  );
  assert.equal(
    manifest.contributes.views['antigravity-appearance-agent']?.[0]?.id,
    'agideAppearance.agentModelsView',
  );
  assert.equal(manifest.contributes.themes.length, 2);
  for (const theme of manifest.contributes.themes) {
    assert.equal(fs.existsSync(path.join(extDir, theme.path)), true);
  }
  const iconRel = manifest.contributes.viewsContainers.activitybar[0].icon;
  assert.equal(fs.existsSync(path.join(extDir, iconRel)), true);
});

test('webview model preview: Thinking effort label, per-model supportedEfforts, compact CSS tokens, reduced motion, and zero innerHTML', () => {
  const clientSrc = fs.readFileSync(path.join(extDir, 'src', 'webview', 'client.ts'), 'utf8');
  const providerSrc = fs.readFileSync(path.join(extDir, 'src', 'webview', 'provider.ts'), 'utf8');

  // Strict zero unsafe DOM patterns
  const unsafeDomMatches = clientSrc.match(/innerHTML|outerHTML|insertAdjacentHTML|<script/gi) ?? [];
  assert.equal(unsafeDomMatches.length, 0, 'client.ts must have 0 unsafe DOM/XSS patterns');

  // Thinking effort naming (renamed from Reasoning effort)
  assert.equal(clientSrc.includes('Thinking effort'), true, 'client.ts must label slider as Thinking effort');
  assert.equal(clientSrc.includes('Reasoning effort'), false, 'client.ts must not retain Reasoning effort');

  // Per-model supportedEfforts
  assert.match(clientSrc, /supportedEfforts:\s*readonly EffortKey\[\]/);
  for (const modelName of ['Gemini 4 Neon', 'Gemini 4 Hydrogen', 'Orchestrator']) {
    const escaped = modelName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(
      clientSrc,
      new RegExp(`name:\\s*'${escaped}'[\\s\\S]{0,160}supportedEfforts:\\s*\\['low',\\s*'medium',\\s*'high',\\s*'xhigh'\\]`),
      `${modelName} must support 4 tiers (low..xhigh)`,
    );
  }
  for (const modelName of ['Gemini 4 Carbon', 'Claude Opus 5.5', 'Claude Sonnet 5.5']) {
    const escaped = modelName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(
      clientSrc,
      new RegExp(`name:\\s*'${escaped}'[\\s\\S]{0,160}supportedEfforts:\\s*\\['low',\\s*'medium',\\s*'high'\\]`),
      `${modelName} must support 3 tiers (low..high)`,
    );
  }

  // Continuous pointer drag + Home/End keyboard support
  for (const token of [
    'setPointerCapture',
    'releasePointerCapture',
    'lostpointercapture',
    'is-dragging',
    '--effort-ratio',
    "e.key === 'Home'",
    "e.key === 'End'",
  ]) {
    assert.equal(clientSrc.includes(token), true, `client.ts must include ${token}`);
  }

  // provider.ts compact tokens, drag state, touch-action, and prefers-reduced-motion
  const expectCssRule = (selectorRe, props) => {
    const match = providerSrc.match(new RegExp(`(?:^|\\n)\\s*${selectorRe.source}\\s*\\{([^}]*)\\}`, 's'));
    assert.ok(match, `provider.ts must define rule matching ${selectorRe}`);
    const body = match[1];
    for (const prop of props) {
      assert.equal(body.includes(prop), true, `${selectorRe} must include "${prop}"`);
    }
  };

  expectCssRule(/\.model-row/, [
    'min-height: 28px;',
    'padding: 4px 8px;',
    'gap: 6px;',
    'font-size: 11.5px;',
    'line-height: 16px;',
    'border-radius: 6px;',
  ]);
  expectCssRule(/\.model-icon-wrap/, ['width: 14px;', 'height: 14px;']);
  expectCssRule(/\.element-tile/, ['width: 20px;', 'height: 16px;']);
  expectCssRule(/\.effort-label/, ['font-size: 10.5px;', 'white-space: nowrap;']);
  expectCssRule(/\.effort-card/, ['padding: 7px 9px;', 'gap: 5px;', 'border-radius: 8px;']);
  expectCssRule(/\.effort-header/, ['font-size: 11px;']);
  expectCssRule(/\.cosmic-slider/, ['height: 18px;', 'touch-action: none;', 'cursor: grab;']);
  expectCssRule(/\.cosmic-slider\.is-dragging\s+\.cosmic-fill,\s*\.cosmic-slider\.is-dragging\s+\.cosmic-thumb/, [
    'transition: none;',
  ]);
  expectCssRule(/\.cosmic-track/, ['height: 10px;']);
  expectCssRule(/\.cosmic-thumb/, ['width: 13px;', 'height: 13px;']);
  expectCssRule(/\.composer-pill/, ['padding: 5px 9px;', 'font-size: 11px;']);
  assert.match(
    providerSrc,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.cosmic-fill,[\s\S]*\.cosmic-star,[\s\S]*\.model-icon-wrap\.glow,[\s\S]*\.cosmic-thumb\s*\{[^}]*animation:\s*none\s*!important;[^}]*transition:\s*none\s*!important;/s,
  );
});

test('ls-quota-client-pure: isPidAlive handles live, EPERM, ESRCH, and invalid PIDs', () => {
  assert.equal(isPidAlive(process.pid), true);
  assert.equal(isPidAlive(0), false);
  assert.equal(isPidAlive(-5), false);
  assert.equal(isPidAlive(1.5), false);

  assert.equal(
    isPidAlive(12345, () => {
      const err = new Error('Operation not permitted');
      err.code = 'EPERM';
      throw err;
    }),
    true,
  );

  assert.equal(
    isPidAlive(12345, () => {
      const err = new Error('No such process');
      err.code = 'ESRCH';
      throw err;
    }),
    false,
  );
});

test('ls-quota-client-pure: discoverLiveDaemonHubs filters stale PIDs, tolerates ENOENT, and sorts newest mtime first', async () => {
  const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'agide-ls-hubs-'));
  try {
    const dirA = path.join(tmpRoot, 'antigravity', 'daemon');
    const dirB = path.join(tmpRoot, 'antigravity-ide', 'daemon');
    const missingDir = path.join(tmpRoot, 'missing', 'daemon');
    await fs.promises.mkdir(dirA, { recursive: true });
    await fs.promises.mkdir(dirB, { recursive: true });

    const staleHub = path.join(dirA, 'hub_10001.json');
    const olderLiveHub = path.join(dirA, 'hub_10002.json');
    const newerLiveHub = path.join(dirB, 'hub_10003.json');
    const malformedHub = path.join(dirA, 'hub_bad.json');
    const unrelatedFile = path.join(dirA, 'notes.json');

    await fs.promises.writeFile(
      staleHub,
      JSON.stringify({ pid: 999001, httpsPort: 50001, httpPort: 50002, csrfToken: 'tok-stale' }),
    );
    await fs.promises.writeFile(
      olderLiveHub,
      JSON.stringify({ pid: 2222, httpsPort: 51001, httpPort: 51002, csrfToken: 'tok-old', lsVersion: '2.37.0' }),
    );
    await fs.promises.writeFile(
      newerLiveHub,
      JSON.stringify({ pid: 3333, httpsPort: 52001, httpPort: 52002, csrfToken: 'tok-new', lsVersion: '2.38.0' }),
    );
    await fs.promises.writeFile(malformedHub, '{broken-json');
    await fs.promises.writeFile(unrelatedFile, JSON.stringify({ pid: 2222, csrfToken: 'ignore' }));

    const tOld = new Date(1_700_000_100_000);
    const tNew = new Date(1_700_000_200_000);
    await fs.promises.utimes(olderLiveHub, tOld, tOld);
    await fs.promises.utimes(newerLiveHub, tNew, tNew);

    const livePids = new Set([2222, 3333]);
    const discovered = await discoverLiveDaemonHubs({
      daemonDirs: [missingDir, dirA, dirB],
      isPidAliveFn: (pid) => livePids.has(pid),
    });

    assert.equal(discovered.length, 2);
    assert.equal(discovered[0].pid, 3333);
    assert.equal(discovered[0].lsVersion, '2.38.0');
    assert.equal(discovered[1].pid, 2222);
    assert.equal(discovered[1].csrfToken, 'tok-old');
  } finally {
    await fs.promises.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('ls-quota-client-pure: normalizes Connect-RPC quota summary and builds offline fallback', () => {
  const now = 1_700_000_000_000;
  const rawQuota = {
    groups: [
      {
        displayName: 'Gemini & Claude',
        buckets: [
          {
            bucketId: 'weekly_pool',
            window: 'weekly',
            remainingFraction: 0.72,
            resetTime: new Date(now + 2 * 86_400_000 + 3 * 3_600_000).toISOString(),
          },
          {
            bucketId: 'five_hour_pool',
            remainingFraction: 0.08,
            resetTime: { seconds: String(Math.floor((now + 45 * 60_000) / 1000)), nanos: 0 },
          },
        ],
      },
    ],
  };

  const snap = normalizeQuotaResponse(rawQuota, { pid: 3333, lsVersion: '2.38.0' }, now);
  assert.equal(snap.available, true);
  assert.equal(snap.source, 'live');
  assert.equal(snap.pid, 3333);
  assert.equal(snap.summary?.groups.length, 1);
  assert.equal(snap.summary?.groups[0].buckets[0].label, 'Weekly limit');
  assert.equal(snap.summary?.groups[0].buckets[0].percentLeft, 72);
  assert.equal(snap.summary?.groups[0].buckets[0].color, '#66a34f');
  assert.equal(snap.summary?.groups[0].buckets[0].resetText, '2d 3h');

  assert.equal(snap.summary?.groups[0].buckets[1].label, '5h limit');
  assert.equal(snap.summary?.groups[0].buckets[1].percentLeft, 8);
  assert.equal(snap.summary?.groups[0].buckets[1].color, '#ed6a68');
  assert.equal(snap.summary?.groups[0].buckets[1].resetText, '45m');

  const offline = buildOfflineQuotaSnapshot('offline');
  assert.equal(offline.available, false);
  assert.equal(offline.source, 'offline');
  assert.equal(offline.summary, null);
});
