'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const layout = require('../../src/shared/layout');

const INDEX_FORMAT = 'website-keeper-index/1';
const PAGE_FILE_NAMES = ['page.md', 'meta.json', 'page.html', 'elements.json', 'screenshot.png', 'page.pdf'];
const GUIDE_FILE_NAMES = ['guide.json', 'guide.md'];

function assertInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Refusing to write outside the output folder: ${child}`);
  }
}

function fileBuffer(file) {
  if (file.dataUrl) return Buffer.from(file.dataUrl.slice(file.dataUrl.indexOf(',') + 1), 'base64');
  return Buffer.from(file.text, 'utf8');
}

/** Write one captured page to "<outDir>/<host>/<slug>/". Returns the page folder. */
async function writeBundle(outDir, bundle) {
  const files = layout.bundleFiles(bundle);
  const directory = path.join(outDir, layout.pageDir(bundle.meta.url));
  assertInside(outDir, directory);
  await fs.mkdir(directory, { recursive: true });
  // Re-saving with fewer files (for example --no-screenshot) must not leave an older copy behind.
  // A guide points into the elements.json it was written from, so it does not survive a re-save.
  const stale = [...PAGE_FILE_NAMES, ...GUIDE_FILE_NAMES].filter((name) => !files.some((file) => file.name === name));
  await Promise.all(stale.map((name) => fs.rm(path.join(directory, name), { force: true })));
  await Promise.all(files.map((file) => fs.writeFile(path.join(directory, file.name), fileBuffer(file))));
  return directory;
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function subdirectories(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

/** Every kept page directly inside a site folder, sorted by URL. */
async function readPages(siteDir) {
  const pages = [];
  for (const name of await subdirectories(siteDir)) {
    const meta = await readJson(path.join(siteDir, name, 'meta.json'));
    if (!meta || typeof meta.url !== 'string') continue;
    const files = (await fs.readdir(path.join(siteDir, name))).sort();
    pages.push({ dir: name, meta, files });
  }
  return pages.sort((a, b) => a.meta.url.localeCompare(b.meta.url));
}

function indexMarkdown(siteName, pages, generatedAt) {
  const totalTokens = pages.reduce((sum, page) => sum + ((page.meta.stats && page.meta.stats.approxTokens) || 0), 0);
  const rows = pages.map((page) => {
    const cell = (value) => String(value).replace(/[\\|[\]()<>`]/g, '\\$&').replace(/\s+/g, ' ');
    const title = cell(page.meta.title || page.dir);
    const tokens = (page.meta.stats && page.meta.stats.approxTokens) || 0;
    return `| [${title}](${page.dir}/page.md) | ${cell(page.meta.url)} | ${tokens} | ${cell(page.meta.capturedAt || '')} |`;
  });
  return [
    `# ${siteName}`,
    '',
    `${pages.length} kept pages, about ${totalTokens} tokens of Markdown. Index generated ${generatedAt}.`,
    '',
    'Each page folder holds `page.md` (content), `page.html` (rendered HTML), `meta.json`,',
    '`elements.json` (links, buttons, forms and data regions with CSS selectors) and `screenshot.png`.',
    'Pages analysed with `keeper analyze` also hold `guide.md`: what each component is for.',
    '',
    '| Page | URL | Tokens | Kept at |',
    '| --- | --- | --- | --- |',
    ...rows,
    ''
  ].join('\n');
}

/** Rebuild index.json and index.md for one site folder. Returns the number of pages indexed. */
async function rebuildIndex(siteDir) {
  const pages = await readPages(siteDir);
  const generatedAt = new Date().toISOString();
  const index = {
    format: INDEX_FORMAT,
    site: path.basename(path.resolve(siteDir)),
    generatedAt,
    pages: pages.map((page) => ({
      dir: page.dir,
      url: page.meta.url,
      title: String(page.meta.title || ''),
      description: String(page.meta.description || ''),
      capturedAt: page.meta.capturedAt || '',
      approxTokens: (page.meta.stats && page.meta.stats.approxTokens) || 0,
      files: page.files
    }))
  };
  await fs.writeFile(path.join(siteDir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
  await fs.writeFile(path.join(siteDir, 'index.md'), indexMarkdown(index.site, pages, generatedAt));
  return pages.length;
}

/** Site folders under `root`: `root` itself if it holds pages, otherwise its children that do. */
async function findSiteDirs(root) {
  if ((await readPages(root)).length > 0) return [root];
  const sites = [];
  for (const name of await subdirectories(root)) {
    const candidate = path.join(root, name);
    if ((await readPages(candidate)).length > 0) sites.push(candidate);
  }
  return sites;
}

/** Join every page.md of a site into one site.md, for pasting a whole site into an AI. */
async function combineSite(siteDir) {
  const pages = await readPages(siteDir);
  const parts = [];
  for (const page of pages) {
    const markdown = await fs.readFile(path.join(siteDir, page.dir, 'page.md'), 'utf8').catch(() => '');
    if (markdown) parts.push(`<!-- page: ${page.meta.url} -->\n\n${markdown.trim()}\n`);
  }
  const target = path.join(siteDir, 'site.md');
  await fs.writeFile(target, parts.join('\n---\n\n'));
  return { target, pages: parts.length };
}

module.exports = { writeBundle, rebuildIndex, findSiteDirs, combineSite, readPages };
