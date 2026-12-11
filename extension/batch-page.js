'use strict';
/* global KeeperBatch, KeeperLayout */

/** The "Keep a list of links" page: takes the list and the settings, then shows the progress. */

const SETTINGS_KEY = 'batchSettings';
const BATCH_KEY = 'batch';
// Chrome may stop the extension's worker in the middle of a list. Asking for the status wakes it, and it carries on.
const WAKE_EVERY_MS = 20000;
const NUMBER_FIELDS = ['maxWaitSeconds', 'quietSeconds', 'retries', 'pauseSeconds'];
const CHECKBOXES = ['autoScroll', 'waitForMedia', 'detectSpinners', 'closeTabs', 'allSites'];
const STATUS_WORDS = {
  pending: 'Waiting its turn',
  loading: 'Opening',
  waiting: 'Loading',
  keeping: 'Keeping',
  retrying: 'Will try again',
  kept: 'Kept',
  failed: 'Failed',
  cancelled: 'Cancelled'
};

const byId = (id) => document.getElementById(id);
const links = byId('links');

function showError(text) {
  byId('error').textContent = text || '';
}

async function ask(type, extra) {
  const reply = await chrome.runtime.sendMessage({ type, ...extra });
  if (!reply || !reply.ok) throw new Error((reply && reply.error) || 'No answer from the extension.');
  return reply;
}

function readSettings() {
  const settings = { onTimeout: byId('onTimeout').value };
  NUMBER_FIELDS.forEach((id) => (settings[id] = byId(id).value));
  CHECKBOXES.forEach((id) => (settings[id] = byId(id).checked));
  return KeeperBatch.normalizeSettings(settings);
}

function fillSettings(settings) {
  byId('onTimeout').value = settings.onTimeout;
  NUMBER_FIELDS.forEach((id) => (byId(id).value = settings[id]));
  CHECKBOXES.forEach((id) => (byId(id).checked = settings[id]));
}

async function initSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  fillSettings(KeeperBatch.normalizeSettings(stored[SETTINGS_KEY]));
  byId('settings').addEventListener('change', () => {
    const settings = readSettings();
    // Show what was understood, for example a number brought back into range.
    fillSettings(settings);
    chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  });
}

function describeList() {
  const parsed = KeeperBatch.parseUrlList(links.value);
  const parts = [];
  if (links.value.trim()) parts.push(`${parsed.urls.length} ${parsed.urls.length === 1 ? 'link' : 'links'} found`);
  if (parsed.duplicates) parts.push(`${parsed.duplicates} repeated`);
  if (parsed.rejected.length) parts.push(`${parsed.rejected.length} ${parsed.rejected.length === 1 ? 'line' : 'lines'} without a link`);
  if (parsed.truncated) parts.push(`only the first ${KeeperBatch.MAX_URLS} are kept`);
  byId('found').textContent = parts.join(', ');
  byId('start').disabled = parsed.urls.length === 0;
  return parsed;
}

async function start() {
  showError('');
  const { urls } = describeList();
  const settings = readSettings();
  // Must be asked for here, straight from the click: Chrome shows its permission question only then.
  const granted = await chrome.permissions.request({ origins: KeeperBatch.permissionPatterns(urls, settings.allSites) });
  if (!granted) throw new Error('The links cannot be kept without access to their sites. Press the button again to allow it.');
  await ask('batch-start', { urls, settings });
}

function itemRow(item) {
  const row = document.createElement('li');
  row.className = `item ${item.status}${item.warnings.length ? ' warned' : ''}`;
  const head = document.createElement('div');
  head.className = 'head';
  const state = document.createElement('span');
  state.className = 'state';
  state.textContent = item.status === 'kept' && item.warnings.length ? 'Kept, with a warning' : STATUS_WORDS[item.status] || item.status;
  const link = document.createElement('a');
  link.href = item.url;
  link.target = '_blank';
  link.rel = 'noreferrer noopener';
  // Shown with secret-looking parts of the address hidden, as in the saved files.
  const shown = KeeperLayout.redactUrl(item.url);
  link.textContent = item.title ? `${item.title} · ${shown}` : shown;
  head.append(state, link);
  row.append(head);
  const details = [item.detail, ...item.warnings].filter(Boolean);
  if (item.status === 'kept' && item.waitedMs) details.push(`Loaded in ${(item.waitedMs / 1000).toFixed(1)} s.`);
  for (const text of details) {
    const line = document.createElement('p');
    line.className = 'detail';
    line.textContent = text;
    row.append(line);
  }
  return row;
}

const HEADLINES = { running: 'Keeping', paused: 'Paused', done: 'Finished', cancelled: 'Cancelled' };

function render(batch) {
  const open = Boolean(batch);
  byId('compose').hidden = open;
  byId('progress').hidden = !open;
  if (!open) return;
  const tally = KeeperBatch.counts(batch);
  const finished = batch.status === 'done' || batch.status === 'cancelled';
  byId('headline').textContent = `${HEADLINES[batch.status]}: ${KeeperBatch.summary(batch)}`;
  byId('bar').max = Math.max(1, tally.total);
  byId('bar').value = tally.done;
  byId('note').textContent = batch.note || (batch.status === 'paused' && tally.active ? 'The page being kept now is finished first.' : '');
  byId('pause').hidden = batch.status !== 'running';
  byId('resume').hidden = batch.status !== 'paused';
  byId('cancel').hidden = finished;
  byId('retry').hidden = !finished || tally.failed + tally.cancelled === 0;
  byId('clear').hidden = !finished;
  byId('items').replaceChildren(...batch.items.map(itemRow));
  document.title = `${tally.done}/${tally.total} · Keep a list of links`;
}

function onClick(id, action) {
  byId(id).addEventListener('click', async () => {
    byId(id).disabled = true;
    try {
      showError('');
      await action();
    } catch (error) {
      showError(error.message);
    } finally {
      byId(id).disabled = false;
      if (id === 'start') describeList();
    }
  });
}

onClick('start', start);
onClick('pause', () => ask('batch-pause'));
onClick('resume', () => ask('batch-resume'));
onClick('cancel', () => ask('batch-cancel'));
onClick('retry', () => ask('batch-retry'));
onClick('clear', () => ask('batch-clear'));
links.addEventListener('input', describeList);

chrome.storage.session.onChanged.addListener((changes) => {
  if (changes[BATCH_KEY]) render(changes[BATCH_KEY].newValue || null);
});

setInterval(() => {
  if (!byId('pause').hidden && !byId('progress').hidden) ask('batch-status').catch(() => {});
}, WAKE_EVERY_MS);

describeList();
initSettings().catch((error) => showError(error.message));
ask('batch-status')
  .then((reply) => render(reply.batch))
  .catch((error) => showError(error.message));
