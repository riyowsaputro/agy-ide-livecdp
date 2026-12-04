import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const shared = require('../packages/shared/dist/index.cjs');

async function makeTempDir(prefix = 'agide-shared-test-') {
  return fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function withEnv(overrides, fn) {
  const previous = {};
  for (const [k, v] of Object.entries(overrides)) {
    previous[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('paths: isolated dirs and env overrides', async () => {
  await withEnv(
    {
      AGIDE_APPEARANCE_CONFIG_DIR: 'C:\\Temp\\agide-cfg',
      ANTIGRAVITY_APP_DATA_DIR: 'C:\\Temp\\agy-data',
      ANTIGRAVITY_BRAIN_DIR: undefined,
      APPDATA: 'C:\\Users\\Test\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local',
    },
    () => {
      assert.equal(shared.getConfigDir(), path.resolve('C:\\Temp\\agide-cfg'));
      assert.equal(shared.getAppDataDir(), path.resolve('C:\\Temp\\agy-data'));
      assert.equal(shared.getBrainDir(), path.join(path.resolve('C:\\Temp\\agy-data'), 'brain'));
      assert.equal(
        shared.getConversationDbPath(),
        path.join(path.resolve('C:\\Temp\\agy-data'), 'conversation_summaries.db'),
      );
      assert.equal(
        shared.getInstallDir(),
        path.join('C:\\Users\\Test\\AppData\\Local', 'antigravity-ide-appearance'),
      );
      assert.equal(
        shared.getIdeProfileDir(),
        path.join('C:\\Users\\Test\\AppData\\Roaming', 'Antigravity IDE'),
      );
    },
  );

  await withEnv(
    {
      AGIDE_APPEARANCE_CONFIG_DIR: undefined,
      ANTIGRAVITY_BRAIN_DIR: 'C:\\Temp\\custom-brain',
      APPDATA: 'C:\\Users\\Test\\AppData\\Roaming',
    },
    () => {
      assert.equal(
        shared.getConfigDir(),
        path.join('C:\\Users\\Test\\AppData\\Roaming', 'antigravity-ide-appearance'),
      );
      assert.ok(!shared.getConfigDir().includes('antigravity-plugin'));
      assert.equal(shared.getBrainDir(), path.resolve('C:\\Temp\\custom-brain'));
    },
  );
});

test('paths: normalizeWorkspaceKey unifies Windows paths and encoded URIs', () => {
  const expected = 'file:///c:/users/rio%20saputro/onedrive/apps/apperance';
  assert.equal(
    shared.normalizeWorkspaceKey('file:///c%3A/Users/Rio%20Saputro/OneDrive/Apps/Apperance'),
    expected,
  );
  assert.equal(
    shared.normalizeWorkspaceKey('file:///C:/Users/Rio%20Saputro/OneDrive/Apps/Apperance/'),
    expected,
  );
  assert.equal(
    shared.normalizeWorkspaceKey('C:\\Users\\Rio Saputro\\OneDrive\\Apps\\Apperance\\'),
    expected,
  );
  assert.equal(
    shared.normalizeWorkspaceKey('c:/Users/Rio Saputro/OneDrive/Apps/Apperance'),
    expected,
  );
  assert.equal(shared.normalizeWorkspaceKey('C:\\'), 'file:///c:/');
  assert.equal(shared.normalizeWorkspaceKey(''), '');
});

test('schema: constants and validateConfig boundaries', () => {
  assert.equal(shared.PALETTE_COLORS.length, 8);
  assert.equal(new Set(shared.ICON_KEYS).size, 48);
  assert.equal(new Set(shared.CURATED_EMOJIS).size, 40);

  const valid = shared.validateConfig({
    version: 1,
    projects: {
      'file:///c:/repo': {
        kind: 'emoji',
        icon: 'rocket',
        emoji: '🚀',
        color: '#329BFF',
        tintTargets: ['titleBar', 'statusBar'],
        intensity: 'vivid',
      },
    },
    chrome: {
      enabled: true,
      sidebarMode: 'hover',
      compactWidthPx: 240,
      hideNoise: true,
      jetskiEnhancements: true,
      customCss: 'body { opacity: 1; }',
    },
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.value.projects['file:///c:/repo'].color, '#329bff');

  const badHex = shared.validateConfig({
    projects: { 'file:///c:/a': { color: 'red' } },
  });
  assert.equal(badHex.ok, false);

  const longEmoji = shared.validateConfig({
    projects: { 'file:///c:/a': { emoji: '🚀'.repeat(17) } },
  });
  assert.equal(longEmoji.ok, false);

  const tooManyProjectsObj = {};
  for (let i = 0; i < 10_001; i += 1) {
    tooManyProjectsObj[`file:///c:/p${i}`] = { kind: 'icon', icon: 'folder', emoji: '🚀', color: null, tintTargets: [] };
  }
  const tooMany = shared.validateConfig({ projects: tooManyProjectsObj });
  assert.equal(tooMany.ok, false);

  const bigCss = shared.validateConfig({
    chrome: { customCss: 'a'.repeat(65_537) },
  });
  assert.equal(bigCss.ok, false);
});

test('schema: validateCdpStatus and isCdpStatusFresh', () => {
  const now = 1_700_000_000_000;
  const parsed = shared.validateCdpStatus({
    version: 1,
    pid: 1234,
    startedAt: now - 5000,
    updatedAt: now - 2000,
    cdpPort: 9222,
    attachedTargets: [{ type: 'workbench', id: 't1', url: 'vscode-file://vscode-app/workbench.html' }],
    activeModules: ['workbench-chrome'],
    lastError: null,
  });
  assert.equal(parsed.ok, true);
  assert.equal(shared.isCdpStatusFresh(parsed.value, now, () => true), true);
  assert.equal(shared.isCdpStatusFresh(parsed.value, now, () => false), false);
  assert.equal(shared.isCdpStatusFresh(parsed.value, now + 15_000, () => true), false);
});

test('atomic-store: writeJsonAtomic serialization, retry backoff, and readJsonSafe guards', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));

  const target = path.join(dir, 'config.json');
  assert.equal(await shared.readJsonSafe(target, 1024), null);

  // Concurrent writes serialize cleanly
  await Promise.all([
    shared.writeJsonAtomic(target, { seq: 1 }),
    shared.writeJsonAtomic(target, { seq: 2 }),
    shared.writeJsonAtomic(target, { seq: 3 }),
  ]);
  const readBack = await shared.readJsonSafe(target, 1024);
  assert.deepEqual(readBack, { seq: 3 });

  const entries = await fs.promises.readdir(dir);
  assert.deepEqual(entries, ['config.json']);

  // Oversize rejection
  assert.equal(await shared.readJsonSafe(target, 2), null);

  // Invalid JSON returns null
  const badJsonPath = path.join(dir, 'bad.json');
  await fs.promises.writeFile(badJsonPath, '{broken', 'utf8');
  assert.equal(await shared.readJsonSafe(badJsonPath, 1024), null);

  // Directory rejected
  assert.equal(await shared.readJsonSafe(dir, 1024), null);

  // Exponential backoff retry on Windows transient rename errors
  let calls = 0;
  await shared.renameWithRetry(
    'src',
    'dest',
    async () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error('perm'), { code: 'EPERM' });
      if (calls === 2) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      if (calls === 3) throw Object.assign(new Error('access'), { code: 'EACCES' });
    },
    [1, 1, 1, 1, 1],
  );
  assert.equal(calls, 4);

  await assert.rejects(
    shared.renameWithRetry(
      'src',
      'dest',
      async () => {
        throw Object.assign(new Error('always busy'), { code: 'EBUSY' });
      },
      [1, 1, 1, 1, 1],
    ),
    { code: 'EBUSY' },
  );
});

test('conversation-resolver: SQLite workspace matching, depth preference, retry, and brain-scan fallback', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));

  const dbPath = path.join(dir, 'conversation_summaries.db');
  const brainDir = path.join(dir, 'brain');

  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      last_modified_time TEXT NOT NULL,
      workspace_uris TEXT NOT NULL,
      nesting_depth INTEGER NOT NULL,
      parent_conversation_id TEXT NOT NULL
    );
  `);

  const insert = db.prepare(`
    INSERT INTO conversation_summaries (
      conversation_id, title, status, last_modified_time, workspace_uris, nesting_depth, parent_conversation_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const wsUri = '["file:///c%3A/Users/Rio%20Saputro/OneDrive/Apps/Apperance"]';
  insert.run('root-old', 'Old Root', 'CASCADE_RUN_STATUS_IDLE', '2026-12-04T06:00:00Z', wsUri, 0, '');
  insert.run('root-new', 'Active Root', 'CASCADE_RUN_STATUS_RUNNING', '2026-12-04T07:00:00Z', wsUri, 0, '');
  insert.run('child-1', 'Worker 1', 'CASCADE_RUN_STATUS_IDLE', '2026-12-04T07:30:00Z', wsUri, 1, 'root-new');
  insert.run('child-2', 'Worker 2', 'CASCADE_RUN_STATUS_RUNNING', '2026-12-04T07:35:00Z', wsUri, 1, 'root-new');
  insert.run('other-ws', 'Other Project', 'CASCADE_RUN_STATUS_IDLE', '2026-12-04T08:00:00Z', '["file:///d:/other"]', 0, '');
  db.close();

  const resolved = await shared.resolveActiveConversation('C:\\Users\\Rio Saputro\\OneDrive\\Apps\\Apperance', {
    dbPath,
    brainDir,
  });
  assert.deepEqual(resolved, {
    conversationId: 'root-new',
    title: 'Active Root',
    status: 'CASCADE_RUN_STATUS_RUNNING',
    lastModifiedTime: '2026-12-04T07:00:00Z',
    childCount: 2,
    source: 'sqlite',
  });

  // SQLITE_BUSY retry up to 3x then succeed
  let dbOpenAttempt = 0;
  const realSqlite = await import('node:sqlite');
  const busyThenOk = await shared.resolveActiveConversation('C:\\Users\\Rio Saputro\\OneDrive\\Apps\\Apperance', {
    dbPath,
    brainDir,
    busyBackoffMs: [1, 1, 1],
    sqliteLoader: async () => ({
      DatabaseSync: class {
        constructor(p, opts) {
          dbOpenAttempt += 1;
          if (dbOpenAttempt <= 2) {
            throw Object.assign(new Error('SQLITE_BUSY: database is locked'), { code: 'SQLITE_BUSY' });
          }
          return new realSqlite.DatabaseSync(p, opts);
        }
      },
    }),
  });
  assert.equal(dbOpenAttempt, 3);
  assert.equal(busyThenOk?.conversationId, 'root-new');

  // Brain-scan fallback when no workspace matches in SQLite
  const oldLogDir = path.join(brainDir, 'conv-older', '.system_generated', 'logs');
  const newLogDir = path.join(brainDir, 'conv-newer', '.system_generated', 'logs');
  await fs.promises.mkdir(oldLogDir, { recursive: true });
  await fs.promises.mkdir(newLogDir, { recursive: true });
  const oldFile = path.join(oldLogDir, 'transcript.jsonl');
  const newFile = path.join(newLogDir, 'transcript_full.jsonl');
  await fs.promises.writeFile(oldFile, '{}\n', 'utf8');
  await fs.promises.writeFile(newFile, '{}\n', 'utf8');
  const tOld = new Date('2026-12-01T00:00:00Z');
  const tNew = new Date('2026-12-04T05:00:00Z');
  await fs.promises.utimes(oldFile, tOld, tOld);
  await fs.promises.utimes(newFile, tNew, tNew);

  const fallback = await shared.resolveActiveConversation('C:\\NonExistent\\Workspace', {
    dbPath,
    brainDir,
  });
  assert.equal(fallback?.source, 'brain-scan');
  assert.equal(fallback?.conversationId, 'conv-newer');
});

test('transcript-reader: parses events, token math, model effort, and LRU cache', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
  shared.clearTranscriptCache();

  const brainDir = path.join(dir, 'brain');
  const logsDir = path.join(brainDir, 'conv-1', '.system_generated', 'logs');
  await fs.promises.mkdir(logsDir, { recursive: true });

  const lines = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: 'Hello world' }),
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      model: 'gemini-4-hydrogen-high',
      input_tokens: 1000,
      cache_read_tokens: 9000,
      output_tokens: 500,
      content: 'Response 1',
    }),
    JSON.stringify({ step_index: 2, type: 'CHECKPOINT', source: 'SYSTEM', content: 'Compacted' }),
    JSON.stringify({ step_index: 3, type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content: 'Post checkpoint system' }),
    JSON.stringify({
      step_index: 4,
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      model: 'gemini-4-neon-xhigh',
      input_tokens: 2000,
      cache_read_tokens: 18000,
      output_tokens: 1000,
      content: 'Post checkpoint reply',
    }),
    JSON.stringify({ step_index: 5, type: 'GENERIC', source: 'USER_EXPLICIT', content: 'abcd'.repeat(100) }),
  ];

  await fs.promises.writeFile(path.join(logsDir, 'transcript.jsonl'), lines.slice(0, 2).join('\n'), 'utf8');
  await fs.promises.writeFile(path.join(logsDir, 'transcript_full.jsonl'), lines.join('\n'), 'utf8');

  const parsed = await shared.readTranscript('conv-1', { brainDir });
  assert.ok(parsed);
  assert.equal(parsed.sourceFile, 'transcript_full.jsonl');
  assert.equal(parsed.turns.length, 6);
  assert.equal(parsed.activeContextTokens, 21_000);
  assert.equal(parsed.lastCheckpointStepIndex, 2);
  assert.equal(parsed.lastApiStepIndex, 4);
  assert.deepEqual(parsed.latestModel, {
    rawModel: 'gemini-4-neon-xhigh',
    displayName: 'Gemini 4 Neon',
    effort: 'xhigh',
  });
  assert.equal(parsed.pendingChars, 400);

  // Second call hits LRU cache (same object identity)
  const cached = await shared.readTranscript('conv-1', { brainDir });
  assert.equal(cached, parsed);

  assert.deepEqual(shared.parseModelInfo('gpt-oss-120b-medium'), {
    rawModel: 'gpt-oss-120b-medium',
    displayName: 'GPT OSS 120b',
    effort: 'medium',
  });
  assert.deepEqual(shared.parseModelInfo('claude-sonnet-4-5'), {
    rawModel: 'claude-sonnet-4-5',
    displayName: 'Claude Sonnet 4 5',
    effort: null,
  });
});

test('context-budget: kappa calibration, ceilings, compaction thresholds, and budget levels', () => {
  assert.equal(shared.computeKappa(10_000, 0, 10_000), 1);
  assert.equal(shared.computeKappa(2_000, 0, 10_000), 0.7);
  assert.equal(shared.computeKappa(30_000, 0, 10_000), 1.5);

  assert.equal(shared.getModelCeiling('gemini-4-hydrogen-high'), 1_000_000);
  assert.equal(shared.getModelCeiling('claude-opus-4-6-high'), 1_000_000);
  assert.equal(shared.getModelCeiling('gpt-oss-120b-high'), 128_000);
  assert.equal(shared.getModelCeiling('gpt-4o'), 128_000);
  assert.equal(shared.getModelCeiling('custom-model (200k)'), 200_000);
  assert.equal(shared.getModelCeiling('custom-model (2M)'), 2_000_000);
  assert.equal(shared.getModelCeiling('gemini-4-hydrogen-high', 500_000), 500_000);

  assert.equal(shared.getCompactionThreshold('gemini-4-hydrogen-high'), 512_000);
  assert.equal(shared.getCompactionThreshold('gemini-3-pro'), 256_000);

  assert.deepEqual(shared.getBudgetLevel(10), { level: 'healthy', color: '#6ba9ff' });
  assert.deepEqual(shared.getBudgetLevel(17.5), { level: 'moderate', color: '#41c878' });
  assert.deepEqual(shared.getBudgetLevel(42.5), { level: 'elevated', color: '#ffd647' });
  assert.deepEqual(shared.getBudgetLevel(80), { level: 'saturated', color: '#ff666a' });

  const budget = shared.computeContextBudget({
    conversationId: 'c1',
    filePath: 'f',
    sourceFile: 'transcript.jsonl',
    truncated: false,
    turns: [],
    latestModel: shared.parseModelInfo('gemini-4-hydrogen-high'),
    activeContextTokens: 100_000,
    lastApiStepIndex: 1,
    lastCheckpointStepIndex: null,
    histChars: 400_000, // 100k est -> kappa = 1.0
    pendingChars: 40_000, // 10k pending
  });
  assert.equal(budget.kappa, 1);
  assert.equal(budget.effectiveTokens, 110_000);
  assert.equal(budget.ceiling, 1_000_000);
  assert.equal(budget.compactionThreshold, 512_000);
  assert.equal(budget.level, 'healthy');
  assert.equal(budget.nearCompaction, false);
});

test('swarm-reader: reads swarm metadata, member states, goal, and board seq', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));

  const brainDir = path.join(dir, 'brain');
  const swarmDir = path.join(brainDir, 'coord-1', '.system_generated', 'swarm');
  await fs.promises.mkdir(swarmDir, { recursive: true });

  await fs.promises.writeFile(
    path.join(swarmDir, 'swarm.json'),
    JSON.stringify({ version: 1, swarm_id: 'coord-1' }),
    'utf8',
  );
  await fs.promises.writeFile(
    path.join(swarmDir, 'members.json'),
    JSON.stringify({
      title: 'Test Swarm',
      members: {
        coordinator: { conversation_id: 'coord-1', role: 'coordinator', phase: 'RUNNING', wake_mode: 'mentions', killed: false, model: 'gemini-4-neon-high' },
        worker1: { conversation_id: 'w-1', role: 'worker', phase: 'RUNNING', wake_mode: 'working', killed: false, model: 'gemini-4-hydrogen-high' },
        worker2: { conversation_id: 'w-2', role: 'worker', phase: 'STOPPED', desired_state: 'STOPPED', killed: false },
        worker3: { conversation_id: 'w-3', role: 'worker', phase: 'KILLED', desired_state: 'KILLED', killed: true },
      },
    }),
    'utf8',
  );
  await fs.promises.writeFile(
    path.join(swarmDir, 'plan.json'),
    JSON.stringify({ goal: { title: 'Test Swarm', line: 'Ship stage 1' } }),
    'utf8',
  );
  await fs.promises.writeFile(
    path.join(swarmDir, 'board.jsonl'),
    `${JSON.stringify({ seq: 3, agent: 'coordinator', text: 'hi' })}\n${JSON.stringify({ seq: 14, agent: 'coordinator', text: 'go' })}\n`,
    'utf8',
  );

  const swarm = await shared.readSwarmState('coord-1', { brainDir });
  assert.equal(swarm.isSwarm, true);
  assert.equal(swarm.swarmId, 'coord-1');
  assert.equal(swarm.title, 'Test Swarm');
  assert.equal(swarm.goal, 'Ship stage 1');
  assert.equal(swarm.latestBoardSeq, 14);
  assert.deepEqual(swarm.counts, {
    working: 1,
    waiting: 1,
    stopped: 1,
    killed: 1,
    total: 4,
  });

  const missing = await shared.readSwarmState('does-not-exist', { brainDir });
  assert.equal(missing.isSwarm, false);
  assert.equal(missing.counts.total, 0);
});

test('palette-and-colors: luminance, WCAG contrast, managed keys, and strip', () => {
  assert.ok(shared.contrastRatio('#ffffff', '#111318') > 15);
  assert.equal(shared.pickContrastForeground('#ebebeb'), '#111318');
  assert.equal(shared.pickContrastForeground('#111318'), '#ffffff');

  const vivid = shared.buildColorCustomizations({
    kind: 'icon',
    icon: 'rocket',
    emoji: '🚀',
    color: '#ffd647',
    tintTargets: ['titleBar', 'activityBar', 'statusBar'],
    intensity: 'vivid',
  });

  const keys = Object.keys(vivid);
  assert.deepEqual(keys.sort(), [...shared.MANAGED_COLOR_KEYS].sort());
  for (const bgKey of ['titleBar.activeBackground', 'activityBar.background', 'statusBar.background']) {
    const fgKey = bgKey.replace('.background', '.foreground').replace('.activeBackground', '.activeForeground');
    const ratio = shared.contrastRatio(vivid[bgKey], vivid[fgKey]);
    assert.ok(ratio >= 4.5, `Expected WCAG AA >= 4.5 for ${bgKey}/${fgKey}, got ${ratio}`);
  }

  const subtle = shared.buildColorCustomizations({
    kind: 'icon',
    icon: 'folder',
    emoji: '🚀',
    color: '#329bff',
    tintTargets: ['statusBar'],
    intensity: 'subtle',
  });
  assert.deepEqual(Object.keys(subtle).sort(), [
    'statusBar.background',
    'statusBar.foreground',
    'statusBarItem.remoteBackground',
  ]);

  const stripped = shared.stripManagedColorKeys({
    ...vivid,
    'editor.background': '#1e1e1e',
  });
  assert.deepEqual(stripped, { 'editor.background': '#1e1e1e' });

  for (const hex of shared.PALETTE_COLORS) {
    for (const intensity of ['subtle', 'balanced', 'vivid']) {
      const custom = shared.buildColorCustomizations({
        kind: 'icon',
        icon: 'rocket',
        emoji: '🚀',
        color: hex,
        tintTargets: ['titleBar', 'activityBar', 'statusBar'],
        intensity,
      });
      for (const [bgKey, fgKey] of [
        ['titleBar.activeBackground', 'titleBar.activeForeground'],
        ['titleBar.inactiveBackground', 'titleBar.inactiveForeground'],
        ['activityBar.background', 'activityBar.foreground'],
        ['statusBar.background', 'statusBar.foreground'],
      ]) {
        const ratio = shared.contrastRatio(custom[bgKey], custom[fgKey]);
        assert.ok(ratio >= 4.5, `WCAG AA failed for ${hex} ${intensity} ${bgKey}: ${ratio}`);
      }
    }
  }
});

test('transcript-reader: LRU eviction at 16 entries and maxBytes tail truncation', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
  shared.clearTranscriptCache();

  const brainDir = path.join(dir, 'brain');
  for (let i = 0; i < 18; i += 1) {
    const logsDir = path.join(brainDir, `conv-${i}`, '.system_generated', 'logs');
    await fs.promises.mkdir(logsDir, { recursive: true });
    await fs.promises.writeFile(
      path.join(logsDir, 'transcript.jsonl'),
      `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: `msg ${i}` })}\n`,
      'utf8',
    );
  }

  const first = await shared.readTranscript('conv-0', { brainDir });
  for (let i = 1; i <= 16; i += 1) {
    await shared.readTranscript(`conv-${i}`, { brainDir });
  }
  // conv-0 was evicted once 17th entry (conv-16) was inserted
  const reloaded = await shared.readTranscript('conv-0', { brainDir });
  assert.notEqual(reloaded, first);

  // Truncation when size > maxBytes
  const bigDir = path.join(brainDir, 'conv-big', '.system_generated', 'logs');
  await fs.promises.mkdir(bigDir, { recursive: true });
  const bigLines = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'A'.repeat(200) }),
    JSON.stringify({
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-hydrogen-high',
      input_tokens: 500,
      cache_read_tokens: 1500,
      output_tokens: 100,
    }),
  ].join('\n');
  await fs.promises.writeFile(path.join(bigDir, 'transcript.jsonl'), `${bigLines}\n`, 'utf8');
  const tailOnly = await shared.readTranscript('conv-big', { brainDir, maxBytes: 180 });
  assert.ok(tailOnly);
  assert.equal(tailOnly.truncated, true);
  assert.equal(tailOnly.activeContextTokens, 2100);
});

test('conversation-resolver: fallback when sqlite unavailable or busy > 3x', async (t) => {
  const dir = await makeTempDir();
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));

  const dbPath = path.join(dir, 'conversation_summaries.db');
  await fs.promises.writeFile(dbPath, '', 'utf8');
  const brainDir = path.join(dir, 'brain');
  const logsDir = path.join(brainDir, 'fallback-conv', '.system_generated', 'logs');
  await fs.promises.mkdir(logsDir, { recursive: true });
  await fs.promises.writeFile(path.join(logsDir, 'transcript.jsonl'), '{}\n', 'utf8');

  const noSqlite = await shared.resolveActiveConversation('C:\\Any\\Workspace', {
    dbPath,
    brainDir,
    sqliteLoader: async () => null,
  });
  assert.equal(noSqlite?.source, 'brain-scan');
  assert.equal(noSqlite?.conversationId, 'fallback-conv');

  let busyAttempts = 0;
  const alwaysBusy = await shared.resolveActiveConversation('C:\\Any\\Workspace', {
    dbPath,
    brainDir,
    busyBackoffMs: [1, 1, 1],
    sqliteLoader: async () => ({
      DatabaseSync: class {
        constructor() {
          busyAttempts += 1;
          throw Object.assign(new Error('SQLITE_BUSY'), { code: 'SQLITE_BUSY' });
        }
      },
    }),
  });
  assert.equal(busyAttempts, 4); // 1 initial + 3 retries
  assert.equal(alwaysBusy?.source, 'brain-scan');
  assert.equal(alwaysBusy?.conversationId, 'fallback-conv');
});

test('model-catalog: detectProvider, getElementBadge, EFFORT_TIERS, and getEffortTheme', () => {
  assert.equal(shared.detectProvider('Gemini 4 Neon (High)'), 'google');
  assert.equal(shared.detectProvider('  Google PaLM'), 'google');
  assert.equal(shared.detectProvider('Orchestrator Pro'), 'google');
  assert.equal(shared.detectProvider('Claude Opus 4.5'), 'anthropic');
  assert.equal(shared.detectProvider('Anthropic Sonnet'), 'anthropic');
  assert.equal(shared.detectProvider('GPT-5.2 Codex'), 'openai');
  assert.equal(shared.detectProvider('OpenAI o3-mini'), 'openai');
  assert.equal(shared.detectProvider('o1-preview'), 'openai');
  assert.equal(shared.detectProvider('o4'), 'openai');
  assert.equal(shared.detectProvider('Custom Local Llama'), 'other');

  assert.deepEqual(shared.getElementBadge('Gemini 4 Hydrogen'), {
    number: '1',
    symbol: 'H',
    color: '#78bfff',
    subtitle: 'Fast everyday tasks',
  });
  assert.deepEqual(shared.getElementBadge('Gemini 4 Carbon (High)'), {
    number: '6',
    symbol: 'C',
    color: '#e4ae64',
    subtitle: 'Long, demanding projects',
  });
  assert.deepEqual(shared.getElementBadge('Gemini 4 Neon (Extra High)'), {
    number: '10',
    symbol: 'Ne',
    color: '#50c5b4',
    subtitle: 'Deep reasoning with fast turnaround',
  });
  assert.deepEqual(shared.getElementBadge('Gemini 4 Argon (Max)'), {
    number: '18',
    symbol: 'Ar',
    color: '#b796ee',
    subtitle: 'Complex engineering workflows',
  });
  assert.equal(shared.getElementBadge('Gemini 2.5 Pro'), null);
  assert.equal(shared.getElementBadge('Claude Sonnet 4'), null);

  assert.deepEqual(Object.keys(shared.EFFORT_TIERS), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(shared.getEffortTheme('low')?.accent, '#38bdf8');
  assert.equal(shared.getEffortTheme('medium')?.accent, '#6ba9ff');
  assert.equal(shared.getEffortTheme('high')?.accent, '#a78bfa');
  assert.deepEqual(shared.getEffortTheme('xhigh'), {
    key: 'xhigh',
    nativeLabel: 'Extra',
    displayLabel: 'Extra High',
    accent: '#c084fc',
    gradientStart: '#3b0764',
    gradientEnd: '#c084fc',
    glow: 'rgba(192,132,252,0.75)',
  });
  assert.equal(shared.getEffortTheme('Extra High')?.key, 'xhigh');
  assert.equal(shared.getEffortTheme('max')?.accent, '#fb7185');
  assert.equal(shared.getEffortTheme('unknown'), null);
});

test('model-catalog: getQuotaRingColor, formatResetCountdown, and normalizeQuotaSummary', () => {
  assert.equal(shared.getQuotaRingColor(0), '#ed6a68');
  assert.equal(shared.getQuotaRingColor(9), '#ed6a68');
  assert.equal(shared.getQuotaRingColor(10), '#d8a548');
  assert.equal(shared.getQuotaRingColor(29), '#d8a548');
  assert.equal(shared.getQuotaRingColor(30), '#66a34f');
  assert.equal(shared.getQuotaRingColor(100), '#66a34f');

  const nowMs = Date.UTC(2026, 0, 1, 12, 0, 0);
  assert.equal(shared.formatResetCountdown('2026-01-01T12:25:00.000Z', nowMs), '25m');
  assert.equal(shared.formatResetCountdown('2026-01-01T14:15:00.000Z', nowMs), '2h 15m');
  assert.equal(shared.formatResetCountdown('2026-01-03T15:00:00.000Z', nowMs), '2d 3h');
  assert.equal(shared.formatResetCountdown('2026-01-01T11:50:00.000Z', nowMs), '1m');
  assert.equal(
    shared.formatResetCountdown({ seconds: Math.floor(nowMs / 1000) + 5400, nanos: 0 }, nowMs),
    '1h 30m',
  );
  assert.equal(shared.formatResetCountdown('not-a-date', nowMs), '');
  assert.equal(shared.formatResetCountdown(null, nowMs), '');

  const connectRaw = {
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          {
            bucketId: 'gemini_weekly',
            window: 'weekly',
            remainingFraction: 0.72,
            resetTime: '2026-01-03T15:00:00.000Z',
          },
          {
            bucketId: 'gemini_5h',
            window: '5h',
            remainingFraction: 0.2,
            resetTime: '2026-01-01T14:15:00.000Z',
          },
        ],
      },
    ],
  };
  const connectNorm = shared.normalizeQuotaSummary(connectRaw, nowMs);
  assert.equal(connectNorm.fetchedAt, nowMs);
  assert.equal(connectNorm.groups.length, 1);
  assert.equal(connectNorm.groups[0].displayName, 'Gemini Models');
  assert.deepEqual(connectNorm.groups[0].buckets[0], {
    bucketId: 'gemini_weekly',
    label: 'Weekly limit',
    window: 'weekly',
    remainingFraction: 0.72,
    percentLeft: 72,
    color: '#66a34f',
    resetTimeIso: '2026-01-03T15:00:00.000Z',
    resetText: '2d 3h',
  });
  assert.deepEqual(connectNorm.groups[0].buckets[1], {
    bucketId: 'gemini_5h',
    label: '5h limit',
    window: '5h',
    remainingFraction: 0.2,
    percentLeft: 20,
    color: '#d8a548',
    resetTimeIso: '2026-01-01T14:15:00.000Z',
    resetText: '2h 15m',
  });

  const protoRaw = {
    groups: [
      {
        displayName: 'Claude and GPT models',
        buckets: [
          {
            bucketId: 'claude_daily',
            window: 'daily',
            remaining: { case: 'remainingFraction', value: 0.05 },
            resetTime: { seconds: BigInt(Math.floor(nowMs / 1000) + 1800), nanos: 0 },
          },
        ],
      },
    ],
  };
  const protoNorm = shared.normalizeQuotaSummary(protoRaw, nowMs);
  assert.deepEqual(protoNorm.groups[0].buckets[0], {
    bucketId: 'claude_daily',
    label: 'Daily limit',
    window: 'daily',
    remainingFraction: 0.05,
    percentLeft: 5,
    color: '#ed6a68',
    resetTimeIso: '2026-01-01T12:30:00.000Z',
    resetText: '30m',
  });
});

test('schema: backward-compatible modelAppearance defaults, bounds, and antigravity-panel status', () => {
  const legacy = shared.validateConfig({
    version: 1,
    projects: {},
  });
  assert.equal(legacy.ok, true);
  assert.deepEqual(legacy.value.modelAppearance, shared.DEFAULT_CONFIG.modelAppearance);

  const manyModels = Array.from({ length: 250 }, (_, i) => `  model-${i}-${'x'.repeat(140)}  `);
  const bounded = shared.validateConfig({
    modelAppearance: {
      enabled: false,
      animationIntensity: 'subtle',
      favorites: manyModels,
      hidden: ['  a  ', 'a', '  '],
      modelOrder: ['m1', 'm2'],
    },
  });
  assert.equal(bounded.ok, true);
  assert.equal(bounded.value.modelAppearance.enabled, false);
  assert.equal(bounded.value.modelAppearance.elementBadges, true);
  assert.equal(bounded.value.modelAppearance.animationIntensity, 'subtle');
  assert.equal(bounded.value.modelAppearance.favorites.length, 200);
  assert.equal(bounded.value.modelAppearance.favorites[0].length, 128);
  assert.deepEqual(bounded.value.modelAppearance.hidden, ['a']);
  assert.deepEqual(bounded.value.modelAppearance.modelOrder, ['m1', 'm2']);

  const invalidIntensity = shared.validateConfig({
    modelAppearance: {
      animationIntensity: 'warp-speed',
    },
  });
  assert.equal(invalidIntensity.ok, false);

  const now = 1_700_000_000_000;
  const panelStatus = shared.validateCdpStatus({
    version: 1,
    pid: 4321,
    startedAt: now - 1000,
    updatedAt: now - 500,
    cdpPort: 9222,
    attachedTargets: [
      { type: 'antigravity-panel', id: 'panel-1', url: 'http://127.0.0.1:41234/panel' },
    ],
    activeModules: ['model-appearance'],
    lastError: null,
  });
  assert.equal(panelStatus.ok, true);
  assert.equal(panelStatus.value.attachedTargets[0].type, 'antigravity-panel');

  const invalidTarget = shared.validateCdpStatus({
    version: 1,
    pid: 4321,
    startedAt: now - 1000,
    updatedAt: now - 500,
    cdpPort: 9222,
    attachedTargets: [
      { type: 'unknown-target', id: 'x', url: 'http://127.0.0.1:1234' },
    ],
    activeModules: [],
    lastError: null,
  });
  assert.equal(invalidTarget.ok, false);
});

test('schema: activeWorkspaceKey preservation, sanitization, and boundaries', () => {
  assert.equal(shared.DEFAULT_CONFIG.activeWorkspaceKey, null);

  const omitted = shared.validateConfig({ version: 1 });
  assert.equal(omitted.ok, true);
  assert.equal(omitted.value.activeWorkspaceKey, null);

  const explicitNull = shared.validateConfig({ activeWorkspaceKey: null });
  assert.equal(explicitNull.ok, true);
  assert.equal(explicitNull.value.activeWorkspaceKey, null);

  const trimmed = shared.validateConfig({ activeWorkspaceKey: '  file:///c:/repo  ' });
  assert.equal(trimmed.ok, true);
  assert.equal(trimmed.value.activeWorkspaceKey, 'file:///c:/repo');

  const emptySanitized = shared.validateConfig({ activeWorkspaceKey: '   ' });
  assert.equal(emptySanitized.ok, true);
  assert.equal(emptySanitized.value.activeWorkspaceKey, null);

  const atLimit = shared.validateConfig({ activeWorkspaceKey: 'a'.repeat(512) });
  assert.equal(atLimit.ok, true);
  assert.equal(atLimit.value.activeWorkspaceKey.length, 512);

  const overLimit = shared.validateConfig({ activeWorkspaceKey: 'a'.repeat(513) });
  assert.equal(overLimit.ok, false);

  const wrongType = shared.validateConfig({ activeWorkspaceKey: 123 });
  assert.equal(wrongType.ok, false);
});

test('schema: validateCdpStatus ideRunningWithoutDebugPort and hasAgentTarget defaults and validation', () => {
  const now = 1_700_000_000_000;
  const base = {
    version: 1,
    pid: 4321,
    startedAt: now - 1000,
    updatedAt: now - 500,
    cdpPort: 9222,
    activeModules: [],
    lastError: null,
  };

  const workbenchOnly = shared.validateCdpStatus({
    ...base,
    attachedTargets: [{ type: 'workbench', id: 'wb-1', url: 'vscode-file://vscode-app/workbench.html' }],
  });
  assert.equal(workbenchOnly.ok, true);
  assert.equal(workbenchOnly.value.ideRunningWithoutDebugPort, false);
  assert.equal(workbenchOnly.value.hasAgentTarget, false);

  const withPanel = shared.validateCdpStatus({
    ...base,
    attachedTargets: [{ type: 'antigravity-panel', id: 'panel-1', url: 'http://127.0.0.1:41234/panel' }],
  });
  assert.equal(withPanel.ok, true);
  assert.equal(withPanel.value.ideRunningWithoutDebugPort, false);
  assert.equal(withPanel.value.hasAgentTarget, true);

  const withJetski = shared.validateCdpStatus({
    ...base,
    attachedTargets: [{ type: 'jetski', id: 'j-1', url: 'vscode-file://vscode-app/jetski.html' }],
  });
  assert.equal(withJetski.ok, true);
  assert.equal(withJetski.value.hasAgentTarget, true);

  const explicitFlags = shared.validateCdpStatus({
    ...base,
    cdpPort: null,
    attachedTargets: [{ type: 'antigravity-panel', id: 'panel-1', url: 'http://127.0.0.1:41234/panel' }],
    ideRunningWithoutDebugPort: true,
    hasAgentTarget: false,
  });
  assert.equal(explicitFlags.ok, true);
  assert.equal(explicitFlags.value.ideRunningWithoutDebugPort, true);
  assert.equal(explicitFlags.value.hasAgentTarget, false);

  const badIdeFlag = shared.validateCdpStatus({
    ...base,
    attachedTargets: [],
    ideRunningWithoutDebugPort: 'yes',
  });
  assert.equal(badIdeFlag.ok, false);

  const badAgentFlag = shared.validateCdpStatus({
    ...base,
    attachedTargets: [],
    hasAgentTarget: 1,
  });
  assert.equal(badAgentFlag.ok, false);
});

