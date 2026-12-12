'use strict';

const DEFAULT_OPTIONS = { content: 'auto', includeHtml: true, includeElements: true, includeScreenshot: true, includePdf: false };
const CHECKBOXES = ['includeHtml', 'includeElements', 'includeScreenshot', 'includePdf'];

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
  const tabId = type === 'record-stop' || type === 'record-status' ? undefined : await activeTabId();
  const reply = await chrome.runtime.sendMessage({ type, tabId });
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

document.getElementById('keep').addEventListener('click', () =>
  runAction('Keeping page…', async () => {
    const reply = await ask('keep');
    return `Saved ${reply.files.length} files to Downloads/${reply.directory} (about ${reply.approxTokens} tokens of Markdown).`;
  })
);

document.getElementById('copy').addEventListener('click', () =>
  runAction('Copying…', async () => {
    const reply = await ask('markdown');
    await navigator.clipboard.writeText(reply.markdown);
    return `Copied Markdown (about ${reply.approxTokens} tokens).`;
  })
);

const recordButton = document.getElementById('record');

function showRecording(status) {
  recordButton.textContent = status.recording ? 'Stop recording' : 'Record';
  recordButton.classList.toggle('recording', status.recording);
  recordButton.setAttribute('aria-pressed', String(status.recording));
  return status;
}

recordButton.addEventListener('click', () =>
  runAction('Working…', async () => {
    if (recordButton.classList.contains('recording')) {
      const done = showRecording(await ask('record-stop'));
      return `Recording saved to Downloads/${done.directory}: ${done.steps} steps, ${done.snapshots} page snapshots. Open recording.md first.`;
    }
    showRecording(await ask('record-start'));
    return 'Recording this tab. Browse as usual, then come back here and press Stop recording.';
  })
);

document.getElementById('batch').addEventListener('click', async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL('batch.html') });
  window.close();
});

async function initRecording() {
  const status = showRecording(await ask('record-status'));
  if (status.recording) setStatus(`Recording: ${status.steps} steps so far.`);
}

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
initRecording().catch((error) => setStatus(error.message, true));
