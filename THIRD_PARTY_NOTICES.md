# Third-party notices

The built capture script (`dist/keeper.js`, `extension/lib/keeper.js` and
`userscript/website-keeper.user.js`) bundles the following open-source libraries.

| Library | Licence | Copyright | Source |
| --- | --- | --- | --- |
| @mozilla/readability | Apache-2.0 | Copyright (c) 2010 Arc90 Inc | <https://github.com/mozilla/readability> |
| turndown | MIT | Copyright (c) 2017 Dom Christie | <https://github.com/mixmark-io/turndown> |
| turndown-plugin-gfm | MIT | Copyright (c) 2017 Dom Christie | <https://github.com/mixmark-io/turndown-plugin-gfm> |

The full licence texts are in [`LICENSES/`](LICENSES/):

- [`LICENSES/readability.txt`](LICENSES/readability.txt), with the full Apache License 2.0 in
  [`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt)
- [`LICENSES/turndown.txt`](LICENSES/turndown.txt)
- [`LICENSES/turndown-plugin-gfm.txt`](LICENSES/turndown-plugin-gfm.txt)

`npm run build` also writes all of them, with website-keeper's own MIT licence, into
`extension/LICENSES.txt`, so the extension folder carries them when it is zipped or published on
its own.
