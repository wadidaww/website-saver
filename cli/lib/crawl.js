'use strict';

const { fetchRobots, isAllowed } = require('./robots');
const { SkipPageError } = require('./browser');

const NON_PAGE_EXTENSION =
  /\.(?:png|jpe?g|gif|webp|svg|ico|bmp|avif|pdf|zip|gz|tar|rar|7z|dmg|exe|msi|apk|mp3|mp4|m4a|mov|avi|webm|wav|ogg|css|js|mjs|json|xml|rss|atom|woff2?|ttf|eot|csv|xlsx?|docx?|pptx?)$/i;

const DEFAULT_LIMITS = { maxPages: 50, maxDepth: 3, delay: 500 };

/** Normalise a link for de-duplication: absolute, no fragment. Returns "" for non-http links. */
function normalizeUrl(href, baseUrl) {
  try {
    const parsed = new URL(href, baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    parsed.hash = '';
    return parsed.href;
  } catch {
    return '';
  }
}

function inScope(url, start, options) {
  const parsed = new URL(url);
  if (parsed.origin !== start.origin) return false;
  if (NON_PAGE_EXTENSION.test(parsed.pathname)) return false;
  if (options.include && !options.include.test(url)) return false;
  if (options.exclude && options.exclude.test(url)) return false;
  return true;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Breadth-first crawl of one origin.
 * `capture(url)` returns a bundle; `save(bundle)` stores it. Both are passed in so the crawl logic stays testable.
 * Returns { saved: [{url, dir}], skipped: [{url, reason}] }.
 */
async function crawl(startUrl, options, { capture, save, log = () => {}, loadRobots = fetchRobots }) {
  const limits = { ...DEFAULT_LIMITS, ...options };
  const first = normalizeUrl(startUrl);
  if (!first) throw new Error(`Not a valid http(s) URL: ${startUrl}`);
  const robotsFor = (origin) => (limits.ignoreRobots ? [] : loadRobots(origin));
  let start = new URL(first);
  let robotsRules = await robotsFor(start.origin);

  const seen = new Set([first]);
  const queue = [{ url: first, depth: 0 }];
  const saved = [];
  const skipped = [];

  while (queue.length > 0 && saved.length < limits.maxPages) {
    const { url, depth } = queue.shift();
    if (!isAllowed(robotsRules, url)) {
      skipped.push({ url, reason: 'disallowed by robots.txt' });
      continue;
    }
    if (saved.length > 0 && limits.delay > 0) await sleep(limits.delay);

    const skip = (reason) => {
      skipped.push({ url, reason });
      log(`skip  ${url} (${reason})`);
    };
    let bundle;
    try {
      bundle = await capture(url);
    } catch (error) {
      skip(error instanceof SkipPageError ? error.message : `failed: ${error.message}`);
      continue;
    }
    const finalUrl = normalizeUrl(bundle.meta.url);
    if (finalUrl !== url) {
      const landed = new URL(finalUrl);
      if (depth === 0 && landed.origin !== start.origin) {
        // The start URL itself moved (http to https, bare domain to www): crawl where it landed.
        start = landed;
        robotsRules = await robotsFor(start.origin);
      }
      const alreadySeen = seen.has(finalUrl);
      seen.add(finalUrl);
      if (alreadySeen || !inScope(finalUrl, start, limits)) {
        skip(`redirected to ${finalUrl}`);
        continue;
      }
      if (!isAllowed(robotsRules, finalUrl)) {
        skip(`redirected to ${finalUrl}, which robots.txt disallows`);
        continue;
      }
    }
    let dir;
    try {
      dir = await save(bundle);
    } catch (error) {
      skip(`could not be saved: ${error.message}`);
      continue;
    }
    saved.push({ url: finalUrl, dir });
    log(`saved ${finalUrl} (${saved.length}/${limits.maxPages})`);

    if (depth >= limits.maxDepth) continue;
    const links = (bundle.elements && bundle.elements.links) || [];
    for (const link of links) {
      const next = normalizeUrl(link.href, finalUrl);
      if (!next || seen.has(next) || !inScope(next, start, limits)) continue;
      seen.add(next);
      queue.push({ url: next, depth: depth + 1 });
    }
  }
  return { saved, skipped, remaining: queue.length };
}

module.exports = { crawl, normalizeUrl, inScope };
