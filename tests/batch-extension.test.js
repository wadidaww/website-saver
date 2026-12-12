'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { startServer } = require('./helpers/server');

const EXTENSION_SOURCE = path.resolve(__dirname, '../extension');

/**
 * Loads the real extension in Chromium. Chrome's permission question cannot be automated, so the
 * test copy of the manifest already has what a "yes" would give: access to the fixture server
 * under two of its names (127.0.0.1 and localhost, two sites to the browser), and to no other.
 */
function prepareExtensionCopy(workDir) {
  const target = path.join(workDir, 'extension');
  fs.cpSync(EXTENSION_SOURCE, target, { recursive: true });
  const manifestFile = path.join(target, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  fs.writeFileSync(manifestFile, JSON.stringify({ ...manifest, host_permissions: ['*://127.0.0.1/*', '*://localhost/*'] }));
  return target;
}

let server;
let workDir;
let context;
let extensionId;

test.before(async () => {
  server = await startServer({ twin: true });
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-batch-'));
  const extensionDir = prepareExtensionCopy(workDir);
  context = await chromium.launchPersistentContext(path.join(workDir, 'profile'), {
    channel: 'chromium',
    viewport: null,
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`]
  });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  extensionId = new URL(worker.url()).host;
});

test.after(async () => {
  await context.close();
  await server.close();
  fs.rmSync(workDir, { recursive: true, force: true });
});

const send = (page, message) => page.evaluate((body) => chrome.runtime.sendMessage(body), message);

async function openBatchPage(settings = {}, includeScreenshot = true) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/batch.html`);
  await send(page, { type: 'batch-cancel' });
  await send(page, { type: 'batch-clear' });
  await page.evaluate((options) => chrome.storage.local.set(options), {
    includeScreenshot,
    includePdf: false,
    batchSettings: {
      retries: 1,
      pauseSeconds: 0,
      ...settings
    }
  });
  await page.reload();
  return page;
}

async function keepList(page, paths) {
  await page.fill('#links', paths.map((item) => `${server.url}${item}`).join('\n'));
  await page.click('#start');
}

async function finished(page) {
  await page.waitForFunction(() => /^(Finished|Cancelled)/.test(document.getElementById('headline').textContent), null, { timeout: 90000 });
  return (await send(page, { type: 'batch-status' })).batch;
}

/** The text of every file downloaded so far. Playwright gives downloads random names, so files are found by content. */
async function downloadedTexts(page) {
  const downloads = await page.evaluate(() => chrome.downloads.search({}));
  return downloads.filter((item) => item.state === 'complete').map((item) => fs.readFileSync(item.filename, 'utf8'));
}

test('a list is kept link by link: slow apps, lazy content, redirects, retries and dead links', async () => {
  const page = await openBatchPage();
  const tabsBefore = context.pages().length;

  await keepList(page, ['/slow-app', '/lazy', '/old', '/missing', '/flaky']);
  const batch = await finished(page);

  assert.deepEqual(
    batch.items.map((item) => item.status),
    ['kept', 'kept', 'kept', 'failed', 'kept'],
    JSON.stringify(batch.items.map((item) => item.detail))
  );
  const [slowApp, lazy, redirected, missing, flaky] = batch.items;
  assert.equal(slowApp.title, 'Slow App');
  assert.match(slowApp.detail, /^Saved 5 files to Downloads\/website-keeper\/127\.0\.0\.1_\d+\/slow-app$/, 'the screenshot is among the files');
  assert.deepEqual(slowApp.warnings, []);
  assert.match(redirected.directory, /docs__guide$/, 'a redirected link is kept under the address it led to');
  assert.equal(missing.detail, 'The site answered with error 404.');
  assert.equal(missing.attempts, 1, 'a page that does not exist is not tried again');
  assert.equal(flaky.attempts, 2, 'a server error is tried again');
  assert.equal(batch.status, 'done');

  const texts = await downloadedTexts(page);
  const slowAppMarkdown = texts.find((text) => text.startsWith('---\ntitle: "Slow App"'));
  assert.match(slowAppMarkdown, /SLOW ANSWER ARRIVED/, 'the page was kept after its late content was drawn, not at the load event');
  const lazyMarkdown = texts.find((text) => text.startsWith('---\ntitle: "Lazy Page"'));
  assert.match(lazyMarkdown, /LAZY SECTION: SLOW ANSWER ARRIVED/, 'content that loads on scrolling was loaded first');
  assert.deepEqual(lazy.warnings, []);

  assert.equal(context.pages().length, tabsBefore, 'every tab that was opened is closed again');
  assert.match(await page.textContent('#headline'), /^Finished: 4 of 5 kept, 1 failed$/);
  assert.equal(await page.locator('#items .item.failed .detail').first().textContent(), 'The site answered with error 404.');
  assert.equal(await page.isVisible('#retry'), true);
});

test('a page that never settles is kept with a warning when the longest wait runs out, or failed if asked', async () => {
  const page = await openBatchPage({ maxWaitSeconds: 5, onTimeout: 'keep', retries: 0 }, false);
  await keepList(page, ['/restless', '/carousel']);
  const batch = await finished(page);

  const [restless, carousel] = batch.items;
  assert.equal(restless.status, 'kept');
  assert.match(restless.warnings.join(' '), /Kept after waiting [56] s, while /);
  assert.equal(carousel.status, 'kept');
  assert.deepEqual(carousel.warnings, [], 'a carousel changes in place and does not count as loading');
  assert.match(await page.textContent('#headline'), /1 with a warning/);

  await page.click('#clear');
  await page.click('#settings summary');
  await page.selectOption('#onTimeout', 'fail');
  await keepList(page, ['/restless']);
  const strict = await finished(page);

  assert.equal(strict.items[0].status, 'failed');
  assert.match(strict.items[0].detail, /^Still not loaded after [56] s: /);
});

test('a list can be paused, resumed and cancelled, and cancelled links tried again', async () => {
  const page = await openBatchPage();
  await keepList(page, ['/slow-app', '/docs/guide', '/docs/deep', '/app']);

  await page.click('#pause');
  await page.waitForFunction(() => document.querySelector('#items .item.kept'));
  // The page in hand is finished, and nothing else starts.
  await page.waitForTimeout(1500);
  let { batch } = await send(page, { type: 'batch-status' });
  assert.equal(batch.status, 'paused');
  assert.deepEqual(batch.items.map((item) => item.status), ['kept', 'pending', 'pending', 'pending']);

  await page.click('#resume');
  await page.waitForFunction(() => document.querySelectorAll('#items .item.kept').length >= 2);
  await page.click('#cancel');
  batch = await finished(page);
  assert.equal(batch.status, 'cancelled');
  const cancelled = batch.items.filter((item) => item.status === 'cancelled').length;
  assert.ok(cancelled >= 1, 'links not reached are marked as cancelled');
  // The link in hand when Cancel was pressed must not be left looking busy by a late update.
  await page.waitForTimeout(1500);
  batch = (await send(page, { type: 'batch-status' })).batch;
  assert.ok(batch.items.every((item) => ['kept', 'failed', 'cancelled'].includes(item.status)), JSON.stringify(batch.items.map((item) => item.status)));

  await page.click('#retry');
  batch = await finished(page);
  assert.deepEqual(batch.items.map((item) => item.status), ['kept', 'kept', 'kept', 'kept']);
});

test('a link to a site that was not allowed, or that leads to one, fails with the reason', async () => {
  const page = await openBatchPage();
  const urls = [`${server.twinUrl}/docs/guide`, `${server.url}/far-away`];

  await send(page, { type: 'batch-start', urls, settings: { retries: 2, pauseSeconds: 0 } });
  const batch = await finished(page);

  assert.deepEqual(batch.items.map((item) => item.status), ['failed', 'failed']);
  assert.equal(batch.items[0].detail, 'The extension was not given access to this site.');
  assert.match(batch.items[1].detail, /^This link did not open a page that can be kept\./);
  assert.equal(batch.items[1].attempts, 1);
});

test('a link that leads to another allowed site is not kept under its name, unless every site was asked for', async () => {
  const page = await openBatchPage();
  const before = (await page.evaluate(() => chrome.downloads.search({}))).length;

  await send(page, { type: 'batch-start', urls: [`${server.url}/away`], settings: { retries: 2, pauseSeconds: 0 } });
  const strict = await finished(page);

  assert.equal(strict.items[0].status, 'failed');
  assert.equal(strict.items[0].detail, 'This link led to another site (localhost), so it was not kept. Add that address to the list instead.');
  assert.equal(strict.items[0].attempts, 1);
  assert.equal((await page.evaluate(() => chrome.downloads.search({}))).length, before, 'nothing of the other site was saved');

  await send(page, { type: 'batch-clear' });
  await send(page, { type: 'batch-start', urls: [`${server.url}/away`], settings: { allSites: true, pauseSeconds: 0 } });
  const open = await finished(page);

  assert.equal(open.items[0].status, 'kept');
  assert.deepEqual(open.items[0].warnings, ['This link led to another site: localhost.']);
});

test('beacons that fire for ever do not keep a page from counting as loaded', async () => {
  const page = await openBatchPage({}, false);
  await keepList(page, ['/beacon']);
  const batch = await finished(page);

  assert.equal(batch.items[0].status, 'kept');
  assert.deepEqual(batch.items[0].warnings, []);
  assert.ok(batch.items[0].waitedMs < 15000, `waited ${batch.items[0].waitedMs} ms`);
});

test('a page that blocks itself with a dialog fails instead of holding up the list', async () => {
  const page = await openBatchPage({ retries: 0 });
  // Playwright closes dialogs nobody listens for. Listening and doing nothing leaves it open, as for a user who is away.
  const leaveOpen = (opened) => opened.on('dialog', () => {});
  context.on('page', leaveOpen);
  await keepList(page, ['/alert', '/docs/deep']);
  const batch = await finished(page);
  context.off('page', leaveOpen);

  assert.deepEqual(batch.items.map((item) => item.status), ['failed', 'kept']);
  assert.equal(batch.items[0].detail, 'The page stopped answering. It may be showing a dialog.');
});

test('a second list cannot start while one is running, and odd input is refused', async () => {
  const page = await openBatchPage();
  await keepList(page, ['/slow-app']);

  const second = await send(page, { type: 'batch-start', urls: [`${server.url}/app`], settings: {} });
  assert.deepEqual(second, { ok: false, error: 'A list is already being kept. Cancel it before starting another.' });
  await finished(page);
  await page.click('#clear');

  const empty = await send(page, { type: 'batch-start', urls: ['javascript:alert(1)', 'chrome://settings'], settings: {} });
  assert.deepEqual(empty, { ok: false, error: 'The list has no links that can be kept.' });
});

test('the list page counts the links as they are pasted and remembers its settings', async () => {
  const page = await openBatchPage();

  assert.equal(await page.isDisabled('#start'), true);
  await page.fill('#links', 'https://example.com/a\nhttps://example.com/a\nnot a link\nexample.org/b');
  assert.equal(await page.textContent('#found'), '2 links found, 1 repeated, 1 line without a link');
  assert.equal(await page.isDisabled('#start'), false);

  await page.click('#settings summary');
  await page.fill('#maxWaitSeconds', '9999');
  await page.uncheck('#autoScroll');
  await page.reload();

  assert.equal(await page.inputValue('#maxWaitSeconds'), '600', 'a number out of range is brought back into range');
  assert.equal(await page.isChecked('#autoScroll'), false);
});

test('the popup opens the list page', async () => {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);

  const [opened] = await Promise.all([context.waitForEvent('page'), popup.click('#batch')]);
  await opened.waitForLoadState();

  assert.equal(opened.url(), `chrome-extension://${extensionId}/batch.html`);
  assert.equal(await opened.textContent('h1'), 'Keep a list of links');
});
