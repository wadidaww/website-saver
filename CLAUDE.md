# CLAUDE.md

website-keeper saves web pages as AI-ready folders. Read `docs/design.md` and `docs/format.md` first.

## Commands

```bash
npm run build   # regenerate dist/, extension/lib/ and userscript/ from src/
npm test        # node:test; needs Playwright's Chromium
npm run lint
```

## Rules

- Plain CommonJS, Node 18.17+, no TypeScript. `const` over `let`, never `var`.
- `src/capture/` runs inside web pages: never modify the live page, never read form values.
- `src/record/agent.js` also runs inside web pages: same rules, and it reports only trusted events.
- `src/ready/agent.js` also runs inside web pages, while a list of links is kept: it may scroll the
  page and must put the position back, changes nothing else, and never reads form values.
- `src/shared/layout.js` must stay free of DOM and Node APIs. Every tool shares it. The same goes
  for `src/shared/batch.js` and `src/shared/readiness.js`.
- A new rule for "has the page finished loading" goes into `src/shared/readiness.js` with a unit
  test in `tests/readiness.test.js`, not into `extension/batch-runner.js`.
- After changing anything under `src/`, run `npm run build` and commit the regenerated files.
  `tests/build.test.js` fails when they are stale.
- Changing the output files or their fields is a format change: update `docs/format.md` and the
  `use-kept-site` skill in the same commit.
- `cli/lib/guide.js` must stay free of network and disk access. In a guide, selectors come only from
  `elements.json` through references. Never let model output supply a selector.
- Tests never call the Claude API. Pass a fake `ask` function to `analyzePage`.
- New behaviour needs a test. Extend `tests/helpers/server.js` rather than calling real websites.
- Conventional commit messages (`feat:`, `fix:`, `test:`, `docs:`).
