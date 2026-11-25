'use strict';
/* global KeeperLayout, KeeperRecording, loadOptions, saveFiles, setBadge */

/**
 * Recording. While it is on, the page debugger stays attached to the recorded tab (and to tabs
 * opened from it). An agent script in each page reports clicks, form use and page changes, and a
 * snapshot of the page is kept after every page load and every change that follows an action.
 * Loaded by background.js; uses its download helpers.
 */

const RECORDING_KEY = 'recording';
const PROTOCOL = '1.3';
const AGENT_WORLD = 'website-keeper-recorder';
const CAPTURE_WORLD = 'website-keeper-capture';
const AGENT_BINDING = '__keeperRecord';
const SETTLE_MS = 500;
const MAX_SNAPSHOTS = 300;
const MAX_STEPS = 2000;
const MAX_TYPED_NAMES = 50;

let recordingCache;
let recorderQueue = Promise.resolve();
const sources = {};
// Tabs that were just attached: their first page load is recorded by the attach itself.
const joiningTabs = new Set();
const LOAD_WAIT_MS = 10000;
// The main frame of each recorded tab and its address, as last reported by the browser.
const mainFrames = {};

/** Run recorder work one piece at a time, so steps keep their order and numbers. */
function enqueue(work) {
  const run = recorderQueue.then(work);
  recorderQueue = run.catch((error) => console.error('[website-keeper] recorder:', error));
  return run;
}

async function getRecording() {
  if (recordingCache === undefined) recordingCache = (await chrome.storage.session.get(RECORDING_KEY))[RECORDING_KEY] || null;
  return recordingCache;
}

/** Store the recording, then cache it, so the cache never holds what storage refused. */
async function putRecording(next) {
  if (next) await chrome.storage.session.set({ [RECORDING_KEY]: next });
  else await chrome.storage.session.remove(RECORDING_KEY);
  recordingCache = next;
}

async function sourceOf(file) {
  if (!sources[file]) sources[file] = await (await fetch(chrome.runtime.getURL(file))).text();
  return sources[file];
}

const command = (tabId, method, params) => chrome.debugger.sendCommand({ tabId }, method, params);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** True while the recorder holds the debugger on this tab, so nobody else should attach or detach. */
// eslint-disable-next-line no-unused-vars -- called from background.js
async function isRecordedTab(tabId) {
  const recording = await getRecording();
  return Boolean(recording && recording.tabs.includes(tabId));
}

async function mainFrame(tabId) {
  const { frameTree } = await command(tabId, 'Page.getFrameTree');
  return { id: frameTree.frame.id, url: `${frameTree.frame.url}${frameTree.frame.urlFragment || ''}` };
}

async function evaluateInWorld(tabId, frameId, worldName, expression) {
  const world = await command(tabId, 'Page.createIsolatedWorld', { frameId, worldName });
  const reply = await command(tabId, 'Runtime.evaluate', {
    expression,
    contextId: world.executionContextId,
    returnByValue: true,
    awaitPromise: true
  });
  if (reply.exceptionDetails) {
    const detail = reply.exceptionDetails.exception && reply.exceptionDetails.exception.description;
    throw new Error(detail || reply.exceptionDetails.text || 'The page script failed.');
  }
  return reply.result.value;
}

/**
 * Capture the page in a recorded tab through the debugger. The address comes from the browser, and
 * the values of fields the visitor filled in are hidden wherever the address appears.
 */
async function captureRecordedTab(tabId, frame, recording, withScreenshot) {
  const options = recording.options;
  const captureOptions = { source: 'extension', content: options.content, includeHtml: options.includeHtml, includeElements: options.includeElements };
  const expression = `(() => {\n${await sourceOf('lib/keeper.js')}\nreturn WebsiteKeeper.capture(${JSON.stringify(captureOptions)});\n})()`;
  const captured = await evaluateInWorld(tabId, frame.id, CAPTURE_WORLD, expression);
  const bundle = KeeperRecording.hideUrlInBundle(captured, frame.url, recording.typedNames);
  if (!options.includeScreenshot || !withScreenshot) return bundle;
  try {
    const shot = await command(tabId, 'Page.captureScreenshot', { format: 'png' });
    return { ...bundle, screenshot: `data:image/png;base64,${shot.data}` };
  } catch (error) {
    console.warn('[website-keeper] recording screenshot skipped:', error);
    return bundle;
  }
}

async function attachRecorder(tabId) {
  await chrome.debugger.attach({ tabId }, PROTOCOL);
  await command(tabId, 'Page.enable');
  await command(tabId, 'Runtime.enable');
  // The binding exists only in the agent's own world, so page scripts cannot forge recorded steps.
  await command(tabId, 'Runtime.addBinding', { name: AGENT_BINDING, executionContextName: AGENT_WORLD });
  const agent = await sourceOf('lib/recorder-agent.js');
  await command(tabId, 'Page.addScriptToEvaluateOnNewDocument', { source: agent, worldName: AGENT_WORLD });
  const frame = await mainFrame(tabId);
  await evaluateInWorld(tabId, frame.id, AGENT_WORLD, agent).catch((error) => {
    console.warn('[website-keeper] could not watch the current page:', error);
  });
}

async function waitForLoad(tabId) {
  const deadline = Date.now() + LOAD_WAIT_MS;
  while (Date.now() < deadline) {
    const reply = await command(tabId, 'Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }).catch(() => null);
    if (reply && reply.result && reply.result.value === 'complete') return;
    await sleep(200);
  }
}

/**
 * Add a step to the timeline. With `snapshot`, the page is kept too, but only if the tab still
 * shows `expectedUrl` (the page the step happened on): when the queue is behind, the tab may have
 * moved on, and a snapshot of the next page under this step would mislead. Screenshots are taken
 * only with `screenshot`, for pages that have just loaded, before anything was typed into them.
 */
async function addStep(tabId, step, { snapshot = false, screenshot = false, expectedUrl = '' } = {}) {
  const recording = await getRecording();
  if (!recording || !recording.tabs.includes(tabId) || recording.steps.length >= MAX_STEPS) return;
  const index = recording.steps.length + 1;
  const entry = { index, at: new Date().toISOString(), tab: tabId, ...step };
  if (expectedUrl && !entry.url) entry.url = KeeperRecording.recordedUrl(expectedUrl, recording.typedNames);
  const taken = recording.steps.filter((item) => item.snapshot).length;
  if (snapshot && taken < MAX_SNAPSHOTS) {
    try {
      const frame = await mainFrame(tabId);
      if (expectedUrl && !KeeperRecording.sameDocument(frame.url, expectedUrl)) {
        entry.snapshotSkipped = 'The page had changed again before it could be kept.';
      } else {
        const bundle = await captureRecordedTab(tabId, frame, recording, screenshot);
        entry.url = entry.url || bundle.meta.url;
        entry.title = entry.title || String(bundle.meta.title || '').slice(0, KeeperRecording.LIMITS.title);
        entry.snapshot = KeeperRecording.stepDir(index, bundle.meta.url);
        await saveFiles(`${recording.directory}/${entry.snapshot}`, KeeperLayout.bundleFiles(bundle));
      }
    } catch (error) {
      delete entry.snapshot;
      entry.snapshotError = String(error.message || error).slice(0, 200);
    }
  }
  const current = await getRecording();
  if (!current) return;
  try {
    await putRecording({ ...current, steps: [...current.steps, entry] });
  } catch (error) {
    // Most likely the session store is full. The timeline so far is intact and can still be saved.
    const note = 'Some steps were not kept: the recording grew larger than the browser allows.';
    if (!current.notes.includes(note)) current.notes.push(note);
    throw error;
  }
}

/** Remember the names of fields the visitor filled in, so their values stay out of page addresses. */
async function rememberTypedNames(names) {
  const recording = await getRecording();
  const fresh = recording ? names.filter((name) => !recording.typedNames.includes(name)) : [];
  if (fresh.length === 0) return;
  await putRecording({ ...recording, typedNames: [...recording.typedNames, ...fresh].slice(0, MAX_TYPED_NAMES) });
}

// eslint-disable-next-line no-unused-vars -- called from background.js
async function startRecording(tabId) {
  if (await getRecording()) throw new Error('A recording is already running.');
  const options = await loadOptions();
  const started = new Date();
  const id = KeeperRecording.recordingId(started);
  await attachRecorder(tabId);
  const frame = await mainFrame(tabId).catch(() => ({ url: '' }));
  if (!/^https?:/.test(frame.url)) {
    await chrome.debugger.detach({ tabId }).catch(() => {});
    throw new Error('Only regular http and https pages can be recorded.');
  }
  await putRecording({
    id,
    startedAt: started.toISOString(),
    directory: `${options.folder}/recordings/${id}`,
    options: { content: options.content, includeHtml: options.includeHtml, includeElements: options.includeElements, includeScreenshot: options.includeScreenshot },
    tabs: [tabId],
    steps: [],
    notes: [],
    typedNames: []
  });
  setBadge('REC', '#cf222e');
  await addStep(tabId, { type: 'start' }, { snapshot: true, screenshot: true });
  return recordingStatus();
}

async function stopRecording() {
  const recording = await getRecording();
  if (!recording) throw new Error('No recording is running.');
  // Stop following the tabs first, so nothing is added while the files are written. The timeline is
  // dropped only once it is saved: if saving fails, pressing Stop again tries again.
  await putRecording({ ...recording, tabs: [] });
  await Promise.all(recording.tabs.map((tabId) => chrome.debugger.detach({ tabId }).catch(() => {})));
  recording.tabs.forEach((tabId) => delete mainFrames[tabId]);
  const notes = [...recording.notes];
  if (recording.steps.filter((step) => step.snapshot).length >= MAX_SNAPSHOTS) notes.push(`Snapshots stopped after ${MAX_SNAPSHOTS}; later steps are listed without one.`);
  const result = KeeperRecording.buildRecording({ ...recording, notes }, new Date().toISOString());
  await saveFiles(recording.directory, [
    { name: 'recording.json', mime: 'application/json', text: `${JSON.stringify(result, null, 2)}\n` },
    { name: 'recording.md', mime: 'text/markdown', text: KeeperRecording.renderRecording(result) }
  ]);
  await putRecording(null);
  setBadge('', '#1a7f37');
  return { recording: false, directory: recording.directory, steps: result.steps.length, snapshots: result.snapshots };
}

async function recordingStatus() {
  const recording = await getRecording();
  if (!recording) return { recording: false };
  return { recording: true, directory: recording.directory, steps: recording.steps.length, snapshots: recording.steps.filter((step) => step.snapshot).length };
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (method === 'Page.frameNavigated' && !params.frame.parentId) {
    mainFrames[tabId] = { id: params.frame.id, url: `${params.frame.url}${params.frame.urlFragment || ''}` };
  } else if (method === 'Page.navigatedWithinDocument' && mainFrames[tabId] && params.frameId === mainFrames[tabId].id) {
    mainFrames[tabId] = { id: params.frameId, url: params.url };
  } else if (method === 'Page.loadEventFired') {
    if (joiningTabs.has(tabId)) return;
    // The address is taken now, when the page has loaded, not when the queue gets to it.
    const expectedUrl = mainFrames[tabId] ? mainFrames[tabId].url : '';
    enqueue(async () => {
      await sleep(SETTLE_MS);
      await addStep(tabId, { type: 'navigate' }, { snapshot: true, screenshot: true, expectedUrl });
    });
  } else if (method === 'Runtime.bindingCalled' && params.name === AGENT_BINDING && params.payload.length < 100000) {
    enqueue(async () => {
      const recording = await getRecording();
      if (!recording || !recording.tabs.includes(tabId)) return;
      const reported = KeeperRecording.stepFromAgent(JSON.parse(params.payload), recording.typedNames);
      if (!reported) return;
      await rememberTypedNames(reported.fieldNames);
      if (reported.step.type === 'change') {
        const message = JSON.parse(params.payload);
        await addStep(tabId, reported.step, { snapshot: true, expectedUrl: String(message.url || '') });
      } else {
        await addStep(tabId, reported.step);
      }
    });
  }
});

chrome.debugger.onDetach.addListener((source, reason) => {
  enqueue(async () => {
    const recording = await getRecording();
    if (!recording || !recording.tabs.includes(source.tabId)) return;
    const tabs = recording.tabs.filter((tabId) => tabId !== source.tabId);
    await putRecording({ ...recording, tabs });
    // Closing the last recorded tab, or pressing Cancel on Chrome's debugging bar, ends the recording.
    if (tabs.length === 0 || reason === 'canceled_by_user') await stopRecording();
  });
});

chrome.tabs.onCreated.addListener((tab) => {
  enqueue(async () => {
    const recording = await getRecording();
    if (!recording || !recording.tabs.includes(tab.openerTabId)) return;
    // The new tab may finish loading before or after the debugger is attached, so its first load
    // is not taken from the load event: wait for the page here and record it once.
    joiningTabs.add(tab.id);
    try {
      await attachRecorder(tab.id);
      const current = await getRecording();
      await putRecording({ ...current, tabs: [...current.tabs, tab.id] });
      await addStep(tab.id, { type: 'tab' });
      await waitForLoad(tab.id);
    } finally {
      joiningTabs.delete(tab.id);
    }
    await sleep(SETTLE_MS);
    await addStep(tab.id, { type: 'navigate' }, { snapshot: true, screenshot: true });
  });
});

// A recording outlives the service worker's naps: show its badge again when the worker wakes up.
getRecording().then((recording) => recording && setBadge('REC', '#cf222e'));
