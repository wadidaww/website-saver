# Design

## Why

Kept pages are input for an AI: to read, to build features against, and to automate. So the output
is plain files with predictable names, sized and labelled so an assistant can decide what to load.

## Goals

- One output format, whichever tool saved the page.
- Work on pages behind a login (extension) and on whole sites (CLI).
- Clean Markdown first, with the raw material (HTML, selectors, screenshot) alongside.
- Nothing leaves the machine, and typed secrets are not saved.

## Not goals (yet)

- A pixel-perfect offline mirror with every asset copied.
- Scheduled re-capture or change tracking.
- Iframe, shadow DOM and canvas content.

## Approaches considered

1. **Separate tools, separate extractors.** Quick to start, but the extension and crawler would
   drift and an AI would see two dialects of output. Rejected.
2. **Server-side fetch and convert (no browser).** Fast and light, but misses JavaScript-rendered
   pages and cannot see logged-in pages. Rejected as the base, since most app pages need a browser.
3. **One in-page capture script shared by every tool (chosen).** `src/capture/` runs inside the
   page and returns a JSON bundle. The extension injects it into the active tab, the CLI injects it
   through Playwright, and the userscript embeds it. `src/shared/layout.js` turns a bundle into
   files, so naming is identical everywhere.

## Parts

| Part | Role |
| --- | --- |
| `src/capture/` | Reader view (Mozilla Readability) and Markdown (Turndown + GFM), HTML snapshot, elements inventory, metadata |
| `src/shared/layout.js` | Folder and file naming, bundle validation. Pure, no DOM or Node APIs |
| `scripts/build.js` | Bundles the capture script with esbuild for each tool |
| `extension/` | Manifest V3. The service worker injects the script on request, an offscreen page makes blob URLs, `chrome.downloads` writes the files |
| `cli/` | `save`, `crawl`, `unpack`, `index`, `combine`, `analyze`. Breadth-first crawl with robots.txt, depth, page and scope limits |
| `cli/lib/guide.js`, `cli/lib/analyze.js` | The AI guide. `guide.js` is pure: prompt, answer schema, joining the answer to the capture, Markdown. `analyze.js` reads the page folder and calls the Claude API |
| `userscript/` | Tampermonkey menu commands for Markdown and bundle download |

Readability and Turndown were adopted rather than hand-written: both are maintained, permissively
licensed, and already handle the long tail of real-world HTML.

## How ECC was used

The build followed the workflow from the ECC repository:

- `orch-build-mvp` / `orch-pipeline`: design first, then thin vertical slices (capture, CLI,
  extension, userscript), each with tests, then review, then conventional commits.
- `search-first` and `rules/common/development-workflow.md`: adopt proven libraries before writing
  custom code.
- `rules/common/coding-style.md`, `testing.md` and `security.md`: small focused files, no mutation
  of captured data or the live page, validation at boundaries, tests for every behaviour.
- `code-reviewer` and `security-reviewer` agents reviewed the result before the pull request.
  Their findings (crawl redirects, folder-name collisions, download races, saved-page script
  execution, robots.txt backtracking, address forging) were fixed and each has a regression test.

## AI guide

Capture stays deterministic: `elements.json` records what is there, where it sits (landmark,
heading, form) and which regions hold data (tables, repeated items). Meaning is added afterwards by
`keeper analyze`, so capture works offline and in the extension, and a page can be analysed again
with a better model without visiting the site.

The model answers with references into `elements.json` (`buttons[2]`), never with selectors. The
tool resolves them, drops the ones that do not exist, and renders `guide.md` with every model-written
sentence escaped. Page content is untrusted, so it travels inside a randomly named tag and the
answer is constrained to a JSON Schema. The worst a hostile page can do is make the prose of its own
guide wrong.

## Whole-page screenshot and PDF in the extension

An extension can photograph only the visible area unless it either scrolls the page and stitches
the pieces, or uses the page debugger. Scrolling changes the live page, repeats sticky headers and
cannot make a PDF, so the extension uses the debugger (`Page.captureScreenshot` beyond the viewport
and `Page.printToPDF`). `debugger` is an optional permission, asked for on first use from the popup
and attached only to the tab being kept, for the length of the capture. Without it the extension
falls back to the visible area, so the install-time permissions stay as small as before.

