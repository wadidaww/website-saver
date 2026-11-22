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
      elements.json     links, buttons, fields, widgets, tables and repeated items, each with a CSS selector
      guide.md          optional: an AI's explanation of what each component is for (keeper analyze)
      guide.json        the same guide for programs
      screenshot.png    picture of the whole page, top to bottom
      page.pdf          optional: the whole page printed to PDF
```

`page.md` is for reading, `elements.json` and `page.html` are for building against or automating
the page, and `screenshot.png` (or `page.pdf`) shows what it looked like. The full format is in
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
HTML, elements or screenshot, add a PDF, and choose how the Markdown is made.

Notes:

- The extension only touches a page when you ask it to. It has no access to other tabs.
- The screenshot covers the whole page, top to bottom, and **PDF of the whole page** adds
  `page.pdf`. Both use Chrome's page debugger, so the first time you keep a page Chrome asks to
  allow "Access the page debugger backend", and it shows a "started debugging this browser" bar
  for the second or two the capture takes. If you say no, the screenshot shows only the visible
  part of the page and no PDF is made. The page is never scrolled or changed.
- The keyboard shortcut cannot ask for that permission. Use the popup once first.
- A screenshot stops at about 16,000 pixels of height. For longer pages use the PDF.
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
node cli/keeper.js analyze keeps        # a guide.md per page: what each component is for
```

Run `npm link` once to use it as `keeper` from anywhere.

| Command | What it does |
| --- | --- |
| `keeper save <url>...` | Keep one or more pages |
| `keeper crawl <url>` | Keep a site by following links on the same origin |
| `keeper unpack <file.keep.json>...` | Turn userscript bundles into page folders |
| `keeper index [folder]` | Rebuild `index.md` and `index.json` |
| `keeper combine [folder]` | Join each site's pages into one `site.md` |
| `keeper analyze [folder]` | Ask Claude what each interactive component is for and write `guide.md` and `guide.json` |

Useful options (see `keeper --help` for all of them):

- `--out <folder>` chooses where pages go (default `./keeps`).
- `--content auto|article|full` controls the Markdown. `auto` uses reader-view extraction on
  article-like pages and keeps the whole visible page otherwise.
- `--max-pages`, `--max-depth`, `--delay`, `--include <regex>`, `--exclude <regex>` shape a crawl.
- `--storage-state <file>` reuses a saved Playwright login for pages behind a sign-in.
- `--no-html`, `--no-screenshot` skip those files. The screenshot is always the whole page.
- `--pdf` also saves `page.pdf`, the whole page printed to PDF as it looks on screen.

The crawler stays on the starting site, obeys `robots.txt` (override with `--ignore-robots`),
pauses between pages, and skips downloads such as PDFs and images.

## AI analysis for automation and scraping

`elements.json` says what is on a page. `keeper analyze` adds what it means. It sends the page's
Markdown and element inventory to Claude and writes two files into the page folder:

- **Components**: each button, field, link group and custom widget, with what it is for, how to use
  it, what is expected to happen, and its selector.
- **Tasks**: what a visitor can get done on the page, as ordered steps over those selectors.
- **Data to scrape**: each table and list of alike items, the selector for one record, a selector
  and meaning for every field in it, and how to reach more records.
- **Cautions**: actions that spend money or change things, login walls, content missing from the
  copy, and selectors that depend on position.

```bash
export ANTHROPIC_API_KEY=...            # from https://platform.claude.com
node cli/keeper.js analyze keeps/example.com/shop     # one page
node cli/keeper.js analyze keeps                      # every kept page without a guide yet
```

Pages that already have a guide are skipped, so a run that stopped can be started again. Use
`--force` to redo them, `--model <id>` to choose the model (default `claude-opus-5-5`) and
`--effort low|medium|high|xhigh|max` to trade cost for depth (default `medium`). Each page is one
request, so analysing a large crawl costs accordingly. If the model declines a page, the request is
retried once on Anthropic's default fallback model for that case.

The AI points at elements by reference and the tool copies the selectors from `elements.json`, so
a guide never contains a selector that was not on the page. Its descriptions are still an AI's
reading of a saved copy: what happens after a click is often an inference, and the guide says so.

**Without an API key**, any AI can write the same guide:

```bash
node cli/keeper.js analyze keeps/example.com/shop --prompt > request.txt   # paste into an AI
node cli/keeper.js analyze keeps/example.com/shop --apply answer.json      # check and save its JSON answer
```

In Claude Code, the `analyze-kept-page` skill in `.claude/skills/` does these two steps for you:
ask "analyse the kept page keeps/example.com/shop".

The analysis sends the page's content to the Claude API. Everything else in website-keeper stays on
your machine.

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
- For building a feature against a page, add `page.html` and `screenshot.png`. A very long
  screenshot is hard for an AI to read; `page.pdf` splits the same page into pages it can read.
- For browser automation or scraping, run `keeper analyze` first and give it `guide.md`. Without a
  guide, give it `elements.json`: every entry has a selector that matched exactly one element when
  the page was kept, plus the landmark and heading it sits under.

`.claude/skills/use-kept-site/` is a ready-made skill that teaches Claude Code this layout, and
`.claude/skills/analyze-kept-page/` lets it write guides itself.

## Privacy

Capture reads the page as rendered in your browser, so anything visible on a logged-in page ends up
in the saved files. Typed form values are never read. Input values, CSRF and token meta tags,
scripts, frames and inline event handlers are removed from `page.html`, and secret-looking values
in the page address (such as `?token=`) are replaced with `REDACTED`. Tokens that appear in the
page's own text or links are kept as they are, so review a kept page before sharing it. Nothing is
sent anywhere and all files stay on your machine, with one exception you start yourself:
`keeper analyze` sends a page's Markdown and element inventory to the Claude API.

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
