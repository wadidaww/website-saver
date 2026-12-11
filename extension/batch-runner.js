/* global KeeperBatch, KeeperLayout, KeeperReadiness, KeeperReady, keepTab, setBadge, showBadge */

/**
 * Keeps a list of links, one at a time: open the link in a new tab, wait until the page has really
 * finished loading (see src/shared/readiness.js), keep it like the "Keep this page" button does,
 * close the tab and go on to the next. Loaded by background.js.
 *
 * The progress record lives in chrome.storage.session, where the batch page reads it, and survives
 * the service worker being stopped: the list carries on when the worker starts again.
 */

// Wrapped so its names cannot clash with the other scripts the service worker loads.
(() => {
'use strict';

const BATCH_KEY = 'batch';
// Not part of loading a page: sockets and beacons stay open or fire for ever, video keeps streaming.
const IGNORED_TYPES = new Set(['websocket', 'ping', 'csp_report', 'media']);
const RETRY_BASE_MS = 2000;
// How long a loaded tab may refuse to be read before the attempt is given up (in ticks).
const UNREADABLE_TICKS = 12;
// A failed main request is believed once it has stood this long: a redirect aborts the old one first.
const MAIN_ERROR_SETTLE_MS = 1000;
const SCROLL = { stepMs: 150, maxScreens: 40, maxMs: 15000, growWaitMs: 900 };
const MIN_SCROLL_MS = 2000;
const RETRY_STATUS = new Set([408, 425, 429]);
// A page that does not answer for this long is taken to be blocked, for example by an alert box.
const ANSWER_TIMEOUT_MS = 8000;
const KEEP_TIMEOUT_MS = 180000;
const NO_ANSWER = 'The page stopped answering. It may be showing a dialog.';
const REST_SLICE_MS = 10000;
const BADGE_COLOR = '#1f6feb';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sleep that keeps the service worker alive: Chrome stops a worker that makes no extension call
 * for about 30 seconds, and a timer alone does not count.
 */
async function rest(ms) {
  for (let left = ms; left > 0; left -= REST_SLICE_MS) {
    await sleep(Math.min(left, REST_SLICE_MS));
    await chrome.runtime.getPlatformInfo();
  }
}

/** `work`, or a KeepError when it takes longer than `ms`: a page showing a dialog answers nothing. */
function within(ms, work, message) {
  let timer;
  const late = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new KeepError(message, false)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** A link that could not be kept. `retry` says whether trying again can help. */
class KeepError extends Error {
  constructor(message, retry) {
    super(message);
    this.retry = Boolean(retry);
  }
}

// ---- Requests in progress, for each tab being kept -------------------------------------------

const watched = new Map();

function watchTab(tabId) {
  watched.set(tabId, { pending: new Map(), lastActivityAt: Date.now(), main: { statusCode: 0, error: '', at: 0 } });
}

function onRequest(kind, details) {
  const entry = watched.get(details.tabId);
  if (!entry) return;
  const now = Date.now();
  const isMain = details.type === 'main_frame';
  if (kind === 'start') {
    if (isMain) {
      // A new document: requests of the old one no longer matter.
      entry.pending.clear();
      entry.main = { statusCode: 0, error: '', at: now };
    }
    if (!IGNORED_TYPES.has(details.type)) entry.pending.set(details.requestId, now);
  } else {
    entry.pending.delete(details.requestId);
    if (isMain) entry.main = { statusCode: kind === 'done' ? details.statusCode : 0, error: kind === 'error' ? details.error : '', at: now };
  }
  if (!IGNORED_TYPES.has(details.type)) entry.lastActivityAt = now;
}

// Chrome reports only requests to and from sites the extension was given access to.
const ALL_REQUESTS = { urls: ['<all_urls>'] };
chrome.webRequest.onBeforeRequest.addListener((details) => onRequest('start', details), ALL_REQUESTS);
chrome.webRequest.onCompleted.addListener((details) => onRequest('done', details), ALL_REQUESTS);
chrome.webRequest.onErrorOccurred.addListener((details) => onRequest('error', details), ALL_REQUESTS);

function networkOf(tabId, now, staleMs) {
  const entry = watched.get(tabId);
  if (!entry) return { pending: 0, idleMs: Infinity, main: { statusCode: 0, error: '', at: 0 } };
  let pending = 0;
  for (const startedAt of entry.pending.values()) {
    if (now - startedAt < staleMs) pending += 1;
  }
  return { pending, idleMs: now - entry.lastActivityAt, main: entry.main };
}

// ---- The progress record ---------------------------------------------------------------------

let batchCache;
let batchQueue = Promise.resolve();
let running = false;
// The link being kept right now: { cancelled }.
let current = null;

async function getBatch() {
  if (batchCache === undefined) batchCache = (await chrome.storage.session.get(BATCH_KEY))[BATCH_KEY] || null;
  return batchCache;
}

function showProgress(batch) {
  if (isOpen(batch)) setBadge(KeeperBatch.badgeText(batch), BADGE_COLOR);
  // "Done" shows its own mark for a moment (see finish); a cancelled or cleared list shows nothing.
  else if (!batch || batch.status === 'cancelled') showBadge('', BADGE_COLOR);
}

/** Change the record. Changes run one after another, so none is lost. */
function change(update) {
  const run = batchQueue.then(async () => {
    const before = await getBatch();
    const after = update(before);
    if (after === before) return before;
    if (after) await chrome.storage.session.set({ [BATCH_KEY]: after });
    else await chrome.storage.session.remove(BATCH_KEY);
    batchCache = after;
    showProgress(after);
    return after;
  });
  batchQueue = run.catch((error) => console.error('[website-keeper] batch:', error));
  return run;
}

/**
 * Update one link, but only while its attempt still stands: after a cancel, or once another list
 * has taken the place of this one, a late result must not be written.
 */
const patchItem = (job, patch) =>
  change((batch) => (isOpen(batch) && batch.id === job.batchId && !job.token.cancelled ? KeeperBatch.updateItem(batch, job.index, patch) : batch));

// ---- Waiting for a page ----------------------------------------------------------------------

let lastProbeError = '';

/** Ask the agent in the page how far it has loaded, putting the agent there first when needed. */
async function probe(tabId) {
  const target = { tabId };
  const ask = () =>
    chrome.scripting.executeScript({
      target,
      // Not `typeof KeeperReady`: an element with that id would pass for the agent.
      func: () => (globalThis.KeeperReady && typeof globalThis.KeeperReady.probe === 'function' ? KeeperReady.probe() : null)
    });
  const read = async () => {
    let [injection] = await ask();
    if (injection && injection.result === null) {
      await chrome.scripting.executeScript({ target, files: ['lib/ready-agent.js'] });
      [injection] = await ask();
    }
    return (injection && injection.result) || null;
  };
  try {
    return await within(ANSWER_TIMEOUT_MS, read(), NO_ANSWER);
  } catch (error) {
    if (error instanceof KeepError) throw error;
    lastProbeError = error.message;
    return null;
  }
}

/** Scroll the page to the bottom and back, for no longer than `budgetMs`. */
async function scrollPage(tabId, budgetMs) {
  const options = { ...SCROLL, maxMs: Math.min(SCROLL.maxMs, Math.max(MIN_SCROLL_MS, budgetMs)) };
  try {
    const scrolling = chrome.scripting.executeScript({
      target: { tabId },
      func: (given) => KeeperReady.scrollThrough(given),
      args: [options]
    });
    const [injection] = await within(options.maxMs + ANSWER_TIMEOUT_MS, scrolling, NO_ANSWER);
    return (injection && injection.result) || {};
  } catch (error) {
    if (error instanceof KeepError) throw error;
    console.warn('[website-keeper] scrolling failed:', error);
    return {};
  }
}

function scrollWarnings(result) {
  if (result.skipped === 'hidden') return ['The tab was not in front, so content that loads on scrolling may be missing.'];
  if (result.capped) return ['The page kept growing while it was scrolled, so only its first part was loaded.'];
  return [];
}

/** Fail early when the link turned out to be an error, a download or a site that cannot be read. */
function checkMainRequest(main, now) {
  if (now - main.at < MAIN_ERROR_SETTLE_MS) return;
  if (main.error === 'net::ERR_ABORTED') throw new KeepError('This link did not open as a page. It may be a file download.', false);
  if (main.error) throw new KeepError(`The page did not load (${main.error}).`, true);
  if (main.statusCode >= 400) {
    throw new KeepError(`The site answered with error ${main.statusCode}.`, main.statusCode >= 500 || RETRY_STATUS.has(main.statusCode));
  }
}

/**
 * Wait until the page in `tabId` is ready to be kept. Resolves to the warnings to show with it.
 * `report` is told what the page is waiting for.
 */
async function waitUntilReady(tabId, settings, token, report) {
  const ready = KeeperReadiness.readinessSettings(settings);
  const startedAt = Date.now();
  const warnings = [];
  let tracker = KeeperReadiness.createTracker(startedAt);
  let unreadable = 0;
  for (;;) {
    if (token.cancelled) throw new KeepError('Cancelled.', false);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new KeepError('The tab was closed before the page was kept.', false);
    const now = Date.now();
    const tabComplete = tab.status === 'complete';
    const network = networkOf(tabId, now, ready.stalePendingMs);
    if (tabComplete) checkMainRequest(network.main, now);
    const isWebPage = /^https?:/.test(tab.url || '');
    const page = isWebPage ? await probe(tabId) : null;
    unreadable = tabComplete && !page ? unreadable + 1 : 0;
    if (unreadable >= UNREADABLE_TICKS) {
      if (!isWebPage) {
        throw new KeepError('This link did not open a page that can be kept. It may be a download, or it led to a site that was not allowed.', false);
      }
      throw new KeepError(`The page could not be read${lastProbeError ? `: ${lastProbeError}` : '.'}`, true);
    }

    const step = KeeperReadiness.evaluate(tracker, { tabComplete, page, network }, ready, Date.now());
    tracker = step.tracker;
    if (step.action === 'ready' || step.action === 'timeout') {
      const waitedMs = Date.now() - startedAt;
      if (step.action === 'timeout') {
        if (!page) throw new KeepError('The page did not finish loading in time.', true);
        if (settings.onTimeout === 'fail') throw new KeepError(`Still not loaded after ${Math.round(waitedMs / 1000)} s: ${step.reasons.join(', ')}.`, false);
        warnings.push(`Kept after waiting ${Math.round(waitedMs / 1000)} s, while ${step.reasons.join(', ')}.`);
      }
      if (step.ignored.length) warnings.push(`Did not wait any longer although ${step.ignored.join(' and ')}.`);
      return { warnings, waitedMs };
    }
    if (step.action === 'scroll') {
      await report('Scrolling to load the rest of the page');
      warnings.push(...scrollWarnings(await scrollPage(tabId, ready.maxWaitMs - (Date.now() - startedAt))));
      tracker = KeeperReadiness.markScrolled(tracker, Date.now());
      continue;
    }
    await report(`Waiting: ${step.reasons.join(', ')}`);
    await sleep(KeeperReadiness.TICK_MS);
  }
}

// ---- Keeping the list ------------------------------------------------------------------------

async function openTab(url, batch) {
  const inWindow = batch.windowId == null ? {} : { windowId: batch.windowId };
  // In front: a hidden tab does not paint, so it would never load what appears on scrolling.
  return chrome.tabs.create({ url, active: true, ...inWindow }).catch(() => chrome.tabs.create({ url, active: true }));
}

async function keepOnce(job, url, batch) {
  const { token } = job;
  const tab = await openTab(url, batch);
  watchTab(tab.id);
  let kept = false;
  try {
    await patchItem(job, { tabId: tab.id });
    let lastDetail = '';
    const report = async (detail) => {
      if (detail === lastDetail) return;
      lastDetail = detail;
      await patchItem(job, { status: 'waiting', detail });
    };
    const ready = await waitUntilReady(tab.id, batch.settings, token, report);
    ready.warnings.push(...(await checkDestination(tab.id, url, batch.settings)));
    if (token.cancelled) throw new KeepError('Cancelled.', false);
    await patchItem(job, { status: 'keeping', detail: 'Saving the files' });
    const saved = await within(KEEP_TIMEOUT_MS, keepTab(tab.id), 'Saving the page took too long.').catch((error) => {
      throw error instanceof KeepError ? error : new KeepError(error.message, true);
    });
    kept = true;
    return { ...saved, ...ready };
  } finally {
    watched.delete(tab.id);
    if (!kept || batch.settings.closeTabs) await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

/**
 * A link may lead to another site, by a redirect or by the page's own script. Keeping that page
 * under the link's name would save something the user did not ask for, possibly a page they are
 * signed in to. So it fails, unless the user chose to follow links to every site.
 */
async function checkDestination(tabId, url, settings) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !tab.url) throw new KeepError('The tab was closed before the page was kept.', false);
  if (KeeperBatch.sameSite(url, tab.url)) return [];
  const { hostname } = new URL(tab.url);
  if (!settings.allSites) throw new KeepError(`This link led to another site (${hostname}), so it was not kept. Add that address to the list instead.`, false);
  return [`This link led to another site: ${hostname}.`];
}

async function hasAccess(url) {
  return chrome.permissions.contains({ origins: [KeeperBatch.sitePatterns(url)[0]] });
}

async function keepItem(index, batch) {
  const { url } = batch.items[index];
  const token = { cancelled: false };
  const job = { batchId: batch.id, index, token };
  current = token;
  try {
    if (!(await hasAccess(url))) {
      await patchItem(job, { status: 'failed', detail: 'The extension was not given access to this site.' });
      return;
    }
    const attempts = batch.settings.retries + 1;
    for (let attempt = batch.items[index].attempts + 1; attempt <= attempts; attempt += 1) {
      await patchItem(job, { status: 'loading', attempts: attempt, detail: attempt > 1 ? `Attempt ${attempt} of ${attempts}` : 'Opening the page' });
      try {
        const result = await keepOnce(job, url, batch);
        await patchItem(job, {
          status: 'kept',
          detail: `Saved ${result.files.length} files to Downloads/${result.directory}`,
          directory: result.directory,
          title: result.title,
          warnings: result.warnings,
          waitedMs: result.waitedMs,
          tabId: null
        });
        return;
      } catch (error) {
        if (token.cancelled) return;
        console.warn(`[website-keeper] ${KeeperLayout.redactUrl(url)}:`, error);
        const canRetry = error.retry !== false && attempt < attempts;
        await patchItem(job, { status: canRetry ? 'retrying' : 'failed', detail: canRetry ? `${error.message} Trying again soon.` : error.message, tabId: null });
        if (!canRetry) return;
        await rest(RETRY_BASE_MS * attempt);
        if (token.cancelled) return;
      }
    }
  } finally {
    current = null;
  }
}

async function finish(batch) {
  const tally = KeeperBatch.counts(batch);
  showBadge(tally.failed ? '!' : 'OK', tally.failed ? '#cf222e' : '#1a7f37');
  // Bring the progress page back in front, so the result is what the user sees.
  if (batch.pageTabId != null) await chrome.tabs.update(batch.pageTabId, { active: true }).catch(() => {});
}

/** Work through the queue until it is empty, paused or cancelled. Only one loop runs at a time. */
async function run() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const batch = await getBatch();
      if (!batch || batch.status !== 'running') break;
      const index = KeeperBatch.nextPending(batch);
      if (index === -1) {
        await finish(await change((latest) => (latest && latest.status === 'running' ? KeeperBatch.setStatus(latest, 'done', Date.now()) : latest)));
        break;
      }
      await keepItem(index, batch);
      const after = await getBatch();
      if (after && after.status === 'running' && KeeperBatch.nextPending(after) !== -1) await rest(after.settings.pauseSeconds * 1000);
    }
  } catch (error) {
    console.error('[website-keeper] batch stopped:', error);
    await change((batch) => (batch && batch.status === 'running' ? KeeperBatch.setStatus(batch, 'paused', Date.now(), `Stopped: ${error.message}`) : batch));
  } finally {
    running = false;
  }
  // A retry or resume that arrived while the loop was on its way out must not be lost.
  const left = await getBatch();
  if (left && left.status === 'running' && KeeperBatch.nextPending(left) !== -1) run();
}

function isOpen(batch) {
  return Boolean(batch) && (batch.status === 'running' || batch.status === 'paused');
}


async function start(message, sender) {
  const given = Array.isArray(message.urls) ? message.urls.map(String) : [];
  const { urls } = KeeperBatch.parseUrlList(given.join('\n'));
  if (!urls.length) throw new Error('The list has no links that can be kept.');
  const tab = (sender && sender.tab) || {};
  const batch = KeeperBatch.createBatch({ id: Date.now(), urls, settings: message.settings, now: Date.now(), pageTabId: tab.id, windowId: tab.windowId });
  let refused = false;
  await change((before) => {
    refused = isOpen(before);
    return refused ? before : batch;
  });
  if (refused) throw new Error('A list is already being kept. Cancel it before starting another.');
  run();
  return { batch };
}

async function act(update, thenRun) {
  const batch = await change((before) => (before ? update(before) : before));
  if (thenRun) run();
  return { batch };
}

const pause = () => act((batch) => (batch.status === 'running' ? KeeperBatch.setStatus(batch, 'paused', Date.now()) : batch));
const resume = () => act((batch) => (batch.status === 'paused' ? KeeperBatch.setStatus(batch, 'running', Date.now()) : batch), true);
const retry = () => act((batch) => (isOpen(batch) ? batch : KeeperBatch.retryFailed(batch)), true);
const clear = () => act((batch) => (isOpen(batch) ? batch : null));
const status = async () => ({ batch: await getBatch() });

async function cancel() {
  if (current) current.cancelled = true;
  return act((batch) => (isOpen(batch) ? KeeperBatch.cancel(batch, Date.now()) : batch));
}

/** After the service worker was stopped mid-list: close the tab left behind and carry on. */
async function recover() {
  const batch = await getBatch();
  if (!isOpen(batch) || running) return;
  for (const item of batch.items) {
    if (KeeperBatch.ACTIVE.includes(item.status) && item.tabId != null) await chrome.tabs.remove(item.tabId).catch(() => {});
  }
  const recovered = await change((before) => (before ? KeeperBatch.recoverInterrupted(before) : before));
  if (recovered && recovered.status === 'running') run();
}

recover().catch((error) => console.error('[website-keeper] batch recovery:', error));

globalThis.KeeperBatchRunner = { start, pause, resume, cancel, retry, clear, status };
})();
