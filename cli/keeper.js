#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { openBrowser, capturePage } = require('./lib/browser');
const { crawl } = require('./lib/crawl');
const store = require('./lib/store');
const analysis = require('./lib/analyze');
const { GuideError } = require('./lib/guide');
const layout = require('../src/shared/layout');

const HELP = `website-keeper: save web pages as AI-ready folders

Usage
  keeper save <url> [more urls]     Keep one or more pages
  keeper crawl <url>                Keep a whole site, following same-site links
  keeper unpack <file.keep.json>    Turn bundles from the userscript into page folders
  keeper index [folder]             Rebuild index.json / index.md (for example after using the extension)
  keeper combine [folder]           Join every page.md of each site into one site.md
  keeper analyze [folder]           Ask Claude what each interactive component is for; writes guide.md
                                    and guide.json into each page folder (needs ANTHROPIC_API_KEY)

Options
  -o, --out <folder>        Where to keep pages (default: ./keeps)
      --content <mode>      Markdown content: auto, article or full (default: auto)
      --no-html             Skip page.html
      --no-screenshot       Skip screenshot.png (a picture of the whole page)
      --pdf                 Also save page.pdf, the whole page printed to PDF
      --wait <ms>           Extra wait after the page loads
      --timeout <ms>        Page load timeout (default: 30000)
      --storage-state <f>   Playwright storage state file, for pages behind a login
      --headed              Show the browser window

Crawl options
      --max-pages <n>       Stop after this many pages (default: 50)
      --max-depth <n>       How many links deep to follow (default: 3)
      --delay <ms>          Pause between pages (default: 500)
      --include <regex>     Only keep URLs matching this
      --exclude <regex>     Never keep URLs matching this
      --ignore-robots       Do not check robots.txt

Analyze options
      --force               Analyse pages again that already have a guide
      --model <id>          Claude model to ask (default: ${analysis.DEFAULT_MODEL})
      --effort <level>      low, medium, high, xhigh or max (default: ${analysis.DEFAULT_EFFORT})
      --prompt              Print the request for one page instead of calling Claude,
                            to paste into any AI
      --apply <file>        Check an AI's JSON answer for one page and write its guide
`;

const OPTION_SPEC = {
  out: { type: 'string', short: 'o', default: 'keeps' },
  content: { type: 'string', default: 'auto' },
  'no-html': { type: 'boolean', default: false },
  'no-screenshot': { type: 'boolean', default: false },
  pdf: { type: 'boolean', default: false },
  wait: { type: 'string' },
  timeout: { type: 'string' },
  'storage-state': { type: 'string' },
  headed: { type: 'boolean', default: false },
  'max-pages': { type: 'string' },
  'max-depth': { type: 'string' },
  delay: { type: 'string' },
  include: { type: 'string' },
  exclude: { type: 'string' },
  'ignore-robots': { type: 'boolean', default: false },
  force: { type: 'boolean', default: false },
  model: { type: 'string' },
  effort: { type: 'string' },
  prompt: { type: 'boolean', default: false },
  apply: { type: 'string' },
  help: { type: 'boolean', short: 'h', default: false }
};

class UsageError extends Error {}

function wholeNumber(value, name) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) throw new UsageError(`--${name} must be a whole number, got "${value}".`);
  return number;
}

function pattern(value, name) {
  if (value === undefined) return undefined;
  try {
    return new RegExp(value);
  } catch (error) {
    throw new UsageError(`--${name} is not a valid regular expression: ${error.message}`);
  }
}

function captureOptions(values) {
  if (!['auto', 'article', 'full'].includes(values.content)) {
    throw new UsageError(`--content must be auto, article or full, got "${values.content}".`);
  }
  return {
    content: values.content,
    includeHtml: !values['no-html'],
    includeScreenshot: !values['no-screenshot'],
    includePdf: values.pdf,
    wait: wholeNumber(values.wait, 'wait'),
    timeout: wholeNumber(values.timeout, 'timeout')
  };
}

function requireUrls(urls) {
  if (urls.length === 0) throw new UsageError('Give at least one URL.');
  urls.forEach((url) => {
    try {
      layout.hostDir(url);
    } catch (error) {
      throw new UsageError(`"${url}" cannot be kept: ${error.message}`);
    }
  });
  return urls;
}

async function reindex(siteDirs) {
  for (const siteDir of new Set(siteDirs)) {
    const count = await store.rebuildIndex(siteDir);
    console.log(`indexed ${count} pages in ${path.join(siteDir, 'index.md')}`);
  }
}

async function withBrowser(values, work) {
  const { browser, context } = await openBrowser({ headed: values.headed, storageState: values['storage-state'] });
  try {
    return await work(context);
  } finally {
    await browser.close();
  }
}

async function commandSave(urls, values) {
  const options = captureOptions(values);
  requireUrls(urls);
  let failures = 0;
  const siteDirs = [];
  await withBrowser(values, async (context) => {
    for (const url of urls) {
      try {
        const directory = await store.writeBundle(values.out, await capturePage(context, url, options));
        siteDirs.push(path.dirname(directory));
        console.log(`saved ${url} -> ${directory}`);
      } catch (error) {
        failures += 1;
        console.error(`failed ${url}: ${error.message}`);
      }
    }
  });
  await reindex(siteDirs);
  return failures === 0 ? 0 : 1;
}

async function commandCrawl(urls, values) {
  const options = captureOptions(values);
  if (urls.length !== 1) throw new UsageError('crawl takes exactly one start URL.');
  requireUrls(urls);
  const limits = {
    maxPages: wholeNumber(values['max-pages'], 'max-pages'),
    maxDepth: wholeNumber(values['max-depth'], 'max-depth'),
    delay: wholeNumber(values.delay, 'delay'),
    include: pattern(values.include, 'include'),
    exclude: pattern(values.exclude, 'exclude'),
    ignoreRobots: values['ignore-robots']
  };
  const definedLimits = Object.fromEntries(Object.entries(limits).filter(([, value]) => value !== undefined));
  const result = await withBrowser(values, (context) =>
    crawl(urls[0], definedLimits, {
      capture: (url) => capturePage(context, url, options),
      save: (bundle) => store.writeBundle(values.out, bundle),
      log: (line) => console.log(line)
    })
  );
  await reindex(result.saved.map((page) => path.dirname(page.dir)));
  console.log(
    `done: ${result.saved.length} saved, ${result.skipped.length} skipped, ${result.remaining} links left unvisited.`
  );
  return result.saved.length > 0 ? 0 : 1;
}

async function commandUnpack(files, values) {
  if (files.length === 0) throw new UsageError('Give at least one .keep.json file.');
  const siteDirs = [];
  let failures = 0;
  for (const file of files) {
    try {
      const bundle = JSON.parse(await fs.readFile(file, 'utf8'));
      const directory = await store.writeBundle(values.out, bundle);
      siteDirs.push(path.dirname(directory));
      console.log(`unpacked ${file} -> ${directory}`);
    } catch (error) {
      failures += 1;
      console.error(`failed ${file}: ${error.message}`);
    }
  }
  await reindex(siteDirs);
  return failures === 0 ? 0 : 1;
}

async function siteDirsFor(folders, values) {
  const root = folders[0] || values.out;
  const siteDirs = await store.findSiteDirs(root);
  if (siteDirs.length === 0) throw new UsageError(`No kept pages found under ${root}.`);
  return siteDirs;
}

async function commandIndex(folders, values) {
  await reindex(await siteDirsFor(folders, values));
  return 0;
}

async function commandCombine(folders, values) {
  for (const siteDir of await siteDirsFor(folders, values)) {
    const result = await store.combineSite(siteDir);
    console.log(`combined ${result.pages} pages into ${result.target}`);
  }
  return 0;
}

/** Page folders named by the argument: the folder itself when it is a page, else every page of every site in it. */
async function pageDirsFor(folders, values) {
  const root = folders[0] || values.out;
  const isPage = await fs.access(path.join(root, 'meta.json')).then(() => true, () => false);
  if (isPage) return [root];
  const pageDirs = [];
  for (const siteDir of await siteDirsFor(folders, values)) {
    for (const page of await store.readPages(siteDir)) pageDirs.push(path.join(siteDir, page.dir));
  }
  return pageDirs;
}

async function singlePage(folders, values, flag) {
  const pageDirs = await pageDirsFor(folders, values);
  if (pageDirs.length !== 1) throw new UsageError(`${flag} works on one page folder, and ${folders[0] || values.out} holds ${pageDirs.length}.`);
  return pageDirs[0];
}

function describeGuide(pageDir, guide) {
  const dropped = guide.unresolved.length > 0 ? `, ${guide.unresolved.length} unknown references left out` : '';
  return `analysed ${pageDir}: ${guide.components.length} components, ${guide.tasks.length} tasks, ${guide.data.length} data regions${dropped}`;
}

async function commandAnalyze(folders, values) {
  if (values.effort !== undefined && !analysis.EFFORTS.includes(values.effort)) {
    throw new UsageError(`--effort must be one of ${analysis.EFFORTS.join(', ')}, got "${values.effort}".`);
  }
  if (values.prompt && values.apply !== undefined) throw new UsageError('Use --prompt or --apply, not both.');
  if (values.prompt) {
    const prompt = analysis.promptFor(await analysis.readPage(await singlePage(folders, values, '--prompt')));
    console.log(`${prompt.system}\n\nAnswer with one JSON object matching this JSON Schema, and nothing else:\n${JSON.stringify(analysis.ANSWER_SCHEMA)}\n\n${prompt.user}`);
    return 0;
  }
  if (values.apply !== undefined) {
    const pageDir = await singlePage(folders, values, '--apply');
    const page = await analysis.readPage(pageDir);
    const answer = await analysis.readAnswer(values.apply);
    const notes = analysis.promptFor(page).notes;
    console.log(describeGuide(pageDir, await analysis.writeGuide(pageDir, page, answer, { model: values.model || 'unknown', notes })));
    await reindex([path.dirname(path.resolve(pageDir))]);
    return 0;
  }
  const pageDirs = await pageDirsFor(folders, values);
  const ask = analysis.createClaudeAsker({ model: values.model, effort: values.effort });
  let failures = 0;
  const siteDirs = [];
  try {
    for (const pageDir of pageDirs) {
      if (!values.force && (await analysis.hasGuide(pageDir))) {
        console.log(`skipped ${pageDir}: already has a guide (use --force to redo it)`);
        continue;
      }
      try {
        console.log(describeGuide(pageDir, await analysis.analyzePage(pageDir, ask)));
        siteDirs.push(path.dirname(path.resolve(pageDir)));
      } catch (error) {
        if (error instanceof analysis.SetupError || !(error instanceof analysis.AnalysisError || error instanceof GuideError)) throw error;
        failures += 1;
        console.error(`failed ${pageDir}: ${error.message}`);
      }
    }
  } finally {
    // Pages analysed before a failure still belong in the index.
    await reindex(siteDirs);
  }
  return failures === 0 ? 0 : 1;
}

const COMMANDS = {
  analyze: commandAnalyze,
  save: commandSave,
  crawl: commandCrawl,
  unpack: commandUnpack,
  index: commandIndex,
  combine: commandCombine
};

async function main(argv) {
  const { values, positionals } = parseArgs({ args: argv, options: OPTION_SPEC, allowPositionals: true });
  const [commandName, ...rest] = positionals;
  if (values.help || !commandName) {
    console.log(HELP);
    return 0;
  }
  const command = COMMANDS[commandName];
  if (!command) throw new UsageError(`Unknown command "${commandName}". Run "keeper --help".`);
  return command(rest, values);
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    const expected = error instanceof UsageError || error instanceof analysis.AnalysisError || error instanceof GuideError || error.code;
    console.error(expected ? `keeper: ${error.message}` : error);
    process.exitCode = error instanceof UsageError ? 2 : 1;
  });
