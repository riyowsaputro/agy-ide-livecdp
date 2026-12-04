'use strict';

const VERSION = 1;
const GLOBAL_KEY = '__AGIDE_SIDEBAR_LAYOUT__';
const STYLE_ATTR = 'data-agide-appearance';
const STYLE_VALUE = 'sidebar-layout';
const HOVER_EXPANDED_CLASS = 'agide-sidebar-hover-expanded';
const HOVER_MODE_CLASS = 'agide-sidebar-hover-mode';
const COMPACT_MODE_CLASS = 'agide-sidebar-compact-mode';

/**
 * Pure hover-intent state machine with configurable open/close delays and close guard.
 */
function createHoverIntent(options = {}) {
  const openDelay = typeof options.openDelay === 'number' && options.openDelay >= 0 ? options.openDelay : 110;
  const closeDelay = typeof options.closeDelay === 'number' && options.closeDelay >= 0 ? options.closeDelay : 220;
  const canClose = typeof options.canClose === 'function' ? options.canClose : () => true;
  const onOpen = typeof options.onOpen === 'function' ? options.onOpen : () => {};
  const onClose = typeof options.onClose === 'function' ? options.onClose : () => {};

  let state = 'closed'; // 'closed' | 'opening' | 'open' | 'closing'
  let openTimer = null;
  let closeTimer = null;
  let destroyed = false;

  function clearOpenTimer() {
    if (openTimer !== null) {
      clearTimeout(openTimer);
      openTimer = null;
    }
  }

  function clearCloseTimer() {
    if (closeTimer !== null) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  }

  function enter() {
    if (destroyed) return;
    clearCloseTimer();
    if (state === 'open' || state === 'opening') {
      if (state === 'closing') {
        state = 'open';
      }
      return;
    }
    if (state === 'closing') {
      state = 'open';
      return;
    }
    state = 'opening';
    openTimer = setTimeout(() => {
      openTimer = null;
      if (destroyed) return;
      state = 'open';
      onOpen();
    }, openDelay);
  }

  function leave() {
    if (destroyed) return;
    if (state === 'opening') {
      clearOpenTimer();
      state = 'closed';
      return;
    }
    if (state === 'closed') {
      return;
    }
    if (!canClose()) {
      clearCloseTimer();
      state = 'open';
      return;
    }
    if (state === 'closing') {
      return;
    }
    state = 'closing';
    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (destroyed) return;
      if (!canClose()) {
        state = 'open';
        return;
      }
      state = 'closed';
      onClose();
    }, closeDelay);
  }

  function cancel() {
    clearOpenTimer();
    clearCloseTimer();
  }

  function destroy() {
    destroyed = true;
    cancel();
    state = 'closed';
  }

  function getState() {
    return {
      state,
      isOpen: state === 'open' || state === 'closing',
    };
  }

  return {
    enter,
    leave,
    cancel,
    destroy,
    getState,
  };
}

function buildSidebarCss(mode, compactWidthPx) {
  if (mode !== 'compact' && mode !== 'hover') {
    return '';
  }
  const width = Math.max(160, Math.min(480, Number(compactWidthPx) || 220));
  const lines = [
    '/* Antigravity IDE Appearance: sidebar-layout v1 */',
    `.monaco-workbench.${COMPACT_MODE_CLASS} #workbench\\.parts\\.sidebar,`,
    `.monaco-workbench.${COMPACT_MODE_CLASS} .part.sidebar {`,
    `  max-width: ${width}px !important;`,
    '  transition: width 160ms cubic-bezier(0.2, 0, 0, 1), max-width 160ms cubic-bezier(0.2, 0, 0, 1);',
    '}',
    `.monaco-workbench.${HOVER_MODE_CLASS} #workbench\\.parts\\.sidebar,`,
    `.monaco-workbench.${HOVER_MODE_CLASS} .part.sidebar {`,
    '  transition: width 180ms cubic-bezier(0.2, 0, 0, 1), opacity 150ms ease, box-shadow 180ms ease;',
    '}',
    `.monaco-workbench.${HOVER_MODE_CLASS}:not(.${HOVER_EXPANDED_CLASS}) #workbench\\.parts\\.sidebar,`,
    `.monaco-workbench.${HOVER_MODE_CLASS}:not(.${HOVER_EXPANDED_CLASS}) .part.sidebar {`,
    '  width: 6px !important;',
    '  min-width: 6px !important;',
    '  overflow: hidden !important;',
    '  opacity: 0.25;',
    '}',
    `.monaco-workbench.${HOVER_MODE_CLASS}.${HOVER_EXPANDED_CLASS} #workbench\\.parts\\.sidebar,`,
    `.monaco-workbench.${HOVER_MODE_CLASS}.${HOVER_EXPANDED_CLASS} .part.sidebar {`,
    '  opacity: 1;',
    '  box-shadow: 6px 0 24px rgba(0, 0, 0, 0.28);',
    '}',
  ];
  return lines.join('\n');
}

function findSidebarElement(doc) {
  if (!doc) return null;
  return doc.querySelector('#workbench\\.parts\\.sidebar') || doc.querySelector('.part.sidebar');
}

function findWorkbenchElement(doc) {
  if (!doc) return null;
  return doc.querySelector('.monaco-workbench') || doc.body;
}

/**
 * Attaches sidebar layout & hover-intent motion to `.part.sidebar` / `#workbench\.parts\.sidebar`.
 */
function startSidebarMotion(options = {}) {
  const doc = options.document || (typeof document !== 'undefined' ? document : null);
  let currentMode = options.mode || 'open';
  let currentWidth = options.compactWidthPx || 220;
  let styleEl = null;
  let attachedTargets = [];
  let observer = null;
  let destroyed = false;

  function canCloseSidebar() {
    if (!doc) return true;
    const sidebar = findSidebarElement(doc);
    const active = doc.activeElement;
    if (sidebar && active && sidebar.contains(active)) {
      const tag = active.tagName ? active.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || active.isContentEditable) {
        return false;
      }
    }
    if (
      doc.querySelector('.monaco-menu-container') ||
      doc.querySelector('.monaco-sash.active') ||
      doc.querySelector('[data-testid="context-menu-popup"]')
    ) {
      return false;
    }
    return true;
  }

  function setExpandedClass(expanded) {
    const wb = findWorkbenchElement(doc);
    const sidebar = findSidebarElement(doc);
    for (const el of [wb, sidebar]) {
      if (!el || !el.classList) continue;
      if (expanded) {
        el.classList.add(HOVER_EXPANDED_CLASS);
      } else {
        el.classList.remove(HOVER_EXPANDED_CLASS);
      }
    }
  }

  const hoverIntent = createHoverIntent({
    openDelay: options.openDelay ?? 110,
    closeDelay: options.closeDelay ?? 220,
    canClose: typeof options.canClose === 'function' ? options.canClose : canCloseSidebar,
    onOpen: () => setExpandedClass(true),
    onClose: () => setExpandedClass(false),
  });

  function onPointerEnter() {
    if (currentMode === 'hover') {
      hoverIntent.enter();
    }
  }

  function onPointerLeave() {
    if (currentMode === 'hover') {
      hoverIntent.leave();
    }
  }

  function detachListeners() {
    for (const el of attachedTargets) {
      try {
        el.removeEventListener('pointerenter', onPointerEnter);
        el.removeEventListener('pointerleave', onPointerLeave);
      } catch {
        // ignore detached node errors
      }
    }
    attachedTargets = [];
  }

  function attachListeners() {
    detachListeners();
    if (!doc || currentMode !== 'hover') return;
    const sidebar = findSidebarElement(doc);
    const activityBar = doc.querySelector('#workbench\\.parts\\.activitybar, .part.activitybar');
    for (const el of [sidebar, activityBar]) {
      if (!el || typeof el.addEventListener !== 'function') continue;
      el.addEventListener('pointerenter', onPointerEnter);
      el.addEventListener('pointerleave', onPointerLeave);
      attachedTargets.push(el);
    }
  }

  function syncStyleAndClasses() {
    if (!doc) return;
    const wb = findWorkbenchElement(doc);
    if (wb && wb.classList) {
      wb.classList.toggle(COMPACT_MODE_CLASS, currentMode === 'compact');
      wb.classList.toggle(HOVER_MODE_CLASS, currentMode === 'hover');
      if (currentMode !== 'hover') {
        wb.classList.remove(HOVER_EXPANDED_CLASS);
      }
    }
    if (currentMode !== 'hover') {
      const sidebar = findSidebarElement(doc);
      if (sidebar && sidebar.classList) {
        sidebar.classList.remove(HOVER_EXPANDED_CLASS);
      }
    }

    const css = buildSidebarCss(currentMode, currentWidth);
    if (!css) {
      if (styleEl && styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
      }
      styleEl = null;
      return;
    }
    if (doc.head) {
      if (!styleEl || !styleEl.isConnected) {
        const existing = doc.head.querySelector(`style[${STYLE_ATTR}="${STYLE_VALUE}"]`);
        styleEl = existing || doc.createElement('style');
        styleEl.setAttribute(STYLE_ATTR, STYLE_VALUE);
        if (!styleEl.isConnected) {
          doc.head.appendChild(styleEl);
        }
      }
      if (styleEl.textContent !== css) {
        styleEl.textContent = css;
      }
    }
  }

  function apply(nextOptions = {}) {
    if (destroyed) return;
    currentMode = nextOptions.mode || 'open';
    currentWidth = nextOptions.compactWidthPx || 220;
    if (currentMode !== 'hover') {
      hoverIntent.cancel();
    }
    syncStyleAndClasses();
    attachListeners();
  }

  if (doc && typeof MutationObserver === 'function' && doc.body) {
    observer = new MutationObserver(() => {
      if (destroyed) return;
      if (currentMode === 'hover' && attachedTargets.length === 0) {
        attachListeners();
      }
    });
    observer.observe(doc.body, { childList: true, subtree: true });
  }

  apply(options);

  return {
    update(nextOptions) {
      apply(nextOptions);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      hoverIntent.destroy();
      detachListeners();
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (doc) {
        const wb = findWorkbenchElement(doc);
        if (wb && wb.classList) {
          wb.classList.remove(COMPACT_MODE_CLASS, HOVER_MODE_CLASS, HOVER_EXPANDED_CLASS);
        }
        const sidebar = findSidebarElement(doc);
        if (sidebar && sidebar.classList) {
          sidebar.classList.remove(HOVER_EXPANDED_CLASS);
        }
      }
      if (styleEl && styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
      }
      styleEl = null;
    },
  };
}

function createSidebarLayoutController(doc = typeof document !== 'undefined' ? document : null) {
  let motion = null;
  let destroyed = false;

  function update(cfg) {
    if (destroyed || !doc) return;
    const chrome = (cfg && cfg.chrome) || {};
    const mode = chrome.enabled ? chrome.sidebarMode || 'open' : 'open';
    const compactWidthPx = chrome.compactWidthPx || 220;
    if (!motion) {
      motion = startSidebarMotion({
        document: doc,
        mode,
        compactWidthPx,
      });
    } else {
      motion.update({ mode, compactWidthPx });
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (motion) {
      motion.destroy();
      motion = null;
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
    globalThis[GLOBAL_KEY] = createSidebarLayoutController(document);
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    VERSION,
    GLOBAL_KEY,
    createHoverIntent,
    startSidebarMotion,
    buildSidebarCss,
    createSidebarLayoutController,
  };
}
