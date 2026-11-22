'use strict';
/* global importScripts, KeeperLayout, WebsiteKeeper */

importScripts('lib/layout.js');

const DEFAULT_OPTIONS = {
  folder: 'website-keeper',
  content: 'auto',
  includeHtml: true,
  includeElements: true,
  includeScreenshot: true
};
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
  // captureVisibleTab photographs whichever tab is in front, so only use it when that is this tab.
  // Take the address from the browser rather than from anything the page can influence.
  const bundle = { ...injection.result, meta: { ...injection.result.meta, url: KeeperLayout.redactUrl(tab.url) } };
  if (!options.includeScreenshot || !tab.active) return bundle;
  try {
    const screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    return { ...bundle, screenshot };
  } catch (error) {
    console.warn('[website-keeper] screenshot skipped:', error);
    return bundle;
  }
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

async function saveBundle(bundle, options) {
  const directory = `${options.folder}/${KeeperLayout.pageDir(bundle.meta.url)}`;
  const files = KeeperLayout.bundleFiles(bundle);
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

function showBadge(text, color) {
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
  setTimeout(() => chrome.action.setBadgeText({ text: '' }), BADGE_CLEAR_MS);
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
  const bundle = await captureTab(tab, { ...options, includeHtml: false, includeElements: false, includeScreenshot: false });
  const pageFile = KeeperLayout.bundleFiles(bundle).find((file) => file.name === 'page.md');
  return { markdown: pageFile.text, approxTokens: bundle.meta.stats.approxTokens };
}

const HANDLERS = { keep: keepTab, markdown: markdownForTab };

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !message || message.target === 'offscreen') return false;
  const handler = HANDLERS[message.type];
  if (!handler || !Number.isInteger(message.tabId)) return false;
  handler(message.tabId)
    .then((result) => {
      if (message.type === 'keep') showBadge('OK', '#1a7f37');
      sendResponse({ ok: true, ...result });
    })
    .catch((error) => {
      console.error('[website-keeper]', error);
      showBadge('!', '#cf222e');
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
