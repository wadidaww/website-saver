'use strict';

const { isHidden, absoluteUrl } = require('./content');
const { selectorFor, classSelector, nthOfType, shortText, textOf, holdsTypedText } = require('./selectors');

/**
 * Data regions: the parts of a page a scraper reads rather than clicks.
 * Tables, and groups of alike siblings such as result cards, product tiles or feed entries.
 */

const LIMITS = { tables: 50, lists: 30 };
const MIN_LIST_ITEMS = 3;
const MIN_ITEM_FIELDS = 2;
const MAX_ITEM_FIELDS = 8;
const MAX_TABLE_COLUMNS = 30;
const ITEMS_CHECKED = 10;
const FIELD_SHARE = 0.6;
const SAMPLE_LENGTH = 80;
// Bounds on the search, so a huge or hostile page cannot stall the capture.
const MAX_CANDIDATES = 200;
const MAX_ITEM_DESCENDANTS = 300;

function visible(element) {
  return !isHidden(element, window) && !element.closest('[hidden], [aria-hidden="true"]');
}

function cellTexts(row) {
  return Array.from(row.cells).slice(0, MAX_TABLE_COLUMNS).map((cell) => shortText(textOf(cell), SAMPLE_LENGTH));
}

const hasDataCell = (row) => Array.from(row.cells).some((cell) => cell.tagName === 'TD');

function describeTable(table, where) {
  const rows = Array.from(table.rows);
  const inBody = table.tBodies.length > 0;
  const dataRows = (inBody ? Array.from(table.tBodies).flatMap((body) => Array.from(body.rows)) : rows).filter(hasDataCell);
  if (dataRows.length === 0) return null;
  // A header row has only header cells. A row that starts with one is a data row with a row label.
  const headerRow = rows.find((row) => row.cells.length > 0 && !hasDataCell(row));
  const selector = selectorFor(table);
  return {
    caption: shortText(table.caption ? textOf(table.caption) : table.getAttribute('aria-label')),
    headers: headerRow ? cellTexts(headerRow) : [],
    rows: dataRows.length,
    sample: cellTexts(dataRows[0]),
    selector,
    rowSelector: `${selector} > ${inBody ? 'tbody > ' : ''}tr:has(> td)`,
    ...where(table)
  };
}

function collectTables(doc, where) {
  const tables = Array.from(doc.querySelectorAll('table'))
    .filter(visible)
    .map((table) => describeTable(table, where))
    .filter(Boolean);
  return { items: tables.slice(0, LIMITS.tables), total: tables.length };
}

/** What a scraper would take from an element: its link, its image address, or its text. */
function fieldValue(element, baseUrl) {
  if (holdsTypedText(element) || element.closest('select, textarea')) return null;
  if (element.tagName === 'A' && element.getAttribute('href')) {
    return { attribute: 'href', sample: absoluteUrl(element.getAttribute('href'), baseUrl), text: shortText(textOf(element), SAMPLE_LENGTH) };
  }
  if (element.tagName === 'IMG') {
    return { attribute: 'src', sample: absoluteUrl(element.getAttribute('src') || '', baseUrl), text: shortText(element.alt, SAMPLE_LENGTH) };
  }
  const ownText = Array.from(element.childNodes).some((node) => node.nodeType === 3 && node.nodeValue.trim());
  return ownText ? { attribute: 'text', sample: shortText(textOf(element), SAMPLE_LENGTH) } : null;
}

function relativePath(element, item) {
  const parts = [];
  for (let node = element; node && node !== item; node = node.parentElement) parts.unshift(nthOfType(node));
  return `:scope > ${parts.join(' > ')}`;
}

function matchesOnce(item, selector) {
  try {
    return item.querySelectorAll(selector).length === 1;
  } catch {
    return false;
  }
}

/** Selectors, relative to one item, for the pieces of data most items share. */
function itemFields(items, baseUrl) {
  const [first] = items;
  const checked = items.slice(0, ITEMS_CHECKED);
  const fields = [];
  for (const element of Array.from(first.querySelectorAll('*')).slice(0, MAX_ITEM_DESCENDANTS)) {
    if (fields.length >= MAX_ITEM_FIELDS) break;
    const value = fieldValue(element, baseUrl);
    if (!value) continue;
    const selector = [classSelector(element), relativePath(element, first)].find(
      (candidate) => checked.filter((item) => matchesOnce(item, candidate)).length >= checked.length * FIELD_SHARE
    );
    if (selector) fields.push({ selector, ...value });
  }
  return fields;
}

/** The largest group of alike, visible children of a container, if it is big enough to be a list. */
function alikeChildren(container) {
  const groups = new Map();
  for (const child of container.children) {
    const key = classSelector(child);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(child);
  }
  const [key, items] = Array.from(groups).sort((a, b) => b[1].length - a[1].length)[0] || ['', []];
  const shown = items.filter(visible);
  return shown.length >= MIN_LIST_ITEMS ? { key, items: shown } : null;
}

function collectLists(doc, where) {
  const candidates = [];
  for (const container of doc.body.querySelectorAll('*')) {
    // A form can have its DOM properties replaced by its own fields (name="children"), so skip forms.
    if (container instanceof window.HTMLFormElement) continue;
    try {
      if (container.children.length < MIN_LIST_ITEMS || container.closest('table, select, svg')) continue;
      const group = alikeChildren(container);
      if (group) candidates.push({ container, ...group });
    } catch {
      // Not a container we can read safely.
    }
  }
  // Prefer the biggest groups, and never report a list that sits inside or around one already taken.
  candidates.sort((a, b) => b.items.length - a.items.length);
  const taken = [];
  for (const candidate of candidates.slice(0, MAX_CANDIDATES)) {
    if (taken.some((list) => list.container.contains(candidate.container) || candidate.container.contains(list.container))) continue;
    const fields = itemFields(candidate.items, doc.baseURI);
    if (fields.length >= MIN_ITEM_FIELDS) taken.push({ ...candidate, fields });
  }
  const lists = taken.slice(0, LIMITS.lists).map((list) => {
    const selector = selectorFor(list.container);
    const itemSelector = `${selector} > ${list.key}`;
    // Counted with the selector itself, so the number is what a scraper using it will get.
    return { items: doc.querySelectorAll(itemSelector).length, selector, itemSelector, fields: list.fields, ...where(list.container) };
  });
  return { items: lists, total: taken.length };
}

module.exports = { collectTables, collectLists };
