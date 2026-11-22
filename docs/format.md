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

What a script or agent would interact with. Only visible elements are listed.

```json
{
  "totals": { "headings": 3, "links": 42, "buttons": 5, "fields": 2, "forms": 1 },
  "headings": [{ "level": 1, "text": "Sign in" }],
  "links": [{ "text": "Pricing", "href": "https://example.com/pricing", "selector": "nav > a:nth-of-type(2)" }],
  "buttons": [{ "text": "Sign in", "disabled": false, "selector": "button[data-testid=\"sign-in\"]" }],
  "fields": [{ "tag": "input", "type": "email", "name": "email", "label": "Email address", "required": true, "selector": "#email" }],
  "forms": [{ "action": "https://example.com/session", "method": "post", "fields": ["csrf", "email"], "selector": "#login" }]
}
```

- `selector` matched exactly one element at capture time. Ids and `data-testid`-style attributes
  are preferred over positional paths.
- `totals` is the real count. Lists are capped (1000 links, 300 buttons, 300 fields, 50 forms),
  so a total larger than the list length means the list was cut.
- Field values are never recorded. `select` fields include their `options`.

## `page.html`

The rendered DOM at capture time, as one UTF-8 file. Scripts, frames, plugins, inline event
handlers and `javascript:` links are removed, every input value and CSRF or token meta tag is
blanked, and a `<base>` tag points relative URLs back at the original site. The file starts with a
Content Security Policy tag that stops scripts, frames and form submission, so opening a saved
page cannot run code.

## `screenshot.png`

Full page from the CLI, visible area from the extension. Not produced by the userscript.

## `index.json`, `index.md`, `site.md`

Written per site folder by the CLI. `index.json` (`website-keeper-index/1`) lists each page's
`dir`, `url`, `title`, `description`, `capturedAt`, `approxTokens` and `files`. `index.md` is the
same as a Markdown table. `site.md` joins every `page.md`, each introduced by
`<!-- page: <url> -->`.

## `.keep.json` bundle

The capture result as a single JSON object, produced by the userscript and read by `keeper unpack`:

```json
{ "format": "website-keeper/1", "meta": {}, "markdown": "...", "html": "...", "elements": {}, "screenshot": "data:image/png;base64,..." }
```

`html`, `elements` and `screenshot` are optional.
