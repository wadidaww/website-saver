'use strict';

const MAX_TEXT_LENGTH = 160;
const STABLE_ATTRIBUTES = ['data-testid', 'data-test', 'data-qa', 'name', 'aria-label'];

/** `element.closest`, immune to a form field named "closest" shadowing the method on its form. */
function closest(element, selector) {
  return window.Element.prototype.closest.call(element, selector);
}

function shortText(value, limit = MAX_TEXT_LENGTH) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

const TYPED_SELECTOR = 'textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]';

// Text that is typed, is code, or is hidden from the visitor is left out of every label and sample.
const UNREAD_SELECTOR = `${TYPED_SELECTOR}, script, style, noscript, template, [hidden], [aria-hidden="true"]`;

/** True for elements whose text is something the visitor typed, which is never recorded. */
function holdsTypedText(element) {
  return element.matches(TYPED_SELECTOR) || element.isContentEditable === true;
}

/** An element's text without typed, scripted or hidden parts inside it. */
function textOf(element) {
  if (holdsTypedText(element)) return '';
  if (!element.querySelector(UNREAD_SELECTOR)) return element.textContent;
  const walker = element.ownerDocument.createTreeWalker(element, 4);
  const parts = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement.closest(UNREAD_SELECTOR)) parts.push(node.nodeValue);
  }
  return parts.join('');
}

function isUnique(doc, selector) {
  try {
    return doc.querySelectorAll(selector).length === 1;
  } catch {
    return false;
  }
}

function quoteAttribute(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function nthOfType(element) {
  const siblings = element.parentElement
    ? Array.from(element.parentElement.children).filter((sibling) => sibling.tagName === element.tagName)
    : [];
  const tag = element.tagName.toLowerCase();
  return siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(element) + 1})` : tag;
}

/** A CSS selector that finds exactly this element, preferring ids and stable test attributes. */
function selectorFor(element) {
  const doc = element.ownerDocument;
  const escape = window.CSS.escape;
  const idSelector = (node) => (node.id ? `#${escape(node.id)}` : '');
  if (idSelector(element) && isUnique(doc, idSelector(element))) return idSelector(element);
  const tag = element.tagName.toLowerCase();
  for (const attribute of STABLE_ATTRIBUTES) {
    const value = element.getAttribute(attribute);
    const candidate = value ? `${tag}[${attribute}=${quoteAttribute(value)}]` : '';
    if (candidate && isUnique(doc, candidate)) return candidate;
  }
  const parts = [];
  let node = element;
  while (node && node !== doc.documentElement) {
    if (idSelector(node) && isUnique(doc, idSelector(node))) {
      parts.unshift(idSelector(node));
      break;
    }
    parts.unshift(nthOfType(node));
    node = node.parentElement;
  }
  return parts.join(' > ');
}

/** "tag.class1.class2" for an element, the way a scraper would address many alike elements. */
function classSelector(element) {
  const escape = window.CSS.escape;
  return element.tagName.toLowerCase() + Array.from(element.classList).map((name) => `.${escape(name)}`).join('');
}

module.exports = { TYPED_SELECTOR, closest, selectorFor, classSelector, nthOfType, shortText, textOf, holdsTypedText };
