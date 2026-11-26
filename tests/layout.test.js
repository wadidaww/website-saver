'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const layout = require('../src/shared/layout');

const bundle = (overrides = {}) => ({
  format: layout.FORMAT,
  meta: { url: 'https://example.com/docs/intro', title: 'Intro: "quoted"', capturedAt: '2026-01-01T00:00:00.000Z' },
  markdown: '# Intro',
  html: '<html></html>',
  elements: { links: [] },
  ...overrides
});

test('pageDir maps host and path to a readable folder', () => {
  assert.equal(layout.pageDir('https://example.com/docs/intro/'), 'example.com/docs__intro');
  assert.equal(layout.pageDir('https://example.com/'), 'example.com/index');
  assert.equal(layout.hostDir('http://localhost:3000/x'), 'localhost_3000');
});

test('pageSlug gives pages that differ only by query string different folders', () => {
  const first = layout.pageSlug('https://example.com/search?q=a');
  const second = layout.pageSlug('https://example.com/search?q=b');
  assert.notEqual(first, second);
  assert.match(first, /^search--q[0-9a-f]{8}$/);
});

test('pageSlug never produces path traversal or separators', () => {
  for (const url of ['https://example.com/%2e%2e/%2e%2e/etc/passwd', 'https://example.com/a/..%2f..%2fb', 'https://example.com/a%5c..%5cb']) {
    const slug = layout.pageSlug(url);
    assert.doesNotMatch(slug, /[\\/]/);
    assert.ok(!slug.split('__').includes('..'), slug);
  }
});

test('pageSlug shortens very long paths but keeps them unique', () => {
  const slugA = layout.pageSlug(`https://example.com/${'a'.repeat(300)}/one`);
  const slugB = layout.pageSlug(`https://example.com/${'a'.repeat(300)}/two`);
  assert.ok(slugA.length < 120);
  assert.notEqual(slugA, slugB);
});

test('hostDir rejects URLs that are not http or https', () => {
  assert.throws(() => layout.hostDir('file:///etc/passwd'), /Only http and https/);
});

test('bundleFiles lists page.md with front matter plus the optional files', () => {
  const files = layout.bundleFiles(bundle({ screenshot: 'data:image/png;base64,AAAA', pdf: 'data:application/pdf;base64,JVBERg==' }));
  assert.deepEqual(files.map((file) => file.name), ['page.md', 'meta.json', 'page.html', 'elements.json', 'screenshot.png', 'page.pdf']);
  assert.throws(() => layout.bundleFiles(bundle({ pdf: 'data:text/html;base64,PGI+' })), /pdf must be a PDF data URL/);
  assert.match(files[0].text, /^---\ntitle: "Intro: \\"quoted\\""\nurl: "https:\/\/example.com\/docs\/intro"/);
  assert.match(files[0].text, /---\n\n# Intro\n$/);
});

test('bundleFiles leaves out files the bundle does not carry', () => {
  const files = layout.bundleFiles(bundle({ html: null, elements: null }));
  assert.deepEqual(files.map((file) => file.name), ['page.md', 'meta.json']);
});

test('validateBundle rejects malformed bundles with a clear message', () => {
  assert.throws(() => layout.validateBundle(null), /not an object/);
  assert.throws(() => layout.validateBundle(bundle({ format: 'other/9' })), /Unsupported bundle format/);
  assert.throws(() => layout.validateBundle(bundle({ meta: { url: 'javascript:alert(1)' } })), /Only http and https/);
  assert.throws(() => layout.validateBundle(bundle({ markdown: 5 })), /missing markdown/);
  assert.throws(() => layout.validateBundle(bundle({ screenshot: 'data:text/html,<script>' })), /PNG data URL/);
});

test('pageSlug keeps different paths apart even when their readable names would collide', () => {
  const urls = [
    'https://example.com/',
    'https://example.com/index',
    'https://example.com/wiki/東京',
    'https://example.com/wiki/大阪',
    'https://example.com/wiki',
    'https://example.com/a/b',
    'https://example.com/a__b',
    'https://example.com/a%2Fb',
    'https://example.com/a-b'
  ];
  const slugs = urls.map(layout.pageSlug);
  assert.equal(new Set(slugs).size, urls.length, slugs.join(' '));
  assert.equal(slugs[0], 'index');
  assert.equal(slugs[4], 'wiki');
  assert.match(slugs[2], /^wiki-[0-9a-f]{8}$/);
});

test('saved page.html always carries a policy that blocks scripts, even from a hand-made bundle', () => {
  const hostile = bundle({ html: '<!DOCTYPE html>\n<html><body><script>alert(1)</script></body></html>' });
  const html = layout.bundleFiles(hostile).find((file) => file.name === 'page.html').text;

  assert.ok(html.startsWith(`<!DOCTYPE html>\n${layout.SNAPSHOT_POLICY}\n<html>`));
  assert.match(layout.SNAPSHOT_POLICY, /script-src 'none'/);
  assert.ok(layout.bundleFiles(bundle({ html: '<p>no doctype</p>' }))[2].text.startsWith(layout.SNAPSHOT_POLICY));
});

test('redactUrl hides secret-looking query values and token fragments but keeps ordinary ones', () => {
  assert.equal(layout.redactUrl('https://x.test/cb?api_key=abc&q=shoes'), 'https://x.test/cb?api_key=REDACTED&q=shoes');
  assert.equal(layout.redactUrl('https://x.test/cb#access_token=abc&state=1'), 'https://x.test/cb');
  assert.equal(layout.redactUrl('https://x.test/app#/users/7'), 'https://x.test/app#/users/7');
  assert.equal(
    layout.redactUrl('https://x.test/cb?code=abc&sig=def&key=ghi&otp=1&postcode=123'),
    'https://x.test/cb?code=REDACTED&sig=REDACTED&key=REDACTED&otp=REDACTED&postcode=123'
  );
});

test('hostDir gives IPv6 hosts distinct, readable folders', () => {
  assert.equal(layout.hostDir('http://[::1]:3000/'), 'ipv6---1_3000');
  assert.notEqual(layout.hostDir('http://[::1]/'), layout.hostDir('http://[::2]/'));
});

test('validateBundle rejects metadata that is not text', () => {
  assert.throws(() => layout.validateBundle(bundle({ meta: { url: 'https://x.test/', title: { a: 1 } } })), /meta\.title must be text/);
});
