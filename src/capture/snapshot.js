'use strict';

/** Elements that can run code or load other documents when the saved file is opened. */
const ACTIVE_CONTENT_SELECTOR = 'script, noscript, iframe, frame, object, embed, template, meta[http-equiv]';
const SECRET_META_SELECTOR = 'meta[name*="csrf" i], meta[name*="token" i], meta[name*="nonce" i]';
const URL_ATTRIBUTES = ['href', 'src', 'action', 'formaction', 'data', 'xlink:href', 'poster', 'srcdoc'];
const UNSAFE_URL = /^\s*(?:javascript|vbscript|data:text\/html)/i;

function stripUnsafeUrls(element) {
  URL_ATTRIBUTES.filter((name) => element.hasAttribute(name) && (name === 'srcdoc' || UNSAFE_URL.test(element.getAttribute(name)))).forEach(
    (name) => element.removeAttribute(name)
  );
}

function stripEventHandlers(element) {
  Array.from(element.attributes)
    .filter((attribute) => attribute.name.toLowerCase().startsWith('on'))
    .forEach((attribute) => element.removeAttribute(attribute.name));
}

/**
 * The rendered page as standalone HTML: scripts, frames, plugins and inline handlers removed,
 * every input value and token-carrying meta tag blanked, and a <base> added so relative URLs still resolve.
 */
function snapshotHtml(doc) {
  const clone = doc.documentElement.cloneNode(true);
  clone.querySelectorAll(ACTIVE_CONTENT_SELECTOR).forEach((element) => element.remove());
  clone.querySelectorAll(SECRET_META_SELECTOR).forEach((element) => element.remove());
  stripEventHandlers(clone);
  clone.querySelectorAll('*').forEach((element) => {
    stripEventHandlers(element);
    stripUnsafeUrls(element);
  });
  clone.querySelectorAll('input').forEach((input) => input.removeAttribute('value'));
  clone.querySelectorAll('meta[charset], base').forEach((element) => element.remove());

  const head = clone.querySelector('head') || clone.insertBefore(doc.createElement('head'), clone.firstChild);
  const base = doc.createElement('base');
  base.setAttribute('href', doc.baseURI);
  const charset = doc.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  head.prepend(charset, base);
  return `<!DOCTYPE html>\n${clone.outerHTML}\n`;
}

module.exports = { snapshotHtml };
