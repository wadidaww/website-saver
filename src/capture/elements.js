'use strict';

const { isHidden, absoluteUrl } = require('./content');

const LIMITS = { links: 1000, buttons: 300, fields: 300, forms: 50, headings: 300 };
const MAX_TEXT_LENGTH = 160;
const STABLE_ATTRIBUTES = ['data-testid', 'data-test', 'data-qa', 'name', 'aria-label'];
const BUTTON_SELECTOR = 'button, [role="button"], input[type="submit"], input[type="button"], input[type="reset"]';
const FIELD_SELECTOR = 'input:not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="hidden"]), select, textarea';

function shortText(value) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH)}…` : text;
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

function labelFor(field) {
  const label = field.labels && field.labels[0];
  return shortText(
    (label && label.textContent) || field.getAttribute('aria-label') || field.getAttribute('placeholder') || ''
  );
}

function collect(doc, selector, limit, describe) {
  const view = window;
  const visible = Array.from(doc.querySelectorAll(selector)).filter(
    (element) => !isHidden(element, view) && !element.closest('[hidden], [aria-hidden="true"]')
  );
  return { items: visible.slice(0, limit).map(describe), total: visible.length };
}

function describeField(field) {
  const tag = field.tagName.toLowerCase();
  const description = {
    tag,
    type: tag === 'input' ? field.type : tag,
    name: field.getAttribute('name') || '',
    label: labelFor(field),
    required: field.required === true,
    selector: selectorFor(field)
  };
  if (tag !== 'select') return description;
  return { ...description, options: Array.from(field.options).map((option) => shortText(option.textContent)) };
}

/**
 * Inventory of the things an automation would click or fill in.
 * Field values are deliberately never read.
 */
function collectElements(doc) {
  const links = collect(doc, 'a[href]', LIMITS.links, (link) => ({
    text: shortText(link.textContent || link.getAttribute('aria-label')),
    href: absoluteUrl(link.getAttribute('href'), doc.baseURI),
    selector: selectorFor(link)
  }));
  const buttons = collect(doc, BUTTON_SELECTOR, LIMITS.buttons, (button) => ({
    text: shortText(button.textContent || button.value || button.getAttribute('aria-label')),
    disabled: button.disabled === true,
    selector: selectorFor(button)
  }));
  const fields = collect(doc, FIELD_SELECTOR, LIMITS.fields, describeField);
  const forms = collect(doc, 'form', LIMITS.forms, (form) => ({
    action: absoluteUrl(form.getAttribute('action') || '', doc.baseURI),
    method: (form.getAttribute('method') || 'get').toLowerCase(),
    fields: Array.from(form.elements).map((field) => field.getAttribute('name')).filter(Boolean),
    selector: selectorFor(form)
  }));
  const headings = collect(doc, 'h1, h2, h3, h4, h5, h6', LIMITS.headings, (heading) => ({
    level: Number(heading.tagName.slice(1)),
    text: shortText(heading.textContent)
  }));
  const groups = { headings, links, buttons, fields, forms };
  const totals = Object.fromEntries(Object.entries(groups).map(([name, group]) => [name, group.total]));
  const items = Object.fromEntries(Object.entries(groups).map(([name, group]) => [name, group.items]));
  return { totals, ...items };
}

module.exports = { collectElements, selectorFor };
