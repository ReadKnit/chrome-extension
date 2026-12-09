// The service worker. It does the following:
// - Starts the engine's offscreen document when a page requests it.
// - Saves the files the engine exports, because that document cannot start
//   downloads.
// - Runs ReadKnit on this computer for a library shared with it.
// - Shows the progress of the running fetches on the toolbar button.
// - Asks the plugin repository once a day whether a later version of
//   ReadKnit's plugins is available. The user then decides whether to
//   install it (plugin-repository.js).
// - Watches the books' sources. It checks a book's source for pages the book
//   does not have yet once the book's interval has passed since the book was
//   last fetched or checked (preferences.js). An alarm is set for the
//   earliest check due, and the result is stored for the library to show.
//
// Like the engine, it accepts messages only from the extension's own pages
// (messages.js).

import {
  PREFERENCE_KEYS, isLibraryShared, isWatching, nextCheckOf, readPreferences, setWatched,
} from './preferences.js';
import { isOwn } from './messages.js';
import { HOST_NAME, HOST_PORT } from './shared-library.js';
import { PLUGINS_SOURCE, PLUGINS_UPDATE } from './plugin-repository.js';

const ENGINE = 'engine.html';
const WATCH = 'watch';
const CHECK_PLUGINS = 'check-plugins';
/** How often the plugin repository is checked, in minutes: once a day. */
const PLUGINS_CHECKED_EVERY = 24 * 60;
let starting = null;

/** The rule that allows a site's page to load in the frames where the engine
 * reads pages (rendering.js). A site may forbid framing by another origin.
 * The engine's document is cross-origin isolated, which it needs for shared
 * memory, so it only accepts frames that opt in. The rule applies only to
 * the extension's own frames. */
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

async function startEngine() {
  // If the engine is already starting, wait for it: its document exists
  // before it starts listening.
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
      justification: 'Runs the book engine, which keeps the library and fetches books while no ReadKnit page is open, and reads each page once its scripts have run.',
    })).finally(() => {
    starting = null;
  });
  await starting;
}

// Connects the engine to ReadKnit on this computer, for a library shared
// with it (shared-library.js). The engine's document has no native
// messaging, so the native host runs here for as long as the engine keeps
// its port open. Each message is forwarded unchanged. The engine is told
// why the host disconnected.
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

/** Returns a description of why a download stopped, given Chrome's reason
 * code (`USER_CANCELED`, `FILE_NO_SPACE`, …). */
const stopped = (reason) => (reason === 'USER_CANCELED'
  ? 'saving it was cancelled'
  : reason ? reason.toLowerCase().replace(/_/g, ' ') : 'it stopped');

/** Saves `url` to the user's downloads folder as `filename`. Returns the
 * download's id once the file is saved. */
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
        reject(new Error(`${filename} was not saved: ${stopped(item?.error)}`));
      }
    };
    const changed = (delta) => delta.id === id && delta.state && settled(delta.state.current);
    chrome.downloads.onChanged.addListener(changed);
    chrome.downloads.search({ id }).then(([item]) => item && settled(item.state));
  });
  return id;
}

/** Sends `command` to the engine, as the pages do (messages.js). Returns
 * the engine's answer, or throws the error it reported. */
async function engine(command, details = {}) {
  await startEngine();
  const answer = await chrome.runtime.sendMessage({ to: 'engine', command, ...details });
  if (answer?.error) {
    throw new Error(answer.error);
  }
  return answer?.value;
}

const now = () => Math.floor(Date.now() / 1000);

/** Checks the source of book `id` for pages the book does not have, and
 * stores the result. If the check fails, it keeps the previous result and
 * records the reason. */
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

/** Checks the sources that are due, or only the source of book `only`
 * immediately. Removes the stored results of books that are no longer in
 * the library, and sets the alarm for the next check. Does not start the
 * engine when no book is watched. */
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

/** The queue of watches. One runs at a time, in the order requested. */
let watching = Promise.resolve();
function watch(work) {
  const done = watching.then(work);
  watching = done.catch((error) => console.error('Watching the sources:', error));
  return done;
}

/** Asks the plugin repository whether it has a later version of ReadKnit's
 * plugins than the one in use. The check runs in plugin-repository.js, in
 * the engine's document, which stores the plugins. The result is stored as
 * a record for the pages to show, and returned. Nothing is installed: the
 * user must request the update. When `fresh` is true, previously installed
 * updates are discarded first, because a new version of the extension ships
 * with its own plugins. If the check fails, the record states why. */
async function checkPlugins(fresh = false) {
  const { [PLUGINS_SOURCE]: repository = null, [PLUGINS_UPDATE]: last } = await chrome.storage.local.get([PLUGINS_SOURCE, PLUGINS_UPDATE]);
  let record;
  try {
    if (fresh) {
      await engine('forgetPluginsUpdate');
    }
    record = { checkedAt: now(), ...await engine('checkPlugins', { repository }) };
  } catch (error) {
    record = { checkedAt: now(), version: last?.version ?? null, available: last?.available ?? null, error: `Couldn't check for a later version: ${error.message}` };
  }
  await chrome.storage.local.set({ [PLUGINS_UPDATE]: record });
  return record;
}

/** Installs the version found by the last check, at the user's request.
 * Returns the stored record. After a successful update it lists no
 * available version. After a failure it states why the update could not be
 * installed. */
async function updatePlugins() {
  const { [PLUGINS_SOURCE]: repository = null, [PLUGINS_UPDATE]: last } = await chrome.storage.local.get([PLUGINS_SOURCE, PLUGINS_UPDATE]);
  if (!last?.available) {
    throw new Error('No later version of the plugins was found');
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

/** The queue of plugin repository work. One check or one update runs at a
 * time. */
let updating = Promise.resolve();
function plugins(work) {
  const done = updating.then(work);
  updating = done.catch((error) => console.error('The plugins\' repository:', error));
  return done;
}

/** Creates the alarm for the daily plugin repository check, if it does not
 * exist yet. */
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

/** Shows the progress of the running fetches on the toolbar button, as a
 * fraction from 0 to 1. Clears it when `fraction` is null or undefined (no
 * fetch is running). */
function showProgress(fraction) {
  chrome.action.setBadgeBackgroundColor({ color: '#0a64d8' });
  chrome.action.setBadgeText({ text: fraction === null || fraction === undefined ? '' : `${Math.floor(fraction * 100)}%` });
}

// When a tab closes, its New Book session in the engine is closed too.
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
    // A book that was just fetched from its source has nothing new. Its next
    // check is due one interval from now.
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
      // The engine's stored state was reset. Close its document, so the next page
      // that requests the engine starts it again.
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
