'use strict';

const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/', 'dist/', 'extension/lib/', 'userscript/', 'keeps/'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2022, sourceType: 'commonjs', globals: globals.node },
    rules: { 'no-var': 'error', 'prefer-const': 'error' }
  },
  {
    files: ['src/capture/**', 'src/record/**', 'src/ready/**', 'src/userscript/**', 'extension/*.js'],
    languageOptions: { globals: { ...globals.browser, ...globals.webextensions } }
  },
  {
    // Functions passed to page.evaluate() run inside the browser.
    files: ['cli/lib/browser.js', 'tests/**'],
    languageOptions: { globals: { ...globals.browser, chrome: 'readonly' } }
  }
];
