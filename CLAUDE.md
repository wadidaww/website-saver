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
- `src/shared/layout.js` must stay free of DOM and Node APIs. Every tool shares it.
- After changing anything under `src/`, run `npm run build` and commit the regenerated files.
  `tests/build.test.js` fails when they are stale.
- Changing the output files or their fields is a format change: update `docs/format.md` and the
  `use-kept-site` skill in the same commit.
- New behaviour needs a test. Extend `tests/helpers/server.js` rather than calling real websites.
- Conventional commit messages (`feat:`, `fix:`, `test:`, `docs:`).
