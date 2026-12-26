import { downloadActions } from './download-actions.js';
import { followReadingTheme } from './reading-tools.js';
import { welcomeTour, refreshTour, collectionTour, prepareReader } from './tour.js';
import { SETTINGS_TITLE, markingUpdates, updateLibraryNotices } from './settings-notices.js';
import { h, fill, count, setProgress, shortcutsBlocked } from './dom.js';
import { bookIcon, byBookRank, collectionNames, groupBooks, readSort, SORT, NEXT } from './library-rows.js';
import { engine, isOwn, onEngineChange } from './messages.js';
import { exportStep } from './export-job.js';
import { quickAccess, quickShortcut } from './quick-access.js';
import { forgetReading, onReadingChange, savedPercent } from './reading-history.js';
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
const folder = '<path d="M1.25 4a1.5 1.5 0 0 1 1.5-1.5h3L7.5 4.25h5.75a1.5 1.5 0 0 1 1.5 1.5V12a1.5 1.5 0 0 1-1.5 1.5H2.75a1.5 1.5 0 0 1-1.5-1.5z"/>';
const ICONS = {
  rearrange: svg('<path d="M1.5 3h6.75M1.5 8h6.75M1.5 13h6.75M12.5 2v12M10.5 4l2-2 2 2m-4 8 2 2 2-2"/>'),
  collection: svg(folder),
  newCollection: svg(folder + '<path d="M8 6.5v4.75M5.625 8.875h4.75"/>'),
  move: svg(folder + '<path d="M5 9h6m-2.25-2.25L11 9l-2.25 2.25"/>'),
  ungroup: svg('<path d="M2 5v7.5A1.5 1.5 0 0 0 3.5 14h9a1.5 1.5 0 0 0 1.5-1.5V5M5 5l3-3 3 3M8 2v8"/>'),
  remove: svg(folder + '<path d="M5.5 9h5"/>'),
  trash: svg('<path d="M2 4h12M6 4V2h4v2M3.5 4l.7 9A1.2 1.2 0 0 0 5.4 14h5.2a1.2 1.2 0 0 0 1.2-1l.7-9M6.5 7v4m3-4v4"/>'),
  rename: svg('<path d="M2 14l.75-3.25 8.5-8.5a1.75 1.75 0 0 1 2.5 2.5l-8.5 8.5zM10 3.5 12.5 6"/>'),
  details: svg('<circle cx="8" cy="8" r="6.25"/><path d="M7 7.25h1V11m-1 0h2M8 4.75v.15"/>'),
  watch: svg('<path d="M2 11.5h12c-1.25-1.5-1.5-2.75-1.5-5a4.5 4.5 0 0 0-9 0c0 2.25-.25 3.5-1.5 5ZM6.5 13.5a2 2 0 0 0 3 0M8 1v1"/>'),
  css: svg('<path d="m4.5 4.5-3.25 3.5 3.25 3.5m7-7L14.75 8l-3.25 3.5M9.5 2l-3 12"/>'),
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
    this.visibleRows = new Map();
    this.exports = [];
    this.fetchUpdates = new Map();
    this.taskLines = h('div.status-lines.task-lines', { role: 'status' });
    this.watchShortcuts(document);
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
    this.quickKey = h('button.quick-key', {
      type: 'button', title: 'Quick access', 'aria-label': 'Quick access', 'aria-keyshortcuts': 'Meta+K Control+K',
      onclick: () => this.openQuickAccess(),
    }, navigator.platform.startsWith('Mac') ? '⌘K' : 'Ctrl K');
    fill(sidebar, h('div.sidebar-inner',
      h('div.brand', h('img', { src: 'icons/icon32.png', alt: '' }), h('span', {}, 'ReadKnit'), h('span.brand-section', {}, '- Library'), this.sidebarSlot),
      h('div.library-search', h('span.foot-icon', { innerHTML: ICONS.search }), this.searchField, this.quickKey),
      this.notice,
      this.bookList,
      this.footBar));
    this.buildFoot();
    onReadingChange((id, percent) => this.showReading(id, percent));
  }

  fold(folded, { remember = true } = {}) {
    this.folded = folded;
    if (remember) localStorage.setItem(FOLDED, String(folded));
    this.refreshSidebar();
  }

  finishTour() {
    // Leave the library available for an action the reader started during the tour.
    if (this.folded || this.picked.size || this.rearranging || this.renaming !== null) return;
    if (localStorage.getItem(FOLDED) === 'true' || matchMedia('(max-width: 600px)').matches) {
      this.fold(true, { remember: false });
    }
  }

  async reload({ refetches } = {}) {
    const previous = this.state;
    if (refetches) {
      this.state = { ...this.state, refetches };
      for (const { update } of this.fetchUpdates.values()) update();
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


  async openQuickAccess() {
    menu.close();
    // Quick access reads recent pages synchronously, even before a pending scroll event.
    this.screen?.savePosition();
    const place = await quickAccess(this.state.books, ICONS.search);
    if (place) this.navigate(place);
  }

  navigate(place) {
    if (place.book === this.route && place.chapter == null) return;
    this.screen?.flushScroll(true);
    this.pushPlace(place);
    this.show(place);
  }

  pushPlace(place) {
    const now = history.state;
    const same = (key) => (now?.[key] ?? null) === (place[key] ?? null);
    if (now && ['book', 'chapter', 'fragment', 'heading', 'found'].every(same)) {
      return;
    }
    this.step += 1;
    this.lastStep = this.step;
    sessionStorage.setItem(LAST_STEP, String(this.lastStep));
    history.pushState({ ...place, step: this.step }, '', addressOf(place));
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
    history.replaceState({ ...history.state, chapter: this.screen.selected, scroll }, '');
  }

  // Scrolling through the book changes the current location without filling
  // Back/Forward history with every chapter crossed.
  followChapter(place) {
    history.replaceState({ ...place, step: this.step }, '', addressOf(place));
    if (this.query.trim()) this.refreshSidebar();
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

  fetchLine(book, named, previous) {
    const refetch = this.state.refetches[book.id];
    if (!refetch?.isWorking) return null;
    const { id } = refetch.fetch;
    const doing = refetch.onlyMissing ? 'Retrying missing items' : 'Downloading';
    const actions = previous.get(id)?.actions ?? downloadActions(() =>
      engine('cancelFetch', { id }).catch((error) => this.say(`Couldn't cancel: ${error.message}`)));
    const bar = h('progress', { max: 1 });
    const [name, says] = named(book.title, '');
    const update = () => {
      const task = this.state.refetches[book.id];
      if (task?.fetch.id !== id) return;
      const { fetch, finding } = task;
      setProgress(bar, finding ? null : fetch.fraction);
      actions.update(fetch, task.first ? 'Cancel and keep chapters already downloaded' : 'Cancel and leave the book unchanged');
      says.title = says.textContent = fetch.cancelling || fetch.exporting ? fetch.progressText
        : finding ? `${doing}: scanning ${sourceOf(book)?.address ?? 'source'} for pages…`
        : `${doing}: ${fetch.progressText}`;
    };
    this.fetchUpdates.set(id, { actions, update });
    update();
    return statusLine('working', [bar, name, says, actions.element]);
  }

  refreshTasks() {
    // Saving a chapter rebuilds the task list. Preserve each pending confirmation.
    const previous = this.fetchUpdates;
    const focused = this.taskLines.contains(document.activeElement) ? document.activeElement : null;
    this.fetchUpdates = new Map();
    const named = (name, says) => [h('span.task-name', { title: name }, name), h('span.task-says', { title: says }, says)];
    fill(this.taskLines,
      this.state.books.map((book) => this.fetchLine(book, named, previous)),
      this.exports.map((task) => [
        task.working
          ? statusLine('working', [h('span.spinner'), named(task.name, task.working),
            task.controller ? h('button.small', {
              disabled: task.controller.signal.aborted,
              onclick: () => {
                task.controller.abort(new Error('Export canceled'));
                this.refreshTasks();
              },
            }, 'Cancel export') : null])
          : statusLine(task.error ? 'error' : 'ok', [
            named(task.name, task.message),
            task.action ? h('button.small', { onclick: task.action.onclick }, task.action.label) : null,
            task.download ? h('button.small', { onclick: () => chrome.downloads.show(task.download) }, 'Show in Folder') : null,
          ], { dismiss: () => this.dismiss(task) }),
        task.failed?.length ? statusLine('warning', [
          `${count(task.failed.length, 'book')} couldn't be exported${task.collection ? '' : ' and remained selected'} (“${task.failed[0].title}”: ${task.failed[0].reason}${task.failed.length > 1 ? `; ${task.failed.length - 1} more` : ''})`,
        ], { title: task.failed.map(({ title, reason }) => `${title}: ${reason}`).join('\n') }) : null,
      ]));
    if (focused?.isConnected) focused.focus({ preventScroll: true });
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
      controller: new AbortController(),
      working: `Exporting ${describeExportSelection(formats, catalog)}…`,
    });
    try {
      // Options were saved and another tab may have changed the enabled plugins.
      const { signal } = task.controller;
      const enabled = await exportStep(signal, 'loading export formats', () => enabledPlugins());
      const plugins = enabled.filter(({ metadata }) => formats.includes(metadata.id));
      if (plugins.length !== formats.length) throw new Error('Export formats changed. Reopen the export dialog and select the formats again.');
      const saved = await engine('exportBooks', {
        signal,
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

  watchShortcuts(doc) {
    const hide = () => document.body.classList.remove('show-shortcuts');
    doc.defaultView.addEventListener('blur', hide);
    doc.addEventListener('keyup', event => {
      if (!event.metaKey) hide();
    }, true);
    doc.addEventListener('keydown', event => {
      if (event.metaKey) document.body.classList.add('show-shortcuts');
      if (event.target.closest('.rename-field')) return;
      quickShortcut(event, () => this.quickKey.click());
      if (event.target.closest('input, textarea, select, [contenteditable]')) return;
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.isComposing ||
          event.defaultPrevented || shortcutsBlocked()) return;
      const button = event.key === '[' ? this.screen?.backButton : event.key === ']' ? this.screen?.forwardButton : null;
      if (button) {
        event.preventDefault();
        if (!event.repeat) button.click();
      }
    }, true);
  }

  pick(id, range = false) {
    const from = this.order.indexOf(this.pickedFrom ?? this.route);
    const to = this.order.indexOf(id);
    if (range && from >= 0) {
      this.pickedFrom = this.order[from];
      this.picked = new Set(this.order.slice(Math.min(from, to), Math.max(from, to) + 1));
    } else {
      if (!this.picked.size && this.pickedFrom != null && this.pickedFrom !== id) this.picked.add(this.pickedFrom);
      if (!this.picked.delete(id)) this.picked.add(id);
      this.pickedFrom = this.picked.size ? id : null;
    }
    this.refreshSelection();
    this.rowOf(id)?.focus();
  }

  rowOf(id) {
    return this.bookList.querySelector(`.book-row[data-book="${id}"]`);
  }

  selectionKey(event) {
    if (event.defaultPrevented || event.isComposing || event.target.closest('input, textarea, select, [contenteditable]') ||
        shortcutsBlocked()) return;
    const deleting = (event.metaKey || event.ctrlKey) && !event.altKey && ['Backspace', 'Delete'].includes(event.key);
    const openMenu = event.target.closest('[role="menu"]');
    if (openMenu) {
      if (deleting && !event.repeat) openMenu.querySelector('[data-action="delete-selection"]')?.click();
      return;
    }
    if (event.key === 'Escape') {
      if (this.picked.size) this.pickNone();
      else if (this.rearranging) this.setRearranging(false);
      return;
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey || this.folded || !this.order.length) return;
    if (event.key.toLowerCase() === 'a') {
      event.preventDefault();
      this.picked = new Set(this.order);
      this.refreshSelection();
    } else if (deleting) {
      const row = event.target.closest('.book-row');
      const books = this.picked.size ? this.pickedBooks()
        : this.state.books.filter(book => book.id === Number(row?.dataset.book));
      if (!books.length) return;
      event.preventDefault();
      if (!event.repeat) this.deleteBooks(books);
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
    if (this.rearranging || event.metaKey || event.ctrlKey || event.shiftKey) {
      this.pick(book.id, event.shiftKey);
    } else {
      this.openRow(book);
    }
  }

  openRow(book) {
    this.picked.clear();
    this.pickedFrom = book.id;
    if (this.route === book.id) this.refreshSelection();
    else this.navigate({ book: book.id });
  }

  rowKey(event, book) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (event.key === 'Enter') {
      this.openRow(book);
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
        this.pickedFrom ??= book.id;
        return this.pick(next, true);
      }
      this.pickedFrom = next;
      this.picked = new Set([next]);
      this.refreshSelection();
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
    }
    const selected = this.picked.size;
    this.bookList.classList.toggle('picking', selected > 0);
    this.sortButtons.hidden = selected > 0;
    this.selectionButton.hidden = !selected;
    this.selectionButton.textContent = `${selected} selected`;
    this.selectionButton.disabled = this.deleting;
    this.createButton.disabled = this.deleting;
    this.createButton.title = selected ? 'New Collection with Selection' : 'New Collection';
    this.createButton.setAttribute('aria-label', this.createButton.title);
    refreshTour();
  }

  setRearranging(on) {
    this.rearranging = on;
    this.createButton.hidden = !on;
    this.rearrange.setAttribute('aria-pressed', String(on));
    this.bookList.classList.toggle('rearranging', on);
    if (!on) this.pickNone();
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
      const removed = ids.filter((id) => !(id in failed));
      forgetReading(removed);
      await forgetBookPreferences(removed);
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
    const ids = books.map(book => book.id);
    const sources = new Set(ids.map(id => this.collectionOf(id)));
    const names = this.collections();
    const destinations = names.map(name => ({
      icon: ICONS.collection,
      label: name.toLowerCase() === TOP_LEVEL.toLowerCase() ? `${name} (collection)` : name,
      disabled: sources.size === 1 && sources.has(name),
      act: () => this.moveBooks(new Set(ids), name),
    }));
    if (sources.size > 1 || !sources.has('')) {
      destinations.push({ label: TOP_LEVEL, icon: BAR_ICONS.library, act: () => this.moveBooks(new Set(ids), '') });
    }
    const book = books.length === 1 ? books[0] : null;
    const source = book && sourceOf(book);
    return [
      { label: 'Export Selection', icon: BAR_ICONS.export, act: () => this.export(books), disabled: this.deleting || exporting },
      { label: 'New Collection with Selection', icon: ICONS.newCollection, act: () => this.newCollection(ids), disabled: this.deleting },
      ...(names.length ? [{ label: 'Move To', icon: ICONS.move, children: destinations, disabled: this.deleting }] : []),
      SEPARATOR,
      ...(book ? [{ label: 'Go to Source', icon: BAR_ICONS.link, act: () => chrome.tabs.create({ url: source.address }), disabled: !source, title: source?.address ?? 'This book has no saved source URL' }] : []),
      {
        label: 'Download Again', icon: BAR_ICONS.refetch,
        act: () => this.refetch(books),
        disabled: this.deleting || missing || busy,
        title: missing ? `“${missing.title}” has no saved source URL`
          : busy ? `“${busy.title}” is already downloading` : `Download ${count(books.length, 'selected book')}`,
      },
      ...(book ? [
        { label: 'Details…', icon: ICONS.details, act: () => editBookDetails(book) },
        { label: 'Watch for New Pages…', icon: ICONS.watch, act: () => editBookWatch(book) },
        { label: 'Custom CSS…', icon: ICONS.css, act: () => editBookCss(book) },
      ] : []),
      SEPARATOR,
      { label: 'Delete Selection', icon: ICONS.trash, action: 'delete-selection', shortcut: '⌘⌫', act: () => this.deleteBooks(books), destructive: true, disabled: this.deleting || exporting },
    ];
  }

  async refetch(books) {
    const failures = [];
    for (const book of books) {
      try {
        await engine('refetch', { id: book.id });
      } catch (error) {
        failures.push(`Couldn't download “${book.title}” again: ${error.message}`);
      }
    }
    this.say(failures.join(' '));
  }

  rename(book, label) {
    this.renameInline(label, book.title, 'Title', (title) =>
      engine('update', { id: book.id, details: { ...detailsOf(book), title } }));
  }

  renameInline(label, original, description, save, finished) {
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
        let saved = original;
        const title = field.value.trim();
        if (keep && title && title !== original) {
          try {
            await save(title);
            saved = title;
            this.say('');
          } catch (error) {
            this.say(`Couldn't rename “${original}”: ${error.message}`);
          }
        }
        this.refreshSidebar();
        finished?.(saved);
      },
    });
    label.replaceWith(field);
    field.focus();
    field.select();
  }

  openMenu(event, book) {
    if (event.target.closest('.rename-field')) return;
    event.preventDefault();
    const { left, bottom } = event.currentTarget.getBoundingClientRect();
    const at = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: left + 12, y: bottom };
    if (!this.picked.has(book.id)) {
      this.picked = new Set([book.id]);
      this.pickedFrom = book.id;
      this.refreshSelection();
    }
    const books = this.pickedBooks();
    menu.open(this.selectionItems(books), { name: books.length === 1 ? 'Book' : count(books.length, 'selected book'), ...at });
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
    if (!this.picked.size && this.pickedFrom !== id) this.pickedFrom = null;
    this.route = id;
    this.screen = id === null ? null : new BookView(id, this.state, {
      toggle: this.barSlot,
      tasks: this.taskLines,
      place,
      steps: this,
      preferences: () => this.preferences,
      bookMenu: () => this.selectionItems([this.state.books.find((book) => book.id === id)]),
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
          : h('p.meta', {}, 'Select a book from the sidebar to read, edit, download again, or export it.'),
      ] : this.welcome()));

    this.refreshSidebar({ navigating: true });
  }

  showProgress(row, bar, { finding, fetch }) {
    setProgress(bar, fetch.fraction);
    bar.title = finding && !fetch.cancelling ? 'Finding pages…' : fetch.progressText;
    row.ariaDescription = bar.title;
  }

  showReading(id, percent, row = this.rowOf(id)) {
    const ring = row?.querySelector('.reading-ring');
    if (!ring) return;
    ring.hidden = !Number.isFinite(percent);
    if (!ring.hidden) {
      ring.style.setProperty('--read', `${percent}%`);
      ring.setAttribute('aria-valuenow', String(percent));
      row.querySelector('.book-title')?.setAttribute('title', `${row.title} · ${percent}% through book`);
    }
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
      title: `${count(newPages.length, 'new page')} found on ${site} — click to download\n${newPages.slice(0, 10).join('\n')}`,
      'aria-label': `Download ${count(newPages.length, 'new page')}`,
      onclick: (event) => {
        event.stopPropagation();
        this.refetch([book]);
      },
    }, `${newPages.length} new`) : null,
    h('span.book-text', {},
      h('span.book-title', { ondblclick: (event) => this.rename(book, event.currentTarget) },
        h('span', {}, book.title)),
      bar ?? h('span.reading-ring', { hidden: true, role: 'progressbar', 'aria-label': 'Reading position' })));
    if (bar) this.showProgress(row, bar, refetch);
    else this.showReading(book.id, savedPercent(book.id), row);
    this.dragSource(row, { id: book.id }, book.title);
    return row;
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
        const sources = ids.size === 1 ? [row] : [...this.bookList.querySelectorAll('.picked')];
        if (sources.length > 1) this.dragPreview(event, row, sources);
        for (const source of sources) source.classList.add('dragging');
      }
      this.bookList.classList.add('drag-active');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', title);
    };
    row.ondragend = () => this.endDrag();
  }

  endDrag() {
    if (!this.dragging) return;
    this.dragging = null;
    this.bookList.classList.remove('drag-active');
    this.bookList.querySelectorAll('.dragging').forEach(row => row.classList.remove('dragging'));
    this.bookList.querySelectorAll('[data-drop]').forEach(row => delete row.dataset.drop);
    if (this.refreshAfterDrag) {
      this.refreshAfterDrag = false;
      this.refreshSidebar();
    }
  }

  collectionOf(id) {
    return this.preferences.books[id]?.collection ?? '';
  }

  collections() {
    return collectionNames(this.state.books, this.preferences);
  }

  async newCollection(ids) {
    const names = new Set(this.collections().map(name => name.toLowerCase()));
    let name = 'Untitled';
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `Untitled ${n}`;
    if (this.folded) this.fold(false);
    if (this.query) this.search('');
    if (!await this.moveBooks(new Set(ids), name)) return;
    const header = [...this.bookList.querySelectorAll('.collection')].find(item => item.title === name);
    if (!header) return;
    this.renameInline(header.querySelector('.collection-toggle'), name, 'Collection name',
      next => renameCollection(name, next), saved => {
        if (!names.size) collectionTour(this, saved);
      });
  }

  dropTarget(row, collection, target = null) {
    const position = event => {
      if (target === null && !this.dragging.name) return 'inside';
      const { top, height } = row.getBoundingClientRect();
      return event.clientY < top + height / 2 ? 'before' : 'after';
    };
    row.ondragover = (event) => {
      if (!this.dragging || this.dragging.ids?.has(target)) return;
      const movingGroup = this.dragging.name;
      if (movingGroup && (!collection || target !== null || collection === movingGroup)) return;
      event.preventDefault();
      const drop = position(event);
      if (row.dataset.drop !== drop) row.dataset.drop = drop;
    };
    row.ondragleave = (event) => {
      if (!row.contains(event.relatedTarget)) delete row.dataset.drop;
    };
    row.ondrop = (event) => {
      if (this.dragging == null || !row.dataset.drop) return;
      event.preventDefault();
      const { ids, name } = this.dragging;
      const after = position(event) === 'after';
      this.endDrag();
      if (name) {
        const names = this.collections().filter((other) => other !== name);
        names.splice(names.indexOf(collection) + Number(after), 0, name);
        saveCollectionOrder(names).catch((error) => this.say(error.message));
      } else {
        this.moveBooks(ids, collection, target, after);
      }
    };
    return row;
  }

  manualOrder(collection) {
    return this.state.books.filter(({ id }) => this.collectionOf(id) === collection)
      .sort(byBookRank(this.preferences)).map(({ id }) => id);
  }

  async moveBooks(moved, collection, target = null, after = false) {
    const order = target === null ? this.manualOrder(collection) : this.order.filter((id) => this.collectionOf(id) === collection);
    const ids = order.filter((id) => !moved.has(id));
    const index = target === null ? ids.length : ids.indexOf(target) + Number(after);
    ids.splice(index, 0, ...moved);
    // Storage also notifies this tab. Draw once, with the final sort order.
    this.moving = true;
    try {
      this.preferences.books = await saveBookOrder(ids, moved, collection);
      if (collection && !Object.hasOwn(this.preferences.collections, collection)) {
        this.preferences.collections = { ...this.preferences.collections, [collection]: {} };
      }
      if (target !== null) this.setSort({ added: 'off', title: 'off' });
      else this.refreshSidebar();
      return true;
    } catch (error) {
      this.say(error.message);
      this.refreshSidebar();
    } finally {
      this.moving = false;
    }
  }

  collectionHeader(name) {
    const toggle = () => {
      if (this.revealedCollection === name) {
        this.revealedCollection = null;
        return this.refreshSidebar();
      }
      // A rapid second click can arrive before storage reports the first.
      const collapse = button.ariaExpanded === 'true';
      button.ariaExpanded = String(!collapse);
      setCollectionCollapsed(name, collapse).catch(error => {
        this.say(error.message);
        this.refreshSidebar();
      });
    };
    const rename = () => this.renameInline(button, name, 'Collection name', next => renameCollection(name, next));
    const button = h('button.collection-toggle', {
      'aria-label': name,
      onclick: event => {
        toggle();
        if (event.detail === 2) rename();
      },
    }, h('span', { innerHTML: BAR_ICONS.chevron }), h('span.collection-name', {}, name),
    h('span.collection-count'));
    const open = (x, y) => {
      const books = this.groups.get(name);
      const remove = async () => {
        try {
          const ids = books.length ? [...this.manualOrder(''), ...this.manualOrder(name)] : [];
          await this.removeCollection(name, ids);
          this.say('');
        } catch (error) {
          this.say(error.message);
        }
      };
      const items = [{ label: 'Rename', icon: ICONS.rename, act: rename }];
      if (books.length) {
        items.push(
          { label: 'Export Books…', icon: BAR_ICONS.export, act: () => this.export(books, name) },
          {
            label: 'Ungroup Books', icon: ICONS.ungroup, title: 'Remove the collection and keep its books at the top level',
            act: remove,
          },
          SEPARATOR,
          {
            label: 'Delete Books…', icon: ICONS.trash, title: 'Delete the collection and all its books from the library',
            destructive: true, act: () => this.deleteBooks(books, name),
          },
        );
      } else {
        items.push({ label: 'Remove Collection', icon: ICONS.remove, act: remove });
      }
      menu.open(items, { name: 'Collection', x, y });
    };
    const header = h('div.collection', {
      title: name,
      oncontextmenu: event => {
        if (event.target.closest('.rename-field')) return;
        event.preventDefault();
        if (event.clientX || event.clientY) open(event.clientX, event.clientY);
        else {
          const { left, bottom } = header.getBoundingClientRect();
          open(left, bottom);
        }
      },
    }, button);
    this.dragSource(header, { name }, name);
    return this.dropTarget(header, name);
  }

  renderBookRows() {
    this.groups = groupBooks(this.state.books, this.preferences, this.sort);
    const headers = new Map([...this.bookList.querySelectorAll('.collection[title]')].map(row => [row.title, row]));
    const previous = this.visibleRows;
    this.visibleRows = new Map();
    const rows = [];
    for (const [name, books] of this.groups) {
      if (name) {
        const collapsed = this.preferences.collections[name]?.collapsed && this.revealedCollection !== name;
        const header = headers.get(name) ?? this.collectionHeader(name);
        header.querySelector('.collection-toggle').ariaExpanded = String(!collapsed);
        header.querySelector('.collection-count').textContent = String(books.length);
        rows.push(header);
        if (collapsed) continue;
      }
      for (const book of books) {
        this.order.push(book.id);
        // Handlers capture the book object. A new engine snapshot or watch result needs a fresh row.
        let entry = previous.get(book);
        const watched = this.preferences.watched[book.id];
        if (!entry || entry.watched !== watched) entry = { row: this.bookRow(book), watched };
        if (entry.collection !== name) {
          entry.collection = name;
          entry.row.classList.toggle('in-collection', Boolean(name));
          this.dropTarget(entry.row, name, book.id);
        }
        this.visibleRows.set(book, entry);
        rows.push(entry.row);
      }
    }
    if (this.groups.size > 1) {
      rows.push(this.bookList.querySelector('.top-level-drop') ??
        this.dropTarget(h('div.top-level-drop', {}, 'Move to top level'), ''));
    }
    if (!this.state.books.length) {
      rows.push(h('p.hint', {}, this.state.errorMessage || 'Books you download will appear here.'));
    }

    // Keep favicons, focus and running animations intact when the order changes.
    const keep = new Set(rows);
    for (const child of [...this.bookList.children]) {
      if (!keep.has(child)) child.remove();
    }
    let at = this.bookList.firstElementChild;
    for (const row of rows) {
      if (row === at) at = at.nextElementSibling;
      else if (row.parentElement) this.bookList.moveBefore(row, at);
      else this.bookList.insertBefore(row, at);
    }
  }

  refreshSidebar({ navigating = false, reorder = false } = {}) {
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
    if (this.dragging) this.refreshAfterDrag = true;
    if (this.renaming !== null || this.dragging) return;
    if (navigating && !this.query.trim() && this.order.length) {
      this.refreshSelection();
      return;
    }
    this.footBar.hidden = !this.state.books.length || Boolean(this.query.trim());
    const animate = reorder && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    const before = animate && new Map([...this.bookList.querySelectorAll('[data-book]')].map((row) => [row.dataset.book, row.offsetTop]));
    this.order = [];
    if (this.query.trim()) {
      this.visibleRows.clear();
      fill(this.bookList, this.searchResults());
    } else {
      this.renderBookRows();
    }
    const visible = new Set(this.order);
    this.picked = new Set([...this.picked].filter((id) => visible.has(id)));
    if (!visible.has(this.pickedFrom)) this.pickedFrom = null;
    this.refreshSelection();
    if (animate) {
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
    this.refreshSidebar({ reorder: true });
  }

  buildFoot() {
    const buttons = Object.keys(SORTS).map((key) => h('button.tool.book-sort', {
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
    this.sortButtons = h('span.tool-group.sort-buttons', { role: 'group', 'aria-label': 'Sort books' }, buttons);
    this.selectionButton = h('button.tool.selected-count', {
      'aria-haspopup': 'menu',
      title: 'Selection actions (Esc to clear)',
      onclick: () => {
        const { left, top } = this.selectionButton.getBoundingClientRect();
        menu.open(this.selectionItems(this.pickedBooks()), { name: count(this.picked.size, 'selected book'), x: left, y: top });
      },
    });
    this.createButton = toolButton({
      name: 'New Collection', icon: ICONS.newCollection, hidden: true,
      onclick: () => this.newCollection(this.pickedIds()),
    });
    this.rearrange = toolButton({
      name: 'Rearrange', icon: ICONS.rearrange, className: '.rearrange', 'aria-pressed': 'false',
      title: 'Rearrange — drag to reorder, select books or create a collection',
      onclick: () => this.setRearranging(!this.rearranging),
    });
    fill(this.footBar, this.sortButtons, this.selectionButton, h('span.spacer'),
      h('span.tool-group', this.createButton, this.rearrange));
  }
}

const asked = new URLSearchParams(location.search);
const welcome = asked.has('welcome');
if (welcome && !asked.has('replay')) await welcomeTour();
const page = new LibraryPage();
const libraryTab = await chrome.tabs.getCurrent();
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.type !== 'readingPlace' || message.tabId !== libraryTab?.id || !isOwn(sender)) return;
  const reader = page.screen;
  if (!reader) return respond(null);
  reader.ready.then(() => {
    if (page.screen !== reader || !reader.summary) return respond(null);
    if (message.contents) reader.setRailExpanded(true);
    respond({ title: reader.summary.title, chapter: reader.chapterIndex + 1, total: reader.chapters.length });
  });
  return true;
});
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
    if (sidebar && !page.moving && !page.query.trim()) page.refreshSidebar();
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
// Reveal this download without changing how the user normally opens the library.
if (asked.has('reveal') && place.book != null) {
  page.folded = false;
  const name = page.collectionOf(place.book);
  if (page.preferences.collections[name]?.collapsed) {
    page.revealedCollection = name;
    page.refreshSidebar();
  }
}
page.show(place);
if (asked.has('reveal')) page.rowOf(place.book)?.scrollIntoView({ block: 'nearest' });
requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add('ready')));
