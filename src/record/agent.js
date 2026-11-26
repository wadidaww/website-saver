'use strict';

/**
 * Recorder agent. Runs inside a page while the extension is recording, in a world of its own that
 * page scripts cannot reach. It reports what the visitor does (clicks, form use, submits) and when
 * the page changes afterwards. It never changes the page and never reads what was typed.
 */

const { TYPED_SELECTOR, closest, selectorFor, shortText, textOf, holdsTypedText } = require('../capture/selectors');

const BINDING = '__keeperRecord';
const INSTALLED = '__keeperRecorderInstalled';
const ACTIONABLE = 'a[href], button, input, select, textarea, summary, label, [role], [onclick], [contenteditable=""], [contenteditable="true"]';
const FIELD_TAGS = ['INPUT', 'SELECT', 'TEXTAREA'];
const QUIET_MS = 600;
// A change counts as the result of an action only when it follows one this closely.
const ACTION_WINDOW_MS = 5000;
const MAX_REPORTED = 10;
const CHANGE_TEXT_LENGTH = 100;
// Page changes reported per user action, so a page that keeps changing cannot flood the recording.
const CHANGES_PER_ACTION = 3;
const MAX_FIELD_NAMES = 30;

function send(message) {
  try {
    window[BINDING](JSON.stringify({ ...message, url: window.location.href, title: document.title }));
  } catch {
    // The recording has stopped; there is nobody to tell.
  }
}

function fieldLabel(field) {
  const label = field.labels && field.labels[0];
  return (label && textOf(label)) || field.getAttribute('aria-label') || field.getAttribute('placeholder') || field.getAttribute('name') || '';
}

/**
 * True while the visitor is interacting with the page. Page scripts can fire trusted submit and
 * change events (form.requestSubmit(), checkbox.click()) without the visitor, but cannot fake this.
 */
function visitorIsActive() {
  const activation = window.navigator.userActivation;
  return !activation || activation.isActive;
}

/** True when a DOM change is inside an editor or text box, where it is the visitor's typing. */
function insideTypedArea(node) {
  const element = node.nodeType === 1 ? node : node.parentElement;
  return Boolean(element) && (holdsTypedText(element) || Boolean(closest(element, TYPED_SELECTOR)));
}

/** Names (never values) of a form's fields, so the recorder can hide them in page addresses. */
function fieldNames(form) {
  const names = [];
  for (const field of Array.from(form.querySelectorAll('input[name], select[name], textarea[name]')).slice(0, MAX_FIELD_NAMES)) {
    names.push(field.getAttribute('name'));
  }
  return names;
}

/** What was acted on. For fields only the label, kind and name, never the value. */
function describe(element) {
  const target = closest(element, ACTIONABLE) || element;
  const isField = FIELD_TAGS.includes(target.tagName) || holdsTypedText(target);
  const name = isField ? fieldLabel(target) : target.getAttribute('aria-label') || textOf(target) || target.getAttribute('title') || '';
  const description = {
    tag: target.tagName.toLowerCase(),
    text: shortText(name),
    selector: selectorFor(target)
  };
  const role = target.getAttribute('role');
  if (role) description.role = shortText(role, 40);
  if (target.tagName === 'INPUT' || target.tagName === 'BUTTON') description.type = target.type;
  if (isField && target.getAttribute('name')) description.name = shortText(target.getAttribute('name'), 100);
  if (target.tagName === 'A' && target.href) description.href = target.href;
  return description;
}

function install() {
  let lastAction = 0;
  let changesSinceAction = 0;
  let added = [];
  let removed = 0;
  let timer = null;

  const report = (type, event) => {
    if (!event.isTrusted || !(event.target instanceof window.Element)) return;
    // A trusted click always comes from the visitor; other trusted events can come from page script.
    if (type !== 'click' && !visitorIsActive()) return;
    lastAction = Date.now();
    changesSinceAction = 0;
    try {
      const message = { type, target: describe(event.target) };
      if (type === 'submit' && event.target.tagName === 'FORM') message.fields = fieldNames(event.target);
      send(message);
    } catch {
      // A page that shadows DOM properties must not break its own recording.
    }
  };

  document.addEventListener('click', (event) => report('click', event), true);
  document.addEventListener('change', (event) => report('input', event), true);
  document.addEventListener('submit', (event) => report('submit', event), true);
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Enter' && event.target instanceof window.Element && FIELD_TAGS.includes(event.target.tagName)) report('enter', event);
    },
    true
  );

  const flush = () => {
    timer = null;
    const shown = added.filter((node) => node.isConnected);
    const summary = { added: shown.length, removed };
    added = [];
    removed = 0;
    if (Date.now() - lastAction > ACTION_WINDOW_MS || (summary.added === 0 && summary.removed === 0)) return;
    if (changesSinceAction >= CHANGES_PER_ACTION) return;
    changesSinceAction += 1;
    const appeared = [];
    for (const node of shown.slice(0, MAX_REPORTED)) {
      try {
        appeared.push({ tag: node.tagName.toLowerCase(), text: shortText(textOf(node), CHANGE_TEXT_LENGTH), selector: selectorFor(node) });
      } catch {
        // Skip nodes that cannot be described.
      }
    }
    send({ type: 'change', changes: { ...summary, appeared } });
  };

  // Observe the document, not its root element: on pages loaded while recording, this runs before
  // the root element exists.
  new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      // Typing into an editor changes its DOM. That is the visitor's text, not a page change.
      if (insideTypedArea(mutation.target)) continue;
      mutation.addedNodes.forEach((node) => {
        if (node.nodeType === 1 && added.length < 500) added.push(node);
      });
      removed += Array.from(mutation.removedNodes).filter((node) => node.nodeType === 1).length;
    }
    if (added.length === 0 && removed === 0) return;
    clearTimeout(timer);
    timer = setTimeout(flush, QUIET_MS);
  }).observe(document, { childList: true, subtree: true });
}

if (window.top === window && !window[INSTALLED]) {
  window[INSTALLED] = true;
  install();
}

module.exports = { BINDING };
