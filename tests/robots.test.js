'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRobots, isAllowed } = require('../cli/lib/robots');

const ROBOTS = `
# comment
User-agent: googlebot
Disallow: /

User-agent: *
Disallow: /private/
Allow: /private/open
Disallow: /*.json$
`;

test('rules for "*" apply and other agents are ignored', () => {
  const rules = parseRobots(ROBOTS);
  assert.equal(isAllowed(rules, 'https://x.test/docs'), true);
  assert.equal(isAllowed(rules, 'https://x.test/private/a'), false);
});

test('the longest matching rule wins, so a specific Allow beats a broad Disallow', () => {
  const rules = parseRobots(ROBOTS);
  assert.equal(isAllowed(rules, 'https://x.test/private/open/page'), true);
});

test('wildcards and end anchors are honoured', () => {
  const rules = parseRobots(ROBOTS);
  assert.equal(isAllowed(rules, 'https://x.test/data/a.json'), false);
  assert.equal(isAllowed(rules, 'https://x.test/data/a.json5'), true);
});

test('a group naming website-keeper takes priority over "*"', () => {
  const rules = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: website-keeper\nDisallow: /admin\n');
  assert.equal(isAllowed(rules, 'https://x.test/docs'), true);
  assert.equal(isAllowed(rules, 'https://x.test/admin'), false);
});

test('an empty robots.txt allows everything', () => {
  assert.equal(isAllowed(parseRobots(''), 'https://x.test/anything'), true);
});

test('percent-encoding differences do not let a disallowed path through', () => {
  const rules = parseRobots('User-agent: *\nDisallow: /a b\nDisallow: /caf%c3%a9\n');
  assert.equal(isAllowed(rules, 'https://x.test/a%20b'), false);
  assert.equal(isAllowed(rules, 'https://x.test/caf%C3%A9/menu'), false);
});

test('a rule packed with wildcards is matched quickly (no catastrophic backtracking)', () => {
  const rules = parseRobots(`User-agent: *\nDisallow: /${'*a'.repeat(30)}$\n`);
  const started = Date.now();
  const allowed = isAllowed(rules, `https://x.test/${'a'.repeat(5000)}b`);

  assert.equal(allowed, true);
  assert.ok(Date.now() - started < 500);
});

test('wildcards in the middle and at the end of a rule match as expected', () => {
  const rules = parseRobots('User-agent: *\nDisallow: /shop/*/checkout\nDisallow: /tmp*\nDisallow: /exact$\n');
  assert.equal(isAllowed(rules, 'https://x.test/shop/eu/checkout/step2'), false);
  assert.equal(isAllowed(rules, 'https://x.test/shop/eu/cart'), true);
  assert.equal(isAllowed(rules, 'https://x.test/tmpfiles'), false);
  assert.equal(isAllowed(rules, 'https://x.test/exact'), false);
  assert.equal(isAllowed(rules, 'https://x.test/exact/more'), true);
});
