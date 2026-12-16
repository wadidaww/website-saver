'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildOutputs } = require('../scripts/build');

const ROOT = path.resolve(__dirname, '..');

test('committed build outputs match the source (run "npm run build" if this fails)', async () => {
  const outputs = await buildOutputs();
  for (const [relativePath, expected] of Object.entries(outputs)) {
    assert.equal(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'), expected, `${relativePath} is stale`);
  }
});

test('the extension version matches package.json', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/manifest.json'), 'utf8'));
  assert.equal(manifest.version, require('../package.json').version);
});

test('the extension folder carries the licence of every bundled library', () => {
  const licences = fs.readFileSync(path.join(ROOT, 'extension/LICENSES.txt'), 'utf8');
  for (const name of ['website-keeper', '@mozilla/readability', 'turndown', 'turndown-plugin-gfm']) {
    assert.match(licences, new RegExp(`^${name.replace(/[/.]/g, '\\$&')}$`, 'm'), `${name} is missing`);
  }
  assert.match(licences, /TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/);
});
