// Library page: lists saved books in a collapsible sidebar alongside the
// active book reader (`BookView`).
//
// Sidebar features:
// - Groups books by source site with cover thumbnail, title, author, page
//   count, and clickable new-page update badges.
// - Full-text search across all chapters, footer sort controls, and a collapse
//   toggle that relocates to the book toolbar when hidden.
// - Inline title editing on double-click, right-click context menu (Go to
//   Source, Refetch, Export, Details, Watch for New Pages, Custom CSS, Delete),
//   hover cover Export button, and multi-book selection (cover click,
//   Cmd/Ctrl-click, Shift-click, Space, Shift+Arrows, Cmd/Ctrl-A) for batch `.zip` export.
//
// A shared status area beneath the toolbar reports active fetches and exports
// for all books. Every visited chapter and anchor link pushes a tab history
// step so Back/Forward (toolbar buttons, browser controls, shortcuts) work
// seamlessly. Books are created via the toolbar popup while the background
// offscreen engine runs independently.

import { h, fill, count } from './dom.js';
import { readingTips } from './guides.js';
import { Organization, organizeBook } from './organization.js';
import { parseFilter, matches } from './filters.js';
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
/** `sessionStorage` key tracking the highest history step created in this tab
 * (used to enable/disable the Forward button). */
const LAST_STEP = 'lastStep';

/** Builds the library page URL for `place` so reloads reopen the same chapter. */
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

/** Builds a fine-stroke SVG icon for sidebar footer controls. */
const svg = (paths) => icon(paths, 1.4);
const ICONS = {
  search: svg('<circle cx="7" cy="7" r="4.3"/><path d="m10.2 10.2 3.4 3.4"/>'),
  picked: svg('<path d="m3.5 8.5 3 3 6-7"/>'),
};

/** The order and direction are a single choice. Preserve existing saved keys. */
const SORTS = {
  added: {
    compare: (a, b) => a.created_at - b.created_at || a.id - b.id,
    orders: [[true, 'Newest first'], [false, 'Oldest first']],
  },
  title: {
    compare: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }),
    orders: [[false, 'Title A–Z'], [true, 'Title Z–A']],
  },
  pages: {
    compare: (a, b) => a.section_count - b.section_count,
    orders: [[true, 'Most pages first'], [false, 'Fewest pages first']],
  },
  manual: { orders: [[false, 'Custom order']] },
};

function readSort() {
  try {
    const { key, descending } = JSON.parse(localStorage.getItem(SORT));
    return Object.hasOwn(SORTS, key) ? { key, descending: key !== 'manual' && Boolean(descending) } : null;
  } catch {
    return null;
  }
}

const sidebar = document.getElementById('sidebar');
const view = document.getElementById('view');

/** Deduplicates AI/data-mining reservation notices (`[{ site, file }]`) across `books`. */
function reservedBy(books) {
  const sites = new Map(books.flatMap((book) => book.reserved ?? []).map((reservation) => [reservation.site, reservation]));
  return [...sites.values()];
}

class LibraryPage {
  constructor() {
    this.state = { books: [], errorMessage: '', refetches: {} };
    this.preferences = { books: {}, folders: [], filters: {}, sources: { watchHours: 0, muted: [], css: {} }, watched: {} };
    /** Active book ID shown in the reader pane (or null on the empty screen). */
    this.route = null;
    this.screen = null;
    this.covers = new Map();
    this.folded = localStorage.getItem(FOLDED) === 'true';
    this.sort = readSort() ?? { key: 'added', descending: true };
    /** Current and maximum history step numbers for Back/Forward state. */
    this.step = history.state?.step ?? 0;
    // Start at step 0 on a fresh tab load before any navigation occurs.
    this.lastStep = history.state ? Number(sessionStorage.getItem(LAST_STEP) ?? this.step) : 0;
    /** Active search query, results, and debounce token counter. */
    this.query = '';
    this.hits = [];
    this.searches = 0;
    /** ID of the book currently being renamed inline, if any. */
    this.renaming = null;
    /** Multi-select batch-export state: selected IDs, range anchor, and sidebar display order. */
    this.picked = new Set();
    this.pickedFrom = null;
    this.order = [];
    /** Active/recent export tasks and shared global status container beneath the toolbar. */
    this.exports = [];
    this.taskLines = h('div.status-lines.task-lines', { role: 'status' });
    this.selectionBar = h('div.selection-bar', { hidden: true });
    document.addEventListener('keydown', (event) => this.selectionKey(event));
    /** Inline error banner for sidebar-initiated actions. */
    this.notice = h('p.error.sidebar-notice', { hidden: true });
    this.searchField = h('input.search-field', {
      type: 'search',
      placeholder: 'Search library',
      'aria-label': 'Search library',
      oninput: (event) => this.search(event.target.value),
      onkeydown: (event) => event.key === 'Escape' && this.search(''),
    });
    this.organization = new Organization(this);
    this.filter = parseFilter('');
    this.bookList = h('div.book-list');
    this.footBar = h('div.library-foot', { role: 'toolbar', 'aria-label': 'Sort' });
    /** The number of books in the library, displayed at the end of the footer. */
    this.countLabel = h('span.meta');
    /** Sidebar collapse toggle: top of the sidebar when open, start of the book toolbar when hidden. */
    this.toggleButton = toolButton({ name: 'Hide sidebar', icon: BAR_ICONS.sidebar, onclick: () => this.fold(!this.folded) });
    this.toggle = h('div.tool-group.library-toggle', this.toggleButton);
    this.sidebarSlot = h('div.toggle-slot');
    this.barSlot = h('div.toggle-slot');
    fill(sidebar, h('div.sidebar-inner',
      h('div.brand', h('img', { src: 'icons/icon32.png', alt: '' }), h('span', {}, 'ReadKnit'), h('span.brand-section', {}, '- Library'), this.sidebarSlot),
      h('div.library-search', h('span.foot-icon', { innerHTML: ICONS.search }), this.searchField,
        this.organization.button, this.organization.completions),
      this.notice,
      this.bookList,
      this.selectionBar,
      this.footBar));
    this.buildFoot();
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
    // Re-render empty state if the active book was deleted or book presence toggled.
    if (this.route === null
      ? this.drawn && hadBooks !== Boolean(this.state.books.length)
      : !this.state.books.some((book) => book.id === this.route)) {
      this.open(null);
    }
    // Re-run active search in case book contents changed.
    if (this.query) {
      this.search(this.query);
    }
  }

  /** Applies updated user preferences or watch check results across sidebar and reader. */
  preferencesChanged(preferences) {
    this.preferences = preferences;
    if (this.query) this.search(this.query);
    else this.refreshSidebar();
    this.screen?.preferencesChanged();
  }

  /** Displays or clears (empty string) a sidebar error banner. */
  say(message) {
    this.notice.textContent = message;
    this.notice.hidden = !message;
  }

  // Reading history navigation

  /** Pushes `place` (`{ book, chapter, fragment, found }`) onto tab history and displays it. */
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

  /** Displays `place` without pushing a new history entry. */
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

  /** Handles `popstate` when navigating Back or Forward in tab history. */
  went(state) {
    this.step = state?.step ?? 0;
    this.show(state);
  }

  /** Saves the current chapter scroll offset onto the active history entry. */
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

  /** Debounces full-text search across all library chapters. */
  search(query) {
    this.query = query;
    if (this.searchField.value !== query) {
      this.searchField.value = query;
    }
    clearTimeout(this.searchTimer);
    const asked = ++this.searches;
    this.queryError = '';
    try {
      this.filter = parseFilter(query, this.preferences.filters);
    } catch (error) {
      this.queryError = error.message;
      this.refreshSidebar();
      return;
    }
    const text = this.filter.text;
    if (!text) {
      this.hits = [];
      this.refreshSidebar();
      return;
    }
    this.searchTimer = setTimeout(async () => {
      let hits;
      try {
        const faceted = Boolean(this.filter.topic.size || this.filter.collection.size);
        hits = await engine('search', { query: text, all: faceted });
        if (faceted) {
          const ids = new Set(this.sortedBooks().map((book) => book.id));
          hits = hits.filter((hit) => ids.has(hit.document_id));
        }
      } catch (error) {
        hits = error;
      }
      // Discard stale results if a newer query has already been issued.
      if (asked === this.searches) {
        this.hits = hits;
        this.refreshSidebar();
      }
    }, 150);
  }

  /** Renders chapter search hits grouped by book with highlighted excerpts. */
  searchResults() {
    if (this.hits instanceof Error) {
      return h('p.hint.error', {}, `Couldn't search: ${this.hits.message}`);
    }
    if (!searchWords(this.filter.text).length) {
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
        onclick: () => this.navigate({ book: hit.document_id, chapter: hit.display_order, found: this.filter.text }),
      },
      h('span.hit-title', {}, hit.title),
      h('span.hit-excerpt', {}, hit.excerpt.map((part) => (part.matched ? h('mark', {}, part.text) : part.text))))),
    ]));
  }

  // Shared task status area (active fetches and exports across all books)

  /** Adds an export task banner (replacing any finished banner with the same
   * name) and returns `task`. */
  tell(task) {
    this.exports = this.exports.filter((told) => told.working || told.name !== task.name);
    this.exports.push(task);
    this.refreshTasks();
    return task;
  }

  /** Runs async export `write`, updating `task` with download info or error
   * state. If `approximate` is provided and a tokenizer download fails, offers
   * a fallback button to export with the offline approximate counter. */
  async exporting(task, write, approximate = null) {
    this.tell(task);
    try {
      const saved = await write();
      Object.assign(task, { message: `Saved to Downloads: ${saved.path}`, download: saved.download, failed: saved.failed ?? [] });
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

  /** Renders the live progress row for an active fetch of `book`, or null. */
  fetchLine(book, named) {
    const refetch = this.state.refetches[book.id];
    const fetch = refetch?.fetch;
    if (!refetch?.finding && fetch?.state !== 'fetching') {
      return null;
    }
    const doing = refetch.first ? 'Fetching' : refetch.onlyMissing ? 'Retrying missing items' : 'Refetching';
    const cancel = h('button.small', {
      onclick: () => engine('cancelFetch', { id: fetch.id }).catch((error) => this.say(`Couldn't cancel: ${error.message}`)),
      disabled: fetch.cancelling,
      title: refetch.first ? 'Cancel fetch and keep chapters already downloaded' : 'Cancel fetch and leave the book unchanged',
    }, 'Cancel');
    return refetch.finding
      ? statusLine('working', [h('span.spinner'),
        named(book.title, fetch.cancelling ? 'Canceling…' : `${doing}: scanning ${sourceOf(book)?.address ?? 'source'} for pages…`), cancel])
      : statusLine('working', [h('progress', { value: fetch.fraction, max: 1 }), named(book.title, `${doing}: ${fetch.progressText}`), cancel]);
  }

  /** Re-renders the global task area (active fetches plus running/recent exports). */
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
          `${count(task.failed.length, 'book')} couldn't be exported and remained selected (“${task.failed[0].title}”: ${task.failed[0].reason}${task.failed.length > 1 ? `; ${task.failed.length - 1} more` : ''})`,
        ], { title: task.failed.map(({ title, reason }) => `${title}: ${reason}`).join('\n') }) : null,
      ]));
  }

  /** Dismisses a completed export status banner. */
  dismiss(task) {
    this.exports = this.exports.filter((told) => told !== task);
    this.refreshTasks();
  }

  /** Opens the Settings dialog on `pane`. */
  openSettings(pane) {
    return openSettings({ pane, sites: sitesOf(this.state.books) });
  }

  // Book actions

  /** Opens the Export dialog for `book` (without switching the open book) and
   * exports the chosen formats, or shows a prompt to enable plugins if none are enabled. */
  async export(book) {
    let catalog;
    try {
      catalog = await ExportForm.catalog();
    } catch (error) {
      this.tell({ name: book.title, error: true, message: `Couldn't load plugins: ${error.message}` });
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

  /** Exports `book` using `config` and enabled plugins; when `approximately` is
   * true, overrides tokenizer options to use the offline approximate estimator. */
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

  // Multi-book selection for batch export

  /** Toggles selection for book `id`, or extends a contiguous Shift-selection
   * range from the last anchor (or active book) to `id`. */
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
    // Restore focus to the redrawn row so keyboard navigation continues cleanly.
    this.rowOf(id)?.focus();
  }

  /** Selects all books in the library. */
  pickAll() {
    this.order.forEach((id) => this.picked.add(id));
    this.refreshSidebar();
  }

  /** Finds the sidebar row element for book `id`. */
  rowOf(id) {
    return this.bookList.querySelector(`.book-row[data-book="${id}"]`);
  }

  /** Global keyboard shortcuts for batch selection (Cmd/Ctrl+A selects all; Escape clears). */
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

  /** Clears the multi-book selection. */
  pickNone() {
    this.picked.clear();
    this.pickedFrom = null;
    this.refreshSidebar();
  }

  /** Handles sidebar row clicks: opens the book, or modifies batch selection
   * with Cmd/Ctrl/Shift. Ignores the second click of a double-click rename. */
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

  /** Handles keyboard navigation on a sidebar row (Enter opens, Space toggles
   * selection, Up/Down moves focus, Shift+Up/Down extends selection). */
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

  /** Exports all selected books in sidebar order as a single `.zip` (or uses
   * single-book export if only one is selected). Any books that fail remain
   * selected so the user can retry them. */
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
    // Keep only failed books selected so they can be retried easily.
    if (!task.error) {
      this.picked = new Set(task.failed.map(({ id }) => id));
      this.pickedFrom = null;
    }
    this.refreshSidebar();
  }

  /** Renders the batch-selection bar above the sidebar footer when books are selected. */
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
    if (!confirm(`Delete “${book.title}” from your library?\n\nIts chapters and images will be removed. Exported files will not be affected.`)) {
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

  /** Returns the context menu items for `book`. */
  bookItems(book) {
    const source = sourceOf(book);
    const refetching = this.state.refetches[book.id]?.isWorking;
    const exporting = this.exports.some((task) => task.working && task.book === book.id);
    return [
      { label: 'Go to Source', act: () => chrome.tabs.create({ url: source.address }), disabled: !source, title: source?.address ?? 'This book has no saved source URL' },
      {
        label: 'Refetch',
        act: () => this.refetch(book),
        disabled: !source || refetching,
        title: source ? `Refetch this book from ${source.address} to pick up new pages` : 'This book has no saved source URL',
      },
      { label: 'Export…', act: () => this.export(book), disabled: exporting },
      SEPARATOR,
      { label: 'Organize…', act: () => organizeBook(book, this.preferences) },
      { label: 'Details…', act: () => editBookDetails(book) },
      { label: 'Watch for New Pages…', act: () => editBookWatch(book) },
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
      this.say(`Couldn't refetch “${book.title}”: ${error.message}`);
    }
  }

  /** Replaces `label` with an inline rename input for `book` (Enter saves, Escape cancels). */
  rename(book, label) {
    if (this.renaming !== null || this.organization.drag) {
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

  /** Opens the book context menu at the cursor (or anchored to the row for keyboard triggers). */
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
    // Keep Settings accessible even when the library is empty.
    const settings = markingUpdates(toolButton({
      name: 'Settings', icon: BAR_ICONS.settings, title: SETTINGS_TITLE,
      onclick: () => this.openSettings('sources'),
    }));
    fill(view, this.screen?.element ?? h('section.settings',
      h('div.empty-bar', this.barSlot, h('div.tool-group', settings)),
      this.taskLines,
      h('h1', {}, 'Library'),
      h('p.meta', {}, this.state.books.length
        ? 'Select a book from the sidebar to read, edit, refetch, or export it.'
        : 'Open a web page you want to turn into a book, then click the ReadKnit icon in Chrome\'s toolbar.')));
    this.refreshSidebar();
  }

  showTips(replay = false) {
    const ready = !this.folded && !this.state.refetches[this.route]?.isWorking;
    readingTips(this.screen, ready && this.rowOf(this.route), replay);
  }

  /** Renders a sidebar book row (cover, hover Export, metadata, progress, and new-page badge). */
  bookRow(book, groupSite = '') {
    const refetch = this.state.refetches[book.id];
    const fetch = refetch?.isWorking ? refetch.fetch : null;
    const progress = refetch?.finding && !fetch?.cancelling ? 'Finding pages…' : fetch?.progressText;
    const newPages = newPagesOf(book, this.preferences);
    const selected = this.route === book.id;
    const picked = this.picked.has(book.id);
    const record = this.preferences.books[book.id] ?? {};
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
    // Clicking the cover selects the book for batch export; hovering reveals the per-book Export button.
    h('span.thumb-box', {
      title: picked ? 'Remove from selection' : 'Select book for batch export',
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
      book.author && book.author !== groupSite ? h('span.book-author', {}, book.author) : null,
      h('span.meta', {}, progress ?? count(book.section_count, 'page')),
      record.topics?.length ? h('span.row-topics', { title: record.topics.join(', ') }, record.topics.join('  ·  ')) : null,
      fetch ? h('progress.book-progress', { value: fetch.fraction, max: 1, title: progress }) : null),
    newPages.length && !fetch ? h('button.new-pages', {
      title: `${count(newPages.length, 'new page')} found on ${siteOf(book)} — click to refetch\n${newPages.slice(0, 10).join('\n')}`,
      'aria-label': `Fetch ${count(newPages.length, 'new page')}`,
      onclick: (event) => {
        event.stopPropagation();
        this.refetch(book);
      },
    }, `${newPages.length} new`) : null);
    row.querySelector('img.thumb').draggable = false;
    this.organization.draggable(row, { book: book.id, parent: record.folder || '' });
    return row;
  }

  sortedBooks(filter = this.filter) {
    const rank = (book) => this.preferences.books[book.id]?.rank ?? Infinity;
    const compare = SORTS[this.sort.key].compare ?? ((a, b) => rank(a) - rank(b));
    const sign = this.sort.descending ? -1 : 1;
    return this.state.books.filter((book) => matches(book, this.preferences, filter))
      .sort((a, b) => sign * compare(a, b) || b.created_at - a.created_at || b.id - a.id);
  }

  /** Groups sorted books by source site, ordered by each site's top-ranked book. */
  groupedBooks() {
    const sorted = this.sortedBooks();
    this.countLabel.textContent = count(sorted.length, 'book');
    if (this.query && !sorted.length) {
      this.order = [];
      return h('p.hint', {}, 'No books match this filter.');
    }
    if (this.preferences.folders.length || this.sort.key === 'manual') return this.organization.tree(sorted);
    const sites = new Map();
    for (const book of sorted) {
      const site = siteOf(book) ?? '';
      sites.set(site, [...(sites.get(site) ?? []), book]);
    }
    this.order = [...sites.values()].flat().map((book) => book.id);
    return [...sites].map(([site, books]) => h('section.site-group', { 'aria-label': site || 'Other books' },
      h('h2.site-name', {}, site || 'Other books'),
      books.map((book) => this.bookRow(book, site))));
  }

  /** Re-renders the sidebar toggle, selection bar, and either book list or search hits. */
  refreshSidebar() {
    document.body.classList.toggle('library-folded', this.folded);
    this.toggleButton.title = this.folded ? 'Show sidebar' : 'Hide sidebar';
    this.toggleButton.setAttribute('aria-label', this.toggleButton.title);
    this.toggleButton.setAttribute('aria-expanded', String(!this.folded));
    const slot = this.folded ? this.barSlot : this.sidebarSlot;
    if (this.toggle.parentElement !== slot) {
      slot.append(this.toggle);
      // Fade the toggle in when it moves between sidebar and toolbar (skip on initial load).
      if (document.body.classList.contains('ready') && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        this.toggle.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease' });
      }
    }
    // Keep the source row mounted through inline editing and drag operations.
    if (this.renaming !== null || this.organization.drag) {
      return;
    }
    const { books, errorMessage } = this.state;
    this.countLabel.textContent = count(books.length, 'book');
    // Chapter hits are ranked by relevance and have no book selection.
    this.footBar.hidden = !books.length || Boolean(this.queryError || this.filter.text);
    this.customOrder.hidden = this.sort.key !== 'manual' && !books.some(({ id }) => Number.isFinite(this.preferences.books[id]?.rank));
    const before = new Map([...this.bookList.querySelectorAll('[data-book]')].map((row) => [row.dataset.book, row.offsetTop]));
    this.order = [];
    fill(this.bookList, this.queryError ? h('p.hint.error', {}, this.queryError)
      : this.filter.text ? this.searchResults()
      : books.length || this.preferences.folders.length ? this.groupedBooks() : h('p.hint', {}, errorMessage || 'Books you fetch will appear here.'));
    this.showTips();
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

  setSort(key, descending) {
    this.sort = { key, descending };
    localStorage.setItem(SORT, JSON.stringify(this.sort));
    this.syncSort();
    this.refreshSidebar();
  }

  /** Keep the native menu mounted so keyboard selection retains focus. */
  buildFoot() {
    const choices = Object.entries(SORTS).flatMap(([key, sort]) =>
      sort.orders.map(([descending, label]) => ({ key, descending, label })));
    this.sortMenu = h('select.book-sort', {
      'aria-label': 'Sort books',
      onchange: () => {
        const { key, descending } = choices[this.sortMenu.selectedIndex];
        this.setSort(key, descending);
      },
    }, choices.map(({ label }) => h('option', {}, label)));
    this.customOrder = this.sortMenu.options[choices.findIndex(({ key }) => key === 'manual')];
    this.syncSort = () => {
      this.sortMenu.selectedIndex = choices.findIndex(({ key, descending }) =>
        key === this.sort.key && descending === this.sort.descending);
    };
    this.syncSort();
    fill(this.footBar,
      this.sortMenu,
      h('span.spacer'),
      h('button.foot-button', {
        title: 'Select all books for batch export (⌘A / Ctrl+A)',
        'aria-label': 'Select All Books',
        onclick: () => this.pickAll(),
      }, 'Select all'),
      this.countLabel);
  }
}

const page = new LibraryPage();
onEngineChange(() => page.reload());
onPreferencesChange((preferences) => page.preferencesChanged(preferences));
// Reload on window focus when sharing the library so external CLI/MCP edits appear.
window.addEventListener('focus', async () => {
  if (await isLibraryShared()) {
    engine('reload').catch(() => {});
  }
});
window.addEventListener('popstate', (event) => page.went(event.state));
history.scrollRestoration = 'manual';
page.preferences = await readPreferences();
await page.reload().catch((error) => page.say(`Couldn't load library: ${error.message}`));
// Restore location from history state, else query parameters, else the first book.
let place = history.state;
if (!place) {
  const asked = new URLSearchParams(location.search);
  const book = asked.get('book') ? Number(asked.get('book')) : page.state.books[0]?.id ?? null;
  place = { book, chapter: asked.get('chapter') ? Number(asked.get('chapter')) : null, step: 0 };
  history.replaceState(place, '', addressOf(place));
}
page.show(place);
// Enable sidebar collapse transitions only after initial paint.
requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add('ready')));
