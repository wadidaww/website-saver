'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const batch = require('../src/shared/batch');

test('a pasted list gives one link per address, in order', () => {
  const parsed = batch.parseUrlList(`
    https://example.com/a
    - [Docs](https://example.com/docs/start), then https://example.com/b.
    example.org/blog
    localhost:3000/app
    Read https://en.wikipedia.org/wiki/Rust_(programming_language) first
    just some words
  `);

  assert.deepEqual(parsed.urls, [
    'https://example.com/a',
    'https://example.com/docs/start',
    'https://example.com/b',
    'https://example.org/blog',
    'http://localhost:3000/app',
    'https://en.wikipedia.org/wiki/Rust_(programming_language)'
  ]);
  assert.deepEqual(parsed.rejected, ['just some words']);
});

test('repeated links count once, even when only the part after # differs', () => {
  const parsed = batch.parseUrlList('https://example.com/a\nhttps://example.com/a#top\nhttps://example.com/a?x=1');

  assert.deepEqual(parsed.urls, ['https://example.com/a', 'https://example.com/a?x=1']);
  assert.equal(parsed.duplicates, 1);
});

test('links that are not web pages or carry a password are refused', () => {
  const parsed = batch.parseUrlList('javascript:alert(1)\nfile:///etc/passwd\nhttps://user:secret@example.com/\nchrome://settings');

  assert.deepEqual(parsed.urls, []);
  assert.equal(parsed.rejected.length, 4);
});

test('a very long list is cut at the limit and says so', () => {
  const lines = Array.from({ length: batch.MAX_URLS + 5 }, (_, index) => `https://example.com/${index}`);
  const parsed = batch.parseUrlList(lines.join('\n'));

  assert.equal(parsed.urls.length, batch.MAX_URLS);
  assert.equal(parsed.truncated, true);
});

test('settings are brought into range and unknown fields are dropped', () => {
  const settings = batch.normalizeSettings({ maxWaitSeconds: 99999, quietSeconds: 'abc', retries: 2.6, onTimeout: 'explode', autoScroll: 'yes', evil: true });

  assert.equal(settings.maxWaitSeconds, 600);
  assert.equal(settings.quietSeconds, batch.DEFAULT_SETTINGS.quietSeconds);
  assert.equal(settings.retries, 3);
  assert.equal(settings.onTimeout, 'keep');
  assert.equal(settings.autoScroll, true);
  assert.equal('evil' in settings, false);
  assert.deepEqual(batch.normalizeSettings(undefined), { ...batch.DEFAULT_SETTINGS });
});

test('access is asked for the sites in the list and their www twins, or for every site', () => {
  const urls = ['https://example.com/a', 'https://example.com/b', 'https://www.shop.test/x', 'http://127.0.0.1:8080/', 'http://localhost/'];

  assert.deepEqual(batch.permissionPatterns(urls, false), [
    '*://example.com/*',
    '*://www.example.com/*',
    '*://www.shop.test/*',
    '*://shop.test/*',
    '*://127.0.0.1/*',
    '*://localhost/*'
  ]);
  assert.deepEqual(batch.permissionPatterns(urls, true), ['*://*/*']);
});

test('a site and its www twin are one site, anything else is another', () => {
  assert.equal(batch.sameSite('https://example.com/a', 'http://www.example.com/b?c'), true);
  assert.equal(batch.sameSite('https://WWW.example.com/', 'https://example.com/'), true);
  assert.equal(batch.sameSite('https://example.com/', 'https://mail.example.com/'), false);
  assert.equal(batch.sameSite('https://example.com/', 'https://example.com.evil.test/'), false);
  assert.equal(batch.sameSite('http://127.0.0.1:1/', 'http://localhost:1/'), false);
  assert.equal(batch.sameSite('https://example.com/', 'chrome://settings'), false);
  assert.equal(batch.sameSite('https://example.com/', undefined), false);
});

test('host names that could widen an access pattern are refused', () => {
  const parsed = batch.parseUrlList('https://*/x\nhttps://*.example.com/\nhttps://ex ample.com/');

  assert.deepEqual(parsed.urls.filter((url) => url.includes('*')), []);
});

test('the toolbar text fits four characters', () => {
  const record = (total, done) => {
    let made = batch.createBatch({ id: 1, urls: Array.from({ length: total }, (_, index) => `https://a.test/${index}`), settings: {}, now: 0 });
    for (let index = 0; index < done; index += 1) made = batch.updateItem(made, index, { status: 'kept' });
    return made;
  };

  assert.equal(batch.badgeText(record(10, 3)), '3/10');
  assert.equal(batch.badgeText(record(500, 12)), '2%');
  assert.equal(batch.badgeText(record(100, 100)), '100%');
});

function sample() {
  return batch.createBatch({ id: 1, urls: ['https://a.test/', 'https://b.test/', 'https://c.test/'], settings: { retries: 1 }, now: 1000, pageTabId: 7, windowId: 3 });
}

test('progress is counted and summed up in words', () => {
  let record = sample();
  record = batch.updateItem(record, 0, { status: 'kept', warnings: ['Kept after waiting 45 s.'] });
  record = batch.updateItem(record, 1, { status: 'failed', detail: 'x'.repeat(1000) });

  assert.deepEqual(batch.counts(record), { total: 3, kept: 1, warned: 1, failed: 1, cancelled: 0, pending: 1, active: 0, done: 2 });
  assert.equal(batch.summary(record), '1 of 3 kept, 1 with a warning, 1 failed');
  assert.equal(batch.nextPending(record), 2);
  assert.equal(record.items[1].detail.length, 300, 'text from a page is cut before it is stored');
});

test('cancelling marks what was not kept, and retrying puts failed and cancelled links back', () => {
  let record = sample();
  record = batch.updateItem(record, 0, { status: 'kept' });
  record = batch.updateItem(record, 1, { status: 'failed', attempts: 2, detail: 'The site answered with error 500.' });
  record = batch.updateItem(record, 2, { status: 'waiting', tabId: 12 });

  const cancelled = batch.cancel(record, 2000);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.finishedAt, 2000);
  assert.deepEqual(cancelled.items.map((item) => item.status), ['kept', 'failed', 'cancelled']);

  const again = batch.retryFailed(cancelled);
  assert.equal(again.status, 'running');
  assert.deepEqual(again.items.map((item) => item.status), ['kept', 'pending', 'pending']);
  assert.equal(again.items[1].attempts, 0);
});

test('a link interrupted by the browser is queued again until its attempts are used up', () => {
  let record = sample();
  record = batch.updateItem(record, 0, { status: 'waiting', attempts: 1, tabId: 5 });
  record = batch.updateItem(record, 1, { status: 'keeping', attempts: 2, tabId: 6 });

  const recovered = batch.recoverInterrupted(record);

  assert.deepEqual(recovered.items.map((item) => item.status), ['pending', 'failed', 'pending']);
  assert.equal(recovered.items[0].attempts, 1);
  assert.equal(recovered.items[0].tabId, null);
});
