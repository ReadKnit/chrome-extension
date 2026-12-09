// The library page. It shows the library's books next to the selected book,
// to read, edit, refetch and save.
//
// The sidebar lists the books by the site they came from. Each row has the
// book's cover, title, author and number of pages. When the book's source
// was found to list new pages, the row also shows how many, and a click on
// that number fetches them.
//
// A book's menu opens on a right-click on its row or on its preview. It
// goes to the book's source, refetches the book, exports it, edits its
// details, sets how often its source is watched, sets its Custom CSS, and
// deletes it. A double-click on the book's title, in its row or its
// toolbar, renames it. Hovering a row shows Export on its cover, which
// exports that book in place, whichever book is shown.
//
// One status area under the toolbar reports the tasks running for any book
// (fetches and exports), each with its book.
//
// A click on the cover itself selects the book, as do Command-click,
// Shift-click, Space, Shift with the arrow keys, and Command-A. The selected
// books are exported together as one zip, from the bar that then appears
// above the footer.
//
// The field above the books searches the chapters of every book for the
// query, and the bar at the bottom of the sidebar sorts the books. The
// sidebar collapses with its toggle, which is at the top of the sidebar
// while it is open and at the start of the book's toolbar while it is
// collapsed.
//
// Each chapter read, and each place in a chapter that a link leads to, is
// an entry in the tab's history. Back and Forward (the book's buttons, the
// browser's, Alt+← and →) therefore move through what was read.
//
// Books are created from the extension's toolbar button. The engine that
// stores them runs independently, with or without this page.

import { h, fill, count } from './dom.js';
import { coverUrl } from './cover.js';
import { engine, onEngineChange } from './messages.js';
import { BookView, statusLine } from './book-view.js';
import { ExportForm, NO_PLUGIN, chooseExport } from './export-form.js';
import { describeExportSelection } from './exports.js';
import { NOT_DOWNLOADED } from './tokenizers.js';
import { enabledPlugins } from './plugins.js';
import { countingApproximately } from './plugin-manifest.js';
import { ICONS as BAR_ICONS, svg as icon, toolButton } from './icons.js';
import { detailsOf, searchWords, sourceOf } from './books.js';
import { SETTINGS_TITLE, editBookCss, editBookDetails, editBookWatch, markingUpdates, openSettings } from './settings.js';
import { menu, SEPARATOR } from './menu.js';
import {
  cssOf, forgetBook, isLibraryShared, newPagesOf, onPreferencesChange, readPreferences, siteOf, sitesOf,
} from './preferences.js';

const FOLDED = 'libraryFolded';
const SORT = 'librarySort';
/** The session storage key of the last history step this page created,
 * which is the furthest step Forward can reach */
const LAST_STEP = 'lastStep';

/** Returns the page's URL for `place`, so that a reload opens the same place. */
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

/** Returns an icon for the library's footer, drawn slightly finer than the
 * toolbar icons. */
const svg = (paths) => icon(paths, 1.4);
const ICONS = {
  added: svg('<circle cx="8" cy="8" r="5.8"/><path d="M8 4.6V8l2.3 1.4"/>'),
  pages: svg('<path d="M4.5 2.5h5l2.5 2.5v8.5h-7.5z"/><path d="M6.6 7.5h3.2M6.6 9.8h3.2"/>'),
  title: svg('<path d="m2.2 12.5 2.6-8 2.6 8M3.1 9.8h3.4M9.4 4.5h4l-4 8h4"/>'),
  search: svg('<circle cx="7" cy="7" r="4.3"/><path d="m10.2 10.2 3.4 3.4"/>'),
  picked: svg('<path d="m3.5 8.5 3 3 6-7"/>'),
  up: svg('<path d="M8 12.5v-9M4.8 6.7 8 3.5l3.2 3.2"/>'),
  down: svg('<path d="M8 3.5v9M4.8 9.3 8 12.5l3.2-3.2"/>'),
};

/** The sort orders of the books. Each has `compare`, which compares two
 * books in ascending order; `descending`, the direction it uses first; and
 * `says`, which returns the description of each direction. */
const SORTS = {
  added: {
    name: 'Sort by date added',
    compare: (a, b) => a.created_at - b.created_at || a.id - b.id,
    descending: true,
    says: (descending) => (descending ? 'Most recently added first' : 'Least recently added first'),
  },
  pages: {
    name: 'Sort by number of pages',
    compare: (a, b) => a.section_count - b.section_count,
    descending: true,
    says: (descending) => (descending ? 'Most pages first' : 'Fewest pages first'),
  },
  title: {
    name: 'Sort by title',
    compare: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }),
    descending: false,
    says: (descending) => (descending ? 'Titles from Z to A' : 'Titles from A to Z'),
  },
};

function readSort() {
  try {
    const { key, descending } = JSON.parse(localStorage.getItem(SORT));
    return key in SORTS ? { key, descending: Boolean(descending) } : null;
  } catch {
    return null;
  }
}

const sidebar = document.getElementById('sidebar');
const view = document.getElementById('view');

/** Returns the sites that reserved the pages of `books` from AI uses when
 * they were fetched, without duplicates: `[{site, file}]`. */
function reservedBy(books) {
  const sites = new Map(books.flatMap((book) => book.reserved ?? []).map((reservation) => [reservation.site, reservation]));
  return [...sites.values()];
}

class LibraryPage {
  constructor() {
    this.state = { books: [], errorMessage: '', refetches: {} };
    this.preferences = { books: {}, sources: { watchHours: 0, muted: [], css: {} }, watched: {} };
    /** The id of the book shown */
    this.route = null;
    this.screen = null;
    this.covers = new Map();
    this.folded = localStorage.getItem(FOLDED) === 'true';
    this.sort = readSort() ?? { key: 'added', descending: true };
    /** The history step shown, and the last step created */
    this.step = history.state?.step ?? 0;
    // A freshly loaded page has not created a step yet.
    this.lastStep = history.state ? Number(sessionStorage.getItem(LAST_STEP) ?? this.step) : 0;
    /** The search query, and the chapters it found */
    this.query = '';
    this.hits = [];
    this.searches = 0;
    /** The book whose title is being renamed */
    this.renaming = null;
    /** The ids of the books selected to export together; the book a range
     * selection starts from; and the books' ids in the sidebar's order */
    this.picked = new Set();
    this.pickedFrom = null;
    this.order = [];
    /** The exports reported in the status area (`tell`), and the area itself,
     * which is under the toolbar whether a book is shown or not */
    this.exports = [];
    this.taskLines = h('div.status-lines.task-lines', { role: 'status' });
    this.selectionBar = h('div.selection-bar', { hidden: true });
    document.addEventListener('keydown', (event) => this.selectionKey(event));
    /** The error message for an action started from the sidebar */
    this.notice = h('p.error.sidebar-notice', { hidden: true });
    this.searchField = h('input.search-field', {
      type: 'search',
      placeholder: 'Search the library',
      'aria-label': 'Search the library',
      oninput: (event) => this.search(event.target.value),
      onkeydown: (event) => event.key === 'Escape' && this.search(''),
    });
    this.bookList = h('div.book-list');
    this.footBar = h('div.library-foot', { role: 'toolbar', 'aria-label': 'Sort' });
    /** The number of books in the library, at the end of the footer */
    this.countLabel = h('span.meta');
    /** The library's toggle: at the top of the sidebar while it is open, and at
     * the start of the book's toolbar while it is collapsed */
    this.toggleButton = toolButton({ name: 'Fold the library', icon: BAR_ICONS.sidebar, onclick: () => this.fold(!this.folded) });
    this.toggle = h('div.tool-group.library-toggle', this.toggleButton);
    this.sidebarSlot = h('div.toggle-slot');
    this.barSlot = h('div.toggle-slot');
    fill(sidebar, h('div.sidebar-inner',
      h('div.brand', h('img', { src: 'icons/icon32.png', alt: '' }), h('span', {}, 'ReadKnit'), h('span.brand-section', {}, '- Library'), this.sidebarSlot),
      h('label.library-search', h('span.foot-icon', { innerHTML: ICONS.search }), this.searchField),
      this.notice,
      this.bookList,
      this.selectionBar,
      this.footBar));
    this.refreshFoot();
  }

  fold(folded) {
    this.folded = folded;
    localStorage.setItem(FOLDED, String(folded));
    this.refreshSidebar();
  }

  cover(book) {
    const key = `${book.title}\n${book.publisher}`;
    if (!this.covers.has(key)) {
      this.covers.set(key, coverUrl(book.title, book.publisher));
    }
    return this.covers.get(key);
  }

  async reload() {
    const hadBooks = Boolean(this.state?.books.length);
    this.state = await engine('state');
    this.refreshSidebar();
    this.refreshTasks();
    this.screen?.update(this.state);
    // Redraw when the book shown was removed. Also redraw when no book is
    // shown and the empty screen is out of date: it says either that there are
    // books to choose from or that there are none yet.
    if (this.route === null
      ? this.drawn && hadBooks !== Boolean(this.state.books.length)
      : !this.state.books.some((book) => book.id === this.route)) {
      this.open(null);
    }
    // The books' content may have changed, so search again.
    if (this.query) {
      this.search(this.query);
    }
  }

  /** Handles a change to the user's preferences for the books, or to the
   * results of watching their sources. */
  preferencesChanged(preferences) {
    this.preferences = preferences;
    this.refreshSidebar();
    this.screen?.preferencesChanged();
  }

  /** Shows the error `message` for an action started from the sidebar. An
   * empty string clears it. */
  say(message) {
    this.notice.textContent = message;
    this.notice.hidden = !message;
  }

  // Navigating through what was read

  /** Shows `place`, a chapter of a book (`{ book, chapter, fragment, found }`),
   * as a new entry in the tab's history. Back returns to the place shown
   * before. */
  navigate(place) {
    const now = history.state;
    const same = (key) => (now?.[key] ?? null) === (place[key] ?? null);
    if (now && ['book', 'chapter', 'fragment', 'found'].every(same)) {
      this.show(place);
      return;
    }
    this.step += 1;
    this.lastStep = this.step;
    sessionStorage.setItem(LAST_STEP, String(this.lastStep));
    history.pushState({ ...place, step: this.step }, '', addressOf(place));
    this.show(place);
  }

  /** Shows `place` at its existing entry in the tab's history. */
  show(place) {
    if (place?.book != null && !this.state.books.some((book) => book.id === place.book)) {
      place = null;
    }
    if ((place?.book ?? null) !== this.route || !this.drawn) {
      this.open(place?.book ?? null, place);
    } else {
      this.screen?.go(place);
    }
    this.refreshSidebar();
  }

  /** Handles the browser going Back or Forward from the step shown. */
  went(state) {
    this.step = state?.step ?? 0;
    this.show(state);
  }

  /** Stores the reader's scroll position in the chapter shown with its
   * history step, so that returning to the step restores it. */
  keepScroll(scroll) {
    history.replaceState({ ...history.state, scroll }, '');
  }

  get canGoBack() {
    return this.step > 0;
  }

  get canGoForward() {
    return this.step < this.lastStep;
  }

  // Searching

  /** Finds the chapters that contain `query`, a moment after the last
   * keystroke. */
  search(query) {
    this.query = query;
    if (this.searchField.value !== query) {
      this.searchField.value = query;
    }
    clearTimeout(this.searchTimer);
    const asked = ++this.searches;
    if (!this.query.trim()) {
      this.hits = [];
      this.refreshSidebar();
      return;
    }
    this.searchTimer = setTimeout(async () => {
      let hits;
      try {
        hits = await engine('search', { query });
      } catch (error) {
        hits = error;
      }
      // Ignore the answer to a query that has since been replaced.
      if (asked === this.searches) {
        this.hits = hits;
        this.refreshSidebar();
      }
    }, 150);
  }

  /** Returns the search results, grouped by book. Each chapter is shown with
   * the words around the match. */
  searchResults() {
    if (this.hits instanceof Error) {
      return h('p.hint.error', {}, `Couldn't search: ${this.hits.message}`);
    }
    if (!searchWords(this.query).length) {
      return h('p.hint', {}, 'Type three letters or more.');
    }
    if (!this.hits.length) {
      return h('p.hint', {}, `No chapter says “${this.query.trim()}”.`);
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

  // The status area: the running tasks, each with its book

  /** Reports an export in the status area and returns `task`. `task` is
   * `{ name, book }`: the exported book, or the number of books. It also has
   * either `working` (what is in progress) or the result. The result is a
   * `message`, which is an `error` with an optional `action` to take, or
   * comes with the `download` and the books that `failed`. The task replaces
   * the report of a finished export with the same name. */
  tell(task) {
    this.exports = this.exports.filter((told) => told.working || told.name !== task.name);
    this.exports.push(task);
    this.refreshTasks();
    return task;
  }

  /** Runs `write`, the export that `task` reports, and reports the result.
   * Returns `task`. `approximate`, when given, exports again without the
   * tokenizer. It is offered when the tokenizer is not downloaded. */
  async exporting(task, write, approximate = null) {
    this.tell(task);
    try {
      const saved = await write();
      Object.assign(task, { message: `Saved to your downloads: ${saved.path}`, download: saved.download, failed: saved.failed ?? [] });
    } catch (error) {
      Object.assign(task, {
        error: true,
        message: `Couldn't export: ${error.message}`,
        action: approximate && error.code === NOT_DOWNLOADED ? { label: 'Export with Approximate', onclick: approximate } : null,
      });
    }
    task.working = null;
    this.refreshTasks();
    return task;
  }

  /** Returns the status line for the running fetch of `book`. */
  fetchLine(book, named) {
    const refetch = this.state.refetches[book.id];
    const fetch = refetch?.fetch;
    if (!refetch?.finding && fetch?.state !== 'fetching') {
      return null;
    }
    const doing = refetch.first ? 'Fetching' : refetch.onlyMissing ? 'Fetching what was missing' : 'Fetching again';
    const cancel = h('button.small', {
      onclick: () => engine('cancelFetch', { id: fetch.id }).catch((error) => this.say(`Couldn't cancel: ${error.message}`)),
      disabled: fetch.cancelling,
      title: refetch.first ? 'Stop fetching: the book keeps what was read, the rest missing' : 'Stop fetching: the book stays as it was',
    }, 'Cancel');
    return refetch.finding
      ? statusLine('working', [h('span.spinner'),
        named(book.title, fetch.cancelling ? 'Cancelling…' : `${doing}: finding the pages again at ${sourceOf(book)?.address ?? 'the source'}…`), cancel])
      : statusLine('working', [h('progress', { value: fetch.fraction, max: 1 }), named(book.title, `${doing}: ${fetch.progressText}`), cancel]);
  }

  /** Updates the status area, which is under the toolbar whether a book is
   * shown or not. It has a line for each running fetch and for each export,
   * running or finished, until the export is dismissed. Each line starts
   * with the name of its book. */
  refreshTasks() {
    const named = (name, says) => [h('span.task-name', { title: name }, name), h('span.task-says', {}, says)];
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
          `${count(task.failed.length, 'book')} couldn't be exported and ${task.failed.length === 1 ? 'is' : 'are'} left out, still selected: “${task.failed[0].title}”: ${task.failed[0].reason}${task.failed.length > 1 ? `, and ${task.failed.length - 1} more` : ''}`,
        ], { title: task.failed.map(({ title, reason }) => `${title}: ${reason}`).join('\n') }) : null,
      ]));
  }

  /** Removes the report of an export from the status area. */
  dismiss(task) {
    this.exports = this.exports.filter((told) => told !== task);
    this.refreshTasks();
  }

  /** Opens Settings at `pane`. */
  openSettings(pane) {
    return openSettings({ pane, sites: sitesOf(this.state.books) });
  }

  // Actions on a book from the sidebar

  /** Opens Export's dialog for `book`, without changing the book shown, and
   * exports it in the selected formats. When every plugin is disabled, there
   * is no format to select, and the status area says so. */
  async export(book) {
    let catalog;
    try {
      catalog = await ExportForm.catalog();
    } catch (error) {
      this.tell({ name: book.title, error: true, message: `Couldn't read the plugins: ${error.message}` });
      return;
    }
    if (!catalog.length) {
      const none = this.tell({
        name: book.title,
        error: true,
        message: NO_PLUGIN,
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
    const config = await chooseExport({ reserved: reservedBy([book]) });
    if (config) {
      await this.exportBook(book, config, catalog);
    }
  }

  /** Exports `book` according to `config`, with the enabled plugins. The
   * formats are named as `catalog` lists them. When `approximately` is true,
   * every plugin option that is a tokenizer uses the estimate. This is used
   * when the selected tokenizer could not be downloaded. */
  async exportBook(book, config, catalog, approximately = false) {
    await this.exporting(
      { name: book.title, book: book.id, working: `Exporting ${describeExportSelection(config, catalog)}…` },
      async () => {
        const plugins = await enabledPlugins();
        return engine('exportBundle', {
          id: book.id,
          config,
          css: cssOf(book, this.preferences),
          plugins: approximately ? plugins.map((plugin) => ({ ...plugin, options: countingApproximately(plugin.manifest, plugin.options) })) : plugins,
        });
      },
      () => this.exportBook(book, config, catalog, true),
    );
  }

  // Selecting books, to export them together

  /** Selects the book `id`, or deselects it if it is selected. With `range`,
   * selects every book from the start of the range (the last book selected,
   * or otherwise the book shown) to it. */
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
    this.refreshSidebar();
    // The rows were redrawn. Focus the book's row so that keyboard navigation
    // continues from it.
    this.rowOf(id)?.focus();
  }

  /** Selects every book. */
  pickAll() {
    this.order.forEach((id) => this.picked.add(id));
    this.refreshSidebar();
  }

  /** Returns the sidebar row of the book `id`. */
  rowOf(id) {
    return this.bookList.querySelector(`.book-row[data-book="${id}"]`);
  }

  /** Handles a key pressed on the page, outside its fields and dialogs.
   * Command-A or Control-A selects every book, and Escape deselects all. */
  selectionKey(event) {
    if (event.defaultPrevented || event.target.closest?.('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) {
      return;
    }
    if (event.key.toLowerCase() === 'a' && (event.metaKey || event.ctrlKey) && this.order.length && !this.query) {
      event.preventDefault();
      this.pickAll();
    } else if (event.key === 'Escape' && this.picked.size && !menu.isOpen) {
      this.pickNone();
    }
  }

  /** Deselects every book. */
  pickNone() {
    this.picked.clear();
    this.pickedFrom = null;
    this.refreshSidebar();
  }

  /** Handles a click on the row of `book`. With Command or Control it selects
   * or deselects the book. With Shift it selects the range up to the book.
   * Otherwise it opens the book. The second click of a double-click (on the
   * title, to rename) does nothing more. */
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

  /** Handles a key pressed on the row of `book`. Return opens the book. Space
   * selects or deselects it. Up and Down move to the previous and next row
   * and, with Shift, select both rows. */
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
        this.refreshSidebar();
      }
      this.rowOf(next)?.focus();
    }
  }

  /** Exports the selected books, in the sidebar's order. A single book is
   * exported as Export exports it. Several books are exported in the selected
   * formats and saved together as one zip, which the status area reports.
   * Books that could not be exported are omitted from the zip, reported, and
   * stay selected. */
  async exportPicked() {
    const books = this.order.filter((id) => this.picked.has(id)).map((id) => this.state.books.find((book) => book.id === id));
    if (books.length === 1) {
      this.export(books[0]);
      return;
    }
    const config = await chooseExport({ books: books.length, reserved: reservedBy(books) });
    if (!config) {
      return;
    }
    const task = await this.exporting(
      { name: count(books.length, 'book'), working: `Exporting ${describeExportSelection(config, await ExportForm.catalog())}…` },
      async () => engine('exportBooks', {
        ids: books.map((book) => book.id),
        config,
        css: Object.fromEntries(books.map((book) => [book.id, cssOf(book, this.preferences)])),
        plugins: await enabledPlugins(),
      }),
    );
    // The books that could not be exported stay selected, to export again.
    if (!task.error) {
      this.picked = new Set(task.failed.map(({ id }) => id));
      this.pickedFrom = null;
    }
    this.refreshSidebar();
  }

  /** Updates the bar above the footer, which is shown while books are
   * selected: the number selected, Select All, Clear and Export Selection. */
  refreshSelection() {
    const several = this.picked.size;
    this.bookList.classList.toggle('picking', several > 0);
    this.selectionBar.hidden = !several;
    fill(this.selectionBar, several ? [
      h('div.selection-actions',
        h('span.selection-count', {}, `${count(several, 'book')} selected`),
        h('span.spacer'),
        several < this.order.length ? h('button.quiet.small', { type: 'button', onclick: () => this.pickAll() }, 'Select All') : null,
        h('button.quiet.small', { type: 'button', onclick: () => this.pickNone() }, 'Clear')),
      h('button.primary', { type: 'button', onclick: () => this.exportPicked() }, several === 1 ? 'Export…' : 'Export Selection…'),
    ] : null);
  }

  async delete(book) {
    if (!confirm(`Delete “${book.title}” from the library?\n\nIts chapters and images are removed. Files you exported stay where they are.`)) {
      return;
    }
    try {
      await engine('delete', { id: book.id });
      await forgetBook(book.id);
      this.say('');
    } catch (error) {
      this.say(`Couldn't delete “${book.title}”: ${error.message}`);
    }
    await this.reload();
  }

  /** Returns the items of the menu of `book`, wherever the menu opens. */
  bookItems(book) {
    const source = sourceOf(book);
    const refetching = this.state.refetches[book.id]?.isWorking;
    const exporting = this.exports.some((task) => task.working && task.book === book.id);
    return [
      { label: 'Go to Source', act: () => chrome.tabs.create({ url: source.address }), disabled: !source, title: source?.address ?? 'This book doesn\'t say where its pages came from' },
      {
        label: 'Refetch',
        act: () => this.refetch(book),
        disabled: !source || refetching,
        title: source ? `Fetch the book again from ${source.address}: new pages come in` : 'This book doesn\'t say where its pages came from',
      },
      { label: 'Export…', act: () => this.export(book), disabled: exporting },
      SEPARATOR,
      { label: 'Details…', act: () => editBookDetails(book) },
      { label: 'Watch Settings…', act: () => editBookWatch(book) },
      { label: 'Custom CSS…', act: () => editBookCss(book) },
      SEPARATOR,
      { label: 'Delete…', act: () => this.delete(book), destructive: true, disabled: exporting },
    ];
  }

  async refetch(book) {
    try {
      await engine('refetch', { id: book.id });
      this.say('');
    } catch (error) {
      this.say(`Couldn't fetch “${book.title}” again: ${error.message}`);
    }
  }

  /** Turns the title of `book` (`label`, in its row or its toolbar) into a
   * field for renaming it. Return saves the new title, and Escape keeps the
   * old one. */
  rename(book, label) {
    if (this.renaming !== null) {
      return;
    }
    this.renaming = book.id;
    let keep = true;
    const field = h('input.rename-field', {
      value: book.title,
      'aria-label': 'Title',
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
        if (keep && title && title !== book.title) {
          try {
            await engine('update', { id: book.id, details: { ...detailsOf(book), title } });
            this.say('');
          } catch (error) {
            this.say(`Couldn't rename “${book.title}”: ${error.message}`);
          }
        }
        this.refreshSidebar();
      },
    });
    label.replaceWith(field);
    field.focus();
    field.select();
  }

  /** Opens the menu of `book` at the pointer. When it is opened from the
   * keyboard, it opens at the book's row. */
  openMenu(event, book) {
    event.preventDefault();
    const { left, bottom } = event.currentTarget.getBoundingClientRect();
    const at = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: left + 12, y: bottom };
    menu.open(this.bookItems(book), { name: 'Book', ...at });
  }

  // Drawing

  open(id, place = null) {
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
    // Settings is available without a book, including the first time ReadKnit opens.
    const settings = markingUpdates(toolButton({
      name: 'Settings', icon: BAR_ICONS.settings, title: SETTINGS_TITLE,
      onclick: () => this.openSettings('sources'),
    }));
    fill(view, this.screen?.element ?? h('section.settings',
      h('div.empty-bar', this.barSlot, h('div.tool-group', settings)),
      this.taskLines,
      h('h1', {}, 'Library'),
      h('p.meta', {}, this.state.books.length
        ? 'Choose a book to read, edit, fetch again or export.'
        : 'Make a book from the ReadKnit button in the toolbar, on the page of a site you want to read.')));
    this.refreshSidebar();
  }

  /** Returns the sidebar row of a book: its cover, title, author and number
   * of pages, and the new pages its source lists, with a way to fetch them. */
  bookRow(book) {
    const fetch = this.state.refetches[book.id];
    const fetching = fetch?.isWorking;
    const newPages = newPagesOf(book, this.preferences);
    const selected = this.route === book.id;
    const picked = this.picked.has(book.id);
    const row = h('div.book-row', {
      className: `book-row${selected ? ' selected' : ''}${picked ? ' picked' : ''}`,
      tabIndex: 0,
      title: book.title,
      'data-book': book.id,
      'aria-current': selected ? 'page' : null,
      'aria-selected': picked ? 'true' : null,
      onclick: (event) => this.rowClicked(event, book),
      onkeydown: (event) => event.target === row && this.rowKey(event, book),
      oncontextmenu: (event) => this.openMenu(event, book),
    },
    // The cover selects the book, to export several together. Export, on the cover, exports this book.
    h('span.thumb-box', {
      title: picked ? 'Leave out of the selection' : 'Select, to export several books together',
      onclick: (event) => {
        event.stopPropagation();
        this.pick(book.id, { range: event.shiftKey });
      },
    },
    h('img.thumb', { src: this.cover(book), alt: '' }),
    h('span.pick-mark', { 'aria-hidden': 'true', innerHTML: ICONS.picked }),
    h('button.thumb-export', {
      type: 'button',
      title: `Export “${book.title}”…`,
      'aria-label': `Export ${book.title}`,
      innerHTML: BAR_ICONS.export,
      onclick: (event) => {
        event.stopPropagation();
        this.export(book);
      },
    })),
    h('span.book-text', {},
      h('span.book-title', { ondblclick: (event) => this.rename(book, event.currentTarget) }, book.title),
      book.author ? h('span.book-author', {}, book.author) : null,
      h('span.meta', {}, `${count(book.section_count, 'page')}${fetching ? ' · fetching…' : ''}`),
      fetching ? h('progress.book-progress', { value: fetch.fetch.fraction, max: 1, title: fetch.fetch.progressText }) : null),
    newPages.length && !fetching ? h('button.new-pages', {
      title: `${count(newPages.length, 'new page')} at ${siteOf(book)}: fetch ${newPages.length === 1 ? 'it' : 'them'} into the book\n${newPages.slice(0, 10).join('\n')}`,
      'aria-label': `Fetch ${count(newPages.length, 'new page')}`,
      onclick: (event) => {
        event.stopPropagation();
        this.refetch(book);
      },
    }, `${newPages.length} new`) : null);
    return row;
  }

  /** Returns the books grouped by the site they came from, sorted as the
   * footer specifies. The sites are in the order of their first book. */
  groupedBooks() {
    const { compare } = SORTS[this.sort.key];
    const sign = this.sort.descending ? -1 : 1;
    const sorted = [...this.state.books].sort((a, b) => sign * compare(a, b) || b.created_at - a.created_at || b.id - a.id);
    const sites = new Map();
    for (const book of sorted) {
      const site = siteOf(book) ?? '';
      sites.set(site, [...(sites.get(site) ?? []), book]);
    }
    this.order = [...sites.values()].flat().map((book) => book.id);
    return [...sites].map(([site, books]) => h('section.site-group', { 'aria-label': site || 'Other books' },
      h('h2.site-name', {}, site || 'Other books'),
      books.map((book) => this.bookRow(book))));
  }

  /** Updates the sidebar: the books, or the search results while there is a
   * query. */
  refreshSidebar() {
    document.body.classList.toggle('library-folded', this.folded);
    this.toggleButton.title = this.folded ? 'Show the library' : 'Fold the library';
    this.toggleButton.setAttribute('aria-label', this.toggleButton.title);
    this.toggleButton.setAttribute('aria-expanded', String(!this.folded));
    const slot = this.folded ? this.barSlot : this.sidebarSlot;
    if (this.toggle.parentElement !== slot) {
      slot.append(this.toggle);
      // The toggle fades in at its new position while the sidebar moves, but not
      // when the page opens.
      if (document.body.classList.contains('ready') && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        this.toggle.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease' });
      }
    }
    // Do not redraw while a title is being renamed, so the typed text is kept.
    if (this.renaming !== null) {
      return;
    }
    const { books, errorMessage } = this.state;
    this.countLabel.textContent = count(books.length, 'book');
    // A book that was removed from the library is removed from the selection.
    this.picked = new Set([...this.picked].filter((id) => books.some((book) => book.id === id)));
    this.refreshSelection();
    fill(this.bookList, this.query
      ? this.searchResults()
      : books.length ? this.groupedBooks() : h('p.hint', {}, errorMessage || 'Books you fetch appear here.'));
  }

  /** Updates the sidebar's footer: the sort orders, Select All Books, and the number of books. */
  refreshFoot() {
    fill(this.footBar,
      Object.entries(SORTS).map(([key, sort]) => {
        const chosen = this.sort.key === key;
        const descending = chosen ? this.sort.descending : sort.descending;
        return h('button.foot-button.sort', {
          title: chosen ? `${sort.says(descending)} (click for ${sort.says(!descending).toLowerCase()})` : sort.says(descending),
          'aria-label': sort.name,
          'aria-pressed': String(chosen),
          onclick: () => {
            this.sort = { key, descending: chosen ? !descending : descending };
            localStorage.setItem(SORT, JSON.stringify(this.sort));
            this.refreshFoot();
            this.refreshSidebar();
          },
        }, h('span.foot-icon', { innerHTML: ICONS[key] }), chosen ? h('span.sort-way', { innerHTML: descending ? ICONS.down : ICONS.up }) : null);
      }),
      h('span.spacer'),
      h('button.foot-button', {
        innerHTML: ICONS.picked,
        title: 'Select every book, to export them together (Command or Control with A)',
        'aria-label': 'Select All Books',
        onclick: () => this.pickAll(),
      }),
      this.countLabel);
  }
}

const page = new LibraryPage();
onEngineChange(() => page.reload());
onPreferencesChange((preferences) => page.preferencesChanged(preferences));
// A shared library also belongs to its other clients. Their changes made
// while the user was away are shown when the user returns.
window.addEventListener('focus', async () => {
  if (await isLibraryShared()) {
    engine('reload').catch(() => {});
  }
});
window.addEventListener('popstate', (event) => page.went(event.state));
history.scrollRestoration = 'manual';
page.preferences = await readPreferences();
await page.reload().catch((error) => page.say(`Couldn't read the library: ${error.message}`));
// Use the place of this history step, otherwise the place the URL requests,
// otherwise the first book.
let place = history.state;
if (!place) {
  const asked = new URLSearchParams(location.search);
  const book = asked.get('book') ? Number(asked.get('book')) : page.state.books[0]?.id ?? null;
  place = { book, chapter: asked.get('chapter') ? Number(asked.get('chapter')) : null, step: 0 };
  history.replaceState(place, '', addressOf(place));
}
page.show(place);
// From now on the sidebar animates when it collapses. It does not animate
// when the page opens.
requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add('ready')));
