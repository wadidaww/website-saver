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
| `src/record/agent.js`, `extension/recorder.js`, `src/shared/recording.js` | Recording. The agent runs in each recorded page and reports what the user did, the recorder keeps the timeline and snapshots, `recording.js` is the pure format and Markdown |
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
the pieces, or uses the page debugger.

The screenshot scrolls (`extension/screenshot.js`), because that is what the user asked for and
what they expect to see: lazy images load on the way, and pages whose layout only fits the window
(full-height sections, inner widths) look as they do on screen, which `captureBeyondViewport`
often gets wrong. It goes to the top, takes one `captureVisibleTab` photo per screen at most twice
a second (Chrome's limit), and joins them on an `OffscreenCanvas` in the service worker
(`src/shared/stitch.js` plans the joins). Fixed elements are hidden after the first photo and
sticky ones are set to `position: relative`, which keeps the layout, so headers appear once. Every
style it sets is inline with `!important`, remembered and put back, and the scroll position is
restored, even when the capture fails. This is the one place the extension changes the live page,
and only for the seconds of a keep the user asked for. The capture code in `src/capture/` still
never touches the page. `captureVisibleTab` photographs whatever tab is in front, so the extension
checks before and after each photo that the kept tab is still in front at the same address, and
gives up otherwise.

The PDF uses the debugger (`Page.printToPDF`), and so does the screenshot when the tab is not in
front or scrolling fails (`Page.captureScreenshot` beyond the viewport). Chrome does not allow
`debugger` as an optional permission, so it is a regular one. It is attached only to the tab being
kept, for the length of the capture, and the extension falls back to the visible area when it
cannot attach.

## Recording

Record keeps the pages visited, the HTML changes and the clicks of one browsing session. It reuses
the page debugger rather than content scripts and host permissions: the debugger is already a
permission, it follows a tab across every site without asking for access to all websites, and its
bar tells the user plainly that recording is on.

- The agent is installed with `Page.addScriptToEvaluateOnNewDocument` in an isolated world, so page
  scripts cannot see or call it. It reports through a `Runtime.addBinding` binding limited to that
  world. It reports only trusted events, and for everything but clicks only while the page has
  user activation: page scripts can fire trusted submit and change events
  (`form.requestSubmit()`, `checkbox.click()`), but cannot fake activation.
- The service worker treats every report as hostile: unknown fields are dropped and every string
  is cut to a fixed length (`stepFromAgent` in `src/shared/recording.js`).
- Field values are never read. A GET form still puts them in the address, so the recorder learns
  the names of the fields the visitor filled in and replaces those parameters with `REDACTED` in
  every address it keeps, including the page's own address inside each snapshot.
- It never modifies the page and never reads a field's value, in line with the capture rules.
- DOM changes are noisy, so a `change` step and its snapshot are made only when mutations follow a
  user action within five seconds and then stay quiet for 600 ms, at most three per action.
  Mutations inside editors are ignored, because they are the visitor's typing.
- Steps are processed one at a time, behind snapshots that take a while. The page address is taken
  when an event happens, and a snapshot is skipped when the tab has moved on since.
- The service worker can be stopped by Chrome at any time, so the timeline lives in
  `chrome.storage.session` and every event goes through one queue.
- Snapshots are written as they are taken, the timeline when the recording stops. The timeline is
  dropped only after it is saved. Every text from a page is escaped in `recording.md`, because an
  AI will read it.
