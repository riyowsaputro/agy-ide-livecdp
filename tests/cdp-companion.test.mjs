import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const companionRoot = path.join(repoRoot, 'packages', 'cdp-companion');

const shared = require(path.join(repoRoot, 'packages', 'shared', 'dist', 'index.cjs'));
const paths = require(path.join(companionRoot, 'src', 'paths.cjs'));
const atomicStore = require(path.join(companionRoot, 'src', 'atomic-store.cjs'));
const { validateLoopbackWsUrl, CdpConnection } = require(
  path.join(companionRoot, 'src', 'cdp-connection.cjs')
);
const {
  isIdePageTarget,
  classifyIdePageTarget,
  classifyDirectPanelTarget,
  classifyChildFrameTarget,
  isTrustedBindingContext,
  parseDevToolsActivePort,
  buildTargetPayload,
  createDaemon,
} = require(path.join(companionRoot, 'src', 'daemon.cjs'));
const lsHubDiscovery = require(path.join(companionRoot, 'src', 'ls-hub-discovery.cjs'));
const modelAppearance = require(path.join(companionRoot, 'src', 'modules', 'model-appearance.js'));
const {
  getPipeName,
  buildCleanEnv,
  buildDaemonEnv,
  parseCliArgs,
  parseWin32ProcessJson,
  summarizeIdeProcesses,
  sendPipeCommand,
  startSupervisor,
} = require(path.join(companionRoot, 'src', 'launcher.cjs'));
const { createHoverIntent } = require(
  path.join(companionRoot, 'src', 'modules', 'sidebar-layout.js')
);

function createMockWebSocketClass() {
  return class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0; // CONNECTING
      this.listeners = new Map();
      this.sent = [];
      MockWebSocket.instances.push(this);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }

    emit(type, event = {}) {
      const set = this.listeners.get(type);
      if (!set) return;
      for (const fn of set) fn(event);
    }

    open() {
      this.readyState = 1;
      this.emit('open', {});
    }

    send(data) {
      this.sent.push(JSON.parse(data));
    }

    receive(obj) {
      this.emit('message', { data: JSON.stringify(obj) });
    }

    close(reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.emit('close', { reason });
    }

    fail(message = 'socket failure') {
      this.emit('error', { message });
    }
  };
}

function createMockDom() {
  const createdNodes = [];
  class MockClassList {
    constructor() {
      this.set = new Set();
    }
    add(...names) {
      for (const n of names) this.set.add(n);
    }
    remove(...names) {
      for (const n of names) this.set.delete(n);
    }
    toggle(name, force) {
      if (force === undefined) {
        if (this.set.has(name)) this.set.delete(name);
        else this.set.add(name);
      } else if (force) {
        this.set.add(name);
      } else {
        this.set.delete(name);
      }
    }
    contains(name) {
      return this.set.has(name);
    }
  }

  class MockElement {
    constructor(tagName, namespaceURI = null) {
      this.tagName = tagName.toUpperCase();
      this.namespaceURI = namespaceURI;
      this.nodeType = 1;
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this.textContent = '';
      this.classList = new MockClassList();
      this.style = {
        props: new Map(),
        order: '',
        color: '',
        setProperty: (k, v) => this.style.props.set(k, v),
        removeProperty: (k) => this.style.props.delete(k),
      };
      this.listeners = new Map();
    }
    get childNodes() {
      return this.children;
    }
    get className() {
      return this.getAttribute('class') ?? '';
    }
    set className(val) {
      this.setAttribute('class', val);
    }
    get firstChild() {
      return this.children[0] ?? null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.children.length
        ? this.parentNode.children[idx + 1]
        : null;
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'class') {
        this.classList = new MockClassList();
        for (const cls of String(v).split(/\s+/).filter(Boolean)) {
          this.classList.add(cls);
        }
      }
    }
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    }
    hasAttribute(k) {
      return this.attributes.has(k);
    }
    removeAttribute(k) {
      this.attributes.delete(k);
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
      const idx = this.children.indexOf(refNode);
      if (idx === -1) return this.appendChild(newNode);
      newNode.parentNode = this;
      this.children.splice(idx, 0, newNode);
      return newNode;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    replaceChildren(...nodes) {
      for (const c of [...this.children]) {
        c.parentNode = null;
      }
      this.children = [];
      for (const n of nodes) {
        this.appendChild(n);
      }
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(event) {
      const ev = event || {};
      ev.target = ev.target || this;
      const set = this.listeners.get(ev.type);
      if (set) {
        for (const fn of set) fn(ev);
      }
      return true;
    }
    click() {
      this.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
    }
    focus() {
      doc.activeElement = this;
    }
    contains(other) {
      if (other === this) return true;
      return this.children.some((c) => c.contains(other));
    }
    closest(selectorList) {
      let cur = this;
      while (cur) {
        if (matchesSelector(cur, selectorList)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelector(selector) {
      for (const child of this.children) {
        if (matchesSelector(child, selector)) return child;
        const found = child.querySelector(selector);
        if (found) return found;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      for (const child of this.children) {
        if (matchesSelector(child, selector)) out.push(child);
        out.push(...child.querySelectorAll(selector));
      }
      return out;
    }
  }

  function matchSingleSelector(el, sel) {
    if (!el || el.nodeType !== 1) return false;
    if (sel === '.monaco-workbench' && el.classList.contains('monaco-workbench')) return true;
    if (sel === '.part.sidebar' && el.classList.contains('part') && el.classList.contains('sidebar')) return true;
    if (sel === '#workbench\\.parts\\.sidebar' && el.getAttribute('id') === 'workbench.parts.sidebar') return true;
    if (sel.includes('.part.titlebar') && el.classList.contains('titlebar')) return true;
    if (sel === 'span' && el.tagName === 'SPAN') return true;
    if (sel === 'span.opacity-70' && el.tagName === 'SPAN' && el.classList.contains('opacity-70')) return true;
    if (/^[a-z]+$/i.test(sel) && el.tagName === sel.toUpperCase()) return true;
    if (/^\.[a-z0-9_-]+$/i.test(sel) && el.classList.contains(sel.slice(1))) return true;

    const multiAttr = sel.match(/^([a-z]+)?((?:\[[^\]]+\])+)(?::not\(\[([^\]]+)\]\))?$/i);
    if (multiAttr) {
      const [, tag, attrBlock, notAttr] = multiAttr;
      if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      if (notAttr && el.hasAttribute(notAttr.split('=')[0])) return false;
      const attrParts = [...attrBlock.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
      for (const [, attr, val] of attrParts) {
        if (val === undefined) {
          if (!el.hasAttribute(attr)) return false;
        } else if (el.getAttribute(attr) !== val) {
          return false;
        }
      }
      return attrParts.length > 0;
    }
    return false;
  }

  function matchesSelector(el, selectorList) {
    const selectors = selectorList.split(',').map((s) => s.trim()).filter(Boolean);
    for (const sel of selectors) {
      if (matchSingleSelector(el, sel)) return true;
    }
    return false;
  }

  const root = new MockElement('html');
  const head = root.appendChild(new MockElement('head'));
  const body = root.appendChild(new MockElement('body'));
  const workbench = body.appendChild(new MockElement('div'));
  workbench.classList.add('monaco-workbench');
  const titlebar = workbench.appendChild(new MockElement('div'));
  titlebar.classList.add('part', 'titlebar');
  const sidebar = workbench.appendChild(new MockElement('div'));
  sidebar.setAttribute('id', 'workbench.parts.sidebar');
  sidebar.classList.add('part', 'sidebar');

  const docListeners = new Map();
  const doc = {
    documentElement: root,
    head,
    body,
    activeElement: null,
    MockElement,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const ev = event || {};
      const set = docListeners.get(ev.type);
      if (set) {
        for (const fn of [...set]) fn(ev);
      }
      return true;
    },
    createElement(tag) {
      const el = new MockElement(tag);
      createdNodes.push(el);
      return el;
    },
    createElementNS(ns, tag) {
      const el = new MockElement(tag, ns);
      createdNodes.push(el);
      return el;
    },
    querySelector(sel) {
      return root.querySelector(sel);
    },
    querySelectorAll(sel) {
      return root.querySelectorAll(sel);
    },
  };

  return { doc, head, body, workbench, sidebar, createdNodes, MockElement };
}

test('validateLoopbackWsUrl accepts only ws://127.0.0.1:<port>/... without credentials', () => {
  assert.equal(
    validateLoopbackWsUrl('ws://127.0.0.1:9222/devtools/page/ABC'),
    'ws://127.0.0.1:9222/devtools/page/ABC'
  );

  const rejected = [
    '',
    'wss://127.0.0.1:9222/devtools/page/1',
    'http://127.0.0.1:9222/json/list',
    'ws://localhost:9222/devtools/page/1',
    'ws://0.0.0.0:9222/devtools/page/1',
    'ws://192.168.1.25:9222/devtools/page/1',
    'ws://user:pass@127.0.0.1:9222/devtools/page/1',
    'ws://127.0.0.1/devtools/page/1',
    'ws://127.0.0.1:0/devtools/page/1',
  ];
  for (const url of rejected) {
    assert.throws(() => validateLoopbackWsUrl(url), /Rejected|Invalid/);
  }
});

test('CdpConnection assigns monotonic IDs, handles timeouts, and fails pending on close/error', async () => {
  const MockWS = createMockWebSocketClass();
  MockWS.instances = [];

  const conn = new CdpConnection('ws://127.0.0.1:9333/devtools/page/1', {
    WebSocketImpl: MockWS,
    connectTimeoutMs: 500,
    requestTimeoutMs: 60,
  });

  const connectPromise = conn.connect();
  const ws = MockWS.instances[0];
  ws.open();
  await connectPromise;

  const p1 = conn.send('Page.enable');
  const p2 = conn.send('Runtime.enable');
  assert.equal(ws.sent[0].id, 1);
  assert.equal(ws.sent[1].id, 2);

  ws.receive({ id: 1, result: { ok: true } });
  assert.deepEqual(await p1, { ok: true });

  await assert.rejects(p2, /timed out/);

  const p3 = conn.send('Page.getFrameTree', {}, { timeoutMs: 2000 });
  const p4 = conn.send('Runtime.evaluate', { expression: '1+1' }, { timeoutMs: 2000 });
  ws.close('IDE exited');

  await assert.rejects(p3, /closed/);
  await assert.rejects(p4, /closed/);
});

test('isIdePageTarget strictly accepts workbench.html and workbench-jetski-agent.html pages', () => {
  assert.equal(
    classifyIdePageTarget({
      type: 'page',
      url: 'vscode-file://vscode-app/c:/Program/resources/app/out/vs/code/electron-browser/workbench/workbench.html',
    }),
    'workbench'
  );
  assert.equal(
    classifyIdePageTarget({
      type: 'page',
      url: 'vscode-file://vscode-app/c:/Program/resources/app/out/vs/code/electron-browser/workbench/workbench-jetski-agent.html?windowId=2',
    }),
    'jetski'
  );
  assert.equal(
    isIdePageTarget({
      type: 'page',
      url: 'vscode-file://vscode-app/out/workbench.html',
    }),
    true
  );

  const rejected = [
    null,
    { type: 'iframe', url: 'vscode-file://vscode-app/out/workbench.html' },
    { type: 'service_worker', url: 'vscode-file://vscode-app/out/workbench.html' },
    { type: 'page', url: 'vscode-webview://1234/index.html' },
    { type: 'page', url: 'https://example.com/workbench.html' },
    { type: 'page', url: 'file:///C:/workbench.html' },
    { type: 'page', url: 'vscode-file://vscode-app/out/evil.html?next=workbench.html' },
    { type: 'page', url: 'vscode-file://vscode-app/out/other.html' },
  ];
  for (const target of rejected) {
    assert.equal(isIdePageTarget(target), false);
  }
});

test('isTrustedBindingContext enforces isDefault, frameId, and vscode-file://vscode-app origin', () => {
  assert.equal(
    isTrustedBindingContext(
      { auxData: { isDefault: true, frameId: 'F-1' }, origin: 'vscode-file://vscode-app' },
      'F-1'
    ),
    true
  );
  assert.equal(
    isTrustedBindingContext(
      { auxData: { isDefault: false, frameId: 'F-1' }, origin: 'vscode-file://vscode-app' },
      'F-1'
    ),
    false
  );
  assert.equal(
    isTrustedBindingContext(
      { auxData: { isDefault: true, frameId: 'F-2' }, origin: 'vscode-file://vscode-app' },
      'F-1'
    ),
    false
  );
  assert.equal(
    isTrustedBindingContext(
      { auxData: { isDefault: true, frameId: 'F-1' }, origin: 'vscode-webview://abc' },
      'F-1'
    ),
    false
  );
  assert.equal(isTrustedBindingContext(null, 'F-1'), false);
});

test('Static Trusted Types audit: zero innerHTML, outerHTML, insertAdjacentHTML, or <script in browser modules', () => {
  const modulesDir = path.join(companionRoot, 'src', 'modules');
  const files = fs.readdirSync(modulesDir).filter((f) => f.endsWith('.js'));
  assert.deepEqual(files.sort(), [
    'jetski-chrome.js',
    'model-appearance.js',
    'sidebar-layout.js',
    'workbench-chrome.js',
  ]);

  const forbiddenPatterns = [
    /\binnerHTML\b/i,
    /\bouterHTML\b/i,
    /\binsertAdjacentHTML\b/i,
    new RegExp('<' + 'script', 'i'),
    /\bdocument\.write\b/i,
    /\beval\s*\(/,
    /\bnew\s+Function\s*\(/,
  ];

  for (const file of files) {
    const content = fs.readFileSync(path.join(modulesDir, file), 'utf8');
    for (const pattern of forbiddenPatterns) {
      assert.equal(
        pattern.test(content),
        false,
        `Forbidden pattern ${pattern} found in ${file}`
      );
    }
  }
});

test('Browser modules mount idempotently via vm and clean up completely on destroy()', () => {
  const modules = [
    { file: 'workbench-chrome.js', globalKey: '__AGIDE_WORKBENCH_CHROME__' },
    { file: 'sidebar-layout.js', globalKey: '__AGIDE_SIDEBAR_LAYOUT__' },
    { file: 'jetski-chrome.js', globalKey: '__AGIDE_JETSKI_CHROME__' },
    { file: 'model-appearance.js', globalKey: '__AGIDE_MODEL_APPEARANCE__' },
  ];

  for (const mod of modules) {
    const { doc, head, body } = createMockDom();
    const sandbox = {
      window: {},
      document: doc,
      setTimeout,
      clearTimeout,
    };
    sandbox.globalThis = sandbox;
    const source = fs.readFileSync(path.join(companionRoot, 'src', 'modules', mod.file), 'utf8');
    vm.runInNewContext(`(function(){\n'use strict';\n${source}\n})();`, sandbox);

    const controller = sandbox[mod.globalKey];
    assert.ok(controller, `${mod.globalKey} should be registered`);
    assert.equal(typeof controller.version, 'number');

    const cfg = {
      chrome: {
        enabled: true,
        hideNoise: true,
        sidebarMode: 'hover',
        compactWidthPx: 200,
        jetskiEnhancements: true,
        customCss: '.custom { opacity: 0.9; }',
      },
      project: { color: '#329bff', badgeText: 'App' },
      utilities: { mirrorInJetski: true },
    };
    controller.update(cfg);
    controller.update(cfg);

    assert.equal(head.children.length, 1);
    assert.equal(head.children[0].tagName, 'STYLE');
    assert.ok(head.children[0].textContent.length > 0);

    controller.destroy();
    assert.equal(head.children.length, 0);
    assert.equal(body.querySelector('[data-agide-appearance-jetski-pill="1"]'), null);
    assert.equal(doc.querySelector('[data-agide-appearance-badge="1"]'), null);
  }
});

test('createHoverIntent respects openDelay, closeDelay, cancellation, and canClose()', async () => {
  let opens = 0;
  let closes = 0;
  let allowClose = true;

  const intent = createHoverIntent({
    openDelay: 25,
    closeDelay: 35,
    canClose: () => allowClose,
    onOpen: () => {
      opens++;
    },
    onClose: () => {
      closes++;
    },
  });

  // Leaving before openDelay cancels open
  intent.enter();
  await new Promise((r) => setTimeout(r, 10));
  intent.leave();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(opens, 0);
  assert.equal(intent.getState().isOpen, false);

  // Full open
  intent.enter();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(opens, 1);
  assert.equal(intent.getState().isOpen, true);

  // canClose() === false prevents close
  allowClose = false;
  intent.leave();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(closes, 0);
  assert.equal(intent.getState().isOpen, true);

  // canClose() flipping false during closeDelay aborts close
  allowClose = true;
  intent.leave();
  await new Promise((r) => setTimeout(r, 10));
  allowClose = false;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(closes, 0);
  assert.equal(intent.getState().isOpen, true);

  // Full close when allowed
  allowClose = true;
  intent.leave();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(closes, 1);
  assert.equal(intent.getState().isOpen, false);
  intent.destroy();
});

test('Named pipe isolation (agide-app-, never agpa-), path overrides, and clean launcher env', () => {
  const dirA = 'C:\\Users\\Rio Saputro\\AppData\\Roaming\\antigravity-ide-appearance';
  const dirB = 'c:\\users\\rio saputro\\appdata\\roaming\\antigravity-ide-appearance';
  const pipeA = getPipeName(dirA);
  const pipeB = getPipeName(dirB);

  assert.match(pipeA, /^\\\\\.\\pipe\\agide-app-[0-9a-f]{24}$/);
  assert.equal(pipeA, pipeB);
  assert.equal(pipeA.includes('agpa-'), false);

  const customPipe = getPipeName('C:\\Temp\\custom-agide-config');
  assert.notEqual(customPipe, pipeA);

  const customEnv = {
    APPDATA: 'C:\\Mock\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Mock\\AppData\\Local',
    AGIDE_APPEARANCE_CONFIG_DIR: 'C:\\Custom\\Config',
    AGIDE_EXE: 'D:\\IDE\\Antigravity IDE.exe',
  };
  assert.equal(paths.getConfigDir(customEnv), path.resolve('C:\\Custom\\Config'));
  assert.equal(paths.getIdeExePath(customEnv), path.resolve('D:\\IDE\\Antigravity IDE.exe'));
  assert.equal(
    paths.getDevToolsActivePortPath(paths.getIdeProfileDir(customEnv)),
    path.join('C:\\Mock\\AppData\\Roaming', 'Antigravity IDE', 'DevToolsActivePort')
  );

  const dirtyEnv = {
    PATH: 'C:\\Windows\\System32',
    ELECTRON_RUN_AS_NODE: '1',
    NODE_OPTIONS: '--inspect',
    NODE_INSPECT_RESUME_ON_START: '1',
    KEEP_ME: 'yes',
  };
  const clean = buildCleanEnv(dirtyEnv);
  assert.equal('ELECTRON_RUN_AS_NODE' in clean, false);
  assert.equal('NODE_OPTIONS' in clean, false);
  assert.equal('NODE_INSPECT_RESUME_ON_START' in clean, false);
  assert.equal(clean.KEEP_ME, 'yes');

  const daemonEnv = buildDaemonEnv(dirtyEnv, 'C:\\Program\\Antigravity IDE.exe', 'C:\\Cfg');
  assert.equal(daemonEnv.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(daemonEnv.AGIDE_APPEARANCE_CONFIG_DIR, 'C:\\Cfg');

  assert.deepEqual(parseDevToolsActivePort('9222\r\n/devtools/browser/abc\r\n'), {
    port: 9222,
    wsPath: '/devtools/browser/abc',
  });
  assert.equal(parseDevToolsActivePort('not-a-port\n'), null);
});

test('atomic-store writes atomically, serializes concurrent writes, and rejects oversized reads', async () => {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'agide-atomic-'));
  try {
    const filePath = path.join(tempDir, 'cdp-status.json');
    assert.equal(await atomicStore.readJsonSafe(filePath, 1024), null);

    await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        atomicStore.writeJsonAtomic(filePath, { version: 1, seq: idx })
      )
    );

    const parsed = await atomicStore.readJsonSafe(filePath, 1024);
    assert.equal(parsed?.version, 1);
    assert.equal(parsed?.seq, 7);

    const entries = await fsp.readdir(tempDir);
    assert.deepEqual(entries, ['cdp-status.json']);

    // Oversized file returns null
    assert.equal(await atomicStore.readJsonSafe(filePath, 5), null);

    // Invalid JSON returns null
    await fsp.writeFile(filePath, '{bad json', 'utf8');
    assert.equal(await atomicStore.readJsonSafe(filePath, 1024), null);
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true });
  }
});

test('ls-hub-discovery filters stale PIDs, sorts newest mtimeMs first, tolerates ENOENT, and caches HTTP fallback', async () => {
  assert.equal(lsHubDiscovery.isPidAlive(process.pid), true);
  assert.equal(lsHubDiscovery.isPidAlive(0), false);
  assert.equal(lsHubDiscovery.isPidAlive(-5), false);

  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'agide-hub-'));
  const missingDir = path.join(tempDir, 'does-not-exist');
  try {
    const staleFile = path.join(tempDir, 'hub_1001.json');
    const olderLiveFile = path.join(tempDir, 'hub_2001.json');
    const newerLiveFile = path.join(tempDir, 'hub_3001.json');
    const malformedFile = path.join(tempDir, 'hub_bad.json');

    await fsp.writeFile(
      staleFile,
      JSON.stringify({ pid: 999991, httpsPort: 19991, httpPort: 19992, csrfToken: 'stale' })
    );
    await fsp.writeFile(
      olderLiveFile,
      JSON.stringify({ pid: 101, httpsPort: 41001, httpPort: 41002, csrfToken: 'older-tok', lsVersion: '2.9.0' })
    );
    await fsp.writeFile(
      newerLiveFile,
      JSON.stringify({ pid: 202, httpsPort: 42001, httpPort: 42002, csrfToken: 'newer-tok', lsVersion: '2.9.0' })
    );
    await fsp.writeFile(malformedFile, '{not valid json');

    const nowSec = Math.floor(Date.now() / 1000);
    await fsp.utimes(olderLiveFile, nowSec - 60, nowSec - 60);
    await fsp.utimes(newerLiveFile, nowSec - 5, nowSec - 5);

    const aliveSet = new Set([101, 202]);
    const hubs = await lsHubDiscovery.discoverLiveHubs(
      [missingDir, tempDir],
      (pid) => aliveSet.has(pid)
    );
    assert.equal(hubs.length, 2);
    assert.equal(hubs[0].pid, 202);
    assert.equal(hubs[1].pid, 101);
    assert.equal(hubs[0].csrfToken, 'newer-tok');

    const ports = await lsHubDiscovery.getLiveHubPorts([missingDir, tempDir], (pid) => aliveSet.has(pid));
    assert.deepEqual([...ports].sort((a, b) => a - b), [41001, 41002, 42001, 42002]);

    lsHubDiscovery._clearProtocolCacheForTests();
    const calls = [];
    const mockPost = async (req) => {
      calls.push({ protocol: req.protocol, port: req.port, pathName: req.pathName, csrf: req.csrfToken });
      if (req.protocol === 'https') {
        throw new Error('self-signed TLS handshake error');
      }
      return {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              { bucketId: 'g-5h', window: '5h', remainingFraction: 0.72, resetTime: new Date(1_700_000_000_000 + 3 * 3600_000).toISOString() },
            ],
          },
        ],
      };
    };

    const quota1 = await lsHubDiscovery.fetchLiveQuotaSummary({
      dirs: [tempDir],
      isPidAliveFn: (pid) => aliveSet.has(pid),
      nowMs: 1_700_000_000_000,
      postJsonFn: mockPost,
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].protocol, 'https');
    assert.equal(calls[0].port, 42001);
    assert.equal(calls[1].protocol, 'http');
    assert.equal(calls[1].port, 42002);
    assert.equal(calls[1].csrf, 'newer-tok');
    assert.equal(quota1.groups[0].buckets[0].percentLeft, 72);

    // Second call uses cached HTTP directly without retrying failing HTTPS
    const quota2 = await lsHubDiscovery.fetchLiveQuotaSummary({
      dirs: [tempDir],
      isPidAliveFn: (pid) => aliveSet.has(pid),
      nowMs: 1_700_000_000_000,
      postJsonFn: mockPost,
    });
    assert.equal(calls.length, 3);
    assert.equal(calls[2].protocol, 'http');
    assert.equal(quota2.groups[0].buckets[0].label, '5h limit');
  } finally {
    lsHubDiscovery._clearProtocolCacheForTests();
    await fsp.rm(tempDir, { recursive: true, force: true });
  }
});

test('classifyChildFrameTarget enforces recursive OOPIF guard (depth 0..3, workbench & jetski, loopback)', () => {
  const liveHubPorts = new Set([51001, 51002]);

  // Hop 1: workbench -> vscode-webview:// recurses without injecting
  assert.deepEqual(
    classifyChildFrameTarget({ url: 'vscode-webview://0a1b2c3d/index.html?id=1' }, 'workbench', liveHubPorts, 0),
    { action: 'recurse', type: 'webview-host' }
  );
  // Hop 1 must reject direct 127.0.0.1 skipping webview-host under workbench
  assert.deepEqual(
    classifyChildFrameTarget({ url: 'http://127.0.0.1:51001/panel' }, 'workbench', liveHubPorts, 0),
    { action: 'ignore' }
  );

  // Hop 2..4 (depths 1..3): webview-host -> 127.0.0.1 or localhost attaches as antigravity-panel
  assert.deepEqual(
    classifyChildFrameTarget({ url: 'http://127.0.0.1:51001/index.html' }, 'webview-host', liveHubPorts, 1),
    { action: 'attach', type: 'antigravity-panel' }
  );
  assert.deepEqual(
    classifyChildFrameTarget({ url: 'https://localhost:51002/panel' }, 'webview-host', liveHubPorts, 2),
    { action: 'attach', type: 'antigravity-panel' }
  );
  assert.deepEqual(
    classifyChildFrameTarget({ url: 'http://127.0.0.1:51001/panel' }, 'webview-host', liveHubPorts, 3),
    { action: 'attach', type: 'antigravity-panel' }
  );
  // Nested webview-host at depth 1..2 recurses
  assert.deepEqual(
    classifyChildFrameTarget({ url: 'vscode-webview://nested/index.html' }, 'webview-host', liveHubPorts, 1),
    { action: 'recurse', type: 'webview-host' }
  );
  // Jetski parent attaches panel directly or recurses into webview-host
  assert.deepEqual(
    classifyChildFrameTarget({ url: 'http://127.0.0.1:51001/panel' }, 'jetski', liveHubPorts, 0),
    { action: 'attach', type: 'antigravity-panel' }
  );
  assert.deepEqual(
    classifyChildFrameTarget({ url: 'vscode-webview://jetski-sub/index.html' }, 'jetski', liveHubPorts, 0),
    { action: 'recurse', type: 'webview-host' }
  );

  // Rejections at invalid hosts, ports, credentials, or depth > 3
  const rejected = [
    [{ url: 'http://192.168.1.10:51001/panel' }, 'webview-host', 1],
    [{ url: 'http://user:pass@127.0.0.1:51001/panel' }, 'webview-host', 1],
    [{ url: 'http://127.0.0.1:59999/panel' }, 'webview-host', 1],
    [{ url: 'http://127.0.0.1/panel' }, 'webview-host', 1],
    [{ url: 'https://evil.example/panel' }, 'webview-host', 1],
    [{ url: 'http://127.0.0.1:51001/panel' }, 'webview-host', 4],
    [{ url: 'vscode-webview://too-deep/index.html' }, 'webview-host', 3],
    [null, 'webview-host', 1],
  ];
  for (const [info, parentType, depth] of rejected) {
    assert.deepEqual(classifyChildFrameTarget(info, parentType, liveHubPorts, depth), { action: 'ignore' });
  }
});

test('classifyDirectPanelTarget accepts iframe/page on 127.0.0.1 or localhost with strict query fallback when liveHubPorts is empty', () => {
  const ports = new Set([52001]);
  assert.equal(
    classifyDirectPanelTarget({ type: 'iframe', url: 'http://127.0.0.1:52001/index.html' }, ports),
    'antigravity-panel'
  );
  assert.equal(
    classifyDirectPanelTarget({ type: 'page', url: 'https://localhost:52001/panel' }, ports),
    'antigravity-panel'
  );
  assert.equal(
    classifyDirectPanelTarget({ type: 'iframe', url: 'http://127.0.0.1:59999/index.html' }, ports),
    null
  );

  // Empty liveHubPorts: require BOTH extensionView=true AND hostVariant=antigravity-ide on loopback
  const emptyPorts = new Set();
  assert.equal(
    classifyDirectPanelTarget(
      { type: 'iframe', url: 'http://127.0.0.1:44444/panel?extensionView=true&hostVariant=antigravity-ide' },
      emptyPorts
    ),
    'antigravity-panel'
  );
  assert.equal(
    classifyDirectPanelTarget(
      { type: 'iframe', url: 'http://localhost:44444/panel?hostVariant=antigravity-ide&extensionView=true' },
      emptyPorts
    ),
    'antigravity-panel'
  );
  assert.equal(
    classifyDirectPanelTarget(
      { type: 'iframe', url: 'http://127.0.0.1:44444/panel?extensionView=true' },
      emptyPorts
    ),
    null
  );
  assert.equal(
    classifyDirectPanelTarget(
      { type: 'iframe', url: 'http://user:pass@127.0.0.1:44444/panel?extensionView=true&hostVariant=antigravity-ide' },
      emptyPorts
    ),
    null
  );
  assert.equal(
    classifyDirectPanelTarget(
      { type: 'service_worker', url: 'http://127.0.0.1:52001/sw.js' },
      ports
    ),
    null
  );
});

test('model-appearance.js mounts cosmic UI in VM, delegates safely, respects reduced-motion, and cleans up on destroy()', async () => {
  const { doc, head, body, MockElement } = createMockDom();

  // Build realistic IDE 2.9.0 model selector DOM
  const trigger = body.appendChild(new MockElement('button'));
  trigger.setAttribute('data-testid', 'model-selector-trigger');
  trigger.setAttribute('aria-label', 'Select model, current: Gemini 4 Neon Extra');
  const triggerText = trigger.appendChild(new MockElement('span'));
  triggerText.textContent = 'Gemini 4 Neon';
  const triggerEffort = trigger.appendChild(new MockElement('span'));
  triggerEffort.setAttribute('class', 'opacity-70');
  triggerEffort.textContent = 'Extra';

  const panel = body.appendChild(new MockElement('div'));
  panel.setAttribute('data-testid', 'model-selector-panel');
  const list = panel.appendChild(new MockElement('div'));

  const rowNeon = list.appendChild(new MockElement('div'));
  rowNeon.setAttribute('role', 'menuitem');
  const neonGroup = rowNeon.appendChild(new MockElement('span'));
  neonGroup.setAttribute('data-testid', 'model-selector-effort-group');
  neonGroup.setAttribute('data-model-base', 'Gemini 4 Neon');

  const rowClaude = list.appendChild(new MockElement('div'));
  rowClaude.setAttribute('role', 'menuitem');
  rowClaude.setAttribute('data-testid', 'model-selector-item');
  rowClaude.setAttribute('data-model-label', 'Claude Opus 5.5');

  const rowHidden = list.appendChild(new MockElement('div'));
  rowHidden.setAttribute('role', 'menuitem');
  rowHidden.setAttribute('data-testid', 'model-selector-item');
  rowHidden.setAttribute('data-model-label', 'Gemini 4 Hydrogen');

  // Context-window submenu (must be skipped by effort delegation)
  const ctxSubmenu = panel.appendChild(new MockElement('div'));
  ctxSubmenu.setAttribute('data-testid', 'model-selector-context-window-submenu');
  ctxSubmenu.setAttribute('aria-haspopup', 'menu');
  const fakeCtxOpt = ctxSubmenu.appendChild(new MockElement('span'));
  fakeCtxOpt.setAttribute('data-testid', 'model-selector-effort-option');
  fakeCtxOpt.setAttribute('data-effort', 'low');

  // Native effort option mounted on ArrowRight
  let clickedEffort = null;
  rowNeon.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowRight') {
      const submenu = panel.appendChild(new MockElement('div'));
      submenu.setAttribute('role', 'menu');
      const optLow = submenu.appendChild(new MockElement('span'));
      optLow.setAttribute('role', 'menuitemradio');
      optLow.setAttribute('data-testid', 'model-selector-effort-option');
      optLow.setAttribute('data-effort', 'low');
      optLow.addEventListener('click', () => {
        clickedEffort = 'low';
      });
    }
  });

  const sandbox = {
    window: {},
    document: doc,
    KeyboardEvent: class KeyboardEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.key = init.key;
        this.code = init.code;
        this.keyCode = init.keyCode;
      }
    },
    setTimeout,
    clearTimeout,
    queueMicrotask,
  };
  sandbox.globalThis = sandbox;
  const source = fs.readFileSync(path.join(companionRoot, 'src', 'modules', 'model-appearance.js'), 'utf8');
  vm.runInNewContext(`(function(){\n'use strict';\n${source}\n})();`, sandbox);

  const controller = sandbox.__AGIDE_MODEL_APPEARANCE__;
  assert.ok(controller);

  const payload = {
    modelAppearance: {
      enabled: true,
      elementBadges: true,
      providerIcons: true,
      effortColorAccents: true,
      animatedEffortSlider: true,
      usageRings: true,
      animationIntensity: 'cosmic',
      favorites: ['Claude Opus 5.5'],
      hidden: ['Gemini 4 Hydrogen'],
      modelOrder: [],
    },
    quota: {
      fetchedAt: 1_700_000_000_000,
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            { label: 'Weekly limit', percentLeft: 8, color: '#ed6a68', resetText: '2d 4h' },
            { label: '5h limit', percentLeft: 25, color: '#d8a548', resetText: '1h 30m' },
          ],
        },
        {
          displayName: 'Claude and GPT models',
          buckets: [
            { label: 'Weekly limit', percentLeft: 75, color: '#66a34f', resetText: '5d 1h' },
          ],
        },
      ],
    },
  };

  controller.update(payload);
  assert.equal(head.children.length, 1);
  const css = head.children[0].textContent;
  for (const kf of [
    'agide-nebula-flow',
    'agide-star-twinkle',
    'agide-star-drift',
    'agide-thumb-pulse',
    'agide-orbit-spin',
    'prefers-reduced-motion: reduce',
  ]) {
    assert.ok(css.includes(kf), `Expected CSS to include ${kf}`);
  }

  // Trigger enhancements: orbit icon, 10Ne tile, Extra High purple pill
  assert.ok(trigger.querySelector('[data-agide-model-ui="trigger-orbit"]'));
  const triggerTile = trigger.querySelector('[data-agide-model-ui="trigger-element"]');
  assert.ok(triggerTile);
  assert.equal(triggerTile.textContent.includes('10') || triggerTile.children[0].textContent === '10', true);
  assert.equal(triggerTile.children[1].textContent, 'Ne');
  const triggerEffortPill = trigger.querySelector('[data-agide-model-ui="trigger-effort"]');
  assert.equal(triggerEffortPill.textContent, 'Extra High');
  assert.equal(triggerEffortPill.style.color, '#c084fc');

  // Panel enhancements: provider SVG icons, order without moving DOM nodes, Other (1) drawer
  assert.ok(rowClaude.querySelector('[data-agide-model-ui="provider-icon"]'));
  assert.equal(rowClaude.getAttribute('data-agide-model-favorite'), 'true');
  assert.equal(rowClaude.style.order, '-1000');
  assert.equal(rowHidden.getAttribute('data-agide-model-hidden'), 'true');
  const otherBtn = list.querySelector('[data-agide-model-ui="other-drawer-toggle"]');
  assert.ok(otherBtn);
  otherBtn.click();
  assert.equal(rowHidden.getAttribute('data-agide-model-hidden'), 'false');

  // Cosmic slider card + 16 deterministic star particles + cloaked delegation
  const sliderCard = panel.querySelector('[data-agide-model-ui="effort-slider-card"]');
  assert.ok(sliderCard);
  assert.equal(sliderCard.querySelectorAll('.agide-star').length, 16);
  const delegated = await controller.delegateEffortSelection('low');
  assert.equal(delegated, true);
  assert.equal(clickedEffort, 'low');
  assert.equal(doc.documentElement.hasAttribute('data-agide-effort-bridge'), false);

  // Usage trigger + popover rings
  const usageBtn = panel.querySelector('[data-agide-model-ui="usage-trigger"]');
  assert.ok(usageBtn);
  usageBtn.click();
  const usagePopover = panel.querySelector('[data-agide-model-ui="usage-popover"]');
  assert.ok(usagePopover);
  assert.equal(usagePopover.querySelectorAll('svg').length, 3);

  // animationIntensity: 'off' removes animations in CSS
  controller.update({
    ...payload,
    modelAppearance: { ...payload.modelAppearance, animationIntensity: 'off' },
  });
  assert.ok(head.children[0].textContent.includes('animation: none !important'));

  // Full cleanup on destroy()
  controller.destroy();
  assert.equal(head.children.length, 0);
  assert.equal(doc.querySelectorAll('[data-agide-model-ui]').length, 0);
  assert.equal(rowHidden.hasAttribute('data-agide-model-hidden'), false);
  assert.equal(rowClaude.hasAttribute('data-agide-model-favorite'), false);
});

test('daemon attaches 2-hop antigravity-panel via Target.setAutoAttach and destroys on stop()', async () => {
  const MockWS = createMockWebSocketClass();
  MockWS.instances = [];
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'agide-daemon-oopif-'));
  try {
    const activePortPath = path.join(tempDir, 'DevToolsActivePort');
    await fsp.writeFile(activePortPath, '9333\n/devtools/browser/test\n');
    const statusPath = path.join(tempDir, 'cdp-status.json');
    const configPath = path.join(tempDir, 'config.json');

    const daemon = createDaemon({
      configDir: tempDir,
      configPath,
      statusPath,
      activePortPath,
      getLiveHubPortsFn: async () => new Set([55123]),
      fetchQuotaFn: async () => ({ fetchedAt: 1000, groups: [] }),
      fetchImpl: async () => ({
        ok: true,
        json: async () => [
          {
            id: 'wb-1',
            type: 'page',
            url: 'vscode-file://vscode-app/out/workbench.html',
            webSocketDebuggerUrl: 'ws://127.0.0.1:9333/devtools/page/wb-1',
          },
        ],
      }),
      WebSocketImpl: MockWS,
    });

    const pollPromise = daemon.pollOnce();
    // Wait until MockWS is instantiated
    await new Promise((r) => setTimeout(r, 15));
    const ws = MockWS.instances[0];
    assert.ok(ws);

    // Auto-respond to CDP commands
    const origSend = ws.send.bind(ws);
    const evalSessions = [];
    ws.send = (raw) => {
      origSend(raw);
      const msg = JSON.parse(raw);
      if (msg.method === 'Runtime.evaluate') {
        evalSessions.push({ sessionId: msg.sessionId || null, expr: msg.params.expression });
      }
      queueMicrotask(() => {
        if (msg.method === 'Page.getFrameTree') {
          ws.receive({ id: msg.id, result: { frameTree: { frame: { id: 'F-1' } } } });
        } else {
          ws.receive({ id: msg.id, result: {} });
        }
      });
    };
    ws.open();
    await pollPromise;

    const autoAttachCmd = ws.sent.find((m) => m.method === 'Target.setAutoAttach' && !m.sessionId);
    assert.ok(autoAttachCmd);
    assert.equal(autoAttachCmd.params.flatten, true);

    // Hop 1: webview-host attached under workbench
    ws.receive({
      method: 'Target.attachedToTarget',
      params: {
        sessionId: 'S-WEBVIEW',
        targetInfo: { targetId: 'T-WEBVIEW', type: 'iframe', url: 'vscode-webview://abc/index.html' },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(ws.sent.some((m) => m.method === 'Target.setAutoAttach' && m.sessionId === 'S-WEBVIEW'));
    assert.equal(evalSessions.some((e) => e.sessionId === 'S-WEBVIEW'), false);

    // Hop 2: antigravity-panel attached under webview-host
    ws.receive({
      method: 'Target.attachedToTarget',
      sessionId: 'S-WEBVIEW',
      params: {
        sessionId: 'S-PANEL',
        targetInfo: { targetId: 'T-PANEL', type: 'iframe', url: 'http://127.0.0.1:55123/index.html' },
      },
    });
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(evalSessions.some((e) => e.sessionId === 'S-PANEL'), true);
    const status = daemon.getStatus();
    assert.ok(status.attachedTargets.some((t) => t.type === 'antigravity-panel' && t.id === 'T-PANEL'));

    await daemon.stop();
    assert.ok(
      evalSessions.some((e) => e.sessionId === 'S-PANEL' && e.expr.includes('__AGIDE_MODEL_APPEARANCE__') && e.expr.includes('destroy()'))
    );
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true });
  }
});

test('Catalog and quota helpers maintain exact parity with @agide-appearance/shared', () => {
  for (const name of [
    'Gemini 4 Neon',
    'Gemini 4 Carbon (High)',
    'Gemini 4 Hydrogen',
    'Gemini 4 Argon',
    'Orchestrator',
    'Claude Opus 5.5',
    'Anthropic Sonnet',
    'GPT-5',
    'o3-mini',
    'Custom Local Model',
  ]) {
    assert.equal(modelAppearance.detectProvider(name), shared.detectProvider(name));
    assert.deepEqual(modelAppearance.getElementBadge(name), shared.getElementBadge(name));
  }

  for (const key of ['low', 'medium', 'high', 'xhigh', 'max', 'Extra', 'Extra High', 'unknown']) {
    assert.deepEqual(modelAppearance.getEffortTheme(key), shared.getEffortTheme(key));
  }

  for (const pct of [0, 9, 10, 29, 30, 100]) {
    assert.equal(modelAppearance.getQuotaRingColor(pct), shared.getQuotaRingColor(pct));
    assert.equal(lsHubDiscovery.getQuotaRingColor(pct), shared.getQuotaRingColor(pct));
  }

  const now = 1_700_000_000_000;
  const resetInputs = [
    new Date(now + 3 * 24 * 3600_000 + 2 * 3600_000).toISOString(),
    { seconds: Math.floor(now / 1000) + 7500, nanos: 0 },
    { seconds: String(Math.floor(now / 1000) + 900), nanos: 0 },
    null,
  ];
  for (const input of resetInputs) {
    assert.equal(modelAppearance.formatResetCountdown(input, now), shared.formatResetCountdown(input, now));
    assert.equal(lsHubDiscovery.formatResetCountdown(input, now), shared.formatResetCountdown(input, now));
  }

  const connectPayload = {
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          { bucketId: 'b-weekly', window: 'weekly', remainingFraction: 0.08, resetTime: resetInputs[0] },
          { bucketId: 'b-5h', window: '5h', remainingFraction: 0.25, resetTime: resetInputs[1] },
        ],
      },
    ],
  };
  const protoPayload = {
    groups: [
      {
        displayName: 'Claude and GPT models',
        buckets: [
          {
            bucketId: 'c-5h',
            window: '5h',
            remaining: { case: 'remainingFraction', value: 0.84 },
            resetTime: resetInputs[2],
          },
        ],
      },
    ],
  };

  for (const payload of [connectPayload, protoPayload]) {
    assert.deepEqual(
      lsHubDiscovery.normalizeQuotaSummary(payload, now),
      shared.normalizeQuotaSummary(payload, now)
    );
    assert.deepEqual(
      modelAppearance.normalizeQuotaSummary(payload, now),
      shared.normalizeQuotaSummary(payload, now)
    );
  }

  const targetPayload = buildTargetPayload({
    activeWorkspaceKey: 'C:\\Users\\Rio\\Repo',
    projects: {
      'file:///c:/users/rio/repo': { badgeText: 'Repo', color: '#329bff' },
    },
  });
  assert.equal(targetPayload.chrome.enabled, true);
  assert.deepEqual(targetPayload.project, { badgeText: 'Repo', color: '#329bff' });
  assert.equal(targetPayload.modelAppearance.enabled, true);
  assert.equal(targetPayload.modelAppearance.animationIntensity, 'cosmic');
  assert.equal(targetPayload.quota, null);
});

test('companion.log bounded logger writes entries, rotates above 512 KB, and never throws', async () => {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'agide-log-'));
  try {
    const logPath = paths.getLogPath(tempDir);
    assert.equal(logPath, path.join(tempDir, 'companion.log'));

    paths.appendCompanionLog(tempDir, 'hello', { ok: true });
    const content = await fsp.readFile(logPath, 'utf8');
    assert.match(content, /hello \{"ok":true\}/);

    // Pre-fill log past 512 KB and verify rotation keeps companion.log bounded
    await fsp.writeFile(logPath, 'x'.repeat(paths.MAX_LOG_BYTES + 1024), 'utf8');
    paths.appendCompanionLog(logPath, 'after-rotation');
    const statAfter = await fsp.stat(logPath);
    assert.ok(statAfter.size < 1024);
    assert.equal(fs.existsSync(`${logPath}.1`), true);
    const rotatedTail = await fsp.readFile(logPath, 'utf8');
    assert.ok(rotatedTail.includes('after-rotation'));

    // Never throws on impossible/null target
    assert.doesNotThrow(() => paths.appendCompanionLog('', 'safe'));
    assert.doesNotThrow(() => paths.appendCompanionLog('Z:\\nonexistent-drive-xyz\\bad\\path.log', 'safe'));
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true });
  }
});

test('daemon handles Target.targetInfoChanged (about:blank -> URL), Page.frameNavigated reinjection, targetId dedupe, and honest cdpPort', async () => {
  const MockWS = createMockWebSocketClass();
  MockWS.instances = [];
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'agide-daemon-v3-'));
  try {
    const activePortPath = path.join(tempDir, 'DevToolsActivePort');
    const statusPath = path.join(tempDir, 'cdp-status.json');
    const configPath = path.join(tempDir, 'config.json');
    await fsp.writeFile(activePortPath, '9444\n/devtools/browser/v3\n');

    // 1. Stale/failing port keeps lastCdpPort === null and surfaces ideRunningWithoutDebugPort
    const failingDaemon = createDaemon({
      configDir: tempDir,
      configPath,
      statusPath,
      activePortPath,
      inspectIdeWithoutDebugPortFn: async () => true,
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:9444');
      },
      WebSocketImpl: MockWS,
    });
    await failingDaemon.pollOnce();
    const failStatus = failingDaemon.getStatus();
    assert.equal(failStatus.cdpPort, null);
    assert.equal(failStatus.attachedTargets.length, 0);
    assert.equal(failStatus.hasAgentTarget, false);
    assert.equal(failStatus.ideRunningWithoutDebugPort, true);
    assert.match(failStatus.lastError, /ECONNREFUSED/);
    await failingDaemon.stop();

    // 2. Live workbench + direct panel sharing targetId T-PANEL-1 (must deduplicate!)
    const targetsList = [
      {
        id: 'wb-main',
        type: 'page',
        url: 'vscode-file://vscode-app/out/workbench.html',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/wb-main',
      },
      {
        id: 'T-PANEL-1',
        type: 'iframe',
        url: 'http://127.0.0.1:56123/index.html',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/T-PANEL-1',
      },
    ];

    const daemon = createDaemon({
      configDir: tempDir,
      configPath,
      statusPath,
      activePortPath,
      getLiveHubPortsFn: async () => new Set([56123]),
      fetchQuotaFn: async () => ({ fetchedAt: 1000, groups: [] }),
      inspectIdeWithoutDebugPortFn: async () => false,
      fetchImpl: async () => ({
        ok: true,
        json: async () => targetsList,
      }),
      WebSocketImpl: MockWS,
    });

    const evalLog = [];
    const autoWire = (ws) => {
      const origSend = ws.send.bind(ws);
      ws.send = (raw) => {
        origSend(raw);
        const msg = JSON.parse(raw);
        if (msg.method === 'Runtime.evaluate') {
          evalLog.push({ wsUrl: ws.url, sessionId: msg.sessionId || null, expr: msg.params.expression });
        }
        queueMicrotask(() => {
          if (msg.method === 'Page.getFrameTree') {
            ws.receive({ id: msg.id, result: { frameTree: { frame: { id: 'ROOT-F' } } } });
          } else {
            ws.receive({ id: msg.id, result: {} });
          }
        });
      };
      ws.open();
    };

    const pollPromise = daemon.pollOnce();
    const waitAndOpen = setInterval(() => {
      for (const inst of MockWS.instances) {
        if (inst.readyState === 0) autoWire(inst);
      }
    }, 5);
    await pollPromise;
    clearInterval(waitAndOpen);

    // T-PANEL-1 was attached directly via /json/list
    assert.equal(MockWS.instances.length, 2);
    const wbWs = MockWS.instances.find((w) => w.url.includes('wb-main'));
    const panelWs = MockWS.instances.find((w) => w.url.includes('T-PANEL-1'));
    assert.ok(wbWs && panelWs);
    assert.equal(daemon.getStatus().cdpPort, 9444);
    assert.equal(daemon.getStatus().hasAgentTarget, true);

    // Webview-host child attaches under workbench, then about:blank child -> Target.targetInfoChanged
    wbWs.receive({
      method: 'Target.attachedToTarget',
      params: {
        sessionId: 'S-WV',
        targetInfo: { targetId: 'T-WV', type: 'iframe', url: 'vscode-webview://host/index.html' },
      },
    });
    await new Promise((r) => setTimeout(r, 20));

    // Duplicate T-PANEL-1 via Target.attachedToTarget must be ignored (no double-injection)
    wbWs.receive({
      method: 'Target.attachedToTarget',
      sessionId: 'S-WV',
      params: {
        sessionId: 'S-DUP',
        targetInfo: { targetId: 'T-PANEL-1', type: 'iframe', url: 'http://127.0.0.1:56123/index.html' },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(evalLog.some((e) => e.sessionId === 'S-DUP'), false);

    // New child T-PANEL-2 starts at about:blank, then navigates via Target.targetInfoChanged
    wbWs.receive({
      method: 'Target.attachedToTarget',
      sessionId: 'S-WV',
      params: {
        sessionId: 'S-BLANK',
        targetInfo: { targetId: 'T-PANEL-2', type: 'iframe', url: 'about:blank' },
      },
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(evalLog.some((e) => e.sessionId === 'S-BLANK'), false);

    wbWs.receive({
      method: 'Target.targetInfoChanged',
      params: {
        targetInfo: { targetId: 'T-PANEL-2', type: 'iframe', url: 'http://127.0.0.1:56123/agent' },
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(evalLog.some((e) => e.sessionId === 'S-BLANK'), true);

    // Page.frameNavigated on subframe (with parentId) must NOT re-inject; top-level (!parentId) MUST re-inject
    const evalsBeforeNav = evalLog.filter((e) => e.sessionId === 'S-BLANK').length;
    wbWs.receive({
      method: 'Page.frameNavigated',
      sessionId: 'S-BLANK',
      params: { frame: { id: 'SUB-F', parentId: 'ROOT-F', url: 'about:blank' } },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(evalLog.filter((e) => e.sessionId === 'S-BLANK').length, evalsBeforeNav);

    wbWs.receive({
      method: 'Page.frameNavigated',
      sessionId: 'S-BLANK',
      params: { frame: { id: 'ROOT-F', url: 'http://127.0.0.1:56123/agent?reload=1' } },
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(evalLog.filter((e) => e.sessionId === 'S-BLANK').length > evalsBeforeNav);

    await daemon.stop();
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true });
  }
});

test('model-appearance.js v3: deferred DOMContentLoaded boot, multi-trigger sync, 5-tier slider + stopPropagation, v2.38.0 rows, offline quota, and toggle-off cleanup', async () => {
  // 1. Deferred boot when !doc.head || !doc.body
  const { doc, head, body, MockElement } = createMockDom();
  doc.head = null;
  doc.body = null;

  const sandbox = {
    window: { innerWidth: 1280, innerHeight: 800 },
    document: doc,
    KeyboardEvent: class KeyboardEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.key = init.key;
        this.code = init.code;
        this.keyCode = init.keyCode;
      }
    },
    PointerEvent: class PointerEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
      }
    },
    MouseEvent: class MouseEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
      }
    },
    setTimeout,
    clearTimeout,
    queueMicrotask,
  };
  sandbox.globalThis = sandbox;
  const source = fs.readFileSync(path.join(companionRoot, 'src', 'modules', 'model-appearance.js'), 'utf8');
  vm.runInNewContext(`(function(){\n'use strict';\n${source}\n})();`, sandbox);

  const controller = sandbox.__AGIDE_MODEL_APPEARANCE__;
  const basePayload = {
    modelAppearance: {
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
    },
    quota: null,
  };

  // Update before head/body exist must not throw and must defer until DOMContentLoaded
  controller.update(basePayload);
  assert.equal(head.children.length, 0);

  // Restore head & body and build multi-trigger + v2.38.0 panel DOM
  doc.head = head;
  doc.body = body;

  const trig1 = body.appendChild(new MockElement('button'));
  trig1.setAttribute('data-testid', 'model-selector-trigger');
  trig1.setAttribute('aria-label', 'Select model, current: Claude Opus 5.5');
  trig1.textContent = 'Claude Opus 5.5';

  const trig2 = body.appendChild(new MockElement('button'));
  trig2.setAttribute('data-testid', 'model-selector-trigger');
  trig2.setAttribute('aria-expanded', 'true');
  trig2.setAttribute('aria-label', 'Select model, current: Gemini 4 Argon Max');
  const trig2Span = trig2.appendChild(new MockElement('span'));
  trig2Span.textContent = 'Gemini 4 Argon';
  const trig2Effort = trig2.appendChild(new MockElement('span'));
  trig2Effort.textContent = 'Max';

  const panel = body.appendChild(new MockElement('div'));
  panel.setAttribute('data-testid', 'model-selector-panel');
  const groupA = panel.appendChild(new MockElement('div'));
  const groupB = panel.appendChild(new MockElement('div'));

  const effortGroupRow = groupA.appendChild(new MockElement('div'));
  effortGroupRow.setAttribute('role', 'menuitem');
  effortGroupRow.setAttribute('data-testid', 'model-selector-effort-group-row');
  effortGroupRow.setAttribute('data-model-base', 'Gemini 4 Argon');

  const orchestratorRow = groupB.appendChild(new MockElement('div'));
  orchestratorRow.setAttribute('data-testid', 'model-selector-orchestrator');
  orchestratorRow.setAttribute('data-model-label', 'Orchestrator');

  const planLockedRow = groupB.appendChild(new MockElement('div'));
  planLockedRow.setAttribute('data-testid', 'model-selector-plan-locked-item');
  planLockedRow.setAttribute('data-model-label', 'Gemini 4 Carbon');

  const hoverEvents = [];
  for (const evType of ['pointerenter', 'mouseenter', 'pointermove']) {
    effortGroupRow.addEventListener(evType, () => hoverEvents.push(evType));
  }
  let clickedTier = null;
  effortGroupRow.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowRight') {
      const submenu = panel.appendChild(new MockElement('div'));
      const optMax = submenu.appendChild(new MockElement('span'));
      optMax.setAttribute('role', 'menuitemradio');
      optMax.setAttribute('data-testid', 'model-selector-effort-option');
      optMax.setAttribute('data-effort', 'max');
      optMax.addEventListener('click', () => {
        clickedTier = 'max';
      });
    }
  });

  doc.dispatchEvent({ type: 'DOMContentLoaded' });
  assert.equal(head.children.length, 1);

  // Both triggers decorated (closed trigger cosmic border/glow on ALL models + multi-trigger sync)
  assert.equal(trig1.getAttribute('data-agide-trigger'), '1');
  assert.equal(trig2.getAttribute('data-agide-trigger'), '1');
  assert.ok(trig1.querySelector('[data-agide-model-ui="trigger-orbit"]'));
  assert.ok(trig2.querySelector('[data-agide-model-ui="trigger-orbit"]'));
  assert.equal(trig2.querySelector('[data-agide-model-ui="trigger-effort"]').textContent, 'Max');
  assert.equal(trig2.querySelector('[data-agide-model-ui="trigger-effort"]').style.color, '#fb7185');

  // v2.38.0 rows & multi-group containers
  assert.equal(groupA.getAttribute('data-agide-model-groups'), '1');
  assert.equal(groupB.getAttribute('data-agide-model-groups'), '1');
  assert.ok(orchestratorRow.querySelector('[data-agide-model-ui="provider-icon"]'));
  assert.ok(planLockedRow.querySelector('[data-agide-model-ui="row-element"]'));

  // 5-tier slider ("Thinking effort") + stopPropagation/preventDefault on pointerdown/mousedown/click
  const track = panel.querySelector('[data-agide-model-ui="effort-slider-track"]');
  assert.ok(track);
  assert.equal(track.getAttribute('aria-label'), 'Thinking effort');
  assert.equal(track.getAttribute('aria-valuemax'), '4');
  assert.equal(track.querySelectorAll('.agide-effort-dot').length, 5);
  assert.equal(panel.querySelector('[data-agide-model-ui="effort-slider-value"]').textContent, 'Max');

  track.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, height: 22, right: 200, bottom: 22 });
  for (const evType of ['pointerdown', 'mousedown', 'click']) {
    let stopped = false;
    let prevented = false;
    track.dispatchEvent({
      type: evType,
      clientX: 195,
      stopPropagation() { stopped = true; },
      preventDefault() { prevented = true; },
    });
    assert.equal(stopped, true, `Expected stopPropagation on ${evType}`);
    assert.equal(prevented, true, `Expected preventDefault on ${evType}`);
  }
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(clickedTier, 'max');
  assert.equal(doc.activeElement, effortGroupRow);
  assert.deepEqual(hoverEvents, ['pointerenter', 'mouseenter', 'pointermove']);

  // Honest "Offline" quota state + fixed viewport-clamped popover
  const usageBtn = panel.querySelector('[data-agide-model-ui="usage-trigger"]');
  usageBtn.getBoundingClientRect = () => ({ left: 1200, right: 1260, top: 750, bottom: 780, width: 60, height: 30 });
  usageBtn.click();
  const popover = panel.querySelector('[data-agide-model-ui="usage-popover"]');
  assert.ok(popover);
  assert.equal(popover.getAttribute('data-agide-quota-status'), 'offline');
  assert.equal(popover.querySelector('.agide-usage-offline-badge')?.textContent, 'Offline');
  assert.equal(popover.querySelectorAll('svg').length, 0);
  assert.equal(popover.style.position, 'fixed');
  assert.equal(popover.style.zIndex, '2147483647');

  // Toggle-off cleanup restores native effort and removes owned UI
  controller.update({
    modelAppearance: {
      ...basePayload.modelAppearance,
      enabled: false,
    },
    quota: null,
  });
  assert.equal(doc.querySelectorAll('[data-agide-model-ui]').length, 0);
  assert.equal(trig2Effort.hasAttribute('data-agide-native-effort'), false);
  assert.equal(trig1.hasAttribute('data-agide-trigger'), false);
  assert.equal(head.children.length, 0);

  controller.destroy();
});

test('launcher parses --restart-daemon/--restart-ide, detects IDE without debug port, and handles pipe restart command', async () => {
  const argsRestart = parseCliArgs(['--watch', '--restart-daemon', '--config-dir', 'C:\\Cfg']);
  assert.equal(argsRestart.mode, 'watch');
  assert.equal(argsRestart.restartDaemon, true);
  assert.equal(argsRestart.restartIde, false);

  const argsIde = parseCliArgs(['--restart-ide']);
  assert.equal(argsIde.mode, 'restart-ide');
  assert.equal(argsIde.restartIde, true);

  const singleProc = parseWin32ProcessJson(
    JSON.stringify({ ProcessId: 4242, Name: 'Antigravity IDE.exe', CommandLine: '"C:\\Antigravity IDE.exe"' })
  );
  assert.equal(singleProc.length, 1);
  assert.equal(summarizeIdeProcesses(singleProc).runningWithoutDebugPort, true);

  const withDebugProc = parseWin32ProcessJson(
    JSON.stringify([
      { ProcessId: 100, Name: 'Antigravity IDE.exe', CommandLine: '"C:\\Antigravity IDE.exe" --remote-debugging-port=0' },
      { ProcessId: 101, Name: 'Antigravity IDE.exe', CommandLine: '"C:\\Antigravity IDE.exe" --type=renderer' },
    ])
  );
  assert.equal(summarizeIdeProcesses(withDebugProc).runningWithoutDebugPort, false);
  assert.equal(summarizeIdeProcesses(withDebugProc).hasDebugPort, true);

  // Supervisor pipe restart + ideRunningWithoutDebugPort launch guard
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'agide-sup-'));
  let spawnCount = 0;
  const fakeChildren = [];
  try {
    const sup = await startSupervisor({
      configDir: tempDir,
      ideExe: 'C:\\Fake\\Antigravity IDE.exe',
      exitOnStop: false,
      launchOnStart: false,
      inspectIdeFn: async () => ({ running: true, hasDebugPort: false, runningWithoutDebugPort: true, processes: [] }),
      launchIdeFn: () => {
        throw new Error('Should not spawn IDE when running without debug port');
      },
      spawnImpl: () => {
        spawnCount++;
        const EventEmitter = require('node:events').EventEmitter;
        const child = new EventEmitter();
        child.pid = 8000 + spawnCount;
        child.connected = true;
        child.stdin = { destroyed: false, end() {} };
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.send = (msg) => {
          if (msg && msg.type === 'shutdown') {
            setImmediate(() => child.emit('exit', 0, null));
          }
        };
        child.kill = () => child.emit('exit', 0, 'SIGTERM');
        fakeChildren.push(child);
        return child;
      },
    });

    const restartRes = await sendPipeCommand(sup.pipeName, { command: 'restart' }, 3000);
    assert.equal(restartRes.ok, true);
    assert.equal(restartRes.restarted, true);
    assert.equal(spawnCount, 2);
    assert.equal(restartRes.daemonPid, 8002);

    const launchRes = await sendPipeCommand(sup.pipeName, { command: 'launch', restartIde: false }, 3000);
    assert.equal(launchRes.ok, true);
    assert.equal(launchRes.ideRunningWithoutDebugPort, true);
    assert.equal(launchRes.launched, false);

    await sup.shutdown();
    assert.equal(fs.existsSync(paths.getLogPath(tempDir)), true);
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true });
  }
});

test('model-appearance.js v2: React fiber resolver (4-tier Neon, 3-tier Carbon, Orchestrator), continuous pointer drag + observer guard, keyboard nav, and trigger/usage deduplication', async () => {
  assert.equal(modelAppearance.VERSION, 3);

  // Pure stop/ratio alignment math check
  assert.equal(modelAppearance.STOP_INSET_PX, 8);
  const rect200 = { left: 0, width: 200 };
  assert.equal(modelAppearance.ratioFromClientX(8, rect200), 0);
  assert.equal(modelAppearance.ratioFromClientX(192, rect200), 1);
  assert.equal(modelAppearance.ratioFromClientX(100, rect200), 0.5);
  assert.equal(modelAppearance.idxFromRatio(0, 4), 0);
  assert.equal(modelAppearance.idxFromRatio(0.34, 4), 1);
  assert.equal(modelAppearance.idxFromRatio(0.67, 4), 2);
  assert.equal(modelAppearance.idxFromRatio(1, 4), 3);
  assert.equal(modelAppearance.ratioForIndex(1, 4), 1 / 3);
  assert.equal(modelAppearance.ratioForIndex(2, 3), 1);

  const { doc, head, body, MockElement } = createMockDom();

  // Build model options & effortIndex matching Antigravity IDE v2.38.0
  const neonOpts = [
    { value: 1534, label: 'Gemini 4 Neon Low' },
    { value: 1533, label: 'Gemini 4 Neon Medium' },
    { value: 1532, label: 'Gemini 4 Neon High' },
    { value: 1535, label: 'Gemini 4 Neon Extra' },
  ];
  const carbonOpts = [
    { value: 1438, label: 'Gemini 4 Carbon Low' },
    { value: 1437, label: 'Gemini 4 Carbon Medium' },
    { value: 1427, label: 'Gemini 4 Carbon High' },
  ];
  const orchOpt = { value: 1537, label: 'Orchestrator' };
  const allOptions = [...neonOpts, ...carbonOpts, orchOpt];

  const effortIndex = new Map([
    [
      'gemini-4-neon',
      new Map([
        ['low', neonOpts[0]],
        ['medium', neonOpts[1]],
        ['high', neonOpts[2]],
        ['xhigh', neonOpts[3]],
      ]),
    ],
    [
      'gemini-4-carbon',
      new Map([
        ['low', carbonOpts[0]],
        ['medium', carbonOpts[1]],
        ['high', carbonOpts[2]],
      ]),
    ],
  ]);

  let menuClosedCount = 0;
  const liveCommits = [];
  const orchSelectCalls = [];

  const closingSetSelectedModel = () => {
    menuClosedCount += 1;
  };
  const fiberCtxValue = {
    selectedModel: neonOpts[1], // Gemini 4 Neon Medium
    modelOptions: allOptions,
    effortIndex,
    setSelectedModel: closingSetSelectedModel,
    orchestratorPick: {
      model: 1532,
      select(val) {
        orchSelectCalls.push(val);
        fiberCtxValue.orchestratorPick.model = val;
      },
    },
    orchestratorPlanners: [...neonOpts, ...carbonOpts],
  };
  const liveSetSelectedModel = (opt) => {
    liveCommits.push(opt.value);
    fiberCtxValue.selectedModel = opt;
  };

  // Trigger with trailing chevron SVG and standalone effort span
  const trigger = body.appendChild(new MockElement('button'));
  trigger.setAttribute('data-testid', 'model-selector-trigger');
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute('aria-label', 'Select model, current: Gemini 4 Neon Medium');
  const trigNameSpan = trigger.appendChild(new MockElement('span'));
  trigNameSpan.textContent = 'Gemini 4 Neon';
  const trigEffortSpan = trigger.appendChild(new MockElement('span'));
  trigEffortSpan.textContent = 'Medium';
  const chevronSvg = trigger.appendChild(new MockElement('svg', 'http://www.w3.org/2000/svg'));
  chevronSvg.setAttribute('data-testid', 'chevron-icon');

  // Attach React fiber chain (varying non-hardcoded depth: ctx at hop 3, IKd at hop 5)
  const ikdFiber = { memoizedProps: { setSelectedModel: liveSetSelectedModel }, return: null };
  const midFiber = { memoizedProps: {}, return: ikdFiber };
  const pscProviderFiber = { memoizedProps: { value: fiberCtxValue }, return: midFiber };
  const hop2 = { memoizedProps: {}, return: pscProviderFiber };
  const hop1 = { memoizedProps: { setSelectedModel: closingSetSelectedModel }, return: hop2 };
  trigger.__reactFiber$test = { memoizedProps: {}, return: hop1 };

  // Panel with native View Usage row (must NOT duplicate .agide-usage-trigger)
  const panel = body.appendChild(new MockElement('div'));
  panel.setAttribute('data-testid', 'model-selector-panel');
  const rowList = panel.appendChild(new MockElement('div'));
  const rowNeon = rowList.appendChild(new MockElement('div'));
  rowNeon.setAttribute('role', 'menuitem');
  rowNeon.setAttribute('data-testid', 'model-selector-effort-group-row');
  rowNeon.setAttribute('data-model-base', 'Gemini 4 Neon');
  const rowNeonLabel = rowNeon.appendChild(new MockElement('span'));
  rowNeonLabel.textContent = 'Gemini 4 Neon';

  const nativeUsageRow = panel.appendChild(new MockElement('button'));
  nativeUsageRow.setAttribute('data-testid', 'model-selector-view-usage');
  nativeUsageRow.textContent = 'View Usage';

  const sandbox = {
    window: { innerWidth: 1280, innerHeight: 800 },
    document: doc,
    setTimeout,
    clearTimeout,
    queueMicrotask,
  };
  sandbox.globalThis = sandbox;
  const source = fs.readFileSync(path.join(companionRoot, 'src', 'modules', 'model-appearance.js'), 'utf8');
  vm.runInNewContext(`(function(){\n'use strict';\n${source}\n})();`, sandbox);

  const controller = sandbox.__AGIDE_MODEL_APPEARANCE__;
  assert.equal(controller.version, 3);

  const payload = {
    modelAppearance: {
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
    },
    quota: null,
  };
  controller.update(payload);

  // 1. Trigger pill placed BEFORE trailing chevron SVG
  const pill = trigger.querySelector('[data-agide-model-ui="trigger-effort"]');
  assert.ok(pill);
  assert.equal(pill.textContent, 'Medium');
  const pillIdx = trigger.children.indexOf(pill);
  const chevIdx = trigger.children.indexOf(chevronSvg);
  assert.ok(pillIdx >= 0 && chevIdx > pillIdx, 'Effort pill must precede trailing chevron SVG');

  // 2. Native View Usage deduplication
  assert.equal(panel.querySelectorAll('.agide-usage-trigger').length, 0);
  assert.equal(nativeUsageRow.getAttribute('data-agide-usage-enhanced'), '1');
  nativeUsageRow.click();
  assert.ok(panel.querySelector('[data-agide-model-ui="usage-popover"]'));

  // 3. 4-tier Gemini 4 Neon slider
  const card = panel.querySelector('[data-agide-model-ui="effort-slider-card"]');
  const track = panel.querySelector('[data-agide-model-ui="effort-slider-track"]');
  assert.equal(track.getAttribute('aria-valuemax'), '3');
  assert.equal(track.querySelectorAll('.agide-effort-stop').length, 4);
  assert.equal(card.querySelectorAll('.agide-effort-step-btn').length, 4);

  // 4. Continuous pointer drag with pointer capture + mid-drag syncDom() observer guard
  let capturedId = null;
  let releasedId = null;
  track.setPointerCapture = (id) => {
    capturedId = id;
  };
  track.releasePointerCapture = (id) => {
    releasedId = id;
  };
  track.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, height: 16, right: 200, bottom: 16 });

  track.dispatchEvent({
    type: 'pointerdown',
    button: 0,
    pointerId: 7,
    clientX: 8, // ratio = 0 -> 'low' (1534)
    stopPropagation() {},
    preventDefault() {},
  });
  assert.equal(capturedId, 7);
  assert.equal(card.classList.contains('is-dragging'), true);
  assert.equal(track.style.props.size >= 0, true);
  assert.equal(card.style.props.get('--effort-ratio'), '0');
  assert.deepEqual(liveCommits, [1534]);
  assert.equal(menuClosedCount, 0);
  assert.equal(doc.documentElement.hasAttribute('data-agide-effort-bridge'), false);

  // Move continuously across High (clientX = 160 -> ratio ≈ 0.826 -> idx 2 'high') into Extra High (clientX = 166 -> ratio ≈ 0.859 -> idx 3 'xhigh')
  track.dispatchEvent({
    type: 'pointermove',
    pointerId: 7,
    clientX: 160,
    stopPropagation() {},
    preventDefault() {},
  });
  assert.deepEqual(liveCommits, [1534, 1532]);

  track.dispatchEvent({
    type: 'pointermove',
    pointerId: 7,
    clientX: 166,
    stopPropagation() {},
    preventDefault() {},
  });
  const midRatio = Number(card.style.props.get('--effort-ratio'));
  assert.ok(midRatio > 0.85 && midRatio < 0.88, `Expected continuous ratio ~0.859, got ${midRatio}`);
  assert.deepEqual(liveCommits, [1534, 1532, 1535]);
  assert.equal(panel.querySelector('[data-agide-model-ui="effort-slider-value"]').textContent, 'Extra High');

  // Mid-drag syncDom() (simulating MutationObserver while fiber selectedModel hasn't flushed) MUST NOT clobber!
  fiberCtxValue.selectedModel = neonOpts[0]; // simulate stale pre-flush model
  controller.update(payload);
  assert.equal(card.classList.contains('is-dragging'), true);
  assert.equal(card.style.props.get('--effort-ratio'), String(midRatio));
  assert.equal(panel.querySelector('[data-agide-model-ui="effort-slider-value"]').textContent, 'Extra High');

  // Release pointer -> snaps to exact stop 1, clears .is-dragging, releases capture
  track.dispatchEvent({
    type: 'pointerup',
    pointerId: 7,
    clientX: 166,
    stopPropagation() {},
    preventDefault() {},
  });
  assert.equal(releasedId, 7);
  assert.equal(card.classList.contains('is-dragging'), false);
  assert.equal(card.style.props.get('--effort-ratio'), '1');
  assert.equal(panel.isConnected, true);

  // 5. Keyboard navigation (ArrowLeft / Home / End)
  track.dispatchEvent({
    type: 'keydown',
    key: 'ArrowLeft',
    stopPropagation() {},
    preventDefault() {},
  });
  assert.equal(liveCommits.at(-1), 1532); // 'high'
  track.dispatchEvent({
    type: 'keydown',
    key: 'Home',
    stopPropagation() {},
    preventDefault() {},
  });
  assert.equal(liveCommits.at(-1), 1534); // 'low'
  track.dispatchEvent({
    type: 'keydown',
    key: 'End',
    stopPropagation() {},
    preventDefault() {},
  });
  assert.equal(liveCommits.at(-1), 1535); // 'xhigh'

  // 6. Switch to 3-tier Gemini 4 Carbon dynamically without rebinding listeners
  fiberCtxValue.selectedModel = carbonOpts[1]; // Carbon Medium
  trigger.setAttribute('aria-label', 'Select model, current: Gemini 4 Carbon Medium');
  trigNameSpan.textContent = 'Gemini 4 Carbon';
  controller.update(payload);
  assert.equal(track.getAttribute('aria-valuemax'), '2');
  assert.equal(track.querySelectorAll('.agide-effort-stop').length, 3);
  assert.equal(card.querySelectorAll('.agide-effort-step-btn').length, 3);
  track.dispatchEvent({
    type: 'keydown',
    key: 'ArrowRight',
    stopPropagation() {},
    preventDefault() {},
  });
  assert.equal(liveCommits.at(-1), 1427); // Carbon High

  // 7. Orchestrator mode: commits via orchestratorPick.select + NO "HighHigh" trigger duplication!
  fiberCtxValue.selectedModel = orchOpt;
  fiberCtxValue.orchestratorPick.model = 1532; // Neon High
  trigger.setAttribute('aria-label', 'Select model, current: Orchestrator Gemini 4 Neon High');
  trigNameSpan.textContent = 'Orchestrator Gemini 4 Neon High';
  trigEffortSpan.textContent = '';
  controller.update(payload);

  // Must NOT duplicate effort pill when visible text already ends with "High"
  assert.equal(trigger.querySelector('[data-agide-model-ui="trigger-effort"]'), null);
  assert.equal(trigger.getAttribute('data-agide-trigger'), '1');
  assert.equal(track.getAttribute('aria-valuemax'), '3'); // Neon planner has 4 tiers
  track.dispatchEvent({
    type: 'keydown',
    key: 'ArrowLeft',
    stopPropagation() {},
    preventDefault() {},
  });
  assert.deepEqual(orchSelectCalls, [1533]); // Neon Medium planner value

  // 8. pointercancel resets isDragging cleanly
  track.dispatchEvent({
    type: 'pointerdown',
    button: 0,
    pointerId: 9,
    clientX: 8,
    stopPropagation() {},
    preventDefault() {},
  });
  assert.equal(card.classList.contains('is-dragging'), true);
  track.dispatchEvent({ type: 'pointercancel', pointerId: 9 });
  assert.equal(card.classList.contains('is-dragging'), false);

  controller.destroy();
  assert.equal(nativeUsageRow.hasAttribute('data-agide-usage-enhanced'), false);
  assert.equal(rowNeonLabel.hasAttribute('data-agide-row-label'), false);
});
