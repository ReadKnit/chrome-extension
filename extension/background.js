// Extension service worker. Responsibilities:
// - Launches the offscreen engine document on demand.
// - Saves exported files via `chrome.downloads` (unavailable inside offscreen documents).
// - Relays native messaging between the offscreen document and the local `rknit` host.
// - Displays aggregate fetch progress on the extension toolbar badge.
// - Checks GitHub daily for built-in plugin updates (`plugin-repository.js`);
//   updates are installed only when the user clicks Update.
// - Schedules and runs source-watch checks for books with a configured watch
//   interval (`preferences.js`) using a single alarm for the earliest due check.
//
// Like the engine, accepts messages only from the extension's own pages (`isOwn`).

import {
  PREFERENCE_KEYS, isLibraryShared, isWatching, nextCheckOf, readPreferences, setWatched,
} from './preferences.js';
import { isOwn } from './messages.js';
import { HOST_NAME, HOST_PORT } from './shared-library.js';
import { PLUGINS_SOURCE, PLUGINS_UPDATE } from './plugin-repository.js';

const ENGINE = 'engine.html';
const WATCH = 'watch';
const CHECK_PLUGINS = 'check-plugins';
/** Plugin update check interval in minutes (daily). */
const PLUGINS_CHECKED_EVERY = 24 * 60;
let starting = null;

/** Session rule allowing pages to load inside the offscreen document's hidden
 * reader frames (`rendering.js`). Strips framing restrictions and adds
 * cross-origin isolation headers required by the offscreen document's shared
 * memory, scoped strictly to subframes initiated by this extension outside
 * regular tabs. */
const FRAMES_RULE = {
  id: 1,
  priority: 1,
  action: {
    type: 'modifyHeaders',
    responseHeaders: [
      { header: 'x-frame-options', operation: 'remove' },
      { header: 'content-security-policy', operation: 'remove' },
      { header: 'cross-origin-embedder-policy', operation: 'set', value: 'credentialless' },
      { header: 'cross-origin-resource-policy', operation: 'set', value: 'cross-origin' },
    ],
  },
  condition: { resourceTypes: ['sub_frame'], initiatorDomains: [chrome.runtime.id], tabIds: [chrome.tabs.TAB_ID_NONE] },
};

// A context may exist before its ES modules have registered the listener.
// Probe only readiness, never replay a write after a missing response.
async function waitForEngine() {
  for (let attempt = 0; attempt < 50; attempt++) {
    const answer = await chrome.runtime.sendMessage({ to: 'engine', command: 'ready' }).catch(() => null);
    if (answer?.value === true) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error('The library engine did not finish starting. Reopen ReadKnit to try again.');
}

async function startEngine() {
  // Wait for any in-progress startup so callers do not race the offscreen listener.
  if (!starting) {
    const running = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (running.length) {
      return;
    }
  }
  starting ??= chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [FRAMES_RULE.id], addRules: [FRAMES_RULE] })
    .then(isLibraryShared)
    .then((shared) => chrome.offscreen.createDocument({
      url: shared ? `${ENGINE}?library=shared` : ENGINE,
      reasons: ['WORKERS', 'DOM_SCRAPING'],
      justification: 'Runs the ReadKnit book engine in Web Workers and renders dynamic pages in hidden frames while no extension page is open.',
    })).then(waitForEngine).finally(() => {
    starting = null;
  });
  await starting;
}

// Relays native messaging between the offscreen engine document and the local
// `rknit` host (`shared-library.js`). Offscreen documents cannot call
// `chrome.runtime.connectNative`, so the service worker holds the native port
// and forwards frames verbatim, notifying the engine if the host disconnects.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== HOST_PORT || !isOwn(port.sender)) {
    return;
  }
  const host = chrome.runtime.connectNative(HOST_NAME);
  host.onMessage.addListener((frame) => port.postMessage({ frame }));
  host.onDisconnect.addListener(() => {
    port.postMessage({ closed: chrome.runtime.lastError?.message ?? '' });
    port.disconnect();
  });
  port.onMessage.addListener((frame) => host.postMessage(frame));
  port.onDisconnect.addListener(() => host.disconnect());
});

/** Formats a Chrome download interruption reason (`USER_CANCELED`, `FILE_NO_SPACE`, etc.). */
const stopped = (reason) => (reason === 'USER_CANCELED'
  ? 'download was canceled'
  : reason ? reason.toLowerCase().replace(/_/g, ' ') : 'download stopped');

/** Saves `url` to the user's Downloads folder as `filename`. Returns the
 * download ID once saved. */
async function download(url, filename) {
  const id = await chrome.downloads.download({ url, filename, conflictAction: 'overwrite' });
  await new Promise((resolve, reject) => {
    const settled = async (state) => {
      if (state === 'complete') {
        chrome.downloads.onChanged.removeListener(changed);
        resolve();
      } else if (state === 'interrupted') {
        chrome.downloads.onChanged.removeListener(changed);
        const [item] = await chrome.downloads.search({ id });
        reject(new Error(`Couldn't save ${filename}: ${stopped(item?.error)}`));
      }
    };
    const changed = (delta) => delta.id === id && delta.state && settled(delta.state.current);
    chrome.downloads.onChanged.addListener(changed);
    chrome.downloads.search({ id }).then(([item]) => item && settled(item.state));
  });
  return id;
}

/** Sends `command` to the offscreen engine document and returns its result,
 * throwing on engine error. */
async function engine(command, details = {}) {
  await startEngine();
  const answer = await chrome.runtime.sendMessage({ to: 'engine', command, ...details });
  if (answer?.error) {
    throw new Error(answer.error);
  }
  return answer?.value;
}

const now = () => Math.floor(Date.now() / 1000);

/** Checks book `id`'s source for new pages and stores the result. On error,
 * retains previously detected new pages alongside the error message. */
async function check(id, watched, unasked) {
  let record;
  try {
    record = { checkedAt: now(), newPages: await engine('newPages', { id, unasked }) };
  } catch (error) {
    record = { checkedAt: now(), newPages: watched[id]?.newPages ?? [], error: error.message };
  }
  await setWatched(id, record);
  return record;
}

/** Runs all due source checks (or only book `only` immediately), prunes watch
 * records for deleted books, and schedules the alarm for the next due check.
 * Avoids starting the offscreen engine when no books are being watched. */
async function watchSources(only = null) {
  let preferences = await readPreferences();
  if (only === null && !isWatching(preferences)) {
    await chrome.alarms.clear(WATCH);
    return null;
  }
  const { books, refetches } = await engine('state');
  let checked = null;
  for (const book of books) {
    const due = only === null ? (nextCheckOf(book, preferences) ?? Infinity) <= now() : book.id === only;
    if (due && !refetches[book.id]?.isWorking) {
      checked = await check(book.id, preferences.watched, only === null);
    }
  }
  preferences = await readPreferences();
  for (const id of Object.keys(preferences.watched)) {
    if (!books.some((book) => String(book.id) === id)) {
      await setWatched(id, null);
    }
  }
  const next = Math.min(...books.map((book) => nextCheckOf(book, preferences) ?? Infinity));
  if (Number.isFinite(next)) {
    await chrome.alarms.create(WATCH, { when: Math.max(next * 1000, Date.now() + 60_000) });
  } else {
    await chrome.alarms.clear(WATCH);
  }
  return checked;
}

/** Serialized queue for source-watch checks. */
let watching = Promise.resolve();
function watch(work) {
  const done = watching.then(work);
  watching = done.catch((error) => console.error('Source watch error:', error));
  return done;
}

/** Checks the built-in plugin repository for a newer version via
 * `plugin-repository.js` in the offscreen document, stores the check record,
 * and returns it without installing anything. When `fresh` is true (on
 * extension install/update), clears any previously downloaded plugin update
 * first so the extension's bundled plugins take effect. */
async function checkPlugins(fresh = false) {
  const { [PLUGINS_SOURCE]: repository = null, [PLUGINS_UPDATE]: last } = await chrome.storage.local.get([PLUGINS_SOURCE, PLUGINS_UPDATE]);
  let record;
  try {
    if (fresh) {
      await engine('forgetPluginsUpdate');
    }
    record = { checkedAt: now(), ...await engine('checkPlugins', { repository }) };
  } catch (error) {
    record = { checkedAt: now(), version: last?.version ?? null, available: last?.available ?? null, error: `Update check failed: ${error.message}` };
  }
  await chrome.storage.local.set({ [PLUGINS_UPDATE]: record });
  return record;
}

/** Installs the version found by the last check at the user's request.
 * Returns the stored record. Clears `available` on success, or records
 * `error` if the update failed. */
async function updatePlugins() {
  const { [PLUGINS_SOURCE]: repository = null, [PLUGINS_UPDATE]: last } = await chrome.storage.local.get([PLUGINS_SOURCE, PLUGINS_UPDATE]);
  if (!last?.available) {
    throw new Error('No plugin update is available');
  }
  let record;
  try {
    const version = await engine('updatePlugins', { revision: last.available.revision, repository });
    record = { checkedAt: last.checkedAt, version, available: null };
  } catch (error) {
    record = { ...last, error: `Couldn't update to version ${last.available.version}: ${error.message}` };
  }
  await chrome.storage.local.set({ [PLUGINS_UPDATE]: record });
  return record;
}

/** Serialized queue for plugin update checks and installations. */
let updating = Promise.resolve();
function plugins(work) {
  const done = updating.then(work);
  updating = done.catch((error) => console.error('Plugin repository error:', error));
  return done;
}

/** Ensures the daily plugin update check alarm is registered. */
async function checkPluginsDaily() {
  if (!await chrome.alarms.get(CHECK_PLUGINS)) {
    await chrome.alarms.create(CHECK_PLUGINS, { periodInMinutes: PLUGINS_CHECKED_EVERY });
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === WATCH) {
    watch(() => watchSources());
  } else if (alarm.name === CHECK_PLUGINS) {
    plugins(() => checkPlugins());
  }
});
chrome.runtime.onStartup.addListener(() => {
  watch(() => watchSources());
  checkPluginsDaily();
});
chrome.runtime.onInstalled.addListener(() => {
  watch(() => watchSources());
  checkPluginsDaily();
  plugins(() => checkPlugins(true));
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && PREFERENCE_KEYS.some((key) => key in changes)) {
    watch(() => watchSources());
  }
});

/** Updates the toolbar badge with aggregate fetch progress (`0`–`1`), or
 * clears the badge when `fraction` is null or undefined. */
function showProgress(fraction) {
  chrome.action.setBadgeBackgroundColor({ color: '#0a64d8' });
  chrome.action.setBadgeText({ text: fraction === null || fraction === undefined ? '' : `${Math.floor(fraction * 100)}%` });
}

// Clean up a tab's New Book session when the tab closes.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const running = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (running.length) {
    chrome.runtime.sendMessage({ to: 'engine', command: 'closeSession', tabId }).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isOwn(sender)) {
    return false;
  }
  if (message.type === 'changed') {
    showProgress(message.fraction);
    return false;
  }
  if (message.type === 'fetched') {
    // Reset new-page status after a fresh fetch and reschedule the next watch check.
    watch(async () => {
      await setWatched(message.id, { checkedAt: now(), newPages: [] });
      await watchSources();
    });
    return false;
  }
  if (message.to !== 'background') {
    return false;
  }
  let work;
  switch (message.command) {
    case 'startEngine':
      work = startEngine().then(() => ({ ok: true }));
      break;
    case 'stopEngine':
      // State was reset; close the offscreen document so the next request restarts it cleanly.
      work = chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })
        .then((running) => (running.length ? chrome.offscreen.closeDocument() : undefined)).then(() => ({ ok: true }));
      break;
    case 'download':
      work = download(message.url, message.filename).then((id) => ({ id }));
      break;
    case 'checkPlugins':
      work = plugins(() => checkPlugins()).then((record) => ({ record }));
      break;
    case 'updatePlugins':
      work = plugins(() => updatePlugins()).then((record) => ({ record }));
      break;
    case 'checkSource':
      work = watch(() => watchSources(message.id)).then((record) => ({ record }));
      break;
    default:
      return false;
  }
  work.then(sendResponse, (error) => sendResponse({ error: error.message }));
  return true;
});
