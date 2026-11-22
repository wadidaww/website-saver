'use strict';

const DEFAULT_OPTIONS = { content: 'auto', includeHtml: true, includeElements: true, includeScreenshot: true, includePdf: false };
const CHECKBOXES = ['includeHtml', 'includeElements', 'includeScreenshot', 'includePdf'];
const WHOLE_PAGE_PERMISSION = { permissions: ['debugger'] };

const statusLine = document.getElementById('status');
const buttons = Array.from(document.querySelectorAll('button'));

function setStatus(text, isError) {
  statusLine.textContent = text;
  statusLine.classList.toggle('error', Boolean(isError));
}

async function activeTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('No active tab found.');
  return tab.id;
}

async function ask(type) {
  const reply = await chrome.runtime.sendMessage({ type, tabId: await activeTabId() });
  if (!reply || !reply.ok) throw new Error((reply && reply.error) || 'No answer from the extension.');
  return reply;
}

async function runAction(label, action) {
  buttons.forEach((button) => (button.disabled = true));
  setStatus(label);
  try {
    setStatus(await action());
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    buttons.forEach((button) => (button.disabled = false));
  }
}

/**
 * Whole-page screenshots and PDFs go through Chrome's page debugger, which needs a permission Chrome
 * asks for once. Resolves to a note for the status line when the answer was no.
 */
async function allowWholePage() {
  const wanted = document.getElementById('includeScreenshot').checked || document.getElementById('includePdf').checked;
  if (!wanted || (await chrome.permissions.contains(WHOLE_PAGE_PERMISSION))) return '';
  const granted = await chrome.permissions.request(WHOLE_PAGE_PERMISSION).catch(() => false);
  return granted ? '' : ' Whole-page capture was not allowed, so the screenshot shows the visible area only and no PDF was made.';
}

document.getElementById('keep').addEventListener('click', () =>
  runAction('Keeping page…', async () => {
    const note = await allowWholePage();
    const reply = await ask('keep');
    return `Saved ${reply.files.length} files to Downloads/${reply.directory} (about ${reply.approxTokens} tokens of Markdown).${note}`;
  })
);

document.getElementById('copy').addEventListener('click', () =>
  runAction('Copying…', async () => {
    const reply = await ask('markdown');
    await navigator.clipboard.writeText(reply.markdown);
    return `Copied Markdown (about ${reply.approxTokens} tokens).`;
  })
);

async function initOptions() {
  const stored = await chrome.storage.local.get(DEFAULT_OPTIONS);
  CHECKBOXES.forEach((id) => {
    const box = document.getElementById(id);
    box.checked = stored[id];
    box.addEventListener('change', () => chrome.storage.local.set({ [id]: box.checked }));
  });
  const content = document.getElementById('content');
  content.value = stored.content;
  content.addEventListener('change', () => chrome.storage.local.set({ content: content.value }));
}

initOptions().catch((error) => setStatus(error.message, true));
