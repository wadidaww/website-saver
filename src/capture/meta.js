'use strict';

const { absoluteUrl } = require('./content');
const { redactUrl } = require('../shared/layout');

/** Rough characters-per-token ratio for English text, good enough to budget an AI context window. */
const CHARS_PER_TOKEN = 4;

function metaContent(doc, selectors) {
  for (const selector of selectors) {
    const element = doc.querySelector(selector);
    const value = element && (element.getAttribute('content') || '').trim();
    if (value) return value;
  }
  return '';
}

function buildMeta(doc, content, options) {
  // `window` rather than doc.defaultView: a page can shadow the latter with a named element.
  const view = window;
  const canonical = doc.querySelector('link[rel="canonical"]');
  const words = content.markdown.split(/\s+/).filter(Boolean).length;
  return {
    url: redactUrl(view.location.href),
    canonicalUrl: canonical ? absoluteUrl(canonical.getAttribute('href'), doc.baseURI) : '',
    title: (doc.title || '').trim(),
    description: metaContent(doc, ['meta[name="description"]', 'meta[property="og:description"]']) || content.excerpt,
    siteName: metaContent(doc, ['meta[property="og:site_name"]']),
    author: metaContent(doc, ['meta[name="author"]']) || content.byline,
    publishedTime: metaContent(doc, ['meta[property="article:published_time"]']) || content.publishedTime,
    image: absoluteUrl(metaContent(doc, ['meta[property="og:image"]']), doc.baseURI),
    language: doc.documentElement.getAttribute('lang') || '',
    capturedAt: new Date().toISOString(),
    contentMode: content.mode,
    stats: {
      words,
      characters: content.markdown.length,
      approxTokens: Math.ceil(content.markdown.length / CHARS_PER_TOKEN)
    },
    viewport: { width: view.innerWidth, height: view.innerHeight },
    tool: { name: 'website-keeper', version: options.version, source: options.source }
  };
}

module.exports = { buildMeta };
