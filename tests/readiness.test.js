'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const readiness = require('../src/shared/readiness');
const { DEFAULT_SETTINGS } = require('../src/shared/batch');

const settings = readiness.readinessSettings({ ...DEFAULT_SETTINGS, maxWaitSeconds: 20, quietSeconds: 1 });
const QUIET_PAGE = {
  docId: 'doc-1',
  readyState: 'complete',
  mutationAgeMs: 5000,
  resourceAgeMs: 5000,
  elements: 100,
  text: 2000,
  height: 1500,
  fontsLoading: false,
  pendingImages: 0,
  spinners: 0,
  spinnerLabel: '',
  empty: false
};
const QUIET_NETWORK = { pending: 0, idleMs: 5000 };

function step(tracker, now, page = {}, network = {}, tabComplete = true, using = settings) {
  const sample = { tabComplete, page: page === null ? null : { ...QUIET_PAGE, ...page }, network: { ...QUIET_NETWORK, ...network } };
  return readiness.evaluate(tracker, sample, using, now);
}

/** A tracker for a page that has already been scrolled and has settled again. */
function scrolledTracker() {
  const first = step(readiness.createTracker(0), 100);
  return { ...readiness.markScrolled(first.tracker, 100), scrolledAt: -5000 };
}

test('a quiet page is scrolled once, has to settle again, and is then ready', () => {
  const first = step(readiness.createTracker(0), 100);
  assert.equal(first.action, 'scroll');

  const scrolled = readiness.markScrolled(first.tracker, 200);
  const settling = step(scrolled, 300);
  assert.equal(settling.action, 'wait');
  assert.deepEqual(settling.reasons, ['settling after scrolling']);

  assert.equal(step(settling.tracker, 1300).action, 'ready');
});

test('without auto-scroll a quiet page is ready at once', () => {
  const result = step(readiness.createTracker(0), 100, {}, {}, true, { ...settings, autoScroll: false });

  assert.equal(result.action, 'ready');
});

test('every loading signal holds the page back and is named', () => {
  const cases = [
    [{ readyState: 'interactive' }, {}, 'the page is still loading'],
    [{}, { pending: 2 }, '2 requests in progress'],
    [{}, { idleMs: 300 }, 'the network only just went quiet'],
    [{ resourceAgeMs: 200 }, {}, 'the network only just went quiet'],
    [{ mutationAgeMs: 100 }, {}, 'the page is still changing'],
    [{ fontsLoading: true }, {}, 'fonts are loading'],
    [{ pendingImages: 1 }, {}, '1 image loading'],
    [{ spinners: 1, spinnerLabel: 'div.spinner' }, {}, 'a loading indicator is showing (div.spinner)'],
    [{ empty: true }, {}, 'the page is still blank']
  ];
  for (const [page, network, reason] of cases) {
    const result = step(scrolledTracker(), 1000, page, network);
    assert.equal(result.action, 'wait', reason);
    assert.deepEqual(result.reasons, [reason]);
  }
});

test('a tab the browser still calls loading, or a page that cannot be reached, is not ready', () => {
  assert.equal(step(scrolledTracker(), 1000, {}, {}, false).action, 'wait');
  assert.deepEqual(step(scrolledTracker(), 1000, null).reasons, ['the page is still loading']);
});

test('images and fonts, or spinners, are not waited for when switched off', () => {
  const noMedia = { ...settings, waitForMedia: false };
  const noSpinners = { ...settings, detectSpinners: false };

  assert.equal(step(scrolledTracker(), 1000, { pendingImages: 3, fontsLoading: true }, {}, true, noMedia).action, 'ready');
  assert.equal(step(scrolledTracker(), 1000, { spinners: 2, empty: true }, {}, true, noSpinners).action, 'ready');
});

test('a spinner that never goes away holds a page for a limited time only, once', () => {
  let tracker = scrolledTracker();
  let result = step(tracker, 1000, { spinners: 1 });
  assert.equal(result.action, 'wait');

  result = step(result.tracker, 1000 + settings.softMaxMs - 1, { spinners: 1 });
  assert.equal(result.action, 'wait');

  result = step(result.tracker, 1000 + settings.softMaxMs, { spinners: 1 });
  assert.equal(result.action, 'ready');
  assert.deepEqual(result.ignored, ['a loading indicator is showing']);

  // Real loading after that is still waited for, but the spinner does not get a second turn.
  tracker = result.tracker;
  assert.equal(step(tracker, 15000, { spinners: 1 }, { pending: 1 }).action, 'wait');
  assert.equal(step(tracker, 15500, { spinners: 1 }).action, 'ready');
});

test('the spinner clock runs only while nothing else is loading', () => {
  const patient = { ...settings, maxWaitMs: 120000 };
  let result = step(scrolledTracker(), 1000, { spinners: 1 }, { pending: 1 }, true, patient);
  result = step(result.tracker, 1000 + settings.softMaxMs + 5000, { spinners: 1 }, { pending: 1 }, true, patient);
  assert.equal(result.tracker.softSince, null);

  result = step(result.tracker, 30000, { spinners: 1 }, {}, true, patient);
  assert.equal(result.action, 'wait', 'the spinner gets its full time after the requests end');
});

test('a page that changes for ever, but only in place, counts as loaded', () => {
  let tracker = scrolledTracker();
  let result;
  for (let now = 1000; now <= 5000; now += 250) {
    result = step(tracker, now, { mutationAgeMs: 50, elements: 100 + (now % 500 === 0 ? 1 : 0) });
    tracker = result.tracker;
    if (result.action === 'ready') break;
  }

  assert.equal(result.action, 'ready');
});

test('a page that keeps growing is not taken for steady, and runs into the longest wait', () => {
  let tracker = scrolledTracker();
  let result;
  for (let now = 1000; now < settings.maxWaitMs; now += 250) {
    result = step(tracker, now, { mutationAgeMs: 50, elements: 100 + now / 10, text: 2000 + now, height: 1500 + now });
    tracker = result.tracker;
    assert.equal(result.action, 'wait');
  }

  result = step(tracker, settings.maxWaitMs, { mutationAgeMs: 50, elements: 5000, text: 90000, height: 90000 });
  assert.equal(result.action, 'timeout');
  assert.deepEqual(result.reasons, ['the page is still changing']);
});

test('a page that never goes quiet is still scrolled, half way through the wait', () => {
  const tracker = readiness.createTracker(0);

  assert.equal(step(tracker, settings.maxWaitMs / 2 - 1, {}, { pending: 1 }).action, 'wait');
  assert.equal(step(tracker, settings.maxWaitMs / 2, {}, { pending: 1 }).action, 'scroll');
  assert.equal(step(tracker, settings.maxWaitMs / 2, { readyState: 'loading' }, { pending: 1 }).action, 'wait', 'not before the document is there');
});

test('a redirect to a new document starts the checks again', () => {
  const tracker = scrolledTracker();

  const result = step(tracker, 1000, { docId: 'doc-2' });

  assert.equal(result.action, 'scroll');
  assert.equal(result.tracker.scrolled, false);
  assert.equal(result.tracker.startedAt, 0, 'the longest wait still counts from the start');
});

test('long-lived requests are told apart by a limit that grows with the quiet time', () => {
  assert.equal(readiness.readinessSettings({ ...DEFAULT_SETTINGS, quietSeconds: 1 }).stalePendingMs, 10000);
  assert.equal(readiness.readinessSettings({ ...DEFAULT_SETTINGS, quietSeconds: 5 }).stalePendingMs, 25000);
});
