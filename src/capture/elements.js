'use strict';

const { isHidden, absoluteUrl } = require('./content');
const { closest, selectorFor, shortText, textOf, holdsTypedText } = require('./selectors');
const { collectTables, collectLists } = require('./regions');

const LIMITS = { links: 1000, buttons: 300, fields: 300, controls: 300, forms: 50, headings: 300 };
const HEADING_CONTEXT_LENGTH = 80;
const ATTRIBUTE_LENGTH = 60;
const BUTTON_SELECTOR = 'button, [role="button"], input[type="submit"], input[type="button"], input[type="reset"]';
const FIELD_SELECTOR = 'input:not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="hidden"]), select, textarea';
// Interactive things that are not native links, buttons or fields: custom widgets.
const CONTROL_SELECTOR = [
  'summary', '[role="tab"]', '[role="menuitem"]', '[role="switch"]', '[role="checkbox"]', '[role="radio"]',
  '[role="combobox"]', '[role="slider"]', '[role="option"]', '[role="textbox"]', '[contenteditable="true"]', '[aria-haspopup]', '[onclick]'
].join(', ');
const NATIVE_SELECTOR = `${BUTTON_SELECTOR}, ${FIELD_SELECTOR}, a[href]`;
const LANDMARK_SELECTOR = [
  'nav', 'header', 'footer', 'main', 'aside', 'form', 'dialog', '[role="dialog"]', '[role="navigation"]',
  '[role="search"]', '[role="banner"]', '[role="contentinfo"]', '[role="tablist"]', '[role="menu"]'
].join(', ');
const ARIA_STATES = ['expanded', 'haspopup', 'controls', 'pressed', 'selected', 'checked'];
const HEADING_TAG = /^H[1-6]$/;
const BUTTON_TYPES = ['submit', 'button', 'reset'];

function labelFor(field) {
  const label = field.labels && field.labels[0];
  return shortText(
    (label && label.textContent) || field.getAttribute('aria-label') || field.getAttribute('placeholder') || ''
  );
}

/** Maps every element to the text of the heading that comes before it in the page. */
function headingIndex(doc) {
  const index = new Map();
  let current = '';
  doc.body.querySelectorAll('*').forEach((element) => {
    if (HEADING_TAG.test(element.tagName)) current = shortText(textOf(element), HEADING_CONTEXT_LENGTH);
    index.set(element, current);
  });
  return index;
}

/** Where an element sits: its landmark (nav, form, dialog...), the heading above it, and its form. */
function locator(doc) {
  const headings = headingIndex(doc);
  const formSelectors = new Map();
  const formSelector = (form) => {
    if (!formSelectors.has(form)) formSelectors.set(form, selectorFor(form));
    return formSelectors.get(form);
  };
  return (element) => {
    const landmark = element.parentElement && closest(element.parentElement, LANDMARK_SELECTOR);
    const form = element.form || closest(element, 'form');
    const place = {
      region: landmark ? shortText(landmark.getAttribute('role'), ATTRIBUTE_LENGTH) || landmark.tagName.toLowerCase() : '',
      heading: headings.get(element) || ''
    };
    return form ? { ...place, form: formSelector(form) } : place;
  };
}

/** The ARIA states that say what a widget does when used (opens a menu, toggles, is selected). */
function ariaState(element) {
  const entries = ARIA_STATES.map((name) => [name, shortText(element.getAttribute(`aria-${name}`), ATTRIBUTE_LENGTH)]).filter(([, value]) => value);
  return entries.length > 0 ? { aria: Object.fromEntries(entries) } : {};
}

function buttonType(button) {
  const declared = String(button.getAttribute('type') || '').toLowerCase();
  if (BUTTON_TYPES.includes(declared)) return declared;
  return button.tagName === 'BUTTON' ? 'submit' : 'button';
}

/** A widget's name. For editable areas only its label, never what was typed into it. */
function controlName(control) {
  const label = control.getAttribute('aria-label') || control.title || control.getAttribute('aria-placeholder') || control.getAttribute('data-placeholder');
  return shortText(holdsTypedText(control) ? label : label || textOf(control));
}

/** Run `work`, or give `fallback` when a page has replaced a DOM property with one of its own elements. */
function guarded(work, fallback) {
  try {
    return work();
  } catch {
    return fallback;
  }
}

function collect(doc, selector, limit, describe, keep = () => true) {
  const view = window;
  const visible = Array.from(doc.querySelectorAll(selector)).filter((element) =>
    guarded(() => keep(element) && !isHidden(element, view) && !closest(element, '[hidden], [aria-hidden="true"]'), false)
  );
  const items = visible.slice(0, limit).map((element) => guarded(() => describe(element), null)).filter(Boolean);
  return { items, total: visible.length };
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
 * Inventory of the things an automation would click, fill in or read.
 * Field values are deliberately never read.
 */
function collectElements(doc) {
  const where = locator(doc);
  const links = collect(doc, 'a[href]', LIMITS.links, (link) => ({
    text: shortText(textOf(link) || link.getAttribute('aria-label')),
    href: absoluteUrl(link.getAttribute('href'), doc.baseURI),
    selector: selectorFor(link),
    ...where(link)
  }));
  const buttons = collect(doc, BUTTON_SELECTOR, LIMITS.buttons, (button) => ({
    text: shortText(button.getAttribute('aria-label') || textOf(button) || button.title),
    type: buttonType(button),
    disabled: button.disabled === true,
    selector: selectorFor(button),
    ...where(button),
    ...ariaState(button)
  }));
  const fields = collect(doc, FIELD_SELECTOR, LIMITS.fields, (field) => ({ ...describeField(field), ...where(field) }));
  const controls = collect(
    doc,
    CONTROL_SELECTOR,
    LIMITS.controls,
    (control) => ({
      role: shortText(control.getAttribute('role'), ATTRIBUTE_LENGTH) || control.tagName.toLowerCase(),
      text: controlName(control),
      selector: selectorFor(control),
      ...where(control),
      ...ariaState(control)
    }),
    (control) => !control.matches(NATIVE_SELECTOR)
  );
  const forms = collect(doc, 'form', LIMITS.forms, (form) => ({
    action: absoluteUrl(form.getAttribute('action') || '', doc.baseURI),
    method: (form.getAttribute('method') || 'get').toLowerCase(),
    fields: Array.from(form.elements).map((field) => field.getAttribute('name')).filter(Boolean),
    selector: selectorFor(form)
  }));
  const headings = collect(doc, 'h1, h2, h3, h4, h5, h6', LIMITS.headings, (heading) => ({
    level: Number(heading.tagName.slice(1)),
    text: shortText(textOf(heading))
  }));
  const groups = {
    headings, links, buttons, fields, controls, forms,
    tables: collectTables(doc, where),
    lists: collectLists(doc, where)
  };
  const totals = Object.fromEntries(Object.entries(groups).map(([name, group]) => [name, group.total]));
  const items = Object.fromEntries(Object.entries(groups).map(([name, group]) => [name, group.items]));
  return { totals, ...items };
}

module.exports = { collectElements, selectorFor };
