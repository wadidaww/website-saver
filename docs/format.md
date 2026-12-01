# Kept-page format (`website-keeper/1`)

## Folder names

- Site folder: the host, with `:` replaced by `_` (`example.com`, `localhost_3000`).
- Page folder: the URL path with `/` replaced by `__` (`/docs/intro` becomes `docs__intro`).
  The home page is `index`. A query string adds `--q<hash>`. Only letters, digits, `.`, `_` and
  `-` are ever used. When a path cannot be written exactly that way (non-Latin characters, very
  long paths, names that would clash), a short hash is added so two pages never share a folder,
  for example `wiki-1a2b3c4d`.

Saving the same URL again overwrites its folder, so each folder is always the latest copy.

## `page.md`

YAML front matter followed by Markdown.

```markdown
---
title: "Getting started"
url: "https://example.com/docs/getting-started"
captured_at: "2026-11-22T06:30:00.000Z"
description: "Install and run the thing."
content_mode: "article"
---

# Getting started
...
```

`content_mode` is `article` when reader-view extraction was used (navigation, sidebars and footers
dropped) and `full` when the whole visible page was converted. Links and images are absolute URLs.
Hidden elements, scripts, styles and form controls are left out. Tables use GitHub-style syntax and
code blocks are fenced with their language when the page declares one.

## `meta.json`

| Field | Meaning |
| --- | --- |
| `url`, `canonicalUrl` | Address of the page as loaded, and its declared canonical URL. Values of secret-looking query parameters (`token`, `api_key`, `session` and similar) are replaced with `REDACTED` |
| `title`, `description`, `siteName`, `author`, `publishedTime`, `image`, `language` | From the page's metadata |
| `capturedAt` | ISO 8601 time the page was kept |
| `contentMode` | `article` or `full`, as above |
| `stats` | `words`, `characters` and `approxTokens` (characters ÷ 4) of the Markdown |
| `viewport` | Browser window size at capture |
| `tool` | `name`, `version` and `source` (`extension`, `cli` or `userscript`) |

## `elements.json`

What a script or agent would interact with or read. Only visible elements are listed.

```json
{
  "totals": { "headings": 3, "links": 42, "buttons": 5, "fields": 2, "controls": 2, "forms": 1, "tables": 1, "lists": 1 },
  "headings": [{ "level": 1, "text": "Sign in" }],
  "links": [{ "text": "Pricing", "href": "https://example.com/pricing", "selector": "nav > a:nth-of-type(2)", "region": "nav", "heading": "" }],
  "buttons": [{ "text": "Sort by", "type": "button", "disabled": false, "selector": "#sort", "region": "main", "heading": "Results", "aria": { "expanded": "false", "haspopup": "menu" } }],
  "fields": [{ "tag": "input", "type": "email", "name": "email", "label": "Email address", "required": true, "selector": "#email", "region": "form", "heading": "Sign in", "form": "#login" }],
  "controls": [{ "role": "tab", "text": "Sale", "selector": "#tabs > div:nth-of-type(2)", "region": "tablist", "heading": "Shop", "aria": { "selected": "false" } }],
  "forms": [{ "action": "https://example.com/session", "method": "post", "fields": ["csrf", "email"], "selector": "#login" }],
  "tables": [{ "caption": "Rates by region", "headers": ["Region", "Days", "Cost"], "rows": 2, "sample": ["Local", "2", "$5"], "selector": "#rates", "rowSelector": "#rates > tbody > tr:has(> td)", "region": "main", "heading": "Shipping rates" }],
  "lists": [{ "items": 24, "selector": "#results", "itemSelector": "#results > li.card", "fields": [{ "selector": "a.title", "attribute": "href", "sample": "https://example.com/p/lamp", "text": "Lamp" }, { "selector": "span.price", "attribute": "text", "sample": "$10.00" }], "region": "main", "heading": "Results" }]
}
```

- `selector` matched exactly one element at capture time. Ids and `data-testid`-style attributes
  are preferred over positional paths.
- `region` is the nearest landmark around the element (`nav`, `header`, `main`, `footer`, `aside`,
  `form`, `dialog`, or an ARIA role such as `search`, `tablist`, `menu`). `heading` is the text of
  the heading that comes before it. `form` is the selector of the form it belongs to. Together
  they say where on the page a component sits.
- `buttons[].text` is the accessible name: `aria-label` when there is one, else the visible text.
  `type` is `submit`, `button` or `reset`. `aria` holds the states that are set
  (`expanded`, `haspopup`, `controls`, `pressed`, `selected`, `checked`).
- `controls` are custom widgets that are not native links, buttons or fields: tabs, menu items,
  switches, comboboxes, `<summary>`, editable regions and elements with a click handler.
- `tables` describe data tables. `rowSelector` matches every data row and `rows` is how many it
  matched. `headers` comes from a row made only of header cells; `sample` is the first data row.
- `lists` are groups of three or more alike siblings (result cards, product tiles, feed entries).
  `itemSelector` matches every item and `items` is how many it matched, hidden ones included. Each entry of `fields` has a `selector` to run inside one
  item and the `attribute` to take from it (`text`, `href` or `src`). Only fields found in most
  items are listed, at most 8.
- `totals` is the real count. Lists are capped (1000 links, 300 buttons, 300 fields, 300 controls,
  50 forms, 50 tables, 30 lists), so a total larger than the list length means the list was cut.
- Field values are never recorded, and neither is text inside `textarea` or editable regions,
  wherever it would appear. `select` fields include their `options`.

## `guide.json` and `guide.md`

Written by `keeper analyze`: an AI's explanation of the page for automation and scraping.
`guide.md` is the same content for reading. Both are removed when the page is saved again.

```json
{
  "format": "website-keeper-guide/1",
  "url": "https://example.com/shop", "title": "Shop", "capturedAt": "...", "generatedAt": "...",
  "generator": { "tool": "website-keeper", "model": "...", "incompleteInput": [] },
  "summary": "A product listing. Visitors search, sort and add products to a cart.",
  "pageType": "search results",
  "components": [{
    "name": "Add to cart", "kind": "button", "purpose": "Puts the product of the same card into the cart.",
    "action": "click", "effect": "Likely updates the cart without leaving the page.",
    "elements": [{ "ref": "buttons[2]", "selector": "#results > li:nth-of-type(1) > button", "text": "Add to cart" }]
  }],
  "tasks": [{
    "goal": "Search for a product",
    "steps": [{ "action": "fill", "detail": "Type the product words.", "ref": "fields[0]", "selector": "input[name=\"q\"]" }],
    "result": "The results list shows matching products."
  }],
  "data": [{
    "name": "Products", "kind": "list", "description": "One card per product.", "ref": "lists[0]",
    "selector": "#results", "recordSelector": "#results > li.card", "records": 24,
    "fields": [{ "name": "price", "meaning": "Price in dollars.", "selector": "span.price", "attribute": "text", "sample": "$10.00" }],
    "pagination": "Follow the Next page link."
  }],
  "cautions": ["Add to cart changes the visitor's cart."],
  "unresolved": []
}
```

- Every `selector` is copied from `elements.json` through its `ref` (`buttons[2]` is the third
  entry of `buttons`). The AI never writes selectors, so a guide cannot contain an invented one.
  References the AI gave that do not exist are left out and listed in `unresolved`.
- `action` is one of `click`, `fill`, `select`, `check`, `upload`, `navigate`, `hover`, `submit`,
  `read`, `wait`. A step without an element has no `ref` or `selector`.
- In `data`, `recordSelector` matches every record and each field's `selector` runs inside one
  record. Table fields also carry `column` (zero-based) and `header`, and their selector is
  `:scope > :nth-child(n)`, the nth cell of the row.
- `generator.incompleteInput` lists what did not fit in the request (for example
  `"links: 200 of 1200 listed"`). It is empty when the AI saw everything.
- `purpose`, `effect`, `detail` and the other sentences are an AI's reading of untrusted page
  content. Treat them as hints. `effect` is often an inference, because a saved copy cannot show
  what happens after a click.

## `page.html`

The rendered DOM at capture time, as one UTF-8 file. Scripts, frames, plugins, inline event
handlers and `javascript:` links are removed, every input value and CSRF or token meta tag is
blanked, and a `<base>` tag points relative URLs back at the original site. The file starts with a
Content Security Policy tag that stops scripts, frames and form submission, so opening a saved
page cannot run code.

## `screenshot.png`

The whole page from top to bottom, from the CLI and from the extension. The extension scrolls the
page and joins one photo per screen, with fixed and sticky elements shown once at the top, and
stops at about 32,000 pixels of height. When the tab is not in front it uses the page debugger
instead (up to about 16,000 pixels), and the visible area when that cannot attach either. Not
produced by the userscript.

## `page.pdf`

Optional. The whole page printed to PDF with backgrounds, laid out with the screen styles rather
than the site's print stylesheet. Written by `keeper save --pdf` / `keeper crawl --pdf` and by the
extension when "PDF of the whole page" is on. Not produced by the userscript.

## `index.json`, `index.md`, `site.md`

Written per site folder by the CLI. `index.json` (`website-keeper-index/1`) lists each page's
`dir`, `url`, `title`, `description`, `capturedAt`, `approxTokens` and `files`. `index.md` is the
same as a Markdown table. `site.md` joins every `page.md`, each introduced by
`<!-- page: <url> -->`.

## `.keep.json` bundle

The capture result as a single JSON object, produced by the userscript and read by `keeper unpack`:

```json
{ "format": "website-keeper/1", "meta": {}, "markdown": "...", "html": "...", "elements": {}, "screenshot": "data:image/png;base64,...", "pdf": "data:application/pdf;base64,..." }
```

`html`, `elements`, `screenshot` and `pdf` are optional.

## Recording (`website-keeper-recording/1`)

Written by the extension's Record button when the recording stops, under
`website-keeper/recordings/<YYYYMMDD-HHMMSS>/` (local time of the start):

```text
recording.json
recording.md
steps/
  001-example.com--pricing/     page.md, page.html, meta.json, elements.json, screenshot.png
  003-example.com--pricing/
```

Each folder in `steps/` is an ordinary kept page showing the page right after that step. The
number is the step's `index`. `start` and `navigate` snapshots have a screenshot of the visible
area. `change` snapshots have none, because by then the page may show what the visitor typed.

`recording.json`:

```json
{
  "format": "website-keeper-recording/1",
  "id": "20261125-151112",
  "startedAt": "2026-11-25T07:11:12.711Z",
  "endedAt": "2026-11-25T07:14:53.063Z",
  "snapshots": 4,
  "notes": [],
  "steps": [
    { "index": 1, "at": "...", "tab": 12, "type": "start", "url": "https://example.com/shop", "title": "Shop", "snapshot": "steps/001-example.com--shop" },
    { "index": 2, "at": "...", "tab": 12, "type": "click", "url": "...", "title": "Shop", "target": { "tag": "button", "text": "Sort by", "selector": "#sort", "type": "button" } },
    { "index": 3, "at": "...", "tab": 12, "type": "change", "url": "...", "title": "Shop", "changes": { "added": 1, "removed": 0, "appeared": [{ "tag": "ul", "text": "Price: low to high", "selector": "#sort-menu" }] }, "snapshot": "steps/003-example.com--shop" }
  ]
}
```

| Step `type` | Meaning | Extra fields |
| --- | --- | --- |
| `start` | Recording began on this page | `snapshot` |
| `navigate` | A page finished loading in a recorded tab | `snapshot` |
| `tab` | A new tab was opened from a recorded tab and joined the recording | |
| `click` | The user clicked an element | `target` |
| `input` | The user changed a form field. The value is never recorded | `target` |
| `enter` | The user pressed Enter in a field | `target` |
| `submit` | A form was submitted | `target` |
| `change` | The page's DOM changed within five seconds of a user action | `changes`, `snapshot` |

`target` has `tag`, `text` (the visible name or field label), `selector`, and when they apply
`role`, `type`, `name` (a field's name attribute) and `href`. Field values are never recorded. Once
the visitor fills in a field, the value of the query parameter with that field's name is replaced
with `REDACTED` in every later `url`, `href` and snapshot, as are secret-looking parameters. `changes` has the counts `added` and `removed` and up to a few
`appeared` elements, each with `tag`, `text` and `selector`. `snapshot` is missing when the limit of
300 snapshots was reached (`notes` says so), when the page could not be read (`snapshotError`), or
when the tab had already moved to another page by the time the snapshot was due
(`snapshotSkipped`). Steps stop after 2,000. `tab` is Chrome's tab id
and only tells steps in different tabs apart.

`recording.md` is the same timeline as a Markdown table, one row per step, with a link to each
snapshot's `page.md`.
