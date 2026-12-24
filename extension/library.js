import { followReadingTheme } from './reading-tools.js';
import { welcomeTour, refreshTour, collectionTour, prepareReader } from './tour.js';
import { SETTINGS_TITLE, markingUpdates, updateLibraryNotices } from './settings-notices.js';
import { h, fill, count, sheet } from './dom.js';
import { bookIcon, byBookRank, collectionNames, groupBooks, readSort, SORT, NEXT } from './library-rows.js';
import { engine, onEngineChange } from './messages.js';
import { BookView, statusLine } from './book-view.js';
import { chooseExport } from './export-form.js';
import { describeExportSelection } from './exports.js';
import { NOT_DOWNLOADED } from './tokenizers.js';
import { catalogOf, enabledPlugins } from './plugins.js';
import { countingApproximately } from './plugin-manifest.js';
import { ICONS as BAR_ICONS, svg as icon, toolButton } from './icons.js';
import { detailsOf, searchWords, sourceOf } from './books.js';
import { editBookCss, editBookDetails, editBookWatch, openSettings } from './settings.js';
import { menu, SEPARATOR } from './menu.js';
import {
  TOP_LEVEL, cssOf, forgetBookPreferences, newPagesOf, readPreferences,
  removeCollection, renameCollection, saveBookOrder, saveCollectionOrder, setCollectionCollapsed, siteOf,
} from './preferences.js';

const FOLDED = 'libraryFolded';
const LAST_STEP = 'lastStep';

const addressOf = (place) => {
  const query = new URLSearchParams();
  if (place?.book != null) {
    query.set('book', place.book);
  }
  if (place?.chapter != null) {
    query.set('chapter', place.chapter);
  }
  return `${location.pathname}${query.size ? `?${query}` : ''}`;
};

const svg = (paths) => icon(paths, 1.4);
const ICONS = {
  exportSelection: svg('<path d="M8 1.5v7m-3-3 3 3 3-3M2 8.5V10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V8.5M2 13v.5a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V13"/>'),
  moveSelection: svg('<path d="M2 6V3.5a1 1 0 0 1 1-1h3l2 2h5a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V12M1 9h9M7.5 6.5 10 9l-2.5 2.5"/>'),
  deleteSelection: svg('<path d="M1 6h10M4 6V4h4v2M2.2 6l.6 7.5a1 1 0 0 0 1 1h4.4a1 1 0 0 0 1-1L9.8 6M5 9v3M7 9v3M10.5 3h4.5m-7-1.5h3.5V3m2.3 0-.6 7.5a1 1 0 0 1-1 1h-.5"/>'),
  more: svg('<g fill="currentColor" stroke="none"><circle cx="3" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="13" cy="8" r="1.5"/></g>'),
  clock: svg('<circle cx="8" cy="8" r="6.4"/><path d="M8 4.2V8l2.8 1.7"/>'),
  alphabet: svg('<path d="M1 10 4.2 2l3.2 8M2 7.5h4.4M9 6h5.5L9 14h5.5"/>'),
  search: svg('<circle cx="7" cy="7" r="4.3"/><path d="m10.2 10.2 3.4 3.4"/>'),
};

const ARROWS = {
  off: '',
  asc: svg('<path d="M8 14V2m-5 5 5-5 5 5"/>'),
  desc: svg('<path d="M8 2v12m-5-5 5 5 5-5"/>'),
};
const SORTS = {
  added: { icon: ICONS.clock, off: 'off', asc: 'oldest first', desc: 'newest first' },
  title: { icon: ICONS.alphabet, off: 'off', asc: 'A–Z', desc: 'Z–A' },
};

const sidebar = document.getElementById('sidebar');
const view = document.getElementById('view');

function reservedBy(books) {
  const sites = new Map(books.flatMap((book) => book.reserved ?? []).map((reservation) => [reservation.site, reservation]));
  return [...sites.values()];
}

class LibraryPage {
  constructor() {
    this.state = { books: [], errorMessage: '', refetches: {} };
    this.preferences = { books: {}, collections: {}, sources: { watchHours: 0, muted: [], css: {} }, watched: {} };
    this.route = null;
    this.screen = null;
    this.folded = localStorage.getItem(FOLDED) === 'true';
    this.sort = readSort();
    this.step = history.state?.step ?? 0;
    this.lastStep = history.state ? Number(sessionStorage.getItem(LAST_STEP) ?? this.step) : 0;
    this.query = '';
    this.hits = [];
    this.searches = 0;
    this.renaming = null;
    this.picked = new Set();
    this.pickedFrom = null;
    this.deleting = false;
    this.order = [];
    this.exports = [];
    this.fetchUpdates = [];
    this.taskLines = h('div.status-lines.task-lines', { role: 'status' });
    document.addEventListener('keydown', (event) => this.selectionKey(event));
    this.notice = h('p.error.sidebar-notice', { hidden: true });
    this.searchField = h('input.search-field', {
      type: 'search',
      placeholder: 'Search library',
      'aria-label': 'Search library',
      oninput: (event) => this.search(event.target.value),
      onkeydown: (event) => event.key === 'Escape' && this.search(''),
    });
    this.bookList = h('div.book-list');
    this.footBar = h('div.library-foot', { role: 'toolbar', 'aria-label': 'Library actions' });
    this.toggleButton = toolButton({ name: 'Hide sidebar', icon: BAR_ICONS.sidebar, onclick: () => this.fold(!this.folded) });
    this.toggle = h('div.tool-group.library-toggle', this.toggleButton);
    this.sidebarSlot = h('div.toggle-slot');
    this.barSlot = h('div.toggle-slot');
    fill(sidebar, h('div.sidebar-inner',
      h('div.brand', h('img', { src: 'icons/icon32.png', alt: '' }), h('span', {}, 'ReadKnit'), h('span.brand-section', {}, '- Library'), this.sidebarSlot),
      h('div.library-search', h('span.foot-icon', { innerHTML: ICONS.search }), this.searchField),
      this.notice,
      this.bookList,
      this.footBar));
    this.buildFoot();
  }

  fold(folded) {
    this.folded = folded;
    localStorage.setItem(FOLDED, String(folded));
    this.refreshSidebar();
  }

  async reload({ refetches } = {}) {
    const previous = this.state;
    if (refetches) {
      this.state = { ...this.state, refetches };
      for (const update of this.fetchUpdates) update();
      for (const bar of this.bookList.querySelectorAll('.book-progress')) {
        const row = bar.closest('.book-row');
        const task = refetches[row.dataset.book];
        if (task?.isWorking) this.showProgress(row, bar, task);
      }
    } else {
      this.state = await engine('state');
      updateLibraryNotices(this.state);
      this.refreshSidebar();
      this.refreshTasks();
    }
    this.screen?.update(this.state);
    if (refetches) return;
    if (this.route === null
      ? this.drawn && (Boolean(previous.books.length) !== Boolean(this.state.books.length) || previous.errorMessage !== this.state.errorMessage)
      : !this.state.books.some((book) => book.id === this.route)) {
      // A fetch in another tab must not turn the install tab into a
      // second Library tour and consume the tips meant for the reader.
      this.open(null, history.state?.welcome ? history.state : null);
    }
    if (this.query && !this.searchTimer) this.search(this.query);
  }

  say(message) {
    this.notice.textContent = message;
    this.notice.hidden = !message;
  }


  navigate(place) {
    const now = history.state;
    const same = (key) => (now?.[key] ?? null) === (place[key] ?? null);
    if (now && ['book', 'chapter', 'fragment', 'heading', 'found'].every(same)) {
      this.show(place);
      return;
    }
    this.step += 1;
    this.lastStep = this.step;
    sessionStorage.setItem(LAST_STEP, String(this.lastStep));
    history.pushState({ ...place, step: this.step }, '', addressOf(place));
    this.show(place);
  }

  show(place) {
    if (place?.book != null && !this.state.books.some((book) => book.id === place.book)) {
      place = null;
    }
    if ((place?.book ?? null) !== this.route || !this.drawn) {
      this.open(place?.book ?? null, place);
    } else {
      this.screen?.go(place);
      if (this.query.trim()) this.refreshSidebar();
    }
  }

  went(state) {
    this.step = state?.step ?? 0;
    this.show(state);
  }

  keepScroll(scroll) {
    history.replaceState({ ...history.state, scroll }, '');
  }

  get canGoBack() {
    return this.step > 0;
  }

  get canGoForward() {
    return this.step < this.lastStep;
  }


  search(query) {
    this.query = query;
    if (this.searchField.value !== query) {
      this.searchField.value = query;
    }
    clearTimeout(this.searchTimer);
    const asked = ++this.searches;
    this.searchTimer = null;
    if (!searchWords(query).length) {
      this.hits = [];
      this.refreshSidebar();
      return;
    }
    this.searchTimer = setTimeout(async () => {
      this.searchTimer = null;
      let hits;
      try {
        hits = await engine('search', { query });
      } catch (error) {
        hits = error;
      }
      if (asked === this.searches) {
        this.hits = hits;
        this.refreshSidebar();
      }
    }, 150);
  }

  searchResults() {
    if (this.hits instanceof Error) {
      return h('p.hint.error', {}, `Couldn't search: ${this.hits.message}`);
    }
    if (!searchWords(this.query).length) {
      return h('p.hint', {}, 'Type a word of at least three characters.');
    }
    if (!this.hits.length) {
      return h('p.hint', {}, `No chapters match “${this.query.trim()}”.`);
    }
    const books = new Map();
    for (const hit of this.hits) {
      books.set(hit.document_id, [...(books.get(hit.document_id) ?? []), hit]);
    }
    const place = history.state;
    return h('div.search-results', [...books.values()].map((hits) => [
      h('div.result-book', {}, hits[0].document_title),
      hits.map((hit) => h('button.search-hit', {
        className: place?.book === hit.document_id && place?.chapter === hit.display_order ? 'search-hit selected' : 'search-hit',
        onclick: () => this.navigate({ book: hit.document_id, chapter: hit.display_order, found: this.query }),
      },
      h('span.hit-title', {}, hit.title),
      h('span.hit-excerpt', {}, hit.excerpt.map((part) => (part.matched ? h('mark', {}, part.text) : part.text))))),
    ]));
  }


  tell(task) {
    this.exports = this.exports.filter((told) => told.working || told.name !== task.name);
    this.exports.push(task);
    this.refreshTasks();
    return task;
  }

  fetchLine(book, named) {
    const refetch = this.state.refetches[book.id];
    if (!refetch?.isWorking) return null;
    const { id } = refetch.fetch;
    const doing = refetch.first ? 'Fetching' : refetch.onlyMissing ? 'Retrying missing items' : 'Refetching';
    const cancel = h('button.small', {
      onclick: () => engine('cancelFetch', { id }).catch((error) => this.say(`Couldn't cancel: ${error.message}`)),
      title: refetch.first ? 'Cancel fetch and keep chapters already downloaded' : 'Cancel fetch and leave the book unchanged',
    }, 'Cancel');
    const bar = h('progress', { max: 1 });
    const [name, says] = named(book.title, '');
    const update = () => {
      const task = this.state.refetches[book.id];
      if (task?.fetch.id !== id) return;
      const { fetch, finding } = task;
      if (!finding) bar.value = fetch.fraction;
      cancel.disabled = fetch.cancelling;
      says.title = says.textContent = finding && !fetch.cancelling
        ? `${doing}: scanning ${sourceOf(book)?.address ?? 'source'} for pages…` : `${doing}: ${fetch.progressText}`;
    };
    this.fetchUpdates.push(update);
    update();
    return statusLine('working', [bar, name, says, cancel]);
  }

  refreshTasks() {
    this.fetchUpdates = [];
    const named = (name, says) => [h('span.task-name', { title: name }, name), h('span.task-says', { title: says }, says)];
    fill(this.taskLines,
      this.state.books.map((book) => this.fetchLine(book, named)),
      this.exports.map((task) => [
        task.working
          ? statusLine('working', [h('span.spinner'), named(task.name, task.working)])
          : statusLine(task.error ? 'error' : 'ok', [
            named(task.name, task.message),
            task.action ? h('button.small', { onclick: task.action.onclick }, task.action.label) : null,
            task.download ? h('button.small', { onclick: () => chrome.downloads.show(task.download) }, 'Show in Folder') : null,
          ], { dismiss: () => this.dismiss(task) }),
        task.failed?.length ? statusLine('warning', [
          `${count(task.failed.length, 'book')} couldn't be exported${task.collection ? '' : ' and remained selected'} (“${task.failed[0].title}”: ${task.failed[0].reason}${task.failed.length > 1 ? `; ${task.failed.length - 1} more` : ''})`,
        ], { title: task.failed.map(({ title, reason }) => `${title}: ${reason}`).join('\n') }) : null,
      ]));
  }

  dismiss(task) {
    this.exports = this.exports.filter((told) => told !== task);
    this.refreshTasks();
  }

  openSettings(pane) {
    return openSettings({ pane, getBooks: () => this.state.books });
  }


  async export(books, collection) {
    const name = collection ?? (books.length === 1 ? books[0].title : count(books.length, 'book'));
    let catalog;
    try {
      catalog = catalogOf(await enabledPlugins());
    } catch (error) {
      this.tell({ name, error: true, message: `Couldn't load plugins: ${error.message}` });
      return;
    }
    if (!catalog.length) {
      const none = this.tell({
        name,
        error: true,
        message: 'No export plugins are enabled. Enable at least one in Settings → Plugins.',
        action: {
          label: 'Open Plugins',
          onclick: () => {
            this.dismiss(none);
            this.openSettings('plugins');
          },
        },
      });
      return;
    }
    const formats = await chooseExport(catalog, books.length, reservedBy(books));
    if (formats) await this.exportBooks(books, name, formats, catalog, { collection });
  }

  async exportBooks(books, name, formats, catalog, { collection, approximately = false }) {
    const task = this.tell({
      name,
      ids: new Set(books.map((book) => book.id)),
      working: `Exporting ${describeExportSelection(formats, catalog)}…`,
    });
    try {
      // Options were saved and another tab may have changed the enabled plugins.
      const plugins = (await enabledPlugins()).filter(({ metadata }) => formats.includes(metadata.id));
      const saved = await engine('exportBooks', {
        ids: [...task.ids],
        css: Object.fromEntries(books.map((book) => [book.id, cssOf(book, this.preferences)])),
        plugins: approximately ? plugins.map((plugin) => ({ ...plugin, options: countingApproximately(plugin.manifest, plugin.options) })) : plugins,
      });
      Object.assign(task, { message: `Saved to Downloads: ${saved.path}`, download: saved.download, failed: saved.failed, collection });
      if (!collection && books.length > 1) {
        this.picked = new Set(saved.failed.map(({ id }) => id));
        this.pickedFrom = null;
        this.refreshSelection();
      }
    } catch (error) {
      Object.assign(task, { error: true, message: `Couldn't export: ${error.message}` });
      if (error.code === NOT_DOWNLOADED) {
        task.action = { label: 'Export with Approximate', onclick: () => this.exportBooks(books, name, formats, catalog, { collection, approximately: true }) };
      }
    }
    task.working = null;
    this.refreshTasks();
  }

  pick(id, { range = false } = {}) {
    const from = this.order.indexOf(this.pickedFrom ?? this.route);
    const to = this.order.indexOf(id);
    if (range && from >= 0 && to >= 0) {
      this.order.slice(Math.min(from, to), Math.max(from, to) + 1).forEach((each) => this.picked.add(each));
    } else {
      if (!this.picked.delete(id)) {
        this.picked.add(id);
      }
      this.pickedFrom = id;
    }
    this.refreshSelection();
    this.rowOf(id)?.focus();
  }

  pickAll() {
    this.order.forEach((id) => this.picked.add(id));
    this.refreshSelection();
  }

  rowOf(id) {
    return this.bookList.querySelector(`.book-row[data-book="${id}"]`);
  }

  selectionKey(event) {
    if (event.defaultPrevented || (event.target !== this.selectAll && event.target.closest?.('input, textarea, select, [contenteditable]')) || document.querySelector('dialog[open]')) {
      return;
    }
    if (event.key.toLowerCase() === 'a' && (event.metaKey || event.ctrlKey) && this.order.length && !this.query) {
      event.preventDefault();
      this.pickAll();
    } else if (event.key === 'Escape' && this.picked.size && !menu.isOpen) {
      this.pickNone();
    }
  }

  pickNone() {
    this.picked.clear();
    this.pickedFrom = null;
    this.refreshSelection();
  }

  rowClicked(event, book) {
    if (event.detail >= 2) {
      return;
    }
    if (event.metaKey || event.ctrlKey || event.shiftKey) {
      this.pick(book.id, { range: event.shiftKey });
    } else {
      this.navigate({ book: book.id });
    }
  }

  rowKey(event, book) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (event.key === 'Enter') {
      this.navigate({ book: book.id });
    } else if (event.key === ' ') {
      event.preventDefault();
      this.pick(book.id);
    } else if (step) {
      event.preventDefault();
      const next = this.order[this.order.indexOf(book.id) + step];
      if (next === undefined) {
        return;
      }
      if (event.shiftKey) {
        this.picked.add(book.id).add(next);
        this.pickedFrom ??= book.id;
        this.refreshSelection();
      }
      this.rowOf(next)?.focus();
    }
  }

  pickedIds() {
    return this.order.filter((id) => this.picked.has(id));
  }

  pickedBooks() {
    const books = new Map(this.state.books.map((book) => [book.id, book]));
    return this.pickedIds().map((id) => books.get(id));
  }

  refreshSelection() {
    for (const row of this.bookList.querySelectorAll('.book-row')) {
      const id = Number(row.dataset.book);
      const current = id === this.route;
      const picked = this.picked.has(id);
      row.classList.toggle('selected', current);
      row.ariaCurrent = current ? 'page' : null;
      row.classList.toggle('picked', picked);
      row.ariaSelected = picked ? 'true' : null;
      const checkbox = row.querySelector('input[type="checkbox"]');
      checkbox.checked = picked;
      checkbox.title = picked ? 'Remove from selection' : 'Select book';
    }
    const selected = this.picked.size;
    this.bookList.classList.toggle('picking', selected > 0);
    for (const button of this.bookList.querySelectorAll('.book-more, .collection-more')) {
      button.disabled = selected > 0;
    }
    this.exportSelection.disabled = !selected || this.deleting;
    this.moveSelection.disabled = !selected || this.deleting;
    this.deleteSelection.disabled = !selected || this.deleting;
    this.selectAll.disabled = !this.order.length;
    this.selectAll.checked = selected > 0 && selected === this.order.length;
    this.selectionActions.hidden = !selected;
    this.exportSelection.title = `Export ${count(selected, 'selected book')}…`;
    this.moveSelection.title = `Move ${count(selected, 'selected book')} to…`;
    this.deleteSelection.title = `Delete ${count(selected, 'selected book')}…`;
    this.selectAll.indeterminate = selected > 0 && !this.selectAll.checked;
    this.selectAll.title = this.selectAll.checked ? 'Clear selection (Esc)' : 'Select all books (⌘A / Ctrl+A)';
  }

  exporting(book) {
    return this.exports.some((task) => task.working && task.ids.has(book.id));
  }

  async removeCollection(name, topLevel) {
    const { books, errorMessage } = await engine('state');
    if (errorMessage) throw new Error(errorMessage);
    await removeCollection(name, topLevel, books.map(({ id }) => id));
  }

  async deleteBooks(books, collection) {
    if (this.deleting || !books.length) return;
    if (books.some((book) => this.exporting(book))) {
      this.say('Wait for the export to finish before deleting these books.');
      return;
    }
    const target = collection ? `the collection “${collection}” and its ${count(books.length, 'book')}`
      : books.length === 1 ? `“${books[0].title}”` : `${books.length} selected books`;
    if (!confirm(`Delete ${target} from your library?\n\nChapters and images will be removed. Exported files will not be affected.`)) return;

    this.deleting = true;
    this.refreshSelection();
    const failures = [];
    try {
      const ids = books.map(({ id }) => id);
      const { failed, remaining, errorMessage } = await engine('delete', { ids, collection });
      for (const { id, title } of books) {
        if (id in failed) failures.push(`Couldn't delete “${title}”: ${failed[id]}`);
      }
      await forgetBookPreferences(ids.filter((id) => !(id in failed)));
      if (collection && !failures.length) {
        if (errorMessage) throw new Error(errorMessage);
        await removeCollection(collection, [], remaining);
      }
    } catch (error) {
      failures.push(error.message);
    } finally {
      this.say(failures.join(' '));
      this.deleting = false;
      this.refreshSelection();
    }
  }

  selectionItems(books) {
    const exporting = books.some((book) => this.exporting(book));
    const missing = books.find((book) => !sourceOf(book));
    const busy = books.find((book) => this.state.refetches[book.id]?.isWorking);
    return [
      { label: 'Export…', act: () => this.export(books), disabled: this.deleting || exporting },
      { label: 'Move to…', act: () => this.chooseCollection(books.map((book) => book.id)), disabled: this.deleting },
      {
        label: 'Refetch from Source',
        act: () => this.refetch(books),
        disabled: this.deleting || missing || busy,
        title: missing ? `“${missing.title}” has no saved source URL`
          : busy ? `“${busy.title}” is already fetching` : `Refetch ${count(books.length, 'selected book')}`,
      },
      SEPARATOR,
      { label: 'Delete…', act: () => this.deleteBooks(books), destructive: true, disabled: this.deleting || exporting },
    ];
  }

  bookItems(book, compact = false) {
    const source = sourceOf(book);
    const refetching = this.state.refetches[book.id]?.isWorking;
    const exporting = this.exporting(book);
    const actions = [
      { label: 'Export…', act: () => this.export([book]), disabled: exporting },
      { label: 'Move to…', action: 'move', act: () => this.chooseCollection([book.id]) },
    ];
    const remove = { label: 'Delete…', act: () => this.deleteBooks([book]), destructive: true, disabled: exporting };
    if (compact) return [...actions, SEPARATOR, remove];
    return [
      { label: 'Go to Source', act: () => chrome.tabs.create({ url: source.address }), disabled: !source, title: source?.address ?? 'This book has no saved source URL' },
      {
        label: 'Refetch from Source',
        act: () => this.refetch([book]),
        disabled: !source || refetching,
        title: source ? `Fetch this book again from ${source.address}. Keep the current title and author and skip excluded pages.` : 'This book has no saved source URL',
      },
      ...actions,
      SEPARATOR,
      { label: 'Details…', act: () => editBookDetails(book) },
      { label: 'Watch for New Pages…', act: () => editBookWatch(book) },
      { label: 'Custom CSS…', act: () => editBookCss(book) },
      SEPARATOR,
      remove,
    ];
  }

  async refetch(books) {
    const failures = [];
    for (const book of books) {
      try {
        await engine('refetch', { id: book.id });
      } catch (error) {
        failures.push(`Couldn't refetch “${book.title}”: ${error.message}`);
      }
    }
    this.say(failures.join(' '));
  }

  rename(book, label) {
    this.renameInline(label, book.title, 'Title', (title) =>
      engine('update', { id: book.id, details: { ...detailsOf(book), title } }));
  }

  renameInline(label, original, description, save) {
    if (this.renaming !== null || this.dragging) {
      return;
    }
    this.renaming = label;
    let keep = true;
    const field = h('input.rename-field', {
      value: original,
      'aria-label': description,
      onclick: (event) => event.stopPropagation(),
      ondblclick: (event) => event.stopPropagation(),
      onkeydown: (event) => {
        event.stopPropagation();
        if (event.key === 'Enter' || event.key === 'Escape') {
          keep = event.key === 'Enter';
          field.blur();
        }
      },
      onblur: async () => {
        this.renaming = null;
        field.replaceWith(label);
        const title = field.value.trim();
        if (keep && title && title !== original) {
          try {
            await save(title);
            this.say('');
          } catch (error) {
            this.say(`Couldn't rename “${original}”: ${error.message}`);
          }
        }
        this.refreshSidebar();
      },
    });
    label.replaceWith(field);
    field.focus();
    field.select();
  }

  openMenu(event, book) {
    event.preventDefault();
    const { left, bottom } = event.currentTarget.getBoundingClientRect();
    const at = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: left + 12, y: bottom };
    if (this.picked.size) {
      menu.open(this.selectionItems(this.pickedBooks()), { name: count(this.picked.size, 'selected book'), ...at });
    } else {
      menu.open(this.bookItems(book), { name: 'Book', ...at });
    }
  }


  welcome() {
    const error = h('p.error', { role: 'alert', hidden: true });
    const download = h('button.primary', {
      onclick: async () => {
        download.disabled = true;
        error.hidden = true;
        try {
          const book = await engine('sample');
          await this.reload();
          this.navigate({ book });
        } catch (failure) {
          error.textContent = `Couldn't open the sample: ${failure.message}`;
          error.hidden = false;
          download.disabled = false;
        }
      },
    }, h('span.tool-icon', { innerHTML: BAR_ICONS.export }), 'Download sample book');
    return h('div.welcome',
      h('div.sample-cover', { 'aria-hidden': 'true' },
        h('span', { innerHTML: icon('<path d="M1 5q1.75-2 3.5 0t3.5 0 3.5 0 3.5 0M1 8q1.75-2 3.5 0t3.5 0 3.5 0 3.5 0M1 11q1.75-2 3.5 0t3.5 0 3.5 0 3.5 0"/>', 0.7) }),
        'The Living Coast'),
      h('h1', {}, 'Welcome to ReadKnit'),
      h('p', 'On a page you want to save, open Chrome’s Extensions menu and choose ReadKnit.'),
      h('div.welcome-route', h('span.tool-icon', { innerHTML: icon('<path d="M2 3h4a2 2 0 1 1 4 0h3v3a2 2 0 1 1 0 4v3H9a2 2 0 1 0-4 0H2v-3a2 2 0 1 0 0-4Z"/>') }),
        'Extensions', h('span.meta', '→'), h('img', { src: 'icons/icon32.png', alt: '' }), 'ReadKnit'),
      h('p', 'Or try the reader with ', h('em', 'The Living Coast'), '.'),
      download, error);
  }

  open(id, place = null) {
    if (id !== null && localStorage.getItem(FOLDED) === null && prepareReader()) this.folded = true;
    this.screen?.close();
    this.drawn = true;
    this.route = id;
    this.screen = id === null ? null : new BookView(id, this.state, {
      toggle: this.barSlot,
      tasks: this.taskLines,
      place,
      steps: this,
      preferences: () => this.preferences,
      bookMenu: () => this.bookItems(this.state.books.find((book) => book.id === id)),
      rename: (label) => this.rename(this.state.books.find((book) => book.id === id), label),
    });
    fill(view, this.screen?.element ?? h('section.settings',
      h('div.empty-bar', this.barSlot, h('div.tool-group', markingUpdates(toolButton({
        name: 'Settings', icon: BAR_ICONS.settings, title: SETTINGS_TITLE, onclick: () => this.openSettings('sources'),
      })))),
      this.taskLines,
      this.state.errorMessage || (this.state.books.length && !place?.welcome) ? [
        h('h1', {}, 'Library'),
        this.state.errorMessage ? h('p.error', { role: 'alert' }, this.state.errorMessage)
          : h('p.meta', {}, 'Select a book from the sidebar to read, edit, refetch, or export it.'),
      ] : this.welcome()));

    this.refreshSidebar({ navigating: true });
  }

  showProgress(row, bar, { finding, fetch }) {
    bar.value = fetch.fraction;
    bar.title = finding && !fetch.cancelling ? 'Finding pages…' : fetch.progressText;
    row.ariaDescription = bar.title;
  }

  bookRow(book) {
    const refetch = this.state.refetches[book.id];
    const bar = refetch?.isWorking ? h('progress.book-progress', { max: 1 }) : null;
    const newPages = newPagesOf(book, this.preferences);
    const site = siteOf(book);
    const row = h('div.book-row', {
      tabIndex: 0,
      title: book.title,
      'data-book': book.id,
      'aria-description': count(book.section_count, 'page'),
      onclick: (event) => this.rowClicked(event, book),
      onkeydown: (event) => event.target === row && this.rowKey(event, book),
      oncontextmenu: (event) => this.openMenu(event, book),
    },
    bookIcon(book, site),
    newPages.length && !bar ? h('button.new-pages', {
      title: `${count(newPages.length, 'new page')} found on ${site} — click to refetch\n${newPages.slice(0, 10).join('\n')}`,
      'aria-label': `Fetch ${count(newPages.length, 'new page')}`,
      onclick: (event) => {
        event.stopPropagation();
        this.refetch([book]);
      },
    }, `${newPages.length} new`) : null,
    h('span.book-text', {},
      h('span.book-title', { ondblclick: (event) => this.rename(book, event.currentTarget) },
        h('span', {}, book.title)),
      h('span.book-actions', {},
        h('button.book-more', {
          type: 'button',
          title: 'More actions',
          'aria-label': `More actions for ${book.title}`,
          'aria-haspopup': 'menu',
          innerHTML: ICONS.more,
          onclick: (event) => {
            event.stopPropagation();
            const { left, bottom } = event.currentTarget.getBoundingClientRect();
            menu.open(this.bookItems(book, true), { name: 'Book', x: left, y: bottom });
          },
        }),
        h('input', {
          type: 'checkbox',
          'aria-label': `Select ${book.title}`,
          onclick: (event) => {
            event.stopPropagation();
            this.pick(book.id, { range: event.shiftKey });
          },
        })),
      bar));
    if (bar) this.showProgress(row, bar, refetch);
    this.dragSource(row, { id: book.id }, book.title);
    return this.dropTarget(row, this.collectionOf(book.id), book.id);
  }

  dragPreview(event, row, sources) {
    const bounds = row.getBoundingClientRect();
    const copies = sources.map((source) => source.cloneNode(true));
    const preview = h('div.book-drag-preview', {
      'aria-hidden': 'true',
      style: { width: `${bounds.width}px` },
    }, copies);
    document.body.append(preview);
    const grabbed = copies[sources.indexOf(row)];
    event.dataTransfer.setDragImage(preview, event.clientX - bounds.left, grabbed.offsetTop + event.clientY - bounds.top);
    // Keep the rows rendered until Chrome snapshots the drag image.
    requestAnimationFrame(() => preview.remove());
  }

  dragSource(row, item, title) {
    row.draggable = true;
    row.ondragstart = (event) => {
      if (this.renaming !== null) return event.preventDefault();
      if (item.name) {
        this.dragging = item;
        row.classList.add('dragging');
      } else {
        const ids = new Set(this.picked.has(item.id) ? this.pickedIds() : [item.id]);
        this.dragging = { ids };
        const sources = [...this.bookList.querySelectorAll('.book-row')].filter((source) => ids.has(Number(source.dataset.book)));
        if (sources.length > 1) this.dragPreview(event, row, sources);
        for (const source of sources) source.classList.add('dragging');
      }
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', title);
    };
    row.ondragend = () => {
      this.dragging = null;
      this.refreshSidebar();
    };
  }

  collectionOf(id) {
    return this.preferences.books[id]?.collection ?? '';
  }

  collections() {
    return collectionNames(this.state.books, this.preferences);
  }

  async chooseCollection(ids) {
    const names = this.collections();
    const sources = new Set(ids.map((id) => this.collectionOf(id)));
    const create = h('option', {}, 'New collection…');
    const select = h('select', { onchange: update },
      names.map((name) => h('option', { value: name, disabled: sources.size === 1 && sources.has(name) },
        name.toLowerCase() === TOP_LEVEL.toLowerCase() ? `${name} (collection)` : name)),
      sources.size > 1 || !sources.has('') ? h('option', { value: '' }, TOP_LEVEL) : null,
      create);
    const input = h('input', { type: 'text', oninput: update });
    const field = h('label.field', {}, 'Collection name', input);
    const move = h('button.primary', { type: 'submit' }, 'Move');
    const { done, show } = sheet('sheet',
      h('h2.sheet-title', {}, ids.length > 1 ? `Move ${ids.length} Books to…` : 'Move to…'),
      h('form', { onsubmit: (event) => {
        event.preventDefault();
        done(field.hidden ? select.value : input.value.trim());
      } },
      h('label.field', {}, 'Collection', select), field,
      h('div.sheet-actions',
        h('button', { type: 'button', onclick: () => done(null) }, 'Cancel'), move)));
    function update() {
      field.hidden = !create.selected;
      const name = input.value.trim();
      const duplicate = [...names, TOP_LEVEL].some((existing) => existing.toLowerCase() === name.toLowerCase());
      input.setCustomValidity(!field.hidden && duplicate ? 'Choose a different collection name.' : '');
      move.disabled = !field.hidden && !name;
    }
    update();
    const shown = show();
    if (!field.hidden) input.focus();
    const destination = await shown;
    if (destination !== null) await this.moveBooks(new Set(ids), destination);
  }

  dropTarget(row, collection, target = null) {
    row.ondragover = (event) => {
      if (!this.dragging || this.dragging.ids?.has(target)) return;
      const movingGroup = this.dragging.name;
      if (movingGroup && (!collection || target !== null || collection === movingGroup)) return;
      event.preventDefault();
      row.dataset.drop = !movingGroup && target === null ? 'inside'
        : event.clientY < row.getBoundingClientRect().top + row.offsetHeight / 2 ? 'before' : 'after';
    };
    row.ondragleave = (event) => {
      if (!row.contains(event.relatedTarget)) delete row.dataset.drop;
    };
    row.ondrop = (event) => {
      if (this.dragging == null || !row.dataset.drop) return;
      event.preventDefault();
      const { ids, name } = this.dragging;
      this.dragging = null;
      const after = row.dataset.drop === 'after';
      if (name) {
        const names = this.collections().filter((other) => other !== name);
        names.splice(names.indexOf(collection) + Number(after), 0, name);
        saveCollectionOrder(names).catch((error) => this.say(error.message));
      } else {
        this.moveBooks(ids, collection, target, after);
      }
      delete row.dataset.drop;
    };
    return row;
  }

  manualOrder(collection) {
    return this.state.books.filter(({ id }) => this.collectionOf(id) === collection)
      .sort(byBookRank(this.preferences)).map(({ id }) => id);
  }

  async moveBooks(moved, collection, target = null, after = false) {
    const firstCollection = collection && !this.collections().length;
    const order = target === null ? this.manualOrder(collection) : this.order.filter((id) => this.collectionOf(id) === collection);
    const ids = order.filter((id) => !moved.has(id));
    const index = target === null ? ids.length : ids.indexOf(target) + Number(after);
    ids.splice(index, 0, ...moved);
    try {
      this.preferences.books = await saveBookOrder(ids, moved, collection);
      if (target !== null) this.setSort({ added: 'off', title: 'off' });
      else this.refreshSidebar();
      if (firstCollection) collectionTour(this, collection);
    } catch (error) {
      this.say(error.message);
    }
  }

  collectionHeader(name, books, { collapsed = false } = {}) {
    const toggle = () => setCollectionCollapsed(name, !collapsed).catch((error) => this.say(error.message));
    let pending;
    const rename = () => {
      clearTimeout(pending);
      this.renameInline(button, name, 'Collection name', (next) => renameCollection(name, next));
    };
    const button = h('button.collection-toggle', {
      'aria-expanded': String(!collapsed),
      'aria-label': name,
      onclick: (event) => {
        if (!event.detail) return toggle();
        // A double-click must leave the heading in place for editing.
        clearTimeout(pending);
        if (event.detail === 1) pending = setTimeout(() => button.isConnected && toggle(), 300);
      },
      ondblclick: rename,
    }, h('span', { innerHTML: BAR_ICONS.chevron }), h('span.collection-name', {}, name),
    h('span.collection-count', {}, String(books.length)));
    const open = (x, y) => {
      clearTimeout(pending);
      const remove = async () => {
        try {
          const ids = books.length ? [...this.manualOrder(''), ...this.manualOrder(name)] : [];
          await this.removeCollection(name, ids);
          this.say('');
        } catch (error) {
          this.say(error.message);
        }
      };
      const items = [{ label: 'Rename', act: rename }];
      if (books.length) {
        items.push(
          { label: 'Export Books…', act: () => this.export(books, name) },
          {
            label: 'Ungroup Books', title: 'Remove the collection and keep its books at the top level',
            act: remove,
          },
          SEPARATOR,
          {
            label: 'Delete Books…', title: 'Delete the collection and all its books from the library',
            destructive: true, act: () => this.deleteBooks(books, name),
          },
        );
      } else {
        items.push({ label: 'Remove Collection', act: remove });
      }
      menu.open(items, { name: 'Collection', x, y });
    };
    const more = h('button.collection-more', {
      title: 'More actions', 'aria-label': `More actions for ${name}`, 'aria-haspopup': 'menu',
      innerHTML: ICONS.more,
      onclick: () => {
        const { left, bottom } = more.getBoundingClientRect();
        open(left, bottom);
      },
    });
    const header = h('div.collection', {
      title: name,
      oncontextmenu: event => {
        if (event.target.closest('.rename-field')) return;
        event.preventDefault();
        if (more.disabled) return;
        if (event.clientX || event.clientY) open(event.clientX, event.clientY);
        else more.click();
      },
    }, button, more);
    this.dragSource(header, { name }, name);
    return this.dropTarget(header, name);
  }

  bookRows() {
    const groups = groupBooks(this.state.books, this.preferences, this.sort);
    const rows = [];
    for (const [name, books] of groups) {
      if (name) {
        const settings = this.preferences.collections[name];
        rows.push(this.collectionHeader(name, books, settings));
        if (settings?.collapsed) continue;
      }
      for (const book of books) {
        this.order.push(book.id);
        const row = this.bookRow(book);
        if (name) row.classList.add('in-collection');
        rows.push(row);
      }
    }
    if (groups.size > 1) {
      rows.push(this.dropTarget(h('div.top-level-drop', {}, 'Move to top level'), ''));
    }
    return rows;
  }

  refreshSidebar({ navigating = false } = {}) {
    document.body.classList.toggle('library-folded', this.folded);
    this.toggleButton.title = this.folded ? 'Show sidebar' : 'Hide sidebar';
    this.toggleButton.setAttribute('aria-label', this.toggleButton.title);
    this.toggleButton.setAttribute('aria-expanded', String(!this.folded));
    const slot = this.folded ? this.barSlot : this.sidebarSlot;
    if (this.toggle.parentElement !== slot) {
      slot.append(this.toggle);
      if (document.body.classList.contains('ready') && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        this.toggle.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease' });
      }
    }
    if (this.renaming !== null || this.dragging) {
      return;
    }
    if (navigating && !this.query.trim() && this.order.length) {
      this.refreshSelection();
      return;
    }
    const { books, errorMessage } = this.state;
    this.footBar.hidden = !books.length || Boolean(this.query.trim());
    const focused = document.activeElement;
    const collection = focused.closest('.collection')?.title;
    const before = new Map([...this.bookList.querySelectorAll('[data-book]')].map((row) => [row.dataset.book, row.offsetTop]));
    this.order = [];
    fill(this.bookList, this.query.trim() ? this.searchResults()
      : [this.bookRows(), !books.length && h('p.hint', {}, errorMessage || 'Books you fetch will appear here.')]);
    if (collection) {
      const header = [...this.bookList.querySelectorAll('.collection')].find((item) => item.title === collection);
      header?.querySelector(focused.matches('.collection-more') ? '.collection-more' : '.collection-toggle')?.focus({ preventScroll: true });
    }
    refreshTour();
    const visible = new Set(this.order);
    this.picked = new Set([...this.picked].filter((id) => visible.has(id)));
    this.refreshSelection();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const row of this.bookList.querySelectorAll('[data-book]')) {
        const delta = before.get(row.dataset.book) - row.offsetTop;
        if (delta && Math.abs(delta) < this.bookList.clientHeight) {
          row.animate([{ transform: 'translateY(' + delta + 'px)' }, { transform: 'none' }], { duration: 180, easing: 'ease-out' });
        }
      }
    }
  }

  setSort(sort) {
    this.sort = sort;
    localStorage.setItem(SORT, JSON.stringify(this.sort));
    this.syncSort();
    this.refreshSidebar();
  }

  buildFoot() {
    const buttons = Object.keys(SORTS).map((key) => h('button.foot-button.book-sort', {
      onclick: () => this.setSort({ ...this.sort, [key]: NEXT[this.sort[key]], primary: key }),
    }));
    this.syncSort = () => {
      Object.entries(SORTS).forEach(([key, labels], index) => {
        const button = buttons[index];
        const direction = this.sort[key];
        button.innerHTML = labels.icon + ARROWS[direction];
        const combined = this.sort.added !== 'off' && this.sort.title !== 'off';
        const priority = key === (this.sort.primary ?? 'title') ? 'Primary sort' : 'Breaks ties';
        const name = 'Sort by ' + (key === 'added' ? 'date added' : 'title') + ', ' + labels[direction];
        button.setAttribute('aria-label', name);
        button.setAttribute('aria-pressed', String(direction !== 'off'));
        button.title = name + (combined ? '. ' + priority : '') + '. Click for ' + labels[NEXT[direction]] + '.';
      });
    };
    this.syncSort();
    this.exportSelection = h('button.foot-button', {
      'aria-label': 'Export selected books',
      innerHTML: ICONS.exportSelection,
      onclick: () => this.export(this.pickedBooks()),
    });
    this.moveSelection = h('button.foot-button', {
      'aria-label': 'Move selected books to…',
      innerHTML: ICONS.moveSelection,
      onclick: () => this.chooseCollection(this.pickedIds()),
    });
    this.deleteSelection = h('button.foot-button.book-delete', {
      'aria-label': 'Delete selected books',
      innerHTML: ICONS.deleteSelection,
      onclick: () => this.deleteBooks(this.pickedBooks()),
    });
    this.selectionActions = h('span.selection-actions', this.exportSelection, this.moveSelection, this.deleteSelection);
    this.selectAll = h('input', {
      type: 'checkbox',
      'aria-label': 'Select all books',
      onchange: () => this.selectAll.checked ? this.pickAll() : this.pickNone(),
    });
    this.sortButtons = h('span.sort-buttons', buttons);
    fill(this.footBar, this.sortButtons, h('span.spacer'),
      this.selectionActions, h('label', this.selectAll));
  }
}

const asked = new URLSearchParams(location.search);
const welcome = asked.has('welcome');
if (welcome && !asked.has('replay')) await welcomeTour();
const page = new LibraryPage();
followReadingTheme(() => page.screen?.tools);
onEngineChange((message) => page.reload(message).catch(error => page.say(error.message)));
window.addEventListener('popstate', (event) => page.went(event.state));
history.scrollRestoration = 'manual';
fill(view, h('section.settings',
  h('div.empty-bar', page.barSlot),
  h('p.meta', { role: 'status' }, 'Loading library…')));
page.refreshSidebar();
fill(page.bookList);
try {
  page.preferences = await readPreferences((preferences, sidebar) => {
    page.preferences = preferences;
    if (sidebar && !page.query.trim()) page.refreshSidebar();
    page.screen?.preferencesChanged();
  });
  await page.reload();
} catch (error) {
  page.state.errorMessage = `Couldn't load library: ${error.message}`;
}
let place = history.state;
if (!place) {
  const book = welcome ? null : asked.get('book') ? Number(asked.get('book')) : page.state.books[0]?.id ?? null;
  place = { welcome, book, chapter: asked.get('chapter') ? Number(asked.get('chapter')) : null, step: 0 };
  history.replaceState(place, '', welcome ? location.href : addressOf(place));
}
page.show(place);
requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add('ready')));
