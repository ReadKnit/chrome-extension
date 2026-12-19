import { count, fill, h } from './dom.js';
import { DEBUG_BUILD } from './debugging.js';
import { ICONS, svg } from './icons.js';
import { bookIcon } from './library-rows.js';
import { engine } from './messages.js';
import { PLUGINS_UPDATE } from './plugin-storage.js';
import { siteOf, WATCHED } from './preferences.js';

export const SETTINGS_TITLE = 'Settings: content updates, reading, MCP library sharing, and export plugins';

export const notices = new EventTarget();
let realPlugins = {};
export let pluginRecord = realPlugins;
let watched = {};
let library = { books: [], refetches: {} };

export function unseenPlugins() {
  const { ids = [], dismissed = [], seen = dismissed } = pluginRecord.available ?? {};
  return ids.filter((id) => !seen.includes(id));
}

// Keep simulated updates in this Library tab, separate from downloads and storage.
export function simulatePluginUpdates(plugins) {
  if (!DEBUG_BUILD) return;
  if (plugins) {
    const versions = Object.fromEntries(plugins.map(({ id, version }) => {
      const [major, minor, patch] = version.split('.');
      return [id, `${major}.${minor}.${Number(patch) + 1}`];
    }));
    pluginRecord = { simulation: versions, available: { ids: Object.keys(versions), changes: [] } };
  } else {
    pluginRecord = realPlugins;
  }
  refresh('plugins');
}

export function installSimulatedPlugins(ids) {
  const { available } = pluginRecord;
  available.ids = available.ids.filter((id) => !ids.includes(id));
  if (!available.ids.length) pluginRecord.available = null;
  refresh('plugins');
}

export async function markPluginsSeen() {
  const { available, simulation } = pluginRecord;
  if (!unseenPlugins().length) return;
  if (simulation) {
    available.seen = available.ids;
    refresh('plugins');
  } else {
    await askBackground('seenPlugins', { revision: available.revision });
  }
}

let simulation = null;

function contentBooks(submitted) {
  if (simulation) return simulation.items;
  return library.books.flatMap((book) => {
    const record = watched[book.id];
    if (record?.newPages.length) return [{ book, ...record }];
    return record && submitted?.has(book.id) ? [{ book, done: true }] : [];
  });
}

export function pendingPages() {
  if (simulation?.seen) return 0;
  let total = 0;
  for (const { newPages, seen, dismissed } of contentBooks()) {
    const read = new Set(seen ?? dismissed);
    for (const url of newPages) if (!read.has(url)) total++;
  }
  return total;
}

function mark(button) {
  const messages = [];
  const plugins = unseenPlugins().length;
  const pages = pendingPages();
  if (plugins) messages.push(count(plugins, 'plugin update'));
  if (pages) messages.push(count(pages, 'new page'));
  button.classList.toggle('marked', messages.length > 0);
  button.title = messages.length ? `Settings: ${messages.join(', ')}` : SETTINGS_TITLE;
}

export function markingUpdates(button) {
  button.dataset.opens = 'settings';
  mark(button);
  return button;
}

function refresh(type) {
  document.querySelectorAll('button[data-opens="settings"]').forEach(mark);
  notices.dispatchEvent(new Event(type));
}

export function updateLibraryNotices(state) {
  const previous = library;
  library = state;
  if (simulation || !Object.values(watched).some((record) => record.newPages?.length)) return;
  // Progress messages arrive frequently. Keep the preview and keyboard focus intact.
  const pending = (book) => watched[book.id]?.newPages.length;
  const before = previous.books.filter(pending);
  const after = state.books.filter(pending);
  if (before.length !== after.length || after.some(({ id, title, source }, index) => {
    const book = before[index];
    const oldTask = previous.refetches[id];
    const task = state.refetches[id];
    return book.id !== id || book.title !== title || book.source !== source ||
      oldTask?.isWorking !== task?.isWorking || oldTask?.fetch?.state !== task?.fetch?.state;
  })) refresh('books');
}

function load(values) {
  if (PLUGINS_UPDATE in values) {
    realPlugins = values[PLUGINS_UPDATE] ?? {};
    if (!pluginRecord.simulation) {
      pluginRecord = realPlugins;
      refresh('plugins');
    }
  }
  if (WATCHED in values) {
    watched = values[WATCHED] ?? {};
    refresh('books');
  }
}

chrome.storage.local.get([PLUGINS_UPDATE, WATCHED]).then(load);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  for (const key of [PLUGINS_UPDATE, WATCHED]) {
    if (key in changes) load({ [key]: changes[key].newValue });
  }
});

export async function askBackground(command, details = {}) {
  const answer = await chrome.runtime.sendMessage({ to: 'background', command, ...details });
  if (answer?.error) throw new Error(answer.error);
  return answer.record;
}

function endSimulation() {
  simulation = null;
  refresh('books');
}

export function contentSimulation(signal) {
  const samples = [
    ['The Rust Programming Language', 'doc.rust-lang.org'],
    ['The Python Tutorial', 'docs.python.org'],
    ['GitHub Docs', 'docs.github.com'],
    ['Web Accessibility Guide', 'developer.mozilla.org'],
  ];
  const books = library.books.length ? library.books : samples.map(([title, site], id) =>
    ({ id, title, source: JSON.stringify({ address: `https://${site}/` }) }));
  const all = h('input', { type: 'checkbox' });
  const selected = h('span.meta');
  const choices = books.map((book, index) => {
    const current = simulation?.items.find((item) => item.book.id === book.id);
    const check = h('input', { type: 'checkbox', checked: simulation ? !!current : index < 3 });
    const amount = h('select', { 'aria-label': `New pages in ${book.title}` },
      [1, 2, 3, 4].map((n) => h('option', { value: n }, count(n, 'page'))));
    amount.value = current?.newPages.length ?? Math.max(1, 3 - index);
    return { book, check, amount };
  });
  const start = h('button.small', { onclick: () => {
    const items = choices.filter(({ check }) => check.checked).map(({ book, amount }) => ({
      book, newPages: Array.from({ length: Number(amount.value) }, (_, i) => `Sample page ${i + 1}`),
    }));
    simulation = { items, seen: false };
    refresh('books');
  } }, 'Simulate new pages');
  const sync = () => {
    const total = choices.filter(({ check }) => check.checked).length;
    all.checked = total === books.length;
    all.indeterminate = total > 0 && !all.checked;
    selected.textContent = `${total} of ${books.length} selected`;
    start.disabled = !total;
    for (const { check, amount } of choices) amount.disabled = !check.checked;
  };
  all.onchange = () => {
    for (const { check } of choices) check.checked = all.checked;
    sync();
  };
  sync();
  const end = h('button.small', { onclick: endSimulation }, 'End content simulation');
  const status = h('p.meta', { role: 'status' });
  const show = () => {
    end.hidden = !simulation;
    status.textContent = simulation ? 'Simulation active. Open Content Updates to preview sample pages.' : '';
  };
  notices.addEventListener('books', show, { signal });
  show();
  return h('div', h('h3', 'Content updates'),
    h('p.meta', `Choose ${library.books.length ? 'books' : 'sample books'} and the number of new pages for each. Simulated refetches only affect this preview.`),
    h('div.simulation-picker', { role: 'group', 'aria-label': 'Books to simulate' },
      h('div', h('label', all, 'All books'), selected),
      h('div.book-choices', { onchange: sync }, choices.map(({ book, check, amount }) =>
        h('div', h('label', check, book.title), amount)))),
    h('div.watch-row', start, end), status);
}

const pageIcon = svg('<path d="M3 1.5h6L13 5v9H3zM9 2v4h4M6 9h4m-4 2h3"/>');
const icon = (innerHTML) => h('span.tool-icon', { innerHTML });

export function contentNotices(signal) {
  const panel = h('div.content-notices');
  const status = h('div.error', { role: 'alert' });
  const expanded = new Set();
  let previousSimulation = simulation;
  const submitted = new Set();
  const starting = new Set();
  let acknowledging = false;
  const acknowledge = async () => {
    if (!panel.isConnected || document.hidden || acknowledging || !pendingPages()) return;
    if (simulation) {
      simulation.seen = true;
      refresh('books');
      return;
    }
    acknowledging = true;
    try {
      const notices = contentBooks().map(({ book, newPages }) => ({ id: book.id, pages: newPages }));
      await askBackground('seenPages', { notices });
    } catch (error) {
      status.textContent = error.message;
    } finally {
      acknowledging = false;
    }
  };
  const busy = (id) => !simulation && (starting.has(id) || library.refetches[id]?.isWorking);
  const refetch = async (items) => {
    fill(status);
    if (simulation) {
      for (const item of items) item.done = true;
      draw();
      return;
    }
    const ready = items.filter(({ book }) => !busy(book.id));
    for (const { book } of ready) starting.add(book.id);
    draw();
    for (const { book } of ready) {
      submitted.add(book.id);
      try {
        await engine('refetch', { id: book.id });
      } catch (error) {
        submitted.delete(book.id);
        status.append(h('div', book.title + ' — ' + error.message));
      } finally {
        starting.delete(book.id);
      }
    }
    draw();
  };
  const row = (item) => {
    const { book, newPages, pageTitles, done } = item;
    const { id, title } = book;
    const task = simulation ? null : library.refetches[id];
    const label = h('div.notice-text', h('strong', title), h('span.meta', siteOf(book)),
      task?.fetch?.state === 'failed' && !done ? h('span.error', task.fetch.reason) : null);
    if (done) return h('div.notice-row', bookIcon(book), label,
      h('span.ok', icon(ICONS.check), simulation ? count(newPages.length, 'page') + ' added' : 'Refetched'));
    const pages = h('ul.page-list', { id: `pages-${id}`, hidden: !expanded.has(id) });
    const preview = () => fill(pages, newPages.map((url, i) =>
      h('li', { title: url }, icon(pageIcon), pageTitles?.[i] || url)));
    if (!pages.hidden) preview();
    const toggle = h('button.small.page-count', {
      'aria-label': `Preview ${count(newPages.length, 'new page')} in ${title}`,
      'aria-controls': pages.id, 'aria-expanded': String(!pages.hidden),
      onclick: () => {
        pages.hidden = !pages.hidden;
        if (pages.hidden) expanded.delete(id);
        else {
          expanded.add(id);
          preview();
        }
        toggle.setAttribute('aria-expanded', String(!pages.hidden));
      },
    }, `${newPages.length} new`, icon(ICONS.chevron));
    return h('div', h('div.notice-row', bookIcon(book), label, toggle,
      h('button.small', { disabled: busy(id), 'aria-label': `Refetch ${title}`, onclick: () => refetch([item]) },
        icon(ICONS.refetch), busy(id) ? 'Refetching…' : 'Refetch')), pages);
  };
  const draw = () => {
    if (previousSimulation !== simulation) {
      expanded.clear();
      previousSimulation = simulation;
    }
    const items = contentBooks(submitted);
    panel.hidden = !items.length;
    if (!items.length) return;
    const pending = items.filter((item) => !item.done);
    const total = pending.reduce((sum, item) => sum + item.newPages.length, 0);
    fill(panel,
      h('div.notice-row', h('span.meta', { role: 'status' },
        total ? `${count(total, 'new page')} in ${count(pending.length, 'book')}` : simulation ? 'All selected books are up to date.' : 'Refetch complete.'),
      pending.length > 1 ? h('button.small.primary', {
        disabled: pending.every(({ book }) => busy(book.id)), onclick: () => refetch(pending),
      }, 'Refetch all') : null),
      h('div.content-books', items.map(row)),
      simulation ? h('div.watch-row', h('span.meta', 'Simulation active'),
        h('button.small', { onclick: endSimulation }, 'End content simulation')) : null);
    acknowledge();
  };
  notices.addEventListener('books', draw, { signal });
  document.addEventListener('visibilitychange', acknowledge, { signal });
  draw();
  return { element: [panel, status], acknowledge };
}
