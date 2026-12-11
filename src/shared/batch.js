'use strict';

/**
 * Keeping a list of links: reading the pasted list, the settings, and the progress record that the
 * extension stores and shows. Pure functions only: no DOM and no Node APIs.
 */

const MAX_URLS = 500;
const MAX_DETAIL_LENGTH = 300;
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/gi;
const BARE_ADDRESS = /^(?:localhost|(?:[a-z0-9-]+\.)+[a-z0-9-]{2,})(?::\d{1,5})?(?:[/?#]\S*)?$/i;
const LOCAL_HOST = /^(?:localhost|\d{1,3}(?:\.\d{1,3}){3})(?::|\/|$)/i;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const HOSTNAME = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])$/i;

const DEFAULT_SETTINGS = Object.freeze({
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
  onTimeout: 'keep',
  closeTabs: true,
  // Rest between two links, to go easy on the site.
  pauseSeconds: 0.5,
  // Ask for access to every site instead of only the sites in the list.
  allSites: false
});

const LIMITS = Object.freeze({
  maxWaitSeconds: [5, 600],
  quietSeconds: [0.2, 30],
  retries: [0, 5],
  pauseSeconds: [0, 60]
});

/** Item states that mean the link is being worked on right now. */
const ACTIVE = Object.freeze(['loading', 'waiting', 'keeping', 'retrying']);

function clampNumber(value, [low, high], fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(high, Math.max(low, number));
}

/** Settings from storage or from a message, with unknown fields dropped and numbers kept in range. */
function normalizeSettings(input) {
  const given = input && typeof input === 'object' ? input : {};
  const flag = (name) => (typeof given[name] === 'boolean' ? given[name] : DEFAULT_SETTINGS[name]);
  return {
    maxWaitSeconds: clampNumber(given.maxWaitSeconds, LIMITS.maxWaitSeconds, DEFAULT_SETTINGS.maxWaitSeconds),
    quietSeconds: clampNumber(given.quietSeconds, LIMITS.quietSeconds, DEFAULT_SETTINGS.quietSeconds),
    autoScroll: flag('autoScroll'),
    waitForMedia: flag('waitForMedia'),
    detectSpinners: flag('detectSpinners'),
    retries: Math.round(clampNumber(given.retries, LIMITS.retries, DEFAULT_SETTINGS.retries)),
    onTimeout: given.onTimeout === 'fail' ? 'fail' : 'keep',
    closeTabs: flag('closeTabs'),
    pauseSeconds: clampNumber(given.pauseSeconds, LIMITS.pauseSeconds, DEFAULT_SETTINGS.pauseSeconds),
    allSites: flag('allSites')
  };
}

/** Cut the punctuation that follows a link in a sentence, keeping brackets that belong to it. */
function trimLink(text) {
  let link = text.replace(/[.,;:!?]+$/, '');
  const closers = { ')': '(', ']': '[', '}': '{' };
  while (link && closers[link.at(-1)] && !link.includes(closers[link.at(-1)])) {
    link = link.slice(0, -1).replace(/[.,;:!?]+$/, '');
  }
  return link;
}

function toHttpUrl(text) {
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    // An address with a name and password in it would end up in the saved files.
    if (parsed.username || parsed.password || !HOSTNAME.test(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** The links found in one line: full addresses anywhere in it, or bare ones such as example.com/docs. */
function linksInLine(line) {
  const full = line.match(URL_IN_TEXT);
  if (full) return full.map(trimLink);
  return line
    .split(/[\s,]+/)
    .map(trimLink)
    .filter((token) => BARE_ADDRESS.test(token))
    .map((token) => `${LOCAL_HOST.test(token) ? 'http' : 'https'}://${token}`);
}

/**
 * Read a pasted list. One link per line is the usual shape, but links are also found inside
 * sentences, Markdown lists and comma-separated text. Links that differ only after "#" count once.
 */
function parseUrlList(text) {
  const urls = [];
  const rejected = [];
  const seen = new Set();
  let duplicates = 0;
  let truncated = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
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

/** The host access patterns Chrome is asked for: one site and its www twin, or every site. */
function sitePatterns(url) {
  const { hostname } = new URL(url);
  if (IPV4.test(hostname) || hostname.startsWith('[') || !hostname.includes('.')) return [`*://${hostname}/*`];
  const twin = hostname.startsWith('www.') ? hostname.slice(4) : `www.${hostname}`;
  return [`*://${hostname}/*`, `*://${twin}/*`];
}

/** True when both addresses are on the same site, counting a site and its www twin as one. */
function sameSite(first, second) {
  const bare = (url) => new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  try {
    return bare(first) === bare(second);
  } catch {
    return false;
  }
}

/** Short text for the toolbar icon, which fits four characters. */
function badgeText(batch) {
  const tally = counts(batch);
  const text = `${tally.done}/${tally.total}`;
  return text.length <= 4 ? text : `${Math.floor((tally.done / Math.max(1, tally.total)) * 100)}%`;
}

function permissionPatterns(urls, allSites) {
  if (allSites) return ['*://*/*'];
  return Array.from(new Set(urls.flatMap(sitePatterns)));
}

function newItem(url) {
  return { url, status: 'pending', attempts: 0, detail: '', directory: '', title: '', warnings: [], waitedMs: 0, tabId: null };
}

function createBatch({ id, urls, settings, now, pageTabId, windowId }) {
  return {
    id: String(id),
    status: 'running',
    createdAt: now,
    finishedAt: null,
    note: '',
    pageTabId: Number.isInteger(pageTabId) ? pageTabId : null,
    windowId: Number.isInteger(windowId) ? windowId : null,
    settings: normalizeSettings(settings),
    items: urls.map(newItem)
  };
}

function shorten(text) {
  const clean = String(text == null ? '' : text);
  return clean.length > MAX_DETAIL_LENGTH ? `${clean.slice(0, MAX_DETAIL_LENGTH - 1)}…` : clean;
}

function updateItem(batch, index, patch) {
  const safe = { ...patch };
  if ('detail' in safe) safe.detail = shorten(safe.detail);
  if ('title' in safe) safe.title = shorten(safe.title);
  if ('warnings' in safe) safe.warnings = safe.warnings.slice(0, 5).map(shorten);
  return { ...batch, items: batch.items.map((item, at) => (at === index ? { ...item, ...safe } : item)) };
}

function nextPending(batch) {
  return batch.items.findIndex((item) => item.status === 'pending');
}

function counts(batch) {
  const tally = { total: batch.items.length, kept: 0, warned: 0, failed: 0, cancelled: 0, pending: 0, active: 0 };
  for (const item of batch.items) {
    if (item.status === 'kept') {
      tally.kept += 1;
      if (item.warnings.length) tally.warned += 1;
    } else if (item.status === 'failed') tally.failed += 1;
    else if (item.status === 'cancelled') tally.cancelled += 1;
    else if (item.status === 'pending') tally.pending += 1;
    else tally.active += 1;
  }
  tally.done = tally.kept + tally.failed + tally.cancelled;
  return tally;
}

function setStatus(batch, status, now, note = '') {
  const finished = status === 'done' || status === 'cancelled';
  return { ...batch, status, note, finishedAt: finished ? now : null };
}

/** Stop for good: links not yet kept are marked as cancelled. */
function cancel(batch, now) {
  const items = batch.items.map((item) =>
    item.status === 'pending' || ACTIVE.includes(item.status) ? { ...item, status: 'cancelled', detail: 'Cancelled.', tabId: null } : item
  );
  return setStatus({ ...batch, items }, 'cancelled', now);
}

/** Put failed and cancelled links back in the queue. */
function retryFailed(batch) {
  const items = batch.items.map((item) =>
    item.status === 'failed' || item.status === 'cancelled' ? { ...newItem(item.url) } : item
  );
  return setStatus({ ...batch, items }, 'running', null);
}

/**
 * Chrome can stop the extension in the middle of a link. When it starts again, that link goes back
 * in the queue, unless it has used up its attempts, so one page cannot stall the list for ever.
 */
function recoverInterrupted(batch) {
  const items = batch.items.map((item) => {
    if (!ACTIVE.includes(item.status)) return item;
    if (item.attempts > batch.settings.retries) {
      return { ...item, status: 'failed', detail: 'The browser stopped the extension while this page was being kept.', tabId: null };
    }
    return { ...item, status: 'pending', detail: '', tabId: null };
  });
  return { ...batch, items };
}

function summary(batch) {
  const tally = counts(batch);
  const parts = [`${tally.kept} of ${tally.total} kept`];
  if (tally.warned) parts.push(`${tally.warned} with a warning`);
  if (tally.failed) parts.push(`${tally.failed} failed`);
  if (tally.cancelled) parts.push(`${tally.cancelled} cancelled`);
  return parts.join(', ');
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
