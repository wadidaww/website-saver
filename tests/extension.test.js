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
function prepareExtensionCopy(workDir) {
  const target = path.join(workDir, 'extension');
  fs.cpSync(EXTENSION_SOURCE, target, { recursive: true });
  const manifestFile = path.join(target, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  fs.writeFileSync(manifestFile, JSON.stringify({ ...manifest, host_permissions: ['<all_urls>'] }));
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
    // Pages use the real window size, as in Chrome. An emulated viewport is taller than what
    // captureVisibleTab can photograph.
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

test('a tab that is not in front gets a full-height screenshot and a PDF through the debugger, without scrolling', async () => {
  const { page, popup, tabId } = await openPopupFor(`${server.url}/tall`);
  await popup.check('#includeScreenshot');
  await popup.check('#includePdf');
  const before = (await popup.evaluate(() => chrome.downloads.search({}))).map((item) => item.id);

  // The popup tab is in front: a whole-page capture does not need the page to be visible.
  const reply = await popup.evaluate((id) => chrome.runtime.sendMessage({ type: 'keep', tabId: id }), tabId);

  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(reply.files, ['page.md', 'meta.json', 'page.html', 'elements.json', 'screenshot.png', 'page.pdf']);
  const downloads = (await popup.evaluate(() => chrome.downloads.search({}))).filter((item) => !before.includes(item.id));
  const contents = downloads.map((item) => fs.readFileSync(item.filename));
  const png = contents.find((buffer) => buffer.subarray(1, 4).toString() === 'PNG');
  assert.ok(png.readUInt32BE(20) >= 3000, `screenshot covers the whole page, got ${png.readUInt32BE(20)}px`);
  assert.ok(contents.some((buffer) => buffer.subarray(0, 5).toString() === '%PDF-'), 'page.pdf is a PDF');
  assert.equal(await page.evaluate(() => window.scrollY), 0, 'the live page was not scrolled');
});

/** Rows of `png` (a buffer) whose pixel in column `x` is mostly the given colour, counted in the popup. */
function colourRows(popup, png, x) {
  return popup.evaluate(
    async ({ base64, column }) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(column, 0, 1, bitmap.height).data;
      const rows = { red: 0, green: 0, blue: 0, yellow: 0, other: 0, height: bitmap.height, width: bitmap.width, runs: [] };
      for (let row = 0; row < bitmap.height; row += 1) {
        const [r, g, b] = pixels.subarray(row * 4, row * 4 + 3);
        let colour = 'other';
        if (r > 200 && g > 200 && b < 60) colour = 'yellow';
        else if (r > 200 && g < 60 && b < 60) colour = 'red';
        else if (g > 200 && r < 60 && b < 60) colour = 'green';
        else if (b > 200 && r < 60 && g < 60) colour = 'blue';
        rows[colour] += 1;
        const last = rows.runs.at(-1);
        if (last && last.colour === colour) last.rows += 1;
        else rows.runs.push({ colour, from: row, rows: 1 });
      }
      return rows;
    },
    { base64: png.toString('base64'), column: x }
  );
}

test('the tab in front is scrolled top to bottom, joined into one screenshot and put back where it was', async () => {
  const { page, popup, tabId } = await openPopupFor(`${server.url}/scroll-page`);
  await popup.uncheck('#includePdf');
  await popup.check('#includeScreenshot');
  await page.bringToFront();
  await page.evaluate(() => window.scrollTo(0, 500));
  const before = (await popup.evaluate(() => chrome.downloads.search({}))).map((item) => item.id);

  const reply = await popup.evaluate((id) => chrome.runtime.sendMessage({ type: 'keep', tabId: id }), tabId);

  assert.equal(reply.ok, true, reply.error);
  assert.deepEqual(reply.files, ['page.md', 'meta.json', 'page.html', 'elements.json', 'screenshot.png']);
  const downloads = (await popup.evaluate(() => chrome.downloads.search({}))).filter((item) => !before.includes(item.id));
  const png = downloads.map((item) => fs.readFileSync(item.filename)).find((buffer) => buffer.subarray(1, 4).toString() === 'PNG');
  const ratio = await page.evaluate(() => window.devicePixelRatio);
  const rows = await colourRows(popup, png, 5);
  assert.ok(rows.height >= 3200 * ratio, `screenshot covers the whole page, got ${rows.height}px`);
  assert.ok(Math.abs(rows.red - 40 * ratio) <= 2 * ratio, `the fixed header appears once, got ${rows.red} red rows`);
  assert.ok(Math.abs(rows.green - 30 * ratio) <= 2 * ratio, `the sticky bar appears once, got ${rows.green} green rows`);
  const greenRun = rows.runs.findIndex((run) => run.colour === 'green');
  assert.equal(rows.runs[greenRun - 1].colour, 'other', 'the sticky bar stays where it sits, right under the heading');
  assert.ok(rows.blue >= 2900 * ratio, `the page body is all there, got ${rows.blue} blue rows in ${JSON.stringify(rows.runs)}`);
  assert.ok(rows.yellow > 0, 'content loaded by scrolling is in the screenshot');
  assert.equal(await page.evaluate(() => window.scrollY), 500, 'the page is back where the visitor left it');
  const styles = await page.evaluate(() => [...document.querySelectorAll('[style]')].map((element) => element.getAttribute('style')).join('|'));
  assert.ok(!/important/.test(styles), 'every style the capture changed is put back');
});

const send = (popup, message) => popup.evaluate((body) => chrome.runtime.sendMessage(body), message);

test('recording keeps the pages visited, the clicks and the page changes, but nothing that was typed', async () => {
  const { page, popup, tabId } = await openPopupFor(`${server.url}/shop`);
  const before = (await popup.evaluate(() => chrome.downloads.search({}))).map((item) => item.id);

  const started = await send(popup, { type: 'record-start', tabId });
  assert.equal(started.ok, true, started.error);
  assert.match(started.directory, /^website-keeper\/recordings\/\d{8}-\d{6}$/);
  assert.deepEqual(await send(popup, { type: 'record-start', tabId }), { ok: false, error: 'A recording is already running.' });

  await page.bringToFront();
  await page.click('#sort');
  await page.waitForSelector('#sort-menu');
  await page.waitForTimeout(1200);
  await page.fill('input[name="q"]', 'TYPED SECRET');
  await page.press('input[name="q"]', 'Enter');
  const [opened] = await Promise.all([context.waitForEvent('page'), page.click('#new-tab')]);
  await opened.waitForLoadState('load');
  await opened.waitForTimeout(1200);
  await opened.click('text=Deeper');
  await opened.waitForURL('**/docs/deeper');
  await opened.waitForTimeout(1200);

  // Keeping a page while it is being recorded shares the recorder's debugger session.
  const kept = await send(popup, { type: 'keep', tabId });
  assert.equal(kept.ok, true, kept.error);
  assert.ok(kept.files.includes('screenshot.png'));

  const stopped = await send(popup, { type: 'record-stop' });
  assert.equal(stopped.ok, true, stopped.error);
  assert.deepEqual(await send(popup, { type: 'record-status' }), { ok: true, recording: false });

  const downloads = (await popup.evaluate(() => chrome.downloads.search({}))).filter((item) => !before.includes(item.id));
  const texts = downloads.map((item) => fs.readFileSync(item.filename, 'utf8'));
  const recording = JSON.parse(texts.find((text) => text.includes('"website-keeper-recording/1"')));
  const steps = recording.steps.map((step) => [step.type, step.target ? step.target.selector : step.url && new URL(step.url).pathname]);
  assert.deepEqual(steps.filter(([type]) => type !== 'tab'), [
    ['start', '/shop'],
    ['click', '#sort'],
    ['change', '/shop'],
    ['enter', 'input[name="q"]'],
    ['input', 'input[name="q"]'],
    ['click', '#new-tab'],
    ['navigate', '/docs/deep'],
    ['click', 'body > main > a'],
    ['navigate', '/docs/deeper']
  ]);
  assert.ok(recording.steps.some((step) => step.type === 'tab'), 'the tab opened from the recorded tab joined the recording');
  const change = recording.steps.find((step) => step.type === 'change');
  assert.deepEqual(change.changes.appeared.map((item) => item.selector), ['#sort-menu']);
  assert.match(change.snapshot, /^steps\/\d{3}-127\.0\.0\.1_\d+--shop$/);
  assert.equal(recording.snapshots, 4);
  assert.equal(stopped.snapshots, 4);

  assert.ok(texts.some((text) => text.includes('id="sort-menu"') && text.startsWith('<!DOCTYPE html>')), 'the changed page was snapshotted');
  assert.ok(texts.some((text) => text.startsWith('# Recording ') && text.includes('Clicked button "Sort by"')), 'recording.md is written');
  assert.ok(!texts.some((text) => text.includes('TYPED SECRET')), 'typed text is in no saved text file');
  await opened.close();
});

test('recording follows new pages, hides searched words and ignores typing and scripted events', async () => {
  const { page, popup, tabId } = await openPopupFor(`${server.url}/search`);
  const before = (await popup.evaluate(() => chrome.downloads.search({}))).map((item) => item.id);
  const started = await send(popup, { type: 'record-start', tabId });
  assert.equal(started.ok, true, started.error);

  await page.bringToFront();
  await page.fill('input[name="q"]', 'TYPED QUERY');
  await page.press('input[name="q"]', 'Enter');
  await page.waitForURL('**/results?q=*');
  await page.waitForTimeout(1200);
  // Pages loaded during the recording report their changes too.
  await page.click('#more');
  await page.waitForSelector('#extra');
  await page.waitForTimeout(1200);
  // Typing into an editor changes its DOM, but that is the visitor's text, not a page change.
  await page.click('#editor');
  await page.keyboard.type('EDITOR TEXT');
  await page.waitForTimeout(1200);
  // Nobody touches this page: its scripted submits, clicks and changes are not steps.
  await page.goto(`${server.url}/forge`);
  await page.waitForTimeout(2500);

  const stopped = await send(popup, { type: 'record-stop' });
  assert.equal(stopped.ok, true, stopped.error);
  const downloads = (await popup.evaluate(() => chrome.downloads.search({}))).filter((item) => !before.includes(item.id));
  const texts = downloads.filter((item) => !item.filename.endsWith('.png')).map((item) => fs.readFileSync(item.filename, 'utf8'));
  const recording = JSON.parse(texts.find((text) => text.includes('"website-keeper-recording/1"')));
  const steps = recording.steps.map((step) => [step.type, new URL(step.url).pathname]);

  assert.ok(steps.some(([type, where]) => type === 'enter' && where === '/search'));
  const results = recording.steps.find((step) => step.type === 'navigate' && step.url.includes('/results'));
  assert.match(results.url, /\?q=REDACTED$/);
  const change = recording.steps.find((step) => step.type === 'change');
  assert.ok(change, `a change step after navigating, got ${JSON.stringify(steps)}`);
  assert.deepEqual(change.changes.appeared.map((item) => item.selector), ['#extra']);
  assert.ok(change.snapshot, 'the change was snapshotted');
  assert.equal(recording.steps.filter((step) => step.type === 'change').length, 1, 'typing in the editor made no change step');
  assert.deepEqual(
    steps.filter(([, where]) => where === '/forge'),
    [['navigate', '/forge']],
    'scripted submits, clicks and changes are not recorded'
  );
  for (const text of texts) {
    assert.ok(!/TYPED(\+|%20| )QUERY/.test(text) && !text.includes('EDITOR TEXT'), 'searched words and typed text are in no saved file');
  }
  assert.ok(texts.some((text) => text.includes('/results?q=REDACTED#top')), 'links to the page itself are hidden too');
});

test('stopping without a recording is an error, not a crash', async () => {
  const { popup } = await openPopupFor(`${server.url}/`);

  assert.deepEqual(await send(popup, { type: 'record-stop' }), { ok: false, error: 'No recording is running.' });
});

test('the popup Record button explains why a browser page cannot be recorded', async () => {
  const { popup } = await openPopupFor(`${server.url}/`);
  // Opened as a tab, the popup itself is the active tab, which cannot be recorded: the error is shown.
  await popup.click('#record');
  await popup.waitForFunction(() => document.getElementById('status').textContent.length > 12);

  assert.equal(await popup.textContent('#record'), 'Record');
  assert.equal(await popup.textContent('#status'), 'Only regular http and https pages can be recorded.');
  assert.deepEqual(await send(popup, { type: 'record-status' }), { ok: true, recording: false });
});

test('the shipped manifest asks only for permissions Chrome accepts', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION_SOURCE, 'manifest.json'), 'utf8'));

  assert.ok(manifest.permissions.includes('debugger'), 'whole-page capture needs the debugger permission');
  // Chrome refuses to grant "debugger" at runtime, so it must never be listed as optional.
  assert.ok(!(manifest.optional_permissions || []).includes('debugger'));
  // Chrome refuses to load an extension whose description is longer than 132 characters.
  assert.ok(manifest.description.length <= 132, `description is ${manifest.description.length} characters`);
});
