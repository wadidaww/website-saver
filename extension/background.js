'use strict';
/* global importScripts, KeeperLayout, WebsiteKeeper, captureByScrolling */
/* global startRecording, stopRecording, recordingStatus, isRecordedTab, getRecording, enqueue, KeeperBatchRunner */

importScripts('lib/layout.js', 'lib/recording.js', 'lib/stitch.js', 'lib/batch.js', 'lib/readiness.js', 'screenshot.js');

const DEFAULT_OPTIONS = {
  folder: 'website-keeper',
  content: 'auto',
  includeHtml: true,
  includeElements: true,
  includeScreenshot: true,
  includePdf: false
};
const DEBUGGER_PROTOCOL = '1.3';
// Chrome cannot paint a single image taller than this many device pixels.
const MAX_SCREENSHOT_DEVICE_PIXELS = 16000;
const BADGE_CLEAR_MS = 4000;
const DOWNLOAD_TIMEOUT_MS = 60000;
const OFFSCREEN_PAGE = 'offscreen.html';

async function loadOptions() {
  const stored = await chrome.storage.local.get(DEFAULT_OPTIONS);
  const folder = KeeperLayout.sanitizeSegment(stored.folder) || DEFAULT_OPTIONS.folder;
  return { ...DEFAULT_OPTIONS, ...stored, folder };
}

async function captureTab(tab, options) {
  if (!tab || !/^https?:/.test(tab.url || '')) {
    throw new Error('Only regular http and https pages can be kept.');
  }
  const target = { tabId: tab.id };
  await chrome.scripting.executeScript({ target, files: ['lib/keeper.js'] });
  const [injection] = await chrome.scripting.executeScript({
    target,
    func: (captureOptions) => WebsiteKeeper.capture(captureOptions),
    args: [
      {
        source: 'extension',
        content: options.content,
        includeHtml: options.includeHtml,
        includeElements: options.includeElements
      }
    ]
  });
  if (!injection || !injection.result) {
    const detail = injection && injection.error && injection.error.message;
    throw new Error(detail ? `The page could not be captured: ${detail}` : 'The page did not return a capture.');
  }
  // Take the address from the browser rather than from anything the page can influence.
  const bundle = { ...injection.result, meta: { ...injection.result.meta, url: KeeperLayout.redactUrl(tab.url) } };
  return { ...bundle, ...(await captureImages(tab, options)) };
}

async function pixelRatio(tabId) {
  const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func: () => window.devicePixelRatio });
  return (injection && Number(injection.result)) || 1;
}

/**
 * Whole-page screenshot and PDF through the browser's own page debugger, without scrolling the
 * live page. Used for the PDF, and for the screenshot when the tab is not in front (so it cannot be
 * photographed while scrolling) or scrolling failed.
 * Chrome shows a "started debugging this browser" notice while it is attached.
 */
async function captureWithDebugger(tab, options) {
  const target = { tabId: tab.id };
  const ratio = await pixelRatio(tab.id);
  // While recording, the recorder already holds the debugger on this tab: use it and leave it attached.
  const shared = await isRecordedTab(tab.id);
  if (!shared) await chrome.debugger.attach(target, DEBUGGER_PROTOCOL);
  try {
    const images = {};
    if (options.includeScreenshot) {
      const metrics = await chrome.debugger.sendCommand(target, 'Page.getLayoutMetrics');
      const size = metrics.cssContentSize || metrics.contentSize;
      const height = Math.min(Math.ceil(size.height), Math.floor(MAX_SCREENSHOT_DEVICE_PIXELS / ratio));
      const shot = await chrome.debugger.sendCommand(target, 'Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: Math.ceil(size.width), height, scale: 1 }
      });
      images.screenshot = `data:image/png;base64,${shot.data}`;
    }
    if (options.includePdf) {
      // Print what is on screen, not the site's print stylesheet, which often hides parts of the page.
      await chrome.debugger.sendCommand(target, 'Emulation.setEmulatedMedia', { media: 'screen' });
      const printed = await chrome.debugger.sendCommand(target, 'Page.printToPDF', { printBackground: true });
      await chrome.debugger.sendCommand(target, 'Emulation.setEmulatedMedia', { media: '' });
      images.pdf = `data:application/pdf;base64,${printed.data}`;
    }
    return images;
  } finally {
    if (!shared) await chrome.debugger.detach(target).catch(() => {});
  }
}

async function isStillInFront(tab) {
  const current = await chrome.tabs.get(tab.id).catch(() => null);
  return Boolean(current && current.active && current.windowId === tab.windowId && current.url === tab.url);
}

/**
 * What the page looks like. The screenshot scrolls the page from top to bottom and joins the
 * screens; when the tab is not in front or that fails, the debugger takes it instead, and when the
 * debugger cannot attach either, it shows only the visible area.
 */
async function captureImages(tab, options) {
  const images = {};
  if (options.includeScreenshot && tab.active) {
    try {
      images.screenshot = await captureByScrolling(tab);
    } catch (error) {
      console.warn('[website-keeper] scrolling screenshot failed, using the debugger:', error);
    }
  }
  const debuggerScreenshot = options.includeScreenshot && !images.screenshot;
  if (debuggerScreenshot || options.includePdf) {
    try {
      Object.assign(images, await captureWithDebugger(tab, { includeScreenshot: debuggerScreenshot, includePdf: options.includePdf }));
    } catch (error) {
      // For example when another debugger refuses to share the tab.
      console.warn('[website-keeper] debugger capture failed:', error);
    }
  }
  // captureVisibleTab photographs whichever tab is in front, so only use it when that is still this
  // tab: scrolling may have failed because the user switched tabs.
  if (options.includeScreenshot && !images.screenshot && (await isStillInFront(tab))) {
    try {
      const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      if (await isStillInFront(tab)) images.screenshot = shot;
    } catch (error) {
      console.warn('[website-keeper] screenshot skipped:', error);
    }
  }
  return images;
}

let offscreenReady = null;

/** Create the offscreen page once, even when two keeps start at the same moment. */
function ensureOffscreenDocument() {
  if (!offscreenReady) {
    offscreenReady = (async () => {
      if (await chrome.offscreen.hasDocument()) return;
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_PAGE,
        reasons: ['BLOBS'],
        justification: 'Create blob URLs so captured page files can be saved to Downloads.'
      });
    })().finally(() => {
      offscreenReady = null;
    });
  }
  return offscreenReady;
}

function askOffscreen(message) {
  return chrome.runtime.sendMessage({ ...message, target: 'offscreen' });
}

/** Downloads that have started but not finished, by download id. */
const pendingDownloads = new Map();

function settleDownload(downloadId, state) {
  const pending = pendingDownloads.get(downloadId);
  if (!pending || state === 'in_progress') return;
  pendingDownloads.delete(downloadId);
  clearTimeout(pending.timer);
  if (state === 'complete') pending.resolve(downloadId);
  else pending.reject(new Error(`Download of ${pending.filename} did not finish (${state}).`));
}

chrome.downloads.onChanged.addListener((delta) => {
  if (delta.state) settleDownload(delta.id, delta.state.current);
});

/** Start one download and resolve when it has finished writing. */
function downloadFile(url, filename) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download({ url, filename, conflictAction: 'overwrite', saveAs: false }, (downloadId) => {
      if (chrome.runtime.lastError || downloadId === undefined) {
        reject(new Error(chrome.runtime.lastError ? chrome.runtime.lastError.message : 'Download did not start.'));
        return;
      }
      const timer = setTimeout(() => settleDownload(downloadId, 'timed out'), DOWNLOAD_TIMEOUT_MS);
      pendingDownloads.set(downloadId, { resolve, reject, timer, filename });
      // A small file can finish before the change event is delivered, so also ask for its state now.
      chrome.downloads.search({ id: downloadId }, (items) => {
        if (items && items[0]) settleDownload(downloadId, items[0].state);
      });
    });
  });
}

/** Download `files` (as produced by KeeperLayout.bundleFiles) into `directory` under Downloads. */
async function saveFiles(directory, files) {
  await ensureOffscreenDocument();
  const reply = await askOffscreen({ type: 'create-urls', files });
  if (!reply || !reply.ok) throw new Error((reply && reply.error) || 'Could not prepare the files.');
  try {
    for (let index = 0; index < files.length; index += 1) {
      await downloadFile(reply.urls[index], `${directory}/${files[index].name}`);
    }
  } finally {
    await askOffscreen({ type: 'revoke-urls', urls: reply.urls });
  }
  return { directory, files: files.map((file) => file.name) };
}

function saveBundle(bundle, options) {
  return saveFiles(`${options.folder}/${KeeperLayout.pageDir(bundle.meta.url)}`, KeeperLayout.bundleFiles(bundle));
}

function setBadge(text, color) {
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
}

/** Show a result on the toolbar icon for a moment, then go back to the recording mark or nothing. */
function showBadge(text, color) {
  setBadge(text, color);
  setTimeout(async () => {
    if (await getRecording()) setBadge('REC', '#cf222e');
    else chrome.action.setBadgeText({ text: '' });
  }, BADGE_CLEAR_MS);
}

async function keepTab(tabId) {
  const options = await loadOptions();
  const tab = await chrome.tabs.get(tabId);
  const bundle = await captureTab(tab, options);
  const saved = await saveBundle(bundle, options);
  return { ...saved, title: bundle.meta.title, approxTokens: bundle.meta.stats.approxTokens };
}

async function markdownForTab(tabId) {
  const options = await loadOptions();
  const tab = await chrome.tabs.get(tabId);
  const bundle = await captureTab(tab, { ...options, includeHtml: false, includeElements: false, includeScreenshot: false, includePdf: false });
  const pageFile = KeeperLayout.bundleFiles(bundle).find((file) => file.name === 'page.md');
  return { markdown: pageFile.text, approxTokens: bundle.meta.stats.approxTokens };
}

const HANDLERS = {
  keep: keepTab,
  markdown: markdownForTab,
  'record-start': (tabId) => enqueue(() => startRecording(tabId)),
  'record-stop': () => enqueue(() => stopRecording()),
  'record-status': () => recordingStatus(),
  'batch-start': (tabId, message, sender) => KeeperBatchRunner.start(message, sender),
  'batch-pause': () => KeeperBatchRunner.pause(),
  'batch-resume': () => KeeperBatchRunner.resume(),
  'batch-cancel': () => KeeperBatchRunner.cancel(),
  'batch-retry': () => KeeperBatchRunner.retry(),
  'batch-clear': () => KeeperBatchRunner.clear(),
  'batch-status': () => KeeperBatchRunner.status()
};
const NEEDS_TAB = ['keep', 'markdown', 'record-start'];

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only the extension's own pages (the popup) may ask for work, never a script running in a web page.
  const fromExtensionPage = sender.id === chrome.runtime.id && String(sender.url || '').startsWith(chrome.runtime.getURL(''));
  if (!fromExtensionPage || !message || message.target === 'offscreen') return false;
  const handler = HANDLERS[message.type];
  if (!handler || (NEEDS_TAB.includes(message.type) && !Number.isInteger(message.tabId))) return false;
  handler(message.tabId, message, sender)
    .then((result) => {
      if (message.type === 'keep') showBadge('OK', '#1a7f37');
      sendResponse({ ok: true, ...result });
    })
    .catch((error) => {
      console.error('[website-keeper]', error);
      if (!message.type.startsWith('batch-')) showBadge('!', '#cf222e');
      sendResponse({ ok: false, error: error.message });
    });
  return true;
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'keep-page') return;
  try {
    const active = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    await keepTab(active.id);
    showBadge('OK', '#1a7f37');
  } catch (error) {
    console.error('[website-keeper]', error);
    showBadge('!', '#cf222e');
  }
});

// Loaded last: the recorder and the batch runner use the helpers above.
importScripts('recorder.js', 'batch-runner.js');
