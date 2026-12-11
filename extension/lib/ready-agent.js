"use strict";
var KeeperReady = (() => {
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };

  // src/ready/agent.js
  var require_agent = __commonJS({
    "src/ready/agent.js"(exports, module) {
      var MAX_CHECKED = 300;
      var MAX_IMAGES = 3e3;
      var MAX_SCROLL_CANDIDATES = 4e3;
      var SMALL_PAGE_TEXT = 5e3;
      var BLANK_TEXT_LENGTH = 20;
      var LABEL_LENGTH = 60;
      var BUSY_CLASS = /(?:^|[-_])(?:spinner|spinning|skeleton|shimmer|loader|loading|preloader)(?:[-_]|$)/i;
      var BUSY_EXACT = /* @__PURE__ */ new Set(["animate-spin", "animate-pulse", "lazyloading"]);
      var BUSY_SELECTOR = [
        '[aria-busy="true"]',
        '[role="progressbar"]:not([aria-valuenow])',
        "progress:not([value])",
        '[data-loading="true"]',
        '[class*="spinner" i]',
        '[class*="spinning" i]',
        '[class*="skeleton" i]',
        '[class*="shimmer" i]',
        '[class*="loader" i]',
        '[class*="loading" i]',
        '[class*="animate-spin"]',
        '[class*="animate-pulse"]'
      ].join(",");
      var CONTENT_SELECTOR = "img, svg, canvas, video, iframe, object, embed, input, button, select, textarea";
      var IGNORED_INITIATORS = /* @__PURE__ */ new Set(["beacon", "video", "audio", "track", "ping"]);
      var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      function install() {
        const state = {
          docId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
          lastMutationAt: performance.now(),
          lastResourceAt: null,
          scrolling: false
        };
        const mutations = new MutationObserver(() => {
          state.lastMutationAt = performance.now();
        });
        mutations.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
        try {
          const resources = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (IGNORED_INITIATORS.has(entry.initiatorType)) continue;
              if (state.lastResourceAt == null || entry.responseEnd > state.lastResourceAt) state.lastResourceAt = entry.responseEnd;
            }
          });
          resources.observe({ type: "resource", buffered: true });
        } catch {
        }
        return state;
      }
      var installed = null;
      function getState() {
        if (!installed) installed = install();
        return installed;
      }
      function isShown(element) {
        if (!element.isConnected || element.getClientRects().length === 0) return false;
        const box = element.getBoundingClientRect();
        if (box.width < 2 || box.height < 2) return false;
        if (box.right + window.scrollX <= 0 || box.bottom + window.scrollY <= 0) return false;
        if (typeof element.checkVisibility !== "function") return true;
        return element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true });
      }
      function isBusyElement(element) {
        if (element.matches('[aria-busy="true"], [role="progressbar"]:not([aria-valuenow]), progress:not([value]), [data-loading="true"]')) return true;
        for (const name of element.classList) {
          if (BUSY_EXACT.has(name) || BUSY_CLASS.test(name)) return true;
        }
        return false;
      }
      function labelOf(element) {
        const name = typeof element.className === "string" && element.className.trim() ? `.${element.className.trim().split(/\s+/)[0]}` : "";
        return `${element.localName}${name}`.slice(0, LABEL_LENGTH);
      }
      function busyIndicators() {
        let count = 0;
        let label = "";
        let checked = 0;
        for (const element of document.querySelectorAll(BUSY_SELECTOR)) {
          checked += 1;
          if (checked > MAX_CHECKED) break;
          if (!isBusyElement(element) || !isShown(element)) continue;
          count += 1;
          if (!label) label = labelOf(element);
        }
        return { count, label };
      }
      function pendingImages() {
        let pending = 0;
        let checked = 0;
        const reach = window.innerHeight * 2;
        for (const image of document.images) {
          checked += 1;
          if (checked > MAX_IMAGES) break;
          if (image.complete || !(image.currentSrc || image.getAttribute("src") || image.getAttribute("srcset"))) continue;
          if (image.getClientRects().length === 0) continue;
          if (image.loading === "lazy") {
            const box = image.getBoundingClientRect();
            if (box.bottom < -reach || box.top > window.innerHeight + reach) continue;
          }
          pending += 1;
        }
        return pending;
      }
      function isBlank() {
        const body = document.body;
        if (!body) return true;
        if (body.textContent.length > SMALL_PAGE_TEXT) return false;
        if ((body.innerText || "").trim().length >= BLANK_TEXT_LENGTH) return false;
        return !Array.from(body.querySelectorAll(CONTENT_SELECTOR)).some(isShown);
      }
      function probe() {
        const state = getState();
        const now = performance.now();
        const busy = busyIndicators();
        const root = document.scrollingElement || document.documentElement;
        return {
          docId: state.docId,
          readyState: document.readyState,
          hidden: document.visibilityState !== "visible",
          mutationAgeMs: Math.max(0, now - state.lastMutationAt),
          resourceAgeMs: state.lastResourceAt == null ? null : Math.max(0, now - state.lastResourceAt),
          elements: document.getElementsByTagName("*").length,
          text: document.body ? document.body.textContent.length : 0,
          height: root ? root.scrollHeight : 0,
          fontsLoading: Boolean(document.fonts && document.fonts.status === "loading"),
          pendingImages: pendingImages(),
          spinners: busy.count,
          spinnerLabel: busy.label,
          empty: isBlank()
        };
      }
      function windowTarget() {
        const root = document.scrollingElement || document.documentElement;
        return {
          inner: false,
          view: () => window.innerHeight,
          total: () => root.scrollHeight,
          position: () => ({ x: window.scrollX, y: window.scrollY }),
          go: (x, y) => window.scrollTo(x, y)
        };
      }
      function elementTarget(element) {
        return {
          inner: true,
          view: () => element.clientHeight,
          total: () => element.scrollHeight,
          position: () => ({ x: element.scrollLeft, y: element.scrollTop }),
          go: (x, y) => {
            element.scrollLeft = x;
            element.scrollTop = y;
          }
        };
      }
      function scrollTarget() {
        const page = windowTarget();
        if (page.total() > page.view() + 8) return page;
        let best = null;
        let bestArea = 0;
        let checked = 0;
        for (const element of document.querySelectorAll("main, div, section, article, ul, ol, table, tbody")) {
          checked += 1;
          if (checked > MAX_SCROLL_CANDIDATES) break;
          if (element.scrollHeight <= element.clientHeight + 50 || element.clientHeight < window.innerHeight * 0.4) continue;
          const overflow = getComputedStyle(element).overflowY;
          if (overflow !== "auto" && overflow !== "scroll") continue;
          const area = element.clientWidth * element.clientHeight;
          if (area > bestArea) {
            best = element;
            bestArea = area;
          }
        }
        return best ? elementTarget(best) : page;
      }
      async function grewAtBottom(target, total, waitMs, stepMs) {
        const until = performance.now() + waitMs;
        while (performance.now() < until) {
          await sleep(stepMs);
          if (target.total() > total + 8) return true;
        }
        return false;
      }
      async function scrollThrough(options) {
        const { stepMs = 150, maxScreens = 40, maxMs = 15e3, growWaitMs = 900 } = options || {};
        const state = getState();
        if (state.scrolling) return { skipped: "busy" };
        if (document.visibilityState !== "visible") return { skipped: "hidden" };
        const target = scrollTarget();
        if (target.total() <= target.view() + 8) return { screens: 0, capped: false, inner: target.inner };
        const root = document.documentElement;
        const before = { value: root.style.getPropertyValue("scroll-behavior"), priority: root.style.getPropertyPriority("scroll-behavior") };
        const start = target.position();
        const begun = performance.now();
        let screens = 0;
        let capped = false;
        state.scrolling = true;
        try {
          root.style.setProperty("scroll-behavior", "auto", "important");
          let y = 0;
          target.go(start.x, 0);
          await sleep(stepMs);
          for (; ; ) {
            const bottom = Math.max(0, target.total() - target.view());
            if (y >= bottom - 1) {
              if (!await grewAtBottom(target, target.total(), growWaitMs, stepMs)) break;
              continue;
            }
            if (screens >= maxScreens || performance.now() - begun >= maxMs) {
              capped = true;
              break;
            }
            y = Math.min(bottom, y + Math.max(100, target.view() * 0.85));
            target.go(start.x, y);
            screens += 1;
            await sleep(stepMs);
          }
        } finally {
          target.go(start.x, start.y);
          if (before.value) root.style.setProperty("scroll-behavior", before.value, before.priority);
          else root.style.removeProperty("scroll-behavior");
          state.scrolling = false;
        }
        return { screens, capped, inner: target.inner };
      }
      module.exports = { probe, scrollThrough };
    }
  });
  return require_agent();
})();
