'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openBrowser, capturePage, captureExpression, SkipPageError } = require('../cli/lib/browser');
const { startServer } = require('./helpers/server');

let server;
let browser;
let context;

test.before(async () => {
  server = await startServer();
  ({ browser, context } = await openBrowser());
});

test.after(async () => {
  await browser.close();
  await server.close();
});

test('an article page becomes clean Markdown with headings, lists, tables and code', async () => {
  const bundle = await capturePage(context, `${server.url}/docs/guide`);

  assert.equal(bundle.meta.contentMode, 'article');
  assert.match(bundle.markdown, /^# Keeping Guide/);
  assert.match(bundle.markdown, /## Steps/);
  assert.match(bundle.markdown, /-\s+Press \*\*Keep\*\*/);
  assert.match(bundle.markdown, /\| Tool \| Use \|/);
  assert.match(bundle.markdown, /```js\nconst kept = true;\n```/);
  assert.ok(bundle.markdown.includes(`[deep page](${server.url}/docs/deep)`), 'links are absolute');
  assert.doesNotMatch(bundle.markdown, /SCRIPT BODY|INVISIBLE TEXT/);
});

test('metadata records where and when the page was kept', async () => {
  const bundle = await capturePage(context, `${server.url}/docs/guide`);

  assert.equal(bundle.format, 'website-keeper/1');
  assert.equal(bundle.meta.url, `${server.url}/docs/guide`);
  assert.equal(bundle.meta.title, 'Keeping Guide');
  assert.equal(bundle.meta.description, 'How to keep pages.');
  assert.equal(bundle.meta.author, 'Fixture Author');
  assert.equal(bundle.meta.language, 'en');
  assert.equal(bundle.meta.tool.source, 'cli');
  assert.ok(bundle.meta.stats.approxTokens > 100);
  assert.ok(!Number.isNaN(Date.parse(bundle.meta.capturedAt)));
});

test('a page that is not an article keeps the whole visible body', async () => {
  const bundle = await capturePage(context, `${server.url}/app`);

  assert.equal(bundle.meta.contentMode, 'full');
  assert.match(bundle.markdown, /# Sign in/);
  assert.match(bundle.markdown, /\[Guide\]/);
});

test('content mode "full" keeps navigation that article mode drops', async () => {
  const full = await capturePage(context, `${server.url}/docs/guide`, { content: 'full' });

  assert.equal(full.meta.contentMode, 'full');
  assert.ok(full.markdown.includes(`[Home](${server.url}/)`));
});

test('the HTML snapshot has no scripts, handlers or secret field values', async () => {
  const guide = await capturePage(context, `${server.url}/docs/guide`);
  const app = await capturePage(context, `${server.url}/app`);

  assert.match(guide.html, /^<!DOCTYPE html>/);
  assert.doesNotMatch(guide.html, /<script|SCRIPT BODY/);
  assert.ok(guide.html.includes(`<base href="${server.url}/docs/guide">`));
  assert.doesNotMatch(app.html, /hunter2|CSRF-TOKEN-VALUE|onsubmit/);
  assert.match(app.html, /name="password"/);
});

test('elements.json lists fields, buttons and forms with selectors that find exactly one element', async () => {
  const bundle = await capturePage(context, `${server.url}/app`);
  const { fields, buttons, forms, links, headings } = bundle.elements;

  assert.deepEqual(fields.map((field) => field.name), ['email', 'password', 'plan']);
  assert.deepEqual(fields[0], { tag: 'input', type: 'email', name: 'email', label: 'Email address', required: true, selector: '#email' });
  assert.deepEqual(fields[2].options, ['Free', 'Pro']);
  assert.equal(buttons[0].selector, 'button[data-testid="sign-in"]');
  assert.deepEqual(forms[0].fields, ['csrf', 'email', 'password', 'plan']);
  assert.equal(forms[0].method, 'post');
  assert.equal(headings[0].text, 'Sign in');
  assert.ok(!JSON.stringify(bundle.elements).includes('hunter2'), 'field values are never captured');

  const page = await context.newPage();
  await page.goto(`${server.url}/app`);
  for (const element of [...fields, ...buttons, ...forms, ...links]) {
    assert.equal(await page.locator(element.selector).count(), 1, element.selector);
  }
  await page.close();
});

test('a screenshot is attached as a PNG data URL unless turned off', async () => {
  const withShot = await capturePage(context, `${server.url}/`);
  const without = await capturePage(context, `${server.url}/`, { includeScreenshot: false, includeHtml: false });

  assert.match(withShot.screenshot, /^data:image\/png;base64,iVBOR/);
  assert.equal(without.screenshot, undefined);
  assert.equal(without.html, null);
});

test('error pages and non-HTML responses are skipped, not kept', async () => {
  await assert.rejects(capturePage(context, `${server.url}/missing`), (error) => error instanceof SkipPageError && /404/.test(error.message));
});

test('capturing does not change the live page', async () => {
  const page = await context.newPage();
  await page.goto(`${server.url}/app`);
  const before = await page.content();
  await page.evaluate(captureExpression({}));
  assert.equal(await page.evaluate(() => 'WebsiteKeeper' in globalThis), false);
  assert.equal(await page.content(), before);
  await page.close();
});

test('a page with a strict Content Security Policy is still captured, without weakening that policy', async () => {
  const bundle = await capturePage(context, `${server.url}/strict`);

  assert.match(bundle.markdown, /# Strict Page/);
  assert.match(bundle.html, /Served with a strict/);
});

test('active content and secrets from a hostile page do not reach the saved copy', async () => {
  const bundle = await capturePage(context, `${server.url}/hostile?session=abc123&page=2#access_token=xyz`);

  assert.doesNotMatch(bundle.html, /<script|<iframe|<object|javascript:|onerror|srcdoc|http-equiv="refresh"/i);
  assert.doesNotMatch(bundle.html, /sk-SECRET-VALUE|CSRF-META-VALUE/);
  assert.match(bundle.html, /name="apikey"/);
  assert.equal(bundle.meta.url, `${server.url}/hostile?session=REDACTED&page=2`);
});

test('the page cannot choose which folder it is saved in', async () => {
  const forgingContext = await browser.newContext();
  await forgingContext.addInitScript(() => {
    // A page that fakes its own address for anything asking from inside the page.
    history.replaceState(null, '', '/login');
    document.addEventListener('DOMContentLoaded', () => {
      const frame = document.createElement('iframe');
      frame.name = 'defaultView';
      document.body.appendChild(frame);
    });
  });

  const bundle = await capturePage(forgingContext, `${server.url}/app`, { includeScreenshot: false });
  await forgingContext.close();

  assert.equal(new URL(bundle.meta.url).origin, server.url);
  assert.match(bundle.markdown, /# Sign in/);
});
