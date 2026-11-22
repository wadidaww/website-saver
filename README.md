# website-keeper

Save web pages and whole websites as folders an AI can read. Every kept page becomes the same
small set of files, whichever tool saved it:

```
keeps/
  example.com/
    index.md            list of every kept page on this site, with token counts
    index.json          the same list for programs
    site.md             optional: every page joined into one file (keeper combine)
    docs__getting-started/
      page.md           clean Markdown of the content, with a front-matter header
      page.html         the rendered page, scripts removed
      meta.json         URL, title, description, time kept, token estimate
      elements.json     links, buttons, form fields and forms, each with a CSS selector
      screenshot.png
```

`page.md` is for reading, `elements.json` and `page.html` are for building against or automating
the page, and `screenshot.png` shows what it looked like. The full format is in
[docs/format.md](docs/format.md).

## The three tools

| Tool | Best for | Saves to |
| --- | --- | --- |
| [Chrome extension](#chrome-extension) | The page you are looking at, including pages behind a login | `Downloads/website-keeper/` |
| [CLI](#cli) | Lists of URLs and whole sites | `./keeps/` |
| [Tampermonkey script](#tampermonkey-script) | Browsers where you do not want an extension | One `.md` or `.keep.json` file |

All three run the same capture script (`src/capture/`), so their output is identical.

## Chrome extension

1. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick the `extension/` folder.
2. On any page, click the Website Keeper icon and press **Keep this page**, or press `Alt+Shift+K`.

The page folder appears under `Downloads/website-keeper/<site>/<page>/`. **Copy as Markdown** puts
`page.md` on the clipboard instead, ready to paste into a chat. The popup lets you turn off the
HTML, elements or screenshot, and choose how the Markdown is made.

Notes:

- The extension only touches a page when you ask it to. It has no access to other tabs.
- The screenshot covers the visible part of the page. The CLI takes full-page screenshots.
- If Chrome is set to "Ask where to save each file", it will ask once per file. Turn that off in
  `chrome://settings/downloads` for one-click saving.
- Run `keeper index ~/Downloads/website-keeper` to build `index.md` for pages saved this way.

## CLI

Needs Node.js 18.17 or newer.

```bash
npm install
npx playwright install chromium

node cli/keeper.js save https://example.com/pricing https://example.com/about
node cli/keeper.js crawl https://example.com --max-pages 100
node cli/keeper.js combine keeps        # one site.md per site
```

Run `npm link` once to use it as `keeper` from anywhere.

| Command | What it does |
| --- | --- |
| `keeper save <url>...` | Keep one or more pages |
| `keeper crawl <url>` | Keep a site by following links on the same origin |
| `keeper unpack <file.keep.json>...` | Turn userscript bundles into page folders |
| `keeper index [folder]` | Rebuild `index.md` and `index.json` |
| `keeper combine [folder]` | Join each site's pages into one `site.md` |

Useful options (see `keeper --help` for all of them):

- `--out <folder>` chooses where pages go (default `./keeps`).
- `--content auto|article|full` controls the Markdown. `auto` uses reader-view extraction on
  article-like pages and keeps the whole visible page otherwise.
- `--max-pages`, `--max-depth`, `--delay`, `--include <regex>`, `--exclude <regex>` shape a crawl.
- `--storage-state <file>` reuses a saved Playwright login for pages behind a sign-in.
- `--no-html`, `--no-screenshot` skip those files.

The crawler stays on the starting site, obeys `robots.txt` (override with `--ignore-robots`),
pauses between pages, and skips downloads such as PDFs and images.

## Tampermonkey script

Install [Tampermonkey](https://www.tampermonkey.net/), then open
`userscript/website-keeper.user.js` and install it. The Tampermonkey menu gains three commands:

- **Keep page as Markdown (.md)** downloads `page.md`.
- **Keep full page bundle (.keep.json)** downloads everything in one file. Run
  `keeper unpack <file>` to turn it into the standard folder.
- **Copy page as Markdown** copies `page.md` to the clipboard.

## Using kept pages with an AI

- Point the assistant at `keeps/<site>/index.md` first. It lists every page with its size in tokens.
- For reading or summarising, give it `page.md` files, or `site.md` for a whole small site.
- For building a feature against a page, add `page.html` and `screenshot.png`.
- For browser automation, give it `elements.json`. Every entry has a selector that matched exactly
  one element when the page was kept.

`.claude/skills/use-kept-site/` is a ready-made skill that teaches Claude Code this layout.

## Privacy

Capture reads the page as rendered in your browser, so anything visible on a logged-in page ends up
in the saved files. Typed form values are never read. Input values, CSRF and token meta tags,
scripts, frames and inline event handlers are removed from `page.html`, and secret-looking values
in the page address (such as `?token=`) are replaced with `REDACTED`. Tokens that appear in the
page's own text or links are kept as they are, so review a kept page before sharing it. Nothing is
sent anywhere. All files stay on your machine.

## Limits

- Content inside iframes, shadow DOM and canvas elements is not captured.
- `page.html` keeps links to the site's stylesheets and images rather than copying them, so it
  looks right only while those are still online.
- Only keep pages you are allowed to copy, and respect each site's terms.

## Development

```bash
npm run build   # rebuild the capture script for the extension, CLI and userscript
npm test        # unit tests plus end-to-end tests in headless Chromium
npm run lint
```

The files in `dist/`, `extension/lib/` and `userscript/` are build outputs. They are committed so
the extension and userscript work straight from a clone, and a test fails if they go stale.
See [docs/design.md](docs/design.md) for how the project is put together.
