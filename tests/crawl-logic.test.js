'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { crawl } = require('../cli/lib/crawl');
const { parseRobots } = require('../cli/lib/robots');

/** A fake site: `pages` maps URL to { links, redirectTo }. Returns crawl dependencies plus what was saved. */
function fakeSite(pages, robotsByOrigin = {}) {
  const savedUrls = [];
  return {
    savedUrls,
    deps: {
      capture: async (url) => {
        const page = pages[url];
        if (!page) throw new Error('unreachable');
        const finalUrl = page.redirectTo || url;
        const links = (pages[finalUrl].links || []).map((href) => ({ href }));
        return { meta: { url: finalUrl }, elements: { links } };
      },
      save: async (bundle) => {
        if (bundle.meta.url.includes('unwritable')) throw new Error('disk full');
        savedUrls.push(bundle.meta.url);
        return `/keeps/${savedUrls.length}`;
      },
      loadRobots: async (origin) => parseRobots(robotsByOrigin[origin] || '')
    }
  };
}

const options = { delay: 0 };

test('a start URL that redirects to another origin is crawled where it lands', async () => {
  const site = fakeSite({
    'http://example.com/': { redirectTo: 'https://www.example.com/' },
    'https://www.example.com/': { links: ['/about', 'http://example.com/old'] },
    'https://www.example.com/about': {}
  });

  const result = await crawl('http://example.com', options, site.deps);

  assert.deepEqual(site.savedUrls, ['https://www.example.com/', 'https://www.example.com/about']);
  assert.equal(result.saved.length, 2);
});

test('after a start redirect, the new origin\'s robots.txt applies', async () => {
  const site = fakeSite(
    {
      'http://example.com/': { redirectTo: 'https://www.example.com/' },
      'https://www.example.com/': { links: ['/admin', '/open'] },
      'https://www.example.com/admin': {},
      'https://www.example.com/open': {}
    },
    { 'https://www.example.com': 'User-agent: *\nDisallow: /admin\n' }
  );

  await crawl('http://example.com', options, site.deps);

  assert.deepEqual(site.savedUrls, ['https://www.example.com/', 'https://www.example.com/open']);
});

test('a link that redirects to a disallowed or off-site page is not saved', async () => {
  const site = fakeSite(
    {
      'https://x.test/': { links: ['/go-private', '/go-away'] },
      'https://x.test/go-private': { redirectTo: 'https://x.test/private/a' },
      'https://x.test/private/a': {},
      'https://x.test/go-away': { redirectTo: 'https://other.test/' },
      'https://other.test/': {}
    },
    { 'https://x.test': 'User-agent: *\nDisallow: /private/\n' }
  );

  const result = await crawl('https://x.test/', options, site.deps);

  assert.deepEqual(site.savedUrls, ['https://x.test/']);
  assert.equal(result.skipped.length, 2);
});

test('two links that redirect to the same page save it once', async () => {
  const site = fakeSite({
    'https://x.test/': { links: ['/a', '/b'] },
    'https://x.test/a': { redirectTo: 'https://x.test/final' },
    'https://x.test/b': { redirectTo: 'https://x.test/final' },
    'https://x.test/final': {}
  });

  await crawl('https://x.test/', options, site.deps);

  assert.deepEqual(site.savedUrls, ['https://x.test/', 'https://x.test/final']);
});

test('a page that fails to load or save is skipped and the crawl carries on', async () => {
  const site = fakeSite({
    'https://x.test/': { links: ['/gone', '/unwritable', '/fine'] },
    'https://x.test/unwritable': {},
    'https://x.test/fine': {}
  });

  const result = await crawl('https://x.test/', options, site.deps);

  assert.deepEqual(site.savedUrls, ['https://x.test/', 'https://x.test/fine']);
  assert.deepEqual(result.skipped.map((item) => item.reason), ['failed: unreachable', 'could not be saved: disk full']);
});
