"use strict";
var KeeperBatch = (() => {
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };

  // src/shared/batch.js
  var require_batch = __commonJS({
    "src/shared/batch.js"(exports, module) {
      var MAX_URLS = 500;
      var MAX_DETAIL_LENGTH = 300;
      var URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/gi;
      var BARE_ADDRESS = /^(?:localhost|(?:[a-z0-9-]+\.)+[a-z0-9-]{2,})(?::\d{1,5})?(?:[/?#]\S*)?$/i;
      var LOCAL_HOST = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3})(?::|\/|$)/i;
      var IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
      var HOSTNAME = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])$/i;
      var DEFAULT_SETTINGS = Object.freeze({
        // Give up waiting for a page after this long.
        maxWaitSeconds: 45,
        // How long the network and the page must stay still before the page counts as loaded.
        quietSeconds: 1,
        // Scroll to the bottom and back so content that loads on scroll is there.
        autoScroll: true,
        // Wait for web fonts and for the images that have started loading.
        waitForMedia: true,
        // Wait while spinners, skeleton placeholders or an empty page are showing.
        detectSpinners: true,
        // Extra attempts for a link that failed.
        retries: 2,
        // 'keep' saves the page as it is when the wait runs out, 'fail' marks the link as failed.
        onTimeout: "keep",
        closeTabs: true,
        // Rest between two links, to go easy on the site.
        pauseSeconds: 0.5,
        // Ask for access to every site instead of only the sites in the list.
        allSites: false
      });
      var LIMITS = Object.freeze({
        maxWaitSeconds: [5, 600],
        quietSeconds: [0.2, 30],
        retries: [0, 5],
        pauseSeconds: [0, 60]
      });
      var ACTIVE = Object.freeze(["loading", "waiting", "keeping", "retrying"]);
      function clampNumber(value, [low, high], fallback) {
        const number = Number(value);
        if (!Number.isFinite(number)) return fallback;
        return Math.min(high, Math.max(low, number));
      }
      function normalizeSettings(input) {
        const given = input && typeof input === "object" ? input : {};
        const flag = (name) => typeof given[name] === "boolean" ? given[name] : DEFAULT_SETTINGS[name];
        return {
          maxWaitSeconds: clampNumber(given.maxWaitSeconds, LIMITS.maxWaitSeconds, DEFAULT_SETTINGS.maxWaitSeconds),
          quietSeconds: clampNumber(given.quietSeconds, LIMITS.quietSeconds, DEFAULT_SETTINGS.quietSeconds),
          autoScroll: flag("autoScroll"),
          waitForMedia: flag("waitForMedia"),
          detectSpinners: flag("detectSpinners"),
          retries: Math.round(clampNumber(given.retries, LIMITS.retries, DEFAULT_SETTINGS.retries)),
          onTimeout: given.onTimeout === "fail" ? "fail" : "keep",
          closeTabs: flag("closeTabs"),
          pauseSeconds: clampNumber(given.pauseSeconds, LIMITS.pauseSeconds, DEFAULT_SETTINGS.pauseSeconds),
          allSites: flag("allSites")
        };
      }
      function trimLink(text) {
        let link = text.replace(/[.,;:!?]+$/, "");
        const closers = { ")": "(", "]": "[", "}": "{" };
        while (link && closers[link.at(-1)] && !link.includes(closers[link.at(-1)])) {
          link = link.slice(0, -1).replace(/[.,;:!?]+$/, "");
        }
        return link;
      }
      function toHttpUrl(text) {
        try {
          const parsed = new URL(text);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
          if (parsed.username || parsed.password || !HOSTNAME.test(parsed.hostname)) return null;
          return parsed;
        } catch {
          return null;
        }
      }
      function linksInLine(line) {
        const full = line.match(URL_IN_TEXT);
        if (full) return full.map(trimLink);
        return line.split(/[\s,]+/).map(trimLink).filter((token) => BARE_ADDRESS.test(token)).map((token) => `${LOCAL_HOST.test(token) ? "http" : "https"}://${token}`);
      }
      function parseUrlList(text) {
        const urls = [];
        const rejected = [];
        const seen = /* @__PURE__ */ new Set();
        let duplicates = 0;
        let truncated = false;
        for (const raw of String(text || "").split(/\r?\n/)) {
          const line = raw.trim();
          if (!line) continue;
          const parsed = linksInLine(line).map(toHttpUrl).filter(Boolean);
          if (!parsed.length) {
            rejected.push(line.slice(0, 200));
            continue;
          }
          for (const url of parsed) {
            const key = `${url.origin}${url.pathname}${url.search}`;
            if (seen.has(key)) {
              duplicates += 1;
            } else if (urls.length >= MAX_URLS) {
              truncated = true;
            } else {
              seen.add(key);
              urls.push(url.href);
            }
          }
        }
        return { urls, rejected, duplicates, truncated };
      }
      function sitePatterns(url) {
        const { hostname } = new URL(url);
        if (IPV4.test(hostname) || hostname.startsWith("[") || !hostname.includes(".")) return [`*://${hostname}/*`];
        const twin = hostname.startsWith("www.") ? hostname.slice(4) : `www.${hostname}`;
        return [`*://${hostname}/*`, `*://${twin}/*`];
      }
      function sameSite(first, second) {
        const bare = (url) => new URL(url).hostname.toLowerCase().replace(/^www\./, "");
        try {
          return bare(first) === bare(second);
        } catch {
          return false;
        }
      }
      function badgeText(batch) {
        const tally = counts(batch);
        const text = `${tally.done}/${tally.total}`;
        return text.length <= 4 ? text : `${Math.floor(tally.done / Math.max(1, tally.total) * 100)}%`;
      }
      function permissionPatterns(urls, allSites) {
        if (allSites) return ["*://*/*"];
        return Array.from(new Set(urls.flatMap(sitePatterns)));
      }
      function newItem(url) {
        return { url, status: "pending", attempts: 0, detail: "", directory: "", title: "", warnings: [], waitedMs: 0, tabId: null };
      }
      function createBatch({ id, urls, settings, now, pageTabId, windowId }) {
        return {
          id: String(id),
          status: "running",
          createdAt: now,
          finishedAt: null,
          note: "",
          pageTabId: Number.isInteger(pageTabId) ? pageTabId : null,
          windowId: Number.isInteger(windowId) ? windowId : null,
          settings: normalizeSettings(settings),
          items: urls.map(newItem)
        };
      }
      function shorten(text) {
        const clean = String(text == null ? "" : text);
        return clean.length > MAX_DETAIL_LENGTH ? `${clean.slice(0, MAX_DETAIL_LENGTH - 1)}\u2026` : clean;
      }
      function updateItem(batch, index, patch) {
        const safe = { ...patch };
        if ("detail" in safe) safe.detail = shorten(safe.detail);
        if ("title" in safe) safe.title = shorten(safe.title);
        if ("warnings" in safe) safe.warnings = safe.warnings.slice(0, 5).map(shorten);
        return { ...batch, items: batch.items.map((item, at) => at === index ? { ...item, ...safe } : item) };
      }
      function nextPending(batch) {
        return batch.items.findIndex((item) => item.status === "pending");
      }
      function counts(batch) {
        const tally = { total: batch.items.length, kept: 0, warned: 0, failed: 0, cancelled: 0, pending: 0, active: 0 };
        for (const item of batch.items) {
          if (item.status === "kept") {
            tally.kept += 1;
            if (item.warnings.length) tally.warned += 1;
          } else if (item.status === "failed") tally.failed += 1;
          else if (item.status === "cancelled") tally.cancelled += 1;
          else if (item.status === "pending") tally.pending += 1;
          else tally.active += 1;
        }
        tally.done = tally.kept + tally.failed + tally.cancelled;
        return tally;
      }
      function setStatus(batch, status, now, note = "") {
        const finished = status === "done" || status === "cancelled";
        return { ...batch, status, note, finishedAt: finished ? now : null };
      }
      function cancel(batch, now) {
        const items = batch.items.map(
          (item) => item.status === "pending" || ACTIVE.includes(item.status) ? { ...item, status: "cancelled", detail: "Cancelled.", tabId: null } : item
        );
        return setStatus({ ...batch, items }, "cancelled", now);
      }
      function retryFailed(batch) {
        const items = batch.items.map(
          (item) => item.status === "failed" || item.status === "cancelled" ? { ...newItem(item.url) } : item
        );
        return setStatus({ ...batch, items }, "running", null);
      }
      function recoverInterrupted(batch) {
        const items = batch.items.map((item) => {
          if (!ACTIVE.includes(item.status)) return item;
          if (item.attempts > batch.settings.retries) {
            return { ...item, status: "failed", detail: "The browser stopped the extension while this page was being kept.", tabId: null };
          }
          return { ...item, status: "pending", detail: "", tabId: null };
        });
        return { ...batch, items };
      }
      function summary(batch) {
        const tally = counts(batch);
        const parts = [`${tally.kept} of ${tally.total} kept`];
        if (tally.warned) parts.push(`${tally.warned} with a warning`);
        if (tally.failed) parts.push(`${tally.failed} failed`);
        if (tally.cancelled) parts.push(`${tally.cancelled} cancelled`);
        return parts.join(", ");
      }
      module.exports = {
        MAX_URLS,
        DEFAULT_SETTINGS,
        LIMITS,
        ACTIVE,
        normalizeSettings,
        parseUrlList,
        sitePatterns,
        permissionPatterns,
        sameSite,
        badgeText,
        createBatch,
        updateItem,
        nextPending,
        counts,
        setStatus,
        cancel,
        retryFailed,
        recoverInterrupted,
        summary
      };
    }
  });
  return require_batch();
})();
