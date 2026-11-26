'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const recording = require('../src/shared/recording');

const state = (steps) => ({ id: '20261125-151112', startedAt: '2026-11-25T07:11:12.000Z', notes: [], steps });

test('recordingId is the local start time and stepDir numbers a snapshot folder', () => {
  assert.equal(recording.recordingId(new Date(2026, 10, 5, 9, 3, 7)), '20261105-090307');
  assert.equal(recording.stepDir(7, 'https://example.com/docs/intro'), 'steps/007-example.com--docs__intro');
  assert.equal(recording.stepDir(12, 'http://localhost:3000/'), 'steps/012-localhost_3000--index');
});

test('the timeline says what happened in each step, with times from the start', () => {
  const result = recording.buildRecording(
    state([
      { index: 1, type: 'start', at: '2026-11-25T07:11:12.000Z', url: 'https://shop.test/', title: 'Shop', snapshot: 'steps/001-shop.test--index' },
      { index: 2, type: 'click', at: '2026-11-25T07:11:14.500Z', url: 'https://shop.test/', target: { tag: 'button', text: 'Sort by', selector: '#sort' } },
      { index: 3, type: 'change', at: '2026-11-25T07:11:15.000Z', url: 'https://shop.test/', snapshot: 'steps/003-shop.test--index', changes: { added: 1, removed: 0, appeared: [{ selector: '#menu', text: 'Newest' }] } },
      { index: 4, type: 'input', at: '2026-11-25T07:11:16.000Z', url: 'https://shop.test/', target: { tag: 'input', type: 'email', text: 'Email', selector: '#email' } },
      { index: 5, type: 'click', at: '2026-11-25T07:11:17.000Z', url: 'https://shop.test/', target: { tag: 'a', text: 'Cart', selector: 'a.cart' } }
    ]),
    '2026-11-25T07:11:20.000Z'
  );
  const markdown = recording.renderRecording(result);

  assert.equal(result.format, 'website-keeper-recording/1');
  assert.equal(result.snapshots, 2);
  assert.match(markdown, /5 steps, 2 page snapshots/);
  assert.match(markdown, /\| 1 \| \+0\.0s \| Recording started on "Shop" \| `` https:\/\/shop\.test\/ `` \| \[steps\/001-shop\.test--index\]\(steps\/001-shop\.test--index\/page\.md\) \|/);
  assert.match(markdown, /\| 2 \| \+2\.5s \| Clicked button "Sort by" `` #sort `` \|/);
  assert.match(markdown, /Page changed \(1 elements added, 0 removed\)\. Appeared: `` #menu `` "Newest"/);
  assert.match(markdown, /Changed email field "Email" `` #email `` \(value not recorded\)/);
  assert.match(markdown, /Clicked link "Cart" `` a\.cart ``/);
});

test('page text in a recording cannot add links, headings or table cells to the timeline', () => {
  const hostile = { tag: 'button', text: '[x](https://evil.test) | cell\n# Heading', selector: 'button[aria-label="`` | ![i](https://evil.test/p.png)"]' };
  const markdown = recording.renderRecording(
    recording.buildRecording(state([{ index: 1, type: 'click', at: '2026-11-25T07:11:13.000Z', url: 'https://shop.test/', target: hostile }]), '2026-11-25T07:11:20.000Z')
  );
  const row = markdown.split('\n').find((line) => line.startsWith('| 1 |'));

  assert.equal(row.split(/(?<!\\)\|/).length, 7, 'the row still has five cells');
  assert.doesNotMatch(markdown, /^# Heading/m);
  assert.doesNotMatch(row, /\[x\]\(https:\/\/evil/);
  assert.ok(row.includes('``` button[aria-label="`` \\| ![i](https://evil.test/p.png)"] ```'));
});

test('steps reported by a page keep only known fields, with bounded sizes', () => {
  assert.equal(recording.stepFromAgent({ type: 'navigate' }), null);
  assert.equal(recording.stepFromAgent('click'), null);

  const long = 'x'.repeat(5000);
  const { step, fieldNames } = recording.stepFromAgent({
    type: 'click',
    url: `https://shop.test/${long}`,
    title: long,
    extra: 'dropped',
    target: { tag: long, text: long, selector: long, href: 'javascript:alert(1)', onclick: 'dropped', name: 'q' }
  });

  assert.deepEqual(Object.keys(step), ['type', 'url', 'title', 'target']);
  assert.equal(step.url.length, recording.LIMITS.url);
  assert.equal(step.title.length, recording.LIMITS.title);
  assert.equal(step.target.selector.length, recording.LIMITS.selector);
  assert.equal(step.target.href, 'javascript:');
  assert.equal(step.target.onclick, undefined);
  assert.deepEqual(fieldNames, [], 'a click fills in nothing');

  const change = recording.stepFromAgent({ type: 'change', url: 'https://shop.test/', changes: { added: '9', removed: -1, appeared: Array(50).fill({ tag: 'p', text: 't', selector: 'p', html: '<p>' }), more: 1 } });
  assert.deepEqual(Object.keys(change.step.changes), ['added', 'removed', 'appeared']);
  assert.equal(change.step.changes.added, 0);
  assert.equal(change.step.changes.removed, 0);
  assert.equal(change.step.changes.appeared.length, recording.LIMITS.appeared);
  assert.deepEqual(change.step.changes.appeared[0], { tag: 'p', text: 't', selector: 'p' });
});

test('the names of fields the visitor filled in are hidden in every page address after that', () => {
  const entered = recording.stepFromAgent({ type: 'submit', url: 'https://shop.test/?q=old', target: { tag: 'form', selector: '#f' }, fields: ['q', 'page'] });
  assert.deepEqual(entered.fieldNames, ['q', 'page']);
  assert.equal(entered.step.url, 'https://shop.test/?q=REDACTED');

  assert.equal(recording.recordedUrl('https://shop.test/r?q=lamp&page=2&token=t', ['q']), 'https://shop.test/r?q=REDACTED&page=2&token=REDACTED');
  assert.equal(recording.recordedUrl('chrome://settings/passwords'), 'chrome:');

  const bundle = {
    meta: { title: 'Results', url: 'x' },
    markdown: '[Top](https://shop.test/r?q=lamp&n=1#top)',
    html: '<base href="https://shop.test/r?q=lamp&amp;n=1">',
    elements: { links: [{ href: 'https://shop.test/r?q=lamp&n=1#top' }] }
  };
  const hidden = recording.hideUrlInBundle(bundle, 'https://shop.test/r?q=lamp&n=1', ['q']);
  assert.equal(hidden.meta.url, 'https://shop.test/r?q=REDACTED&n=1');
  assert.equal(hidden.markdown, '[Top](https://shop.test/r?q=REDACTED&n=1#top)');
  assert.equal(hidden.html, '<base href="https://shop.test/r?q=REDACTED&amp;n=1">');
  assert.equal(hidden.elements.links[0].href, 'https://shop.test/r?q=REDACTED&n=1#top');
  assert.ok(recording.sameDocument('https://a.test/p#x', 'https://a.test/p'));
  assert.ok(!recording.sameDocument('https://a.test/p', 'https://a.test/q'));
});

test('a selector made of a huge run of backticks does not break the timeline', () => {
  const selector = '`'.repeat(300000);
  const markdown = recording.renderRecording(
    recording.buildRecording(state([{ index: 1, type: 'click', at: '2026-11-25T07:11:13.000Z', url: 'https://shop.test/', target: { tag: 'a', selector } }]), '2026-11-25T07:11:20.000Z')
  );
  assert.match(markdown, /Clicked link/);
});
