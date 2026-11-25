"use strict";
var KeeperRecorderAgent = (() => {
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };

  // src/capture/selectors.js
  var require_selectors = __commonJS({
    "src/capture/selectors.js"(exports, module) {
      "use strict";
      var MAX_TEXT_LENGTH = 160;
      var STABLE_ATTRIBUTES = ["data-testid", "data-test", "data-qa", "name", "aria-label"];
      function closest(element, selector) {
        return window.Element.prototype.closest.call(element, selector);
      }
      function shortText(value, limit = MAX_TEXT_LENGTH) {
        const text = String(value || "").replace(/\s+/g, " ").trim();
        return text.length > limit ? `${text.slice(0, limit)}\u2026` : text;
      }
      var TYPED_SELECTOR = 'textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]';
      var UNREAD_SELECTOR = `${TYPED_SELECTOR}, script, style, noscript, template, [hidden], [aria-hidden="true"]`;
      function holdsTypedText(element) {
        return element.matches(TYPED_SELECTOR) || element.isContentEditable === true;
      }
      function textOf(element) {
        if (holdsTypedText(element)) return "";
        if (!element.querySelector(UNREAD_SELECTOR)) return element.textContent;
        const walker = element.ownerDocument.createTreeWalker(element, 4);
        const parts = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.parentElement.closest(UNREAD_SELECTOR)) parts.push(node.nodeValue);
        }
        return parts.join("");
      }
      function isUnique(doc, selector) {
        try {
          return doc.querySelectorAll(selector).length === 1;
        } catch {
          return false;
        }
      }
      function quoteAttribute(value) {
        return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
      }
      function nthOfType(element) {
        const siblings = element.parentElement ? Array.from(element.parentElement.children).filter((sibling) => sibling.tagName === element.tagName) : [];
        const tag = element.tagName.toLowerCase();
        return siblings.length > 1 ? `${tag}:nth-of-type(${siblings.indexOf(element) + 1})` : tag;
      }
      function selectorFor(element) {
        const doc = element.ownerDocument;
        const escape = window.CSS.escape;
        const idSelector = (node2) => node2.id ? `#${escape(node2.id)}` : "";
        if (idSelector(element) && isUnique(doc, idSelector(element))) return idSelector(element);
        const tag = element.tagName.toLowerCase();
        for (const attribute of STABLE_ATTRIBUTES) {
          const value = element.getAttribute(attribute);
          const candidate = value ? `${tag}[${attribute}=${quoteAttribute(value)}]` : "";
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
        return parts.join(" > ");
      }
      function classSelector(element) {
        const escape = window.CSS.escape;
        return element.tagName.toLowerCase() + Array.from(element.classList).map((name) => `.${escape(name)}`).join("");
      }
      module.exports = { TYPED_SELECTOR, closest, selectorFor, classSelector, nthOfType, shortText, textOf, holdsTypedText };
    }
  });

  // src/record/agent.js
  var require_agent = __commonJS({
    "src/record/agent.js"(exports, module) {
      var { TYPED_SELECTOR, closest, selectorFor, shortText, textOf, holdsTypedText } = require_selectors();
      var BINDING = "__keeperRecord";
      var INSTALLED = "__keeperRecorderInstalled";
      var ACTIONABLE = 'a[href], button, input, select, textarea, summary, label, [role], [onclick], [contenteditable=""], [contenteditable="true"]';
      var FIELD_TAGS = ["INPUT", "SELECT", "TEXTAREA"];
      var QUIET_MS = 600;
      var ACTION_WINDOW_MS = 5e3;
      var MAX_REPORTED = 10;
      var CHANGE_TEXT_LENGTH = 100;
      var CHANGES_PER_ACTION = 3;
      var MAX_FIELD_NAMES = 30;
      function send(message) {
        try {
          window[BINDING](JSON.stringify({ ...message, url: window.location.href, title: document.title }));
        } catch {
        }
      }
      function fieldLabel(field) {
        const label = field.labels && field.labels[0];
        return label && textOf(label) || field.getAttribute("aria-label") || field.getAttribute("placeholder") || field.getAttribute("name") || "";
      }
      function visitorIsActive() {
        const activation = window.navigator.userActivation;
        return !activation || activation.isActive;
      }
      function insideTypedArea(node) {
        const element = node.nodeType === 1 ? node : node.parentElement;
        return Boolean(element) && (holdsTypedText(element) || Boolean(closest(element, TYPED_SELECTOR)));
      }
      function fieldNames(form) {
        const names = [];
        for (const field of Array.from(form.querySelectorAll("input[name], select[name], textarea[name]")).slice(0, MAX_FIELD_NAMES)) {
          names.push(field.getAttribute("name"));
        }
        return names;
      }
      function describe(element) {
        const target = closest(element, ACTIONABLE) || element;
        const isField = FIELD_TAGS.includes(target.tagName) || holdsTypedText(target);
        const name = isField ? fieldLabel(target) : target.getAttribute("aria-label") || textOf(target) || target.getAttribute("title") || "";
        const description = {
          tag: target.tagName.toLowerCase(),
          text: shortText(name),
          selector: selectorFor(target)
        };
        const role = target.getAttribute("role");
        if (role) description.role = shortText(role, 40);
        if (target.tagName === "INPUT" || target.tagName === "BUTTON") description.type = target.type;
        if (isField && target.getAttribute("name")) description.name = shortText(target.getAttribute("name"), 100);
        if (target.tagName === "A" && target.href) description.href = target.href;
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
          if (type !== "click" && !visitorIsActive()) return;
          lastAction = Date.now();
          changesSinceAction = 0;
          try {
            const message = { type, target: describe(event.target) };
            if (type === "submit" && event.target.tagName === "FORM") message.fields = fieldNames(event.target);
            send(message);
          } catch {
          }
        };
        document.addEventListener("click", (event) => report("click", event), true);
        document.addEventListener("change", (event) => report("input", event), true);
        document.addEventListener("submit", (event) => report("submit", event), true);
        document.addEventListener(
          "keydown",
          (event) => {
            if (event.key === "Enter" && event.target instanceof window.Element && FIELD_TAGS.includes(event.target.tagName)) report("enter", event);
          },
          true
        );
        const flush = () => {
          timer = null;
          const shown = added.filter((node) => node.isConnected);
          const summary = { added: shown.length, removed };
          added = [];
          removed = 0;
          if (Date.now() - lastAction > ACTION_WINDOW_MS || summary.added === 0 && summary.removed === 0) return;
          if (changesSinceAction >= CHANGES_PER_ACTION) return;
          changesSinceAction += 1;
          const appeared = [];
          for (const node of shown.slice(0, MAX_REPORTED)) {
            try {
              appeared.push({ tag: node.tagName.toLowerCase(), text: shortText(textOf(node), CHANGE_TEXT_LENGTH), selector: selectorFor(node) });
            } catch {
            }
          }
          send({ type: "change", changes: { ...summary, appeared } });
        };
        new MutationObserver((mutations) => {
          for (const mutation of mutations) {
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
    }
  });
  return require_agent();
})();
