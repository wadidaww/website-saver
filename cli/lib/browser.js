'use strict';

const fs = require('node:fs');
const { redactUrl } = require('../../src/shared/layout');
const path = require('node:path');

const KEEPER_SCRIPT = path.resolve(__dirname, '../../dist/keeper.js');
const DEFAULT_TIMEOUT_MS = 30000;
const NETWORK_IDLE_TIMEOUT_MS = 8000;
const SCROLL_STEP_PAUSE_MS = 80;
const MAX_SCROLL_STEPS = 40;

/**
 * One self-contained expression that runs the capture script and returns its bundle.
 * Nothing is left on the page's globals, so the page cannot swap the script for its own.
 */
function captureExpression(captureOptions) {
  const script = fs.readFileSync(KEEPER_SCRIPT, 'utf8');
  return `(() => {\n${script}\nreturn WebsiteKeeper.capture(${JSON.stringify(captureOptions)});\n})()`;
}

/** Raised for pages that are reachable but are not something we can keep (wrong type, HTTP error). */
class SkipPageError extends Error {}

function loadPlaywright() {
  try {
    return require('playwright');
  } catch {
    throw new Error('Playwright is not installed. Run "npm install" and "npx playwright install chromium".');
  }
}

async function openBrowser(options = {}) {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ headless: !options.headed });
  const context = await browser.newContext({
    storageState: options.storageState || undefined,
    viewport: { width: 1280, height: 900 }
  });
  return { browser, context };
}

/** Scroll through the page once so lazy-loaded content appears, then return to the top. */
async function revealLazyContent(page) {
  await page.evaluate(
    async ({ pause, maxSteps }) => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      for (let step = 0; step < maxSteps; step += 1) {
        const before = window.scrollY;
        window.scrollBy(0, window.innerHeight);
        await sleep(pause);
        if (window.scrollY === before) break;
      }
      window.scrollTo(0, 0);
    },
    { pause: SCROLL_STEP_PAUSE_MS, maxSteps: MAX_SCROLL_STEPS }
  );
}

async function takeScreenshot(page) {
  try {
    return await page.screenshot({ fullPage: true, type: 'png' });
  } catch (error) {
    console.warn(`[keeper] full-page screenshot failed (${error.message}); using the visible area.`);
    return page.screenshot({ type: 'png' });
  }
}

/** The whole page as one PDF, laid out as on screen rather than with the site's print styles. */
async function printPdf(page) {
  try {
    await page.emulateMedia({ media: 'screen' });
    const pdf = await page.pdf({ printBackground: true, format: 'A4' });
    return `data:application/pdf;base64,${pdf.toString('base64')}`;
  } catch (error) {
    console.warn(`[keeper] PDF skipped (${error.message}). PDFs need the default headless browser.`);
    return null;
  }
}

/**
 * Load `url` in a fresh tab and capture it.
 * Returns the bundle described in docs/format.md.
 */
async function capturePage(context, url, options = {}) {
  const page = await context.newPage();
  try {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: options.timeout ?? DEFAULT_TIMEOUT_MS });
    if (response && response.status() >= 400) throw new SkipPageError(`HTTP ${response.status()}`);
    const contentType = response ? response.headers()['content-type'] || '' : '';
    if (contentType && !/html|xml/i.test(contentType)) throw new SkipPageError(`not an HTML page (${contentType})`);

    await page.waitForLoadState('networkidle', { timeout: NETWORK_IDLE_TIMEOUT_MS }).catch(() => {});
    await revealLazyContent(page);
    if (options.wait) await page.waitForTimeout(options.wait);

    const bundle = await page.evaluate(
      captureExpression({
        source: 'cli',
        content: options.content || 'auto',
        includeHtml: options.includeHtml !== false,
        includeElements: true
      })
    );
    // The script ran inside the page, so the page could have lied about its address. Use the browser's.
    const trusted = { ...bundle, meta: { ...bundle.meta, url: redactUrl(page.url()) } };
    const screenshot = options.includeScreenshot === false ? null : await takeScreenshot(page);
    const pdf = options.includePdf ? await printPdf(page) : null;
    return {
      ...trusted,
      ...(screenshot ? { screenshot: `data:image/png;base64,${screenshot.toString('base64')}` } : {}),
      ...(pdf ? { pdf } : {})
    };
  } finally {
    await page.close();
  }
}

module.exports = { openBrowser, capturePage, captureExpression, SkipPageError };
