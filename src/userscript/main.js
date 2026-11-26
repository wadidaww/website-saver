'use strict';
/* global WebsiteKeeper, GM_registerMenuCommand, GM_setClipboard */

// Appended after the capture bundle by scripts/build.js; WebsiteKeeper is in scope.

function keeperCapture(options) {
  return WebsiteKeeper.capture({ source: 'userscript', ...options });
}

function keeperFileBase(url) {
  return WebsiteKeeper.layout.pageDir(url).replace('/', '__');
}

function keeperDownload(fileName, mime, text) {
  const blobUrl = URL.createObjectURL(new Blob([text], { type: mime }));
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
}

function keeperRun(label, action) {
  try {
    action();
  } catch (error) {
    console.error('[website-keeper]', error);
    alert(`Website Keeper could not ${label}: ${error.message}`);
  }
}

GM_registerMenuCommand('Keep page as Markdown (.md)', () =>
  keeperRun('save the Markdown', () => {
    const bundle = keeperCapture({ includeHtml: false, includeElements: false });
    const pageFile = WebsiteKeeper.layout.bundleFiles(bundle).find((file) => file.name === 'page.md');
    keeperDownload(`${keeperFileBase(bundle.meta.url)}.md`, 'text/markdown', pageFile.text);
  })
);

GM_registerMenuCommand('Keep full page bundle (.keep.json)', () =>
  keeperRun('save the bundle', () => {
    const bundle = keeperCapture({});
    keeperDownload(`${keeperFileBase(bundle.meta.url)}.keep.json`, 'application/json', JSON.stringify(bundle));
  })
);

GM_registerMenuCommand('Copy page as Markdown', () =>
  keeperRun('copy the Markdown', () => {
    const bundle = keeperCapture({ includeHtml: false, includeElements: false });
    const pageFile = WebsiteKeeper.layout.bundleFiles(bundle).find((file) => file.name === 'page.md');
    GM_setClipboard(pageFile.text, 'text');
  })
);
