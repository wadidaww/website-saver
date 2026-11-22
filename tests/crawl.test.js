'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { startServer } = require('./helpers/server');
const { normalizeUrl, inScope } = require('../cli/lib/crawl');
const layout = require('../src/shared/layout');

const run = promisify(execFile);
const KEEPER = path.resolve(__dirname, '../cli/keeper.js');
const keeper = (...args) => run(process.execPath, [KEEPER, ...args]);

let server;
let workDir;

test.before(async () => {
  server = await startServer();
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-test-'));
});

test.after(async () => {
  await server.close();
  fs.rmSync(workDir, { recursive: true, force: true });
});

const siteDir = (out) => path.join(out, layout.hostDir(server.url));

test('normalizeUrl drops fragments and rejects non-web links', () => {
  assert.equal(normalizeUrl('/a#top', 'https://x.test/'), 'https://x.test/a');
  assert.equal(normalizeUrl('mailto:a@x.test', 'https://x.test/'), '');
  assert.equal(normalizeUrl('javascript:void(0)', 'https://x.test/'), '');
});

test('inScope keeps the crawl on one origin and away from downloads', () => {
  const start = new URL('https://x.test/');
  assert.equal(inScope('https://x.test/docs', start, {}), true);
  assert.equal(inScope('https://other.test/docs', start, {}), false);
  assert.equal(inScope('https://x.test/a.PDF', start, {}), false);
  assert.equal(inScope('https://x.test/blog/1', start, { include: /\/docs\// }), false);
  assert.equal(inScope('https://x.test/docs/1', start, { exclude: /\/docs\// }), false);
});

test('crawl keeps every reachable same-site page and writes an index', async () => {
  const out = path.join(workDir, 'crawl');
  const { stdout } = await keeper('crawl', server.url, '--out', out, '--delay', '0');
  const site = siteDir(out);

  const pages = fs.readdirSync(site).filter((name) => fs.statSync(path.join(site, name)).isDirectory()).sort();
  assert.deepEqual(pages, ['app', 'docs__deep', 'docs__deeper', 'docs__guide', 'index']);
  assert.deepEqual(fs.readdirSync(path.join(site, 'docs__guide')).sort(), ['elements.json', 'meta.json', 'page.html', 'page.md', 'screenshot.png']);
  assert.match(stdout, /5 saved/);

  const index = JSON.parse(fs.readFileSync(path.join(site, 'index.json'), 'utf8'));
  assert.equal(index.pages.length, 5);
  assert.ok(index.pages.every((page) => page.url.startsWith(server.url) && page.files.includes('page.md')));
  assert.match(fs.readFileSync(path.join(site, 'index.md'), 'utf8'), /\[Keeping Guide\]\(docs__guide\/page\.md\)/);
});

test('save --pdf adds the whole page as a PDF, and the screenshot covers the whole page', async () => {
  const out = path.join(workDir, 'pdf');
  await keeper('save', `${server.url}/tall`, '--out', out, '--pdf');
  const pageDir = path.join(siteDir(out), 'tall');

  assert.equal(fs.readFileSync(path.join(pageDir, 'page.pdf')).subarray(0, 5).toString(), '%PDF-');
  assert.ok(fs.readFileSync(path.join(pageDir, 'screenshot.png')).readUInt32BE(20) >= 3000);

  await keeper('save', `${server.url}/tall`, '--out', out);
  assert.ok(!fs.existsSync(path.join(pageDir, 'page.pdf')), 'saving again without --pdf removes the old PDF');
});

test('crawl obeys robots.txt unless told to ignore it', async () => {
  const polite = path.join(workDir, 'crawl');
  const rude = path.join(workDir, 'rude');
  await keeper('crawl', server.url, '--out', rude, '--delay', '0', '--ignore-robots');

  assert.equal(fs.existsSync(path.join(siteDir(polite), 'private__secret')), false);
  assert.equal(fs.existsSync(path.join(siteDir(rude), 'private__secret')), true);
});

test('crawl stops at --max-pages and --max-depth', async () => {
  const limited = path.join(workDir, 'limited');
  const shallow = path.join(workDir, 'shallow');
  await keeper('crawl', server.url, '--out', limited, '--delay', '0', '--max-pages', '2');
  await keeper('crawl', server.url, '--out', shallow, '--delay', '0', '--max-depth', '1');

  const countPages = (out) => JSON.parse(fs.readFileSync(path.join(siteDir(out), 'index.json'), 'utf8')).pages.length;
  assert.equal(countPages(limited), 2);
  assert.equal(fs.existsSync(path.join(siteDir(shallow), 'docs__deep')), false);
  assert.equal(fs.existsSync(path.join(siteDir(shallow), 'docs__guide')), true);
});

test('save keeps single pages and combine joins them into site.md', async () => {
  const out = path.join(workDir, 'save');
  await keeper('save', `${server.url}/docs/guide`, `${server.url}/app`, '--out', out, '--no-screenshot');
  await keeper('combine', out);
  const site = siteDir(out);

  assert.equal(fs.existsSync(path.join(site, 'docs__guide', 'screenshot.png')), false);
  const combined = fs.readFileSync(path.join(site, 'site.md'), 'utf8');
  assert.ok(combined.includes(`<!-- page: ${server.url}/app -->`));
  assert.ok(combined.includes('# Keeping Guide'));
});

test('unpack turns a userscript bundle into the same folder layout', async () => {
  const out = path.join(workDir, 'unpack');
  const bundleFile = path.join(workDir, 'page.keep.json');
  const bundle = {
    format: layout.FORMAT,
    meta: { url: 'https://example.com/pricing', title: 'Pricing', capturedAt: '2026-01-01T00:00:00.000Z', stats: { approxTokens: 3 } },
    markdown: '# Pricing',
    html: '<!DOCTYPE html><html></html>',
    elements: { links: [] }
  };
  fs.writeFileSync(bundleFile, JSON.stringify(bundle));
  await keeper('unpack', bundleFile, '--out', out);

  const pageDir = path.join(out, 'example.com', 'pricing');
  assert.match(fs.readFileSync(path.join(pageDir, 'page.md'), 'utf8'), /url: "https:\/\/example.com\/pricing"[\s\S]*# Pricing/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'example.com', 'index.json'), 'utf8')).pages[0].title, 'Pricing');
});

test('bad input fails with a usage error instead of a stack trace', async () => {
  const outcome = await keeper('save', 'file:///etc/passwd').catch((error) => error);
  assert.equal(outcome.code, 2);
  assert.match(outcome.stderr, /Only http and https/);
  assert.doesNotMatch(outcome.stderr, /\n\s+at /);

  const unknown = await keeper('frobnicate').catch((error) => error);
  assert.equal(unknown.code, 2);
});
