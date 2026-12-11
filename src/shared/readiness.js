'use strict';

/**
 * Decides whether a page has finished loading, from samples taken a few times a second.
 * No single signal is trusted: "load" fires long before a single-page app has drawn anything, and
 * some pages never stop talking to their server. A page is ready when all of these hold together:
 *
 *   - the browser says the document and its resources are loaded,
 *   - no request is in progress and none finished within the quiet time,
 *   - the page stopped changing for the quiet time (or only flickers in place, like a carousel),
 *   - web fonts and the images that started loading are done,
 *   - no spinner or skeleton placeholder is showing and the page is not blank,
 *   - the page has been scrolled to the bottom once, and all of the above hold again afterwards.
 *
 * Spinners and blank pages are hints, not proof, so on their own they hold a page for a limited
 * time. The maximum wait ends everything else. Pure functions only: no DOM and no Node APIs.
 */

const TICK_MS = 250;
const SOFT_MAX_MS = 10000;
const MIN_STEADY_WINDOW_MS = 3000;
// How much a page may grow or shrink and still count as flickering in place.
const STEADY_SHARE = 0.01;
const STEADY_FLOOR = { elements: 3, text: 40, height: 8 };
const MAX_HISTORY = 400;

/** Readiness settings in milliseconds, from the batch settings the user edits in seconds. */
function readinessSettings(settings) {
  const quietMs = Math.round(settings.quietSeconds * 1000);
  return {
    maxWaitMs: Math.round(settings.maxWaitSeconds * 1000),
    quietMs,
    softMaxMs: Math.min(SOFT_MAX_MS, Math.round(settings.maxWaitSeconds * 500)),
    // A request open for this long is a stream or a long poll, not part of loading the page.
    stalePendingMs: Math.max(10000, quietMs * 5),
    autoScroll: settings.autoScroll,
    waitForMedia: settings.waitForMedia,
    detectSpinners: settings.detectSpinners
  };
}

function createTracker(now) {
  return { startedAt: now, docId: null, scrolled: false, scrolledAt: null, softSince: null, softGivenUp: false, history: [] };
}

/** Call after the page was scrolled: it must settle once more before it is kept. */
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

/** True when the page has kept its size for the whole window: it changes, but only in place. */
function isSteady(history, windowMs, now) {
  if (!history.length || now - history[0].at < windowMs) return false;
  return Object.keys(STEADY_FLOOR).every((key) => {
    const { range, size } = spread(history, key);
    return range <= Math.max(STEADY_FLOOR[key], size * STEADY_SHARE);
  });
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function hardReasons(sample, settings, tracker, steady, now) {
  const { page, network } = sample;
  const reasons = [];
  if (!sample.tabComplete || !page || page.readyState !== 'complete') reasons.push('the page is still loading');
  if (network.pending > 0) reasons.push(`${plural(network.pending, 'request')} in progress`);
  else {
    const sinceResource = page && page.resourceAgeMs != null ? page.resourceAgeMs : Infinity;
    if (Math.min(network.idleMs, sinceResource) < settings.quietMs) reasons.push('the network only just went quiet');
  }
  if (!page) return reasons;
  if (page.mutationAgeMs < settings.quietMs && !steady) reasons.push('the page is still changing');
  if (settings.waitForMedia && page.fontsLoading) reasons.push('fonts are loading');
  if (settings.waitForMedia && page.pendingImages > 0) reasons.push(`${plural(page.pendingImages, 'image')} loading`);
  if (tracker.scrolledAt != null && now - tracker.scrolledAt < settings.quietMs) reasons.push('settling after scrolling');
  return reasons;
}

function softReasons(page, settings) {
  if (!page || !settings.detectSpinners) return [];
  const reasons = [];
  if (page.spinners > 0) reasons.push(`a loading indicator is showing${page.spinnerLabel ? ` (${page.spinnerLabel})` : ''}`);
  if (page.empty) reasons.push('the page is still blank');
  return reasons;
}

/**
 * One step. `sample` is { tabComplete, page, network: { pending, idleMs } }, where `page` is what
 * the in-page agent reported, or null while it cannot be reached.
 * Returns the next tracker, what to do ('wait', 'scroll', 'ready' or 'timeout'), what the page is
 * waiting for, and `ignored`: hints that were given up on.
 */
function evaluate(previous, sample, settings, now) {
  const { page } = sample;
  let tracker = previous;
  // A redirect or reload replaced the document: what was learned about the old one is void.
  if (page && page.docId !== tracker.docId) {
    tracker = { ...tracker, docId: page.docId, scrolled: false, scrolledAt: null, softSince: null, softGivenUp: false, history: [] };
  }
  const windowMs = Math.max(MIN_STEADY_WINDOW_MS, settings.quietMs * 3);
  if (page) {
    const entry = { at: now, elements: page.elements, text: page.text, height: page.height };
    // Keep one entry older than the window, so the window is known to be covered.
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
    // Only the hints are left: give them a limited time, once for each document.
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
  const canScroll = needsScroll && sample.tabComplete && Boolean(page) && page.readyState === 'complete';
  let action = 'wait';
  if (!blocking.length) action = needsScroll ? 'scroll' : 'ready';
  else if (elapsed >= settings.maxWaitMs) action = 'timeout';
  // A page that never goes quiet still gets its scroll, half way through the wait.
  else if (canScroll && elapsed >= settings.maxWaitMs / 2) action = 'scroll';
  return { tracker, action, reasons: blocking, ignored };
}

module.exports = { TICK_MS, readinessSettings, createTracker, markScrolled, evaluate };
