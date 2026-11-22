'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { openBrowser } = require('../cli/lib/browser');
const { startServer } = require('./helpers/server');
const layout = require('../src/shared/layout');

const USERSCRIPT = fs.readFileSync(path.resolve(__dirname, '../userscript/website-keeper.user.js'), 'utf8');

let server;
let browser;
let page;

test.before(async () => {
  server = await startServer();
  let context;
  ({ browser, context } = await openBrowser());
  page = await context.newPage();
  await page.goto(`${server.url}/docs/guide`);
  // Stand-ins for the functions Tampermonkey provides.
  await page.evaluate((source) => {
    window.keeperMenu = {};
    window.GM_registerMenuCommand = (name, run) => (window.keeperMenu[name] = run);
    window.GM_setClipboard = (text) => (window.keeperClipboard = text);
    new Function(source)();
  }, USERSCRIPT);
});

test.after(async () => {
  await browser.close();
  await server.close();
});

test('the userscript registers its three menu commands', async () => {
  assert.deepEqual(await page.evaluate(() => Object.keys(window.keeperMenu)), [
    'Keep page as Markdown (.md)',
    'Keep full page bundle (.keep.json)',
    'Copy page as Markdown'
  ]);
});

test('"Copy page as Markdown" puts Markdown with front matter on the clipboard', async () => {
  await page.evaluate(() => window.keeperMenu['Copy page as Markdown']());
  const copied = await page.evaluate(() => window.keeperClipboard);

  assert.match(copied, /^---\ntitle: "Keeping Guide"/);
  assert.match(copied, /## Steps/);
});

test('"Keep full page bundle" downloads a bundle that the CLI can unpack', async () => {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.evaluate(() => window.keeperMenu['Keep full page bundle (.keep.json)']())
  ]);
  const bundle = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));

  assert.match(download.suggestedFilename(), /^127\.0\.0\.1_\d+__docs__guide\.keep\.json$/);
  assert.equal(bundle.meta.tool.source, 'userscript');
  assert.deepEqual(layout.bundleFiles(bundle).map((file) => file.name), ['page.md', 'meta.json', 'page.html', 'elements.json']);
});
