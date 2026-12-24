import {
  PREFERENCE_KEYS, WATCHED, isWatching, nextCheckOf, readPreferences, setWatched,
} from './preferences.js';
import { isOwn } from './messages.js';
import { mcpBridge } from './mcp-bridge.js';
import { PLUGINS_SOURCE, PLUGINS_UPDATE } from './plugin-storage.js';
import { startEngine } from './start-engine.js';

const WATCH = 'watch';
const CHECK_PLUGINS = 'check-plugins';
const PLUGINS_CHECKED_EVERY = 24 * 60;

const configureMcp = mcpBridge(engine);
configureMcp().catch((error) => console.warn('Could not resume MCP sharing.', error.message));

const stopped = (reason) => (reason === 'USER_CANCELED'
  ? 'download was canceled'
  : reason ? reason.toLowerCase().replace(/_/g, ' ') : 'download stopped');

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

async function engine(command, details = {}) {
  await startEngine();
  const answer = await chrome.runtime.sendMessage({ to: 'engine', command, ...details });
  if (answer?.error) {
    throw new Error(answer.error);
  }
  return answer?.value;
}

const now = () => Math.floor(Date.now() / 1000);

async function check(id, watched, unasked) {
  const previous = watched[id];
  let record;
  try {
    const updates = await engine('newPages', { id, unasked, withTitles: true });
    const seen = new Set(previous?.seen ?? previous?.dismissed);
    record = { ...updates, checkedAt: now(), seen: updates.newPages.filter((url) => seen.has(url)) };
  } catch (error) {
    record = { newPages: [], ...previous, checkedAt: now(), error: error.message };
  }
  await setWatched(id, record);
  return record;
}

async function seenPages(notices) {
  const { watched } = await readPreferences();
  for (const { id, pages } of notices) {
    const record = watched[id];
    if (!record) continue;
    const seen = new Set(record.seen ?? record.dismissed);
    for (const url of pages) seen.add(url);
    record.seen = record.newPages.filter((url) => seen.has(url));
    delete record.dismissed;
  }
  await chrome.storage.local.set({ [WATCHED]: watched });
  return { ok: true };
}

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

let watching = Promise.resolve();
function watch(work) {
  const done = watching.then(work);
  watching = done.catch((error) => console.error('Source watch error:', error));
  return done;
}

async function checkPlugins(fresh = false) {
  const { [PLUGINS_SOURCE]: repository = null, [PLUGINS_UPDATE]: last } = await chrome.storage.local.get([PLUGINS_SOURCE, PLUGINS_UPDATE]);
  let record;
  try {
    if (fresh) {
      await engine('forgetPluginsUpdate');
    }
    record = { checkedAt: now(), ...await engine('checkPlugins', { repository }) };
    const seen = last?.available?.seen ?? last?.available?.dismissed;
    if (record.available && seen) {
      record.available.seen = seen.filter((id) =>
        record.available.ids.includes(id) && record.available.updates[id] === last.available.updates?.[id]);
    }
  } catch (error) {
    record = { checkedAt: now(), version: last?.version ?? null, available: last?.available ?? null, error: `Update check failed: ${error.message}` };
  }
  await chrome.storage.local.set({ [PLUGINS_UPDATE]: record });
  return record;
}

async function changePlugins({ command, ids, revision }) {
  const { [PLUGINS_SOURCE]: repository = null, [PLUGINS_UPDATE]: last } = await chrome.storage.local.get([PLUGINS_SOURCE, PLUGINS_UPDATE]);
  const available = last?.available;
  if (command === 'seenPlugins') {
    // A check or install may have finished since the pane was displayed.
    if (available?.ids && revision === available.revision) {
      available.seen = available.ids;
      await chrome.storage.local.set({ [PLUGINS_UPDATE]: last });
    }
    return last;
  }
  if (!available?.ids || revision !== available.revision || !ids?.length || !ids.every((id) => available.ids.includes(id))) {
    throw new Error('The available plugins changed. Check for updates again.');
  }
  const remaining = available.ids.filter((id) => !ids.includes(id));
  const version = await engine('updatePlugins', { revision, repository, ids, complete: !remaining.length });
  const record = { checkedAt: last.checkedAt, version, available: remaining.length ? { ...available, ids: remaining } : null };
  await chrome.storage.local.set({ [PLUGINS_UPDATE]: record });
  return record;
}

let updating = Promise.resolve();
function plugins(work) {
  const done = updating.then(work);
  updating = done.catch((error) => console.error('Plugin repository error:', error));
  return done;
}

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
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('library.html?welcome') });
  watch(() => watchSources());
  checkPluginsDaily();
  plugins(() => checkPlugins(true));
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && PREFERENCE_KEYS.some((key) => key in changes)) {
    watch(() => watchSources());
  }
});

function showProgress(fraction) {
  chrome.action.setBadgeBackgroundColor({ color: '#0a64d8' });
  chrome.action.setBadgeText({ text: fraction === null || fraction === undefined ? '' : `${Math.floor(fraction * 100)}%` });
}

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
    case 'mcp':
      work = configureMcp(message.enabled, message.checkHost);
      break;
    case 'stopEngine':
      work = chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })
        .then((running) => (running.length ? chrome.offscreen.closeDocument() : undefined)).then(() => ({ ok: true }));
      break;
    case 'download':
      work = download(message.url, message.filename).then((id) => ({ id }));
      break;
    case 'checkPlugins':
      work = plugins(() => checkPlugins()).then((record) => ({ record }));
      break;
    case 'seenPages':
      work = watch(() => seenPages(message.notices));
      break;
    case 'seenPlugins':
    case 'updatePlugins':
      work = plugins(() => changePlugins(message)).then((record) => ({ record }));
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
