/* global KeeperStitch */

/**
 * Whole-page screenshot made the way a person would: go to the top of the page, photograph what is
 * on screen, scroll down one screen, photograph again, and so on to the bottom. The photos are
 * joined into one image and the page goes back to where the visitor left it.
 *
 * Scrolling the real page also loads lazy images on the way, which a debugger capture misses.
 * After the first photo, fixed elements (headers, cookie bars, chat buttons) are hidden and sticky
 * ones are held in their place in the page, so they appear once instead of on every screen.
 */

// Wrapped so its names cannot clash with the other scripts the service worker loads.
(() => {
'use strict';

// Chrome allows two captureVisibleTab calls per second for each extension.
const CAPTURE_INTERVAL_MS = 550;
const RATE_LIMIT_RETRY_MS = 1000;
const RATE_LIMIT_RETRIES = 3;
// Time for the page to paint and for lazy images to start loading after a scroll.
const SCROLL_SETTLE_MS = 150;
const CAPTURE_TIMEOUT_MS = 10000;

/** Runs in the page (isolated world). Remembers how the page looked so it can be put back. */
function shotBegin() {
  // Another keep of this tab is under way: its changed styles must not be taken for the page's own.
  if (globalThis.__websiteKeeperShot) throw new Error('A screenshot of this tab is already being taken.');
  const root = document.documentElement;
  const state = {
    x: window.scrollX,
    y: window.scrollY,
    styles: [],
    touched: new Set()
  };
  const keep = (element, property, value) => {
    state.styles.push({
      element,
      property,
      value: element.style.getPropertyValue(property),
      priority: element.style.getPropertyPriority(property)
    });
    element.style.setProperty(property, value, 'important');
  };
  state.keep = keep;
  // Jump straight to each position instead of gliding there.
  keep(root, 'scroll-behavior', 'auto');
  if (document.body) keep(document.body, 'scroll-behavior', 'auto');
  // Sticky elements behave like relatively positioned ones while not stuck, so this keeps the layout
  // and shows them once, where they sit in the page.
  for (const element of document.querySelectorAll('*')) {
    if (getComputedStyle(element).position === 'sticky') {
      keep(element, 'position', 'relative');
      // Insets move a relatively positioned element, so clear them to leave it where it sits.
      for (const side of ['top', 'right', 'bottom', 'left']) keep(element, side, 'auto');
      state.touched.add(element);
    }
  }
  globalThis.__websiteKeeperShot = state;
  return { innerWidth: window.innerWidth, clientWidth: root.clientWidth };
}

/** Runs in the page. Scrolls to `top`, optionally hides fixed elements, and waits for a paint. */
function shotScroll(top, hideFixed, settleMs) {
  const state = globalThis.__websiteKeeperShot;
  if (!state) throw new Error('Screenshot state lost.');
  if (hideFixed) {
    for (const element of document.querySelectorAll('*')) {
      if (state.touched.has(element)) continue;
      const position = getComputedStyle(element).position;
      if (position === 'fixed' || position === 'sticky') {
        state.keep(element, 'opacity', '0');
        state.touched.add(element);
      }
    }
  }
  window.scrollTo({ left: 0, top, behavior: 'instant' });
  return new Promise((resolve) => {
    let done = false;
    const report = () => {
      if (done) return;
      done = true;
      const root = document.scrollingElement || document.documentElement;
      // clientHeight leaves out a horizontal scroll bar, which must not be stitched into every screen.
      const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
      resolve({ y: window.scrollY, viewportHeight, scrollHeight: root.scrollHeight });
    };
    // Two animation frames mean the new position has been painted. A tab Chrome is not painting
    // never runs them, so a timer answers anyway.
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(report, settleMs)));
    setTimeout(report, settleMs * 4);
  });
}

/** Runs in the page. Where it is scrolled to now. */
function shotPosition() {
  return window.scrollY;
}

/** Runs in the page. Puts every style back and returns to where the visitor was. */
function shotEnd() {
  const state = globalThis.__websiteKeeperShot;
  if (!state) return;
  delete globalThis.__websiteKeeperShot;
  for (const saved of state.styles.reverse()) {
    if (saved.value) saved.element.style.setProperty(saved.property, saved.value, saved.priority);
    else saved.element.style.removeProperty(saved.property);
  }
  window.scrollTo({ left: state.x, top: state.y, behavior: 'instant' });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('The browser did not take the photo in time.')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function runInPage(tabId, func, args = []) {
  const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  if (!injection) throw new Error('The page did not answer.');
  return injection.result;
}

/** The photo must be of this tab: captureVisibleTab photographs whatever is in front. */
async function assertStillInFront(tab) {
  const current = await chrome.tabs.get(tab.id);
  if (!current.active || current.windowId !== tab.windowId || current.url !== tab.url) {
    throw new Error('The tab was left while the screenshot was being taken.');
  }
}

let lastCaptureAt = 0;

async function photographVisibleArea(tab) {
  for (let attempt = 0; ; attempt += 1) {
    await wait(Math.max(0, lastCaptureAt + CAPTURE_INTERVAL_MS - Date.now()));
    await assertStillInFront(tab);
    lastCaptureAt = Date.now();
    try {
      const dataUrl = await withTimeout(chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }), CAPTURE_TIMEOUT_MS);
      await assertStillInFront(tab);
      return dataUrl;
    } catch (error) {
      if (!/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/.test(error.message) || attempt >= RATE_LIMIT_RETRIES) throw error;
      await wait(RATE_LIMIT_RETRY_MS);
    }
  }
}

async function decodeImage(dataUrl) {
  const response = await fetch(dataUrl);
  return createImageBitmap(await response.blob());
}

function bytesToBase64(bytes) {
  const CHUNK = 0x8000;
  let binary = '';
  for (let index = 0; index < bytes.length; index += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + CHUNK));
  }
  return btoa(binary);
}

/** Join the photos into one PNG data URL, decoding one photo at a time to save memory. */
async function stitchFrames(frames, viewport) {
  const plan = KeeperStitch.stitchPlan(frames, viewport);
  const canvas = new OffscreenCanvas(plan.width, plan.height);
  const context = canvas.getContext('2d');
  for (const draw of plan.draws) {
    const bitmap = await decodeImage(frames[draw.index].dataUrl);
    try {
      context.drawImage(bitmap, draw.sx, draw.sy, draw.sw, draw.sh, draw.dx, draw.dy, draw.sw, draw.sh);
    } finally {
      bitmap.close();
    }
  }
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return `data:image/png;base64,${bytesToBase64(new Uint8Array(await blob.arrayBuffer()))}`;
}

/**
 * Scroll the tab from top to bottom, photograph each screen and return one PNG data URL of the
 * whole page. The tab must be the one in front of its window for the whole capture.
 */
async function captureByScrolling(tab) {
  await assertStillInFront(tab);
  const viewport = await runInPage(tab.id, shotBegin);
  try {
    const frames = [];
    let view = await runInPage(tab.id, shotScroll, [0, false, SCROLL_SETTLE_MS]);
    for (;;) {
      const dataUrl = await photographVisibleArea(tab);
      if (!frames.length) {
        const first = await decodeImage(dataUrl);
        viewport.frameWidth = first.width;
        viewport.frameHeight = first.height;
        first.close();
      }
      // A page that moved itself while the photo was taken would leave a seam in the image.
      if ((await runInPage(tab.id, shotPosition)) !== view.y) throw new Error('The page scrolled by itself during the screenshot.');
      const scale = viewport.frameWidth / viewport.innerWidth;
      const height = Math.min(viewport.frameHeight, Math.round(view.viewportHeight * scale));
      frames.push({ y: view.y, width: viewport.frameWidth, height, dataUrl });
      const maxHeight = KeeperStitch.maxImageHeight(Math.round(viewport.clientWidth * scale));
      const top = KeeperStitch.nextScrollTop(view, scale, frames.length, maxHeight);
      if (top === null) break;
      const next = await runInPage(tab.id, shotScroll, [top, true, SCROLL_SETTLE_MS]);
      // The page would not scroll on although it is not at the bottom: let the debugger try instead
      // of saving part of the page.
      if (next.y <= view.y) throw new Error('The page would not scroll to its end.');
      view = next;
    }
    return await stitchFrames(frames, viewport);
  } finally {
    await runInPage(tab.id, shotEnd).catch(() => {});
  }
}

globalThis.captureByScrolling = captureByScrolling;
})();
