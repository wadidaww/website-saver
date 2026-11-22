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
 * Loads the real extension in Chromium. A toolbar click (which grants activeTab) cannot be automated,
 * so the test copy of the manifest gets host access instead.
 */
function prepareExtensionCopy(workDir, name = 'extension', extraPermissions = []) {
  const target = path.join(workDir, name);
  fs.cpSync(EXTENSION_SOURCE, target, { recursive: true });
  const manifestFile = path.join(target, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  fs.writeFileSync(
    manifestFile,
    JSON.stringify({ ...manifest, permissions: [...manifest.permissions, ...extraPermissions], host_permissions: ['<all_urls>'] })
  );
  return target;
}

let server;
let workDir;
let context;
let extensionId;

test.before(async () => {
  server = await startServer();
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-ext-'));
  const extensionDir = prepareExtensionCopy(workDir);
  context = await chromium.launchPersistentContext(path.join(workDir, 'profile'), {
    channel: 'chromium',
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

async function openPopupFor(pageUrl) {
  const page = await context.newPage();
  await page.goto(pageUrl);
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const tabId = await popup.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, pageUrl);
  return { page, popup, tabId };
}

test('the extension keeps a page: every file is downloaded into the site folder', async () => {
  const { page, popup, tabId } = await openPopupFor(`${server.url}/docs/guide`);
  await page.bringToFront();

  const reply = await popup.evaluate((id) => chrome.runtime.sendMessage({ type: 'keep', tabId: id }), tabId);

  assert.equal(reply.ok, true, reply.error);
  assert.match(reply.directory, /^website-keeper\/127\.0\.0\.1_\d+\/docs__guide$/);
  assert.deepEqual(reply.files, ['page.md', 'meta.json', 'page.html', 'elements.json', 'screenshot.png']);

  const downloads = await popup.evaluate(() => chrome.downloads.search({}));
  assert.equal(downloads.length, 5);
  assert.ok(downloads.every((item) => item.state === 'complete'));
  // Playwright redirects downloads to temp files with random names, so the files are recognised by content.
  // The folder and file names Chrome is asked to use are covered by the reply assertions above.
  const contents = downloads.map((item) => fs.readFileSync(item.filename));
  const markdown = contents.map(String).find((text) => text.startsWith('---\ntitle: "Keeping Guide"'));
  assert.match(markdown, /# Keeping Guide/);
  const meta = contents.map(String).find((text) => text.includes('"capturedAt"'));
  assert.equal(JSON.parse(meta).tool.source, 'extension');
  assert.ok(contents.some((buffer) => buffer.subarray(1, 4).toString() === 'PNG'), 'screenshot is a PNG');
  assert.ok(contents.map(String).some((text) => text.startsWith('<!DOCTYPE html>')), 'page.html is saved');
});

test('the extension returns Markdown for the copy button', async () => {
  const { popup, tabId } = await openPopupFor(`${server.url}/app`);

  const reply = await popup.evaluate((id) => chrome.runtime.sendMessage({ type: 'markdown', tabId: id }), tabId);

  assert.equal(reply.ok, true, reply.error);
  assert.match(reply.markdown, /# Sign in/);
});

test('the extension explains why browser pages cannot be kept', async () => {
  const { popup } = await openPopupFor(`${server.url}/`);
  const ownTabId = await popup.evaluate(async () => (await chrome.tabs.getCurrent()).id);

  const reply = await popup.evaluate((id) => chrome.runtime.sendMessage({ type: 'keep', tabId: id }), ownTabId);

  assert.deepEqual(reply, { ok: false, error: 'Only regular http and https pages can be kept.' });
});

test('popup options are remembered', async () => {
  const { popup } = await openPopupFor(`${server.url}/`);
  await popup.uncheck('#includeScreenshot');
  await popup.selectOption('#content', 'full');
  await popup.reload();

  assert.equal(await popup.isChecked('#includeScreenshot'), false);
  assert.equal(await popup.inputValue('#content'), 'full');
});

test('without the whole-page permission the screenshot is the visible area and no PDF is made', async () => {
  const { page, popup, tabId } = await openPopupFor(`${server.url}/tall`);
  await popup.evaluate(() => chrome.storage.local.set({ includeScreenshot: true, includePdf: true }));
  await page.bringToFront();

  const reply = await popup.evaluate((id) => chrome.runtime.sendMessage({ type: 'keep', tabId: id }), tabId);

  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(reply.files, ['page.md', 'meta.json', 'page.html', 'elements.json', 'screenshot.png']);
});

test('with the whole-page permission the extension saves a full-height screenshot and a PDF', async (t) => {
  const extensionDir = prepareExtensionCopy(workDir, 'extension-whole', ['debugger']);
  const whole = await chromium.launchPersistentContext(path.join(workDir, 'profile-whole'), {
    channel: 'chromium',
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`]
  });
  t.after(() => whole.close());
  const worker = whole.serviceWorkers()[0] || (await whole.waitForEvent('serviceworker'));
  const page = await whole.newPage();
  await page.goto(`${server.url}/tall`);
  const popup = await whole.newPage();
  await popup.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html`);
  await popup.check('#includePdf');
  const tabId = await popup.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, `${server.url}/tall`);

  // The popup tab is in front: a whole-page capture does not need the page to be visible.
  const reply = await popup.evaluate((id) => chrome.runtime.sendMessage({ type: 'keep', tabId: id }), tabId);

  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(reply.files, ['page.md', 'meta.json', 'page.html', 'elements.json', 'screenshot.png', 'page.pdf']);
  const downloads = await popup.evaluate(() => chrome.downloads.search({}));
  const contents = downloads.map((item) => fs.readFileSync(item.filename));
  const png = contents.find((buffer) => buffer.subarray(1, 4).toString() === 'PNG');
  assert.ok(png.readUInt32BE(20) >= 3000, `screenshot covers the whole page, got ${png.readUInt32BE(20)}px`);
  assert.ok(contents.some((buffer) => buffer.subarray(0, 5).toString() === '%PDF-'), 'page.pdf is a PDF');
  assert.equal(await page.evaluate(() => window.scrollY), 0, 'the live page was not scrolled');
});

