// ==UserScript==
// @name         WeRead Arrow Line Scroll
// @namespace    https://weread.qq.com/
// @version      0.1.0
// @description  Control WeRead arrow key scroll distance with a floating panel.
// @match        https://weread.qq.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_KEY = 'weread-arrow-scroll-settings';
  const DEFAULTS = {
    enabled: true,
    collapsed: false,
    lines: 3,
    minLines: 1,
    maxLines: 10,
    fallbackLineHeight: 24,
  };

  const state = loadSettings();
  let root = null;
  let shadow = null;
  let ui = null;
  let routeCheckTimer = null;
  let lastPath = location.pathname;

  function loadSettings() {
    const saved = readStorage(STORAGE_KEY, {});
    const next = { ...DEFAULTS, ...saved };
    next.lines = clampNumber(next.lines, DEFAULTS.minLines, DEFAULTS.maxLines, DEFAULTS.lines);
    next.enabled = Boolean(next.enabled);
    next.collapsed = Boolean(next.collapsed);
    return next;
  }

  function saveSettings() {
    writeStorage(STORAGE_KEY, {
      enabled: state.enabled,
      collapsed: state.collapsed,
      lines: state.lines,
    });
  }

  function readStorage(key, fallbackValue) {
    try {
      if (typeof GM_getValue === 'function') {
        return GM_getValue(key, fallbackValue);
      }

      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallbackValue;
    } catch (_) {
      return fallbackValue;
    }
  }

  function writeStorage(key, value) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, value);
        return;
      }

      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {
      // Ignore persistence failures and keep the in-memory state working.
    }
  }

  function clampNumber(value, min, max, fallbackValue) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      return fallbackValue;
    }
    return Math.max(min, Math.min(max, Math.round(numeric)));
  }

  function isReaderPage() {
    return /^\/web\/reader\/.+/.test(location.pathname);
  }

  function isEditableTarget(target) {
    if (!(target instanceof Element)) {
      return false;
    }

    if (target.closest('#tm-arrow-scroll-root')) {
      return true;
    }

    const editable = target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"]');
    return Boolean(editable);
  }

  function parsePixelValue(value, fontSize) {
    if (!value || value === 'normal') {
      return fontSize * 1.75;
    }

    const numeric = Number.parseFloat(value);
    return Number.isFinite(numeric) ? numeric : fontSize * 1.75;
  }

  function isVisibleElement(element) {
    if (!(element instanceof Element)) {
      return false;
    }

    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }

    const rect = element.getBoundingClientRect();
    return rect.width >= 40 && rect.height >= 16;
  }

  function getVisibleArea(element) {
    const rect = element.getBoundingClientRect();
    const width = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0));
    const height = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
    return width * height;
  }

  function isScrollableElement(element) {
    if (!(element instanceof Element)) {
      return false;
    }

    const style = getComputedStyle(element);
    const overflowY = style.overflowY;
    const allowsScroll = overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
    const canScroll = element.scrollHeight - element.clientHeight > 40;
    return allowsScroll && canScroll && isVisibleElement(element) && getVisibleArea(element) > 20000;
  }

  function findScrollableAncestor(element) {
    let current = element instanceof Element ? element : null;
    while (current && current !== document.body) {
      if (isScrollableElement(current)) {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  }

  function collectScrollableCandidates() {
    const candidates = [];
    const elements = document.body ? Array.from(document.body.querySelectorAll('*')) : [];

    for (const element of elements) {
      if (element.id === 'tm-arrow-scroll-root') {
        continue;
      }

      if (!isScrollableElement(element)) {
        continue;
      }

      candidates.push({
        element,
        score: getVisibleArea(element) + Math.min(element.scrollHeight - element.clientHeight, 5000),
      });
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates.map((item) => item.element);
  }

  function collectTextCandidates() {
    const selectors = [
      'main p',
      '[role="main"] p',
      'article p',
      'main div',
      '[role="main"] div',
      'article div',
      'section p',
      '.app_content p',
    ];
    const seen = new Set();
    const candidates = [];

    for (const selector of selectors) {
      const elements = document.querySelectorAll(selector);
      for (const element of elements) {
        if (seen.has(element) || element.closest('#tm-arrow-scroll-root')) {
          continue;
        }
        seen.add(element);

        if (!isVisibleElement(element)) {
          continue;
        }

        const text = (element.textContent || '').trim();
        if (text.length < 20) {
          continue;
        }

        const style = getComputedStyle(element);
        const fontSize = Number.parseFloat(style.fontSize);
        if (!Number.isFinite(fontSize) || fontSize < 12) {
          continue;
        }

        const rect = element.getBoundingClientRect();
        if (rect.width < 180 || rect.height < fontSize * 1.2) {
          continue;
        }

        const lineHeight = parsePixelValue(style.lineHeight, fontSize);
        const score = text.length * 2 + getVisibleArea(element) / 100 + rect.width + lineHeight * 10;
        candidates.push({ element, lineHeight, score });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates;
  }

  function resolveScrollContext() {
    const textCandidates = collectTextCandidates();

    if (textCandidates.length > 0) {
      const best = textCandidates[0];
      return {
        lineHeight: best.lineHeight,
        container: findScrollableAncestor(best.element) || findBestScrollableContainer(),
      };
    }

    console.info('[WeRead Arrow Scroll] Failed to detect reader line-height, using fallback pixel step.');
    return {
      lineHeight: DEFAULTS.fallbackLineHeight,
      container: findBestScrollableContainer(),
    };
  }

  function findBestScrollableContainer() {
    const candidates = collectScrollableCandidates();
    if (candidates.length > 0) {
      return candidates[0];
    }

    const scrollingElement = document.scrollingElement || document.documentElement;
    return scrollingElement;
  }

  function scrollContainerBy(container, top) {
    if (container === document.body || container === document.documentElement || container === document.scrollingElement) {
      window.scrollBy({ top, behavior: 'smooth' });
      return;
    }

    if (container && typeof container.scrollBy === 'function') {
      container.scrollBy({ top, behavior: 'smooth' });
      return;
    }

    window.scrollBy({ top, behavior: 'smooth' });
  }

  function onKeydown(event) {
    if (!isReaderPage() || !state.enabled) {
      return;
    }

    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }

    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }

    if (isEditableTarget(event.target)) {
      return;
    }

    const { lineHeight, container } = resolveScrollContext();
    const distance = lineHeight * state.lines * (event.key === 'ArrowUp' ? -1 : 1);
    event.preventDefault();
    event.stopPropagation();
    scrollContainerBy(container, distance);
  }

  function ensureUi() {
    if (root) {
      return;
    }

    root = document.createElement('div');
    root.id = 'tm-arrow-scroll-root';
    root.style.position = 'fixed';
    root.style.right = '20px';
    root.style.bottom = '20px';
    root.style.zIndex = '2147483647';
    root.style.pointerEvents = 'auto';

    shadow = root.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host {
          all: initial;
        }

        .panel {
          box-sizing: border-box;
          min-width: 184px;
          color: #1f2329;
          background: rgba(255, 255, 255, 0.82);
          border: 1px solid rgba(31, 35, 41, 0.12);
          border-radius: 14px;
          box-shadow: 0 12px 28px rgba(15, 23, 42, 0.14);
          backdrop-filter: blur(14px);
          font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        }

        .panel.hidden {
          display: none;
        }

        .header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 10px 12px;
        }

        .title {
          font-weight: 600;
          color: #111827;
        }

        .actions {
          display: flex;
          align-items: center;
          gap: 6px;
        }

        .body {
          padding: 0 12px 12px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }

        .body.collapsed {
          display: none;
        }

        .row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
        }

        .label {
          color: #4b5563;
          font-size: 12px;
        }

        .value {
          min-width: 3em;
          text-align: center;
          font-weight: 600;
          color: #111827;
        }

        .stepper {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
        }

        button {
          appearance: none;
          border: 0;
          border-radius: 10px;
          background: rgba(17, 24, 39, 0.08);
          color: #111827;
          cursor: pointer;
          font: inherit;
          padding: 0;
          transition: background 120ms ease, transform 120ms ease;
        }

        button:hover {
          background: rgba(17, 24, 39, 0.14);
        }

        button:active {
          transform: translateY(1px);
        }

        .icon-btn {
          width: 28px;
          height: 28px;
        }

        .step-btn {
          width: 32px;
          height: 32px;
          font-size: 18px;
        }

        .toggle {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 54px;
          height: 28px;
          padding: 0 10px;
          font-size: 12px;
          font-weight: 600;
        }

        .toggle.enabled {
          background: #2563eb;
          color: #ffffff;
        }

        .hint {
          color: #6b7280;
          font-size: 11px;
        }

        @media (prefers-color-scheme: dark) {
          .panel {
            color: #e5e7eb;
            background: rgba(17, 24, 39, 0.82);
            border-color: rgba(255, 255, 255, 0.1);
            box-shadow: 0 12px 28px rgba(0, 0, 0, 0.32);
          }

          .title,
          .value {
            color: #f9fafb;
          }

          .label,
          .hint {
            color: #9ca3af;
          }

          button {
            background: rgba(255, 255, 255, 0.1);
            color: #f9fafb;
          }

          button:hover {
            background: rgba(255, 255, 255, 0.16);
          }

          .toggle.enabled {
            background: #3b82f6;
          }
        }
      </style>
      <div class="panel hidden">
        <div class="header">
          <div class="title">Arrow Scroll</div>
          <div class="actions">
            <button class="toggle" type="button"></button>
            <button class="icon-btn collapse-btn" type="button" aria-label="collapse">-</button>
          </div>
        </div>
        <div class="body">
          <div class="row">
            <span class="label">每次移动</span>
            <div class="stepper">
              <button class="step-btn minus-btn" type="button" aria-label="decrease">-</button>
              <span class="value"></span>
              <button class="step-btn plus-btn" type="button" aria-label="increase">+</button>
            </div>
          </div>
          <div class="hint">支持 ArrowDown 和 ArrowUp</div>
        </div>
      </div>
    `;

    ui = {
      panel: shadow.querySelector('.panel'),
      body: shadow.querySelector('.body'),
      value: shadow.querySelector('.value'),
      toggle: shadow.querySelector('.toggle'),
      collapse: shadow.querySelector('.collapse-btn'),
      minus: shadow.querySelector('.minus-btn'),
      plus: shadow.querySelector('.plus-btn'),
    };

    ui.toggle.addEventListener('click', () => {
      state.enabled = !state.enabled;
      saveSettings();
      renderUi();
    });

    ui.collapse.addEventListener('click', () => {
      state.collapsed = !state.collapsed;
      saveSettings();
      renderUi();
    });

    ui.minus.addEventListener('click', () => {
      state.lines = clampNumber(state.lines - 1, DEFAULTS.minLines, DEFAULTS.maxLines, DEFAULTS.lines);
      saveSettings();
      renderUi();
    });

    ui.plus.addEventListener('click', () => {
      state.lines = clampNumber(state.lines + 1, DEFAULTS.minLines, DEFAULTS.maxLines, DEFAULTS.lines);
      saveSettings();
      renderUi();
    });

    document.documentElement.appendChild(root);
    renderUi();
  }

  function renderUi() {
    if (!ui) {
      return;
    }

    const show = isReaderPage();
    ui.panel.classList.toggle('hidden', !show);
    ui.body.classList.toggle('collapsed', state.collapsed);
    ui.value.textContent = `${state.lines} 行`;
    ui.toggle.textContent = state.enabled ? '已启用' : '已停用';
    ui.toggle.classList.toggle('enabled', state.enabled);
    ui.collapse.textContent = state.collapsed ? '+' : '-';
    ui.collapse.setAttribute('aria-label', state.collapsed ? 'expand' : 'collapse');
  }

  function handleRouteChange() {
    if (location.pathname === lastPath) {
      return;
    }

    lastPath = location.pathname;
    renderUi();
  }

  function installRouteWatchers() {
    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;

    history.pushState = function pushState(...args) {
      const result = originalPushState.apply(this, args);
      queueMicrotask(handleRouteChange);
      return result;
    };

    history.replaceState = function replaceState(...args) {
      const result = originalReplaceState.apply(this, args);
      queueMicrotask(handleRouteChange);
      return result;
    };

    window.addEventListener('popstate', handleRouteChange, true);
    routeCheckTimer = window.setInterval(handleRouteChange, 1000);
  }

  function init() {
    ensureUi();
    installRouteWatchers();
    document.addEventListener('keydown', onKeydown, true);
    renderUi();
  }

  init();
})();
