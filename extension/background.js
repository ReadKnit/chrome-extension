import { serial } from './serial.js';
import { exportControl, runExport, exportStep } from './export-job.js';
import {
  cssOf, PREFERENCE_KEYS, WATCHED, isWatching, nextCheckOf, readPreferences,
} from './preferences.js';
import { engineApart as engine, isOwn } from './messages.js';
import { mcpBridge } from './mcp-bridge.js';
import { PLUGINS_SOURCE, PLUGINS_UPDATE, OPTIONS, readPluginSettings, setPluginOptions } from './plugin-storage.js';

const WATCH = 'watch';
const CHECK_PLUGINS = 'check-plugins';
const PLUGINS_CHECKED_EVERY = 24 * 60;

const configureMcp = mcpBridge(engine);
configureMcp().catch((error) => console.warn('Could not resume MCP sharing.', error.message));

const stopped = (reason) => (reason === 'USER_CANCELED'
  ? 'download was canceled'
  : reason ? reason.toLowerCase().replace(/_/g, ' ') : 'download stopped');

// The popup can close as soon as Apply is clicked. Keep storage access and
// engine startup in the worker so the job can continue without its sender.
async function submitPages(request, choice) {
  const { selection, formats, options } = request;
  const job = { ...request, choice };
  if (formats) {
    const settings = await readPluginSettings();
    settings[OPTIONS] = { ...settings[OPTIONS], ...options };
    job.settings = settings;
    job.css = cssOf({ id: choice?.replacing, source: JSON.stringify({ address: selection.page.url }) }, await readPreferences());
  }
  const matches = await engine('submitPages', job);
  if (!matches.length && options && Object.keys(options).length) await setPluginOptions(options);
  return matches;
}

// Reopening the popup can race the original lookup. Keep the request in
// session storage until the user answers, even if the service worker sleeps.
const DUPLICATE = 'duplicate:';

function duplicateDecision(tabId, message = {}) {
  const key = DUPLICATE + tabId;
  return navigator.locks.request(key, async () => {
    let pending = (await chrome.storage.session.get(key))[key];
    const clear = async () => {
      await chrome.storage.session.remove(key);
      await chrome.action.setBadgeText({ tabId, text: null }).catch(() => {});
    };
    const url = message.request?.selection.page.url ?? message.url;
    if (pending && pending.request.selection.page.url !== url) {
      await clear();
      pending = null;
    }
    if (message.command === 'answerDuplicate') {
      if (!pending || pending.decision.token !== message.token) {
        throw new Error('This decision is no longer pending. Reopen ReadKnit to check the download.');
      }
      await clear();
      if (message.choice) await submitPages(pending.request, message.choice);
      return { ok: true };
    }
    if (pending) return pending.decision;
    if (!message.request) return {};
    const matches = await submitPages(message.request);
    if (!matches.length) return {};
    const decision = { token: crypto.randomUUID(), matches, exporting: !!message.request.formats };
    await chrome.storage.session.set({ [key]: { request: message.request, decision } });
    await chrome.action.setBadgeText({ tabId, text: '?' }).catch(() => {});
    return decision;
  });
}

const DOWNLOAD_TIMEOUT = 120_000;

async function download(url, filename, signal) {
  let id, changed, erased, timer, idle, cancel;
  const starting = chrome.downloads.download({ url, filename, conflictAction: 'uniquify' });
  try {
    id = await exportStep(signal, 'starting the download', () => starting, DOWNLOAD_TIMEOUT,
      'Download timed out after 2 minutes waiting for Chrome to start the save. Check for a Save As prompt.');
    const item = await new Promise((resolve, reject) => {
      let bytes = -1;
      const progress = () => {
        clearTimeout(idle);
        idle = setTimeout(() => reject(new Error(
          'Download timed out after 2 minutes without progress. Check Chrome Downloads for a pause or prompt.',
        )), DOWNLOAD_TIMEOUT);
      };
      // State events can be missed. Recheck the same ID until Chrome confirms
      // a terminal state, and reset the idle deadline only on byte progress.
      let reading = false;
      const inspect = async () => {
        if (reading) return;
        reading = true;
        try {
          const [item] = await chrome.downloads.search({ id });
          if (!item) reject(new Error('Download was removed'));
          else if (item.state !== 'in_progress') resolve(item);
          else if (item.bytesReceived > bytes && idle) {
            bytes = item.bytesReceived;
            progress();
          }
        } catch (error) {
          reject(error);
        } finally {
          reading = false;
        }
      };
      changed = (delta) => {
        if (delta.id === id && delta.state) inspect();
      };
      erased = (removed) => {
        if (removed === id) reject(new Error('Download was removed'));
      };
      chrome.downloads.onChanged.addListener(changed);
      chrome.downloads.onErased.addListener(erased);
      cancel = () => reject(signal.reason);
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) return cancel();
      progress();
      timer = setInterval(inspect, 1000);
      inspect();
    });
    if (item.state !== 'complete') throw new Error(stopped(item.error));
    return { id, filename: item.filename.split(/[\\/]/).pop() };
  } catch (error) {
    // A pending Save As dialog may yield its ID after cancellation.
    starting.then(id => chrome.downloads.cancel(id)).catch(() => {});
    throw new Error("Couldn't save " + filename + ': ' + error.message);
  } finally {
    clearInterval(timer);
    clearTimeout(idle);
    idle = null;
    if (cancel) signal?.removeEventListener('abort', cancel);
    if (changed) chrome.downloads.onChanged.removeListener(changed);
    if (erased) chrome.downloads.onErased.removeListener(erased);
  }
}

const now = () => Math.floor(Date.now() / 1000);

async function check(id, watched, unasked) {
  const previous = watched[id];
  try {
    const updates = await engine('newPages', { id, unasked, withTitles: true });
    const seen = new Set(previous?.seen ?? previous?.dismissed);
    return { ...updates, checkedAt: now(), seen: updates.newPages.filter((url) => seen.has(url)) };
  } catch (error) {
    return { newPages: [], ...previous, checkedAt: now(), error: error.message };
  }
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

async function watchSources(only = null, fetched = null) {
  let preferences = await readPreferences();
  if (fetched != null) {
    preferences.watched[fetched] = { checkedAt: now(), newPages: [] };
    await chrome.storage.local.set({ [WATCHED]: preferences.watched });
  }
  if (only === null && !isWatching(preferences)) {
    await chrome.alarms.clear(WATCH);
    return null;
  }
  const state = async () => {
    try {
      const snapshot = await engine('state');
      if (snapshot.errorMessage) throw new Error(snapshot.errorMessage);
      return snapshot;
    } catch (error) {
      if (isWatching(preferences)) await chrome.alarms.create(WATCH, { delayInMinutes: 1 });
      throw error;
    }
  };
  const { books, refetches } = await state();
  const updates = {};
  let checked = null;
  for (const book of books) {
    const due = only === null ? (nextCheckOf(book, preferences) ?? Infinity) <= now() : book.id === only;
    if (due && !refetches[book.id]?.isWorking) {
      checked = await check(book.id, preferences.watched, only === null);
      updates[book.id] = checked;
    }
  }
  // Reconcile with deletions and preference edits made during network requests.
  if (checked) preferences = await readPreferences();
  const live = checked ? (await state()).books : books;
  const ids = new Set(live.map(({ id }) => String(id)));
  const watched = Object.assign(preferences.watched, updates);
  const stale = Object.keys(watched).filter((id) => !ids.has(id));
  for (const id of stale) delete watched[id];
  if (checked || stale.length) await chrome.storage.local.set({ [WATCHED]: watched });
  const next = Math.min(...live.map((book) => nextCheckOf(book, preferences) ?? Infinity));
  if (Number.isFinite(next)) {
    await chrome.alarms.create(WATCH, { when: Math.max(next * 1000, Date.now() + 60_000) });
  } else {
    await chrome.alarms.clear(WATCH);
  }
  return checked;
}

const watch = serial((error) => console.error('Source watch error:', error));
const plugins = serial((error) => console.error('Plugin repository error:', error));

async function pluginSettings() {
  const { [PLUGINS_SOURCE]: repository = null, [PLUGINS_UPDATE]: last } = await chrome.storage.local.get([PLUGINS_SOURCE, PLUGINS_UPDATE]);
  return { repository, last };
}

async function checkPlugins(fresh = false) {
  const { repository, last } = await pluginSettings();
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
  const { repository, last } = await pluginSettings();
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

async function checkPluginsDaily() {
  if (!await chrome.alarms.get(CHECK_PLUGINS)) {
    await chrome.alarms.create(CHECK_PLUGINS, { periodInMinutes: PLUGINS_CHECKED_EVERY });
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === WATCH) {
    watch(watchSources);
  } else if (alarm.name === CHECK_PLUGINS) {
    plugins(checkPlugins);
  }
});
chrome.runtime.onStartup.addListener(() => {
  watch(watchSources);
  checkPluginsDaily();
});
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  // Unpacked extensions can receive "install" again on restart. Older
  // versions recorded a plugin check but had no welcome marker.
  const stored = await chrome.storage.local.get(['welcomeShown', PLUGINS_UPDATE]);
  if (!stored.welcomeShown) {
    await chrome.storage.local.set({ welcomeShown: true });
    if (reason === 'install' && !stored[PLUGINS_UPDATE]) chrome.tabs.create({ url: chrome.runtime.getURL('library.html?welcome') });
  }
  watch(watchSources);
  checkPluginsDaily();
  plugins(() => checkPlugins(true));
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && PREFERENCE_KEYS.some((key) => key in changes)) {
    watch(watchSources);
  }
});

function showProgress(fraction) {
  chrome.action.setBadgeBackgroundColor({ color: '#0a64d8' });
  chrome.action.setBadgeText({ text: fraction === null || fraction === undefined ? '' : `${Math.floor(fraction * 100)}%` });
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await duplicateDecision(tabId);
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
    watch(() => watchSources(null, message.id));
    return false;
  }
  if (message.to !== 'background') {
    return false;
  }
  if (exportControl(message, sendResponse)) return false;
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
      if (message.jobId) {
        runExport(message.jobId, signal => download(message.url, message.filename, signal), sendResponse);
        return true;
      }
      work = download(message.url, message.filename);
      break;
    case 'submitPages':
      work = duplicateDecision(message.request.tabId, message);
      break;
    case 'pendingDuplicate':
    case 'answerDuplicate':
      work = duplicateDecision(message.tabId, message);
      break;
    case 'forgetDuplicates':
      work = chrome.storage.session.get().then(async entries => {
        for (const key of Object.keys(entries)) {
          if (key.startsWith(DUPLICATE)) await duplicateDecision(Number(key.slice(DUPLICATE.length)));
        }
        return { ok: true };
      });
      break;
    case 'checkPlugins':
      work = plugins(checkPlugins).then((record) => ({ record }));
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
  if (message.jobId && ['submitPages', 'answerDuplicate'].includes(message.command)) {
    runExport(message.jobId, () => work, sendResponse);
  } else {
    work.then(sendResponse, (error) => sendResponse({ error: error.message }));
  }
  return true;
});
