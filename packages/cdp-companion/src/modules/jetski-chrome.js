'use strict';

const VERSION = 1;
const GLOBAL_KEY = '__AGIDE_JETSKI_CHROME__';
const STYLE_ATTR = 'data-agide-appearance';
const STYLE_VALUE = 'jetski-chrome';
const PILL_ATTR = 'data-agide-appearance-jetski-pill';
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

function buildJetskiCss(cfg) {
  const chrome = (cfg && cfg.chrome) || {};
  if (!chrome.enabled || !chrome.jetskiEnhancements) {
    return '';
  }

  const lines = [
    '/* Antigravity IDE Appearance: jetski-chrome v1 */',
    '[data-testid="sidebar-popover-backdrop"], [data-testid="bottom-sheet-backdrop"] { transition: opacity 150ms ease; }',
    '[data-testid="context-menu-popup"] { backdrop-filter: blur(8px); }',
  ];

  const projectColor = sanitizeColor(cfg && cfg.project && cfg.project.color);
  if (projectColor) {
    lines.push(
      `:root { --agide-project-accent: ${projectColor}; }`,
      'body { box-shadow: inset 0 2px 0 color-mix(in srgb, var(--agide-project-accent) 55%, transparent); }'
    );
  }

  const customCss = clampCustomCss(chrome.customCss);
  if (customCss) {
    lines.push(customCss);
  }

  return lines.join('\n');
}

function createJetskiChromeController(doc = typeof document !== 'undefined' ? document : null) {
  let styleEl = null;
  let pillEl = null;
  let lastCss = null;
  let lastPillKey = null;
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

  function removePill() {
    if (pillEl && pillEl.parentNode) {
      pillEl.parentNode.removeChild(pillEl);
    }
    pillEl = null;
    lastPillKey = null;
  }

  function syncPill(cfg) {
    if (!doc || !doc.body) return;
    const chrome = (cfg && cfg.chrome) || {};
    const utilities = (cfg && cfg.utilities) || {};
    const project = (cfg && cfg.project) || null;
    const label =
      chrome.enabled &&
      chrome.jetskiEnhancements &&
      utilities.mirrorInJetski &&
      project &&
      (project.badgeText || project.name)
        ? String(project.badgeText || project.name).trim()
        : '';

    if (!label) {
      removePill();
      return;
    }

    const color = sanitizeColor(project && project.color) || '#329bff';
    const nextKey = `${label}\u0000${color}`;
    if (nextKey === lastPillKey && pillEl && pillEl.isConnected) {
      return;
    }

    if (!pillEl || !pillEl.isConnected) {
      const existing = doc.body.querySelector(`[${PILL_ATTR}="1"]`);
      pillEl = existing || doc.createElement('div');
      pillEl.setAttribute(PILL_ATTR, '1');
      pillEl.style.position = 'fixed';
      pillEl.style.top = '6px';
      pillEl.style.right = '12px';
      pillEl.style.zIndex = '9999';
      pillEl.style.padding = '2px 8px';
      pillEl.style.borderRadius = '999px';
      pillEl.style.fontSize = '11px';
      pillEl.style.fontWeight = '600';
      pillEl.style.pointerEvents = 'none';
      pillEl.style.background = 'rgba(17, 19, 24, 0.72)';
      doc.body.appendChild(pillEl);
    }

    pillEl.textContent = label.slice(0, 32);
    pillEl.style.border = `1px solid ${color}`;
    pillEl.style.color = color;
    lastPillKey = nextKey;
  }

  function update(cfg) {
    if (destroyed || !doc) return;
    const css = buildJetskiCss(cfg);
    if (!css) {
      if (styleEl && styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
      }
      styleEl = null;
      lastCss = null;
      removePill();
      return;
    }
    const el = ensureStyleElement();
    if (el && css !== lastCss) {
      el.textContent = css;
      lastCss = css;
    }
    syncPill(cfg);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (styleEl && styleEl.parentNode) {
      styleEl.parentNode.removeChild(styleEl);
    }
    styleEl = null;
    lastCss = null;
    removePill();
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
      // ignore cleanup error
    }
  }
  if (!globalThis[GLOBAL_KEY] || globalThis[GLOBAL_KEY].version !== VERSION) {
    globalThis[GLOBAL_KEY] = createJetskiChromeController(document);
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    VERSION,
    GLOBAL_KEY,
    buildJetskiCss,
    createJetskiChromeController,
  };
}
