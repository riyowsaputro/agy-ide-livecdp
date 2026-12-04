'use strict';

const VERSION = 1;
const GLOBAL_KEY = '__AGIDE_WORKBENCH_CHROME__';
const STYLE_ATTR = 'data-agide-appearance';
const STYLE_VALUE = 'workbench-chrome';
const BADGE_ATTR = 'data-agide-appearance-badge';
const HEX_COLOR_RE = /^#[\da-f]{6}$/i;
const MAX_CUSTOM_CSS_BYTES = 65536;

function sanitizeColor(color) {
  if (typeof color === 'string' && HEX_COLOR_RE.test(color.trim())) {
    return color.trim();
  }
  return null;
}

function clampCustomCss(css) {
  if (typeof css !== 'string' || css.length === 0) return '';
  if (css.length <= MAX_CUSTOM_CSS_BYTES) return css;
  return css.slice(0, MAX_CUSTOM_CSS_BYTES);
}

function buildWorkbenchCss(cfg) {
  const chrome = (cfg && cfg.chrome) || {};
  if (!chrome.enabled) {
    return '';
  }

  const lines = [
    '/* Antigravity IDE Appearance: workbench-chrome v1 */',
    '.monaco-workbench .monaco-sash { transition: background-color 140ms ease; }',
    '.monaco-workbench .part.sidebar, .monaco-workbench .part.auxiliarybar { transition: opacity 140ms ease; }',
  ];

  if (chrome.hideNoise) {
    lines.push(
      '.monaco-workbench .part.statusbar .statusbar-item[id*="feedback"],',
      '.monaco-workbench .part.statusbar .statusbar-item[id*="telemetry"],',
      '.monaco-workbench .editor-group-watermark .shortcuts { opacity: 0.35; transition: opacity 150ms ease; }',
      '.monaco-workbench .part.statusbar .statusbar-item[id*="feedback"]:hover,',
      '.monaco-workbench .part.statusbar .statusbar-item[id*="telemetry"]:hover,',
      '.monaco-workbench .editor-group-watermark:hover .shortcuts { opacity: 1; }'
    );
  }

  const projectColor = sanitizeColor(cfg && cfg.project && cfg.project.color);
  if (projectColor) {
    lines.push(
      `:root { --agide-project-accent: ${projectColor}; }`,
      '.monaco-workbench .part.titlebar { border-bottom: 1px solid color-mix(in srgb, var(--agide-project-accent) 45%, transparent); }',
      '.monaco-workbench .part.statusbar { border-top: 1px solid color-mix(in srgb, var(--agide-project-accent) 35%, transparent); }'
    );
  }

  const customCss = clampCustomCss(chrome.customCss);
  if (customCss) {
    lines.push(customCss);
  }

  return lines.join('\n');
}

function createWorkbenchChromeController(doc = typeof document !== 'undefined' ? document : null) {
  let styleEl = null;
  let badgeEl = null;
  let lastCss = null;
  let lastBadgeKey = null;
  let destroyed = false;

  function ensureStyleElement() {
    if (!doc || !doc.head) return null;
    if (styleEl && styleEl.isConnected) return styleEl;
    const existing = doc.head.querySelector(`style[${STYLE_ATTR}="${STYLE_VALUE}"]`);
    if (existing) {
      styleEl = existing;
      return styleEl;
    }
    const created = doc.createElement('style');
    created.setAttribute(STYLE_ATTR, STYLE_VALUE);
    doc.head.appendChild(created);
    styleEl = created;
    return styleEl;
  }

  function removeBadge() {
    if (badgeEl && badgeEl.parentNode) {
      badgeEl.parentNode.removeChild(badgeEl);
    }
    badgeEl = null;
    lastBadgeKey = null;
  }

  function syncBadge(cfg) {
    if (!doc) return;
    const chrome = (cfg && cfg.chrome) || {};
    const project = (cfg && cfg.project) || null;
    const badgeText =
      chrome.enabled && project && typeof project.badgeText === 'string'
        ? project.badgeText.trim()
        : '';

    if (!badgeText) {
      removeBadge();
      return;
    }

    const color = sanitizeColor(project && project.color) || '#329bff';
    const nextKey = `${badgeText}\u0000${color}`;
    if (nextKey === lastBadgeKey && badgeEl && badgeEl.isConnected) {
      return;
    }

    const titlebar = doc.querySelector('#workbench\\.parts\\.titlebar .window-title, .monaco-workbench .part.titlebar');
    if (!titlebar) {
      removeBadge();
      return;
    }

    if (!badgeEl || !badgeEl.isConnected) {
      const existing = doc.querySelector(`[${BADGE_ATTR}="1"]`);
      badgeEl = existing || doc.createElement('span');
      badgeEl.setAttribute(BADGE_ATTR, '1');
      badgeEl.style.display = 'inline-flex';
      badgeEl.style.alignItems = 'center';
      badgeEl.style.padding = '1px 7px';
      badgeEl.style.marginLeft = '8px';
      badgeEl.style.borderRadius = '999px';
      badgeEl.style.fontSize = '11px';
      badgeEl.style.fontWeight = '600';
      badgeEl.style.lineHeight = '16px';
      badgeEl.style.pointerEvents = 'none';
      titlebar.appendChild(badgeEl);
    }

    badgeEl.textContent = badgeText.slice(0, 32);
    badgeEl.style.border = `1px solid ${color}`;
    badgeEl.style.color = color;
    lastBadgeKey = nextKey;
  }

  function update(cfg) {
    if (destroyed || !doc) return;
    const css = buildWorkbenchCss(cfg);
    if (!css) {
      if (styleEl && styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
      }
      styleEl = null;
      lastCss = null;
      removeBadge();
      return;
    }
    const el = ensureStyleElement();
    if (el && css !== lastCss) {
      el.textContent = css;
      lastCss = css;
    }
    syncBadge(cfg);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (styleEl && styleEl.parentNode) {
      styleEl.parentNode.removeChild(styleEl);
    }
    styleEl = null;
    lastCss = null;
    removeBadge();
    if (doc && doc.documentElement && doc.documentElement.style) {
      doc.documentElement.style.removeProperty('--agide-project-accent');
    }
  }

  return {
    version: VERSION,
    update,
    destroy,
  };
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const prev = globalThis[GLOBAL_KEY];
  if (prev && prev.version !== VERSION && typeof prev.destroy === 'function') {
    try {
      prev.destroy();
    } catch {
      // ignore cleanup error from older version
    }
  }
  if (!globalThis[GLOBAL_KEY] || globalThis[GLOBAL_KEY].version !== VERSION) {
    globalThis[GLOBAL_KEY] = createWorkbenchChromeController(document);
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    VERSION,
    GLOBAL_KEY,
    buildWorkbenchCss,
    createWorkbenchChromeController,
  };
}
