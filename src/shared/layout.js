'use strict';

/**
 * Folder layout and file naming shared by every tool (extension, userscript, CLI).
 * Pure functions only: no DOM and no Node APIs, so it runs anywhere.
 */

const FORMAT = 'website-keeper/1';
const MAX_SLUG_LENGTH = 100;
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;
// Substrings that mark a secret parameter, plus short names used for secrets on their own:
// OAuth `code`, Azure `sig`, Google `key`, one-time passwords and tickets.
const SECRET_PARAMETER = /token|secret|passw|api[-_]?key|access[-_]?key|signature|session|auth|credential|^(?:code|sig|key|jwt|otp|ticket)$/i;
const REDACTED = 'REDACTED';
/**
 * Added to every saved page.html. Whatever the captured page (or a hand-made bundle) contains,
 * the saved copy cannot run scripts, load plugins or frames, or submit forms when opened.
 */
const SNAPSHOT_POLICY =
  '<meta http-equiv="Content-Security-Policy" content="script-src \'none\'; object-src \'none\'; frame-src \'none\'; form-action \'none\'">';

/** Short stable hash (FNV-1a, 32 bit) used to keep long or query-string slugs unique. */
function shortHash(text) {
  let hash = FNV_OFFSET;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Reduce any string to a safe file-name segment. Never returns "." or "..". */
function sanitizeSegment(text) {
  return String(text)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
}

function safeDecode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function parseHttpUrl(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Only http and https URLs can be kept, got: ${parsed.protocol}`);
  }
  return parsed;
}

/** Folder name for a site, e.g. "example.com" or "localhost_3000". */
function hostDir(url) {
  const parsed = parseHttpUrl(url);
  const isIpv6 = parsed.hostname.startsWith('[');
  const name = isIpv6 ? `ipv6-${parsed.hostname.slice(1, -1).replace(/:/g, '-')}` : parsed.hostname;
  return sanitizeSegment(parsed.port ? `${name}_${parsed.port}` : name) || 'unknown-host';
}

/**
 * The page address as it is safe to write to disk: values of secret-looking query parameters are
 * replaced, and a fragment carrying such a parameter (for example "#access_token=...") is dropped.
 */
function redactUrl(url) {
  const parsed = parseHttpUrl(url);
  for (const key of new Set(parsed.searchParams.keys())) {
    if (SECRET_PARAMETER.test(key)) parsed.searchParams.set(key, REDACTED);
  }
  if (/=/.test(parsed.hash) && SECRET_PARAMETER.test(parsed.hash)) parsed.hash = '';
  return parsed.href;
}

/** Folder name for a page inside its site folder, e.g. "docs__getting-started". */
function pageSlug(url) {
  const parsed = parseHttpUrl(url);
  const rawSegments = parsed.pathname.split('/').filter(Boolean);
  const segments = rawSegments.map((segment) => sanitizeSegment(safeDecode(segment)));
  const joined = segments.filter(Boolean).join('__') || 'index';
  // The readable name is only safe to use alone when nothing was lost making it. Otherwise two
  // different paths (non-Latin names, "/a/b" vs "/a__b", "/index" vs "/") could share a folder.
  const isExact =
    joined.length <= MAX_SLUG_LENGTH &&
    rawSegments.every((segment, index) => segment === segments[index] && !segment.includes('__')) &&
    !(rawSegments.length === 1 && rawSegments[0] === 'index') &&
    !rawSegments.some((segment) => WINDOWS_RESERVED_NAME.test(segment.split('.')[0]));
  const base = isExact ? joined : `${joined.slice(0, MAX_SLUG_LENGTH)}-${shortHash(rawSegments.join('/'))}`;
  return parsed.search ? `${base}--q${shortHash(parsed.search)}` : base;
}

/** Relative folder for a page: "<host>/<slug>". Always uses forward slashes. */
function pageDir(url) {
  return `${hostDir(url)}/${pageSlug(url)}`;
}

function frontMatter(meta) {
  const fields = [
    ['title', meta.title],
    ['url', meta.url],
    ['captured_at', meta.capturedAt],
    ['description', meta.description],
    ['author', meta.author],
    ['published', meta.publishedTime],
    ['content_mode', meta.contentMode]
  ];
  const lines = fields
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}: ${JSON.stringify(String(value))}`);
  return `---\n${lines.join('\n')}\n---\n\n`;
}

const META_TEXT_FIELDS = ['title', 'description', 'siteName', 'author', 'publishedTime', 'image', 'language', 'capturedAt', 'contentMode', 'canonicalUrl'];

function withSnapshotPolicy(html) {
  const doctype = html.match(/^\s*<!doctype[^>]*>\s*/i);
  const start = doctype ? doctype[0].length : 0;
  return `${html.slice(0, start)}${SNAPSHOT_POLICY}\n${html.slice(start)}`;
}

/** Throws a clear error when a bundle (possibly read from an untrusted file) is malformed. */
function validateBundle(bundle) {
  if (!bundle || typeof bundle !== 'object') throw new Error('Bundle is not an object.');
  if (bundle.format !== FORMAT) {
    throw new Error(`Unsupported bundle format: ${JSON.stringify(bundle.format)} (expected ${FORMAT}).`);
  }
  if (!bundle.meta || typeof bundle.meta.url !== 'string') throw new Error('Bundle is missing meta.url.');
  parseHttpUrl(bundle.meta.url);
  for (const field of META_TEXT_FIELDS) {
    const value = bundle.meta[field];
    if (value != null && typeof value !== 'string') throw new Error(`Bundle meta.${field} must be text.`);
  }
  if (typeof bundle.markdown !== 'string') throw new Error('Bundle is missing markdown.');
  if (bundle.html != null && typeof bundle.html !== 'string') throw new Error('Bundle html must be a string.');
  if (bundle.screenshot != null && !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(bundle.screenshot)) {
    throw new Error('Bundle screenshot must be a PNG data URL.');
  }
  if (bundle.pdf != null && !/^data:application\/pdf;base64,[A-Za-z0-9+/=]+$/.test(bundle.pdf)) {
    throw new Error('Bundle pdf must be a PDF data URL.');
  }
  return bundle;
}

/**
 * The files that make up one kept page.
 * Text files carry `text`; the screenshot and the PDF carry `dataUrl`.
 */
function bundleFiles(bundle) {
  validateBundle(bundle);
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const files = [
    { name: 'page.md', mime: 'text/markdown', text: frontMatter(bundle.meta) + bundle.markdown + '\n' },
    { name: 'meta.json', mime: 'application/json', text: json(bundle.meta) }
  ];
  if (bundle.html) files.push({ name: 'page.html', mime: 'text/html', text: withSnapshotPolicy(bundle.html) });
  if (bundle.elements) files.push({ name: 'elements.json', mime: 'application/json', text: json(bundle.elements) });
  if (bundle.screenshot) files.push({ name: 'screenshot.png', mime: 'image/png', dataUrl: bundle.screenshot });
  if (bundle.pdf) files.push({ name: 'page.pdf', mime: 'application/pdf', dataUrl: bundle.pdf });
  return files;
}

module.exports = {
  FORMAT,
  shortHash,
  sanitizeSegment,
  hostDir,
  pageSlug,
  pageDir,
  redactUrl,
  REDACTED,
  SNAPSHOT_POLICY,
  frontMatter,
  validateBundle,
  bundleFiles
};
