'use strict';

const { Readability, isProbablyReaderable } = require('@mozilla/readability');
const TurndownService = require('turndown');
const { gfm } = require('turndown-plugin-gfm');

const NOISE_SELECTOR = 'script, style, noscript, template, iframe, svg, canvas, select, textarea, input, link, meta';
/** Below this share of the page's visible text, a "reader view" extract is judged to have missed the page. */
const MIN_ARTICLE_SHARE = 0.25;
const MIN_FENCE_LENGTH = 3;

function isHidden(element, view) {
  if (element.hidden || element.getAttribute('aria-hidden') === 'true') return true;
  const style = view.getComputedStyle(element);
  return style.display === 'none' || style.visibility === 'hidden';
}

function absoluteUrl(value, baseUrl) {
  if (!value) return '';
  try {
    return new URL(value, baseUrl).href;
  } catch {
    return value;
  }
}

/**
 * Deep-clone `root` without hidden elements and non-content tags, with absolute link and image URLs.
 * The live page is never modified.
 */
function cleanClone(root) {
  const doc = root.ownerDocument;
  const view = window;
  const clone = root.cloneNode(true);
  const liveElements = root.querySelectorAll('*');
  const clonedElements = clone.querySelectorAll('*');
  const hidden = [];
  liveElements.forEach((element, index) => {
    if (isHidden(element, view)) hidden.push(clonedElements[index]);
  });
  hidden.forEach((element) => element.remove());
  clone.querySelectorAll(NOISE_SELECTOR).forEach((element) => element.remove());
  clone.querySelectorAll('a[href]').forEach((link) => {
    link.setAttribute('href', absoluteUrl(link.getAttribute('href'), doc.baseURI));
  });
  clone.querySelectorAll('img').forEach((image) => {
    const source = image.getAttribute('src') || image.getAttribute('data-src') || '';
    if (!source || source.startsWith('data:')) {
      image.remove();
      return;
    }
    image.setAttribute('src', absoluteUrl(source, doc.baseURI));
  });
  return clone;
}

function createTurndown() {
  const service = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*'
  });
  service.use(gfm);
  service.addRule('labelledCodeBlock', {
    filter: (node) => node.nodeName === 'PRE',
    replacement: (content, node) => {
      const code = node.querySelector('code') || node;
      const classes = `${node.getAttribute('class') || ''} ${code.getAttribute('class') || ''}`;
      const language = (classes.match(/(?:language|lang)-([\w+#-]+)/) || [])[1] || '';
      const text = (code.textContent || '').replace(/\n+$/, '');
      const longestRun = Math.max(0, ...(text.match(/`+/g) || []).map((run) => run.length));
      const fence = '`'.repeat(Math.max(MIN_FENCE_LENGTH, longestRun + 1));
      return `\n\n${fence}${language}\n${text}\n${fence}\n\n`;
    }
  });
  return service;
}

function tidyMarkdown(markdown) {
  return markdown
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function textLength(node) {
  return (node.textContent || '').replace(/\s+/g, ' ').trim().length;
}

/**
 * Some syntax highlighters wrap code tokens in <button> for hover tooltips.
 * Reader view deletes buttons, which would silently drop those tokens, so turn them back into text first.
 */
function unwrapCodeButtons(root) {
  root.querySelectorAll('code button').forEach((button) => {
    button.replaceWith(button.textContent);
  });
  return root;
}

function tryReaderView(doc, mode, fullTextLength) {
  if (mode !== 'article' && !isProbablyReaderable(doc)) return null;
  const parsed = new Readability(unwrapCodeButtons(doc.cloneNode(true)), {
    serializer: (element) => element,
    // Keeps class names such as "language-js" so code blocks stay labelled.
    keepClasses: true
  }).parse();
  if (!parsed || !parsed.content) return null;
  const share = fullTextLength ? textLength(parsed.content) / fullTextLength : 0;
  if (mode !== 'article' && share < MIN_ARTICLE_SHARE) return null;
  return parsed;
}

/**
 * Turn the page into Markdown.
 * mode "article" forces reader-view extraction, "full" keeps the whole visible body,
 * and "auto" uses reader view only when the page looks like an article.
 */
function extractContent(doc, mode) {
  const turndown = createTurndown();
  const fullClone = cleanClone(doc.body);
  if (mode !== 'full') {
    let article = null;
    try {
      article = tryReaderView(doc, mode, textLength(fullClone));
    } catch (error) {
      console.warn('[website-keeper] reader view failed, keeping the full page instead:', error);
    }
    if (article) {
      const heading = article.title ? `# ${article.title}\n\n` : '';
      return {
        mode: 'article',
        markdown: tidyMarkdown(heading + turndown.turndown(article.content)),
        byline: article.byline || '',
        excerpt: article.excerpt || '',
        publishedTime: article.publishedTime || ''
      };
    }
  }
  return { mode: 'full', markdown: tidyMarkdown(turndown.turndown(fullClone)), byline: '', excerpt: '', publishedTime: '' };
}

module.exports = { extractContent, isHidden, absoluteUrl };
