'use strict';

/**
 * Page capture. Runs inside a web page (extension content script, userscript, or Playwright)
 * and returns a plain-JSON "bundle" describing the page. It never changes the page.
 */

const layout = require('../shared/layout');
const { extractContent } = require('./content');
const { collectElements } = require('./elements');
const { snapshotHtml } = require('./snapshot');
const { buildMeta } = require('./meta');

/* global __KEEPER_VERSION__ */
const version = __KEEPER_VERSION__; // replaced at build time with the package.json version

const CONTENT_MODES = ['auto', 'article', 'full'];
const DEFAULT_OPTIONS = { source: 'unknown', content: 'auto', includeHtml: true, includeElements: true };

function capture(options) {
  const settings = { ...DEFAULT_OPTIONS, ...(options || {}) };
  if (!CONTENT_MODES.includes(settings.content)) {
    throw new Error(`Unknown content mode "${settings.content}". Use one of: ${CONTENT_MODES.join(', ')}.`);
  }
  const doc = document;
  if (!doc.body) throw new Error('This page has no body to capture.');
  const content = extractContent(doc, settings.content);
  return {
    format: layout.FORMAT,
    meta: buildMeta(doc, content, { version, source: settings.source }),
    markdown: content.markdown,
    html: settings.includeHtml ? snapshotHtml(doc) : null,
    elements: settings.includeElements ? collectElements(doc) : null
  };
}

module.exports = { capture, layout, version };
