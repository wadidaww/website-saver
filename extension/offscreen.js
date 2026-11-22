'use strict';

// Service workers cannot create blob URLs, so this hidden page does it for them.

async function toBlobUrl(file) {
  if (file.dataUrl) {
    const response = await fetch(file.dataUrl);
    return URL.createObjectURL(await response.blob());
  }
  // Never typed as HTML: these blobs live on the extension's own origin and are only ever downloaded.
  return URL.createObjectURL(new Blob([file.text], { type: 'application/octet-stream' }));
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !message || message.target !== 'offscreen') return false;
  if (message.type === 'create-urls') {
    Promise.all(message.files.map(toBlobUrl))
      .then((urls) => sendResponse({ ok: true, urls }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message.type === 'revoke-urls') {
    message.urls.forEach((url) => URL.revokeObjectURL(url));
    sendResponse({ ok: true });
  }
  return false;
});
