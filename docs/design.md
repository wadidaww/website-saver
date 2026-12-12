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
| `src/shared/batch.js`, `src/shared/readiness.js`, `src/ready/agent.js`, `extension/batch-runner.js` | Keeping a list of links. `batch.js` is the pure list, settings and progress record, `readiness.js` the pure decision "has this page finished loading", the agent reports from inside the page and scrolls it, the runner opens the tabs and keeps them |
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

## Keeping a list of links

The runner (`extension/batch-runner.js`) opens one link at a time in a new tab in front, waits for
the page, calls the same `keepTab` as the Keep button, and closes the tab. One at a time and in
front, because a background tab does not paint: its IntersectionObservers never fire, its timers
are slowed, and `captureVisibleTab` cannot photograph it.

**Access.** The Keep button works through `activeTab`, which a tab the extension opened does not
have. So the list page asks for optional host access, at the click that starts the list, for the
sites in the list and their `www` twins, or for every site when the user ticks that. Recording
uses the debugger to avoid host access; here that would keep the debugging bar up for the whole
list and would not make `captureVisibleTab` work. The price of asking per site: a redirect to
another site cannot be read (the link fails and says so), and `webRequest` reports only requests
to and from allowed sites.

**Where a link ends up.** Access adds up over lists and is not taken back, so "allowed" is not the
same as "asked for in this list". A hostile page in the list could send its tab to another allowed
site where the user is signed in, and that page would be saved under the hostile link's name.
Before keeping, the runner therefore compares the tab's final address with the link
(`sameSite` in `batch.js`: same host, `www` aside) and fails the link on a mismatch. Only the
"every site" setting, which the user chooses to follow redirects, turns that into a warning.

**When is a page loaded.** `src/shared/readiness.js` is a pure function from samples to
`wait`, `scroll`, `ready` or `timeout`, so every rule has a unit test with a made-up clock. Four
times a second the runner gives it:

- the tab status from `chrome.tabs`;
- requests in progress and time since the last one, counted with `chrome.webRequest` for that tab.
  Sockets, beacons and media are left out (of the count and of the quiet clock), and a request open longer than `stalePendingMs` is taken
  for a stream or long poll;
- a report from `src/ready/agent.js` in the page: `readyState`, time since the last DOM mutation
  (children and text only, attribute changes are mostly animation), time since the last resource
  finished (`PerformanceObserver`, which also sees requests to sites `webRequest` may not report),
  element count, text length and page height, font loading, images in progress, visible spinners
  and skeletons, and whether the page is blank.

The rules, and why:

- *All signals at once.* "No requests" alone is wrong for an app that waits 400 ms before its first
  fetch, "DOM quiet" alone is wrong while a slow answer is on its way.
- *Steady pages.* A carousel or clock mutates for ever. If element count, text length and height
  stayed within 1% for three quiet times, mutations stop counting.
- *Hints have a limit.* Spinner detection goes by class names and ARIA, and a page may show such an
  element for ever. Spinners and blankness hold a page only while nothing else is loading, for ten
  seconds, once per document.
- *Scroll, then settle again.* When everything is quiet the agent scrolls to the bottom and back
  (the window, or the largest scrolling panel when the window does not scroll), waiting at the
  bottom for an endless list to grow, within limits. The page must then be quiet once more. A page
  that never goes quiet is scrolled anyway half way through the wait.
- *A new document starts over.* The agent's state dies with its document, so a redirect done by
  script shows up as a new document id and the checks restart; the longest wait does not.
- *The longest wait ends it.* The page is kept with a warning naming what was still loading, or
  failed, as the user chose.

Failures are sorted by whether trying again can help: network errors and 5xx/408/429 answers are
retried with a growing rest, while 4xx answers, downloads, closed tabs and missing access are not.
The answer code and network error come from the main-frame request in `webRequest`.

Like the scrolling screenshot, the agent changes the live page only by scrolling it, and puts the
position and the one style it sets back. It never reads a field's value. It runs in the
extension's isolated world, so page scripts cannot call it or forge its report. Its report is
still treated as numbers and short strings: the one string taken from the page (the label of a
spinner) is cut in the page and again in `updateItem`, and the batch page shows every text with
`textContent`.

Every write to a link's progress carries the list's id and the attempt's cancel mark, and is
dropped when the list was cancelled or replaced meanwhile. Rests are slept in slices with an
extension call between them, and the open batch page asks for the status every 20 seconds, because
Chrome stops a worker that sits on a bare timer and only an event starts it again.

The progress record lives in `chrome.storage.session`, written through one queue. The batch page
only reads it and sends commands. When the service worker is stopped mid-list, the next start
closes the tab left behind and puts the interrupted link back in the queue, unless its attempts are
used up, so a page that crashes the worker cannot loop for ever.
