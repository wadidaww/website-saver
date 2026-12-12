"use strict";
var KeeperReadiness = (() => {
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };

  // src/shared/readiness.js
  var require_readiness = __commonJS({
    "src/shared/readiness.js"(exports, module) {
      var TICK_MS = 250;
      var SOFT_MAX_MS = 1e4;
      var MIN_STEADY_WINDOW_MS = 3e3;
      var STEADY_SHARE = 0.01;
      var STEADY_FLOOR = { elements: 3, text: 40, height: 8 };
      var MAX_HISTORY = 400;
      function readinessSettings(settings) {
        const quietMs = Math.round(settings.quietSeconds * 1e3);
        return {
          maxWaitMs: Math.round(settings.maxWaitSeconds * 1e3),
          quietMs,
          softMaxMs: Math.min(SOFT_MAX_MS, Math.round(settings.maxWaitSeconds * 500)),
          // A request open for this long is a stream or a long poll, not part of loading the page.
          stalePendingMs: Math.max(1e4, quietMs * 5),
          autoScroll: settings.autoScroll,
          waitForMedia: settings.waitForMedia,
          detectSpinners: settings.detectSpinners
        };
      }
      function createTracker(now) {
        return { startedAt: now, docId: null, scrolled: false, scrolledAt: null, softSince: null, softGivenUp: false, history: [] };
      }
      function markScrolled(tracker, now) {
        return { ...tracker, scrolled: true, scrolledAt: now, softSince: null };
      }
      function spread(history, key) {
        let low = Infinity;
        let high = -Infinity;
        for (const entry of history) {
          low = Math.min(low, entry[key]);
          high = Math.max(high, entry[key]);
        }
        return { range: high - low, size: high };
      }
      function isSteady(history, windowMs, now) {
        if (!history.length || now - history[0].at < windowMs) return false;
        return Object.keys(STEADY_FLOOR).every((key) => {
          const { range, size } = spread(history, key);
          return range <= Math.max(STEADY_FLOOR[key], size * STEADY_SHARE);
        });
      }
      function plural(count, word) {
        return `${count} ${word}${count === 1 ? "" : "s"}`;
      }
      function hardReasons(sample, settings, tracker, steady, now) {
        const { page, network } = sample;
        const reasons = [];
        if (!sample.tabComplete || !page || page.readyState !== "complete") reasons.push("the page is still loading");
        if (network.pending > 0) reasons.push(`${plural(network.pending, "request")} in progress`);
        else {
          const sinceResource = page && page.resourceAgeMs != null ? page.resourceAgeMs : Infinity;
          if (Math.min(network.idleMs, sinceResource) < settings.quietMs) reasons.push("the network only just went quiet");
        }
        if (!page) return reasons;
        if (page.mutationAgeMs < settings.quietMs && !steady) reasons.push("the page is still changing");
        if (settings.waitForMedia && page.fontsLoading) reasons.push("fonts are loading");
        if (settings.waitForMedia && page.pendingImages > 0) reasons.push(`${plural(page.pendingImages, "image")} loading`);
        if (tracker.scrolledAt != null && now - tracker.scrolledAt < settings.quietMs) reasons.push("settling after scrolling");
        return reasons;
      }
      function softReasons(page, settings) {
        if (!page || !settings.detectSpinners) return [];
        const reasons = [];
        if (page.spinners > 0) reasons.push(`a loading indicator is showing${page.spinnerLabel ? ` (${page.spinnerLabel})` : ""}`);
        if (page.empty) reasons.push("the page is still blank");
        return reasons;
      }
      function evaluate(previous, sample, settings, now) {
        const { page } = sample;
        let tracker = previous;
        if (page && page.docId !== tracker.docId) {
          tracker = { ...tracker, docId: page.docId, scrolled: false, scrolledAt: null, softSince: null, softGivenUp: false, history: [] };
        }
        const windowMs = Math.max(MIN_STEADY_WINDOW_MS, settings.quietMs * 3);
        if (page) {
          const entry = { at: now, elements: page.elements, text: page.text, height: page.height };
          const firstInside = tracker.history.findIndex((old) => now - old.at < windowMs);
          const kept = firstInside <= 0 ? tracker.history : tracker.history.slice(firstInside - 1);
          tracker = { ...tracker, history: [...kept, entry].slice(-MAX_HISTORY) };
        }
        const steady = isSteady(tracker.history, windowMs, now);
        const hard = hardReasons(sample, settings, tracker, steady, now);
        const soft = softReasons(page, settings);
        let ignored = [];
        let blocking = hard.concat(soft);
        if (soft.length && tracker.softGivenUp) {
          ignored = soft;
          blocking = hard;
        } else if (soft.length && !hard.length) {
          const softSince = tracker.softSince == null ? now : tracker.softSince;
          const givenUp = now - softSince >= settings.softMaxMs;
          tracker = { ...tracker, softSince, softGivenUp: givenUp };
          if (givenUp) {
            ignored = soft;
            blocking = hard;
          }
        } else if (tracker.softSince != null) {
          tracker = { ...tracker, softSince: null };
        }
        const elapsed = now - tracker.startedAt;
        const needsScroll = settings.autoScroll && !tracker.scrolled;
        const canScroll = needsScroll && sample.tabComplete && Boolean(page) && page.readyState === "complete";
        let action = "wait";
        if (!blocking.length) action = needsScroll ? "scroll" : "ready";
        else if (elapsed >= settings.maxWaitMs) action = "timeout";
        else if (canScroll && elapsed >= settings.maxWaitMs / 2) action = "scroll";
        return { tracker, action, reasons: blocking, ignored };
      }
      module.exports = { TICK_MS, readinessSettings, createTracker, markScrolled, evaluate };
    }
  });
  return require_readiness();
})();
