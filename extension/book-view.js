// Reader view for a single book in the library: EPUB-rendered chapter preview,
// chapter navigation footer, Reading Tools, Speak read-aloud, and status lines.
//
// Toolbar layout (icon-only buttons with tooltips):
// - Left: sidebar toggle (when collapsed), Back/Forward history, Refetch.
// - Center: book title (double-click to rename inline).
// - Right: Speak, Reading Tools (expands a secondary bar below), Settings.
//
// Right-clicking the preview opens the same context menu as the sidebar row.
// History navigation (`steps`) tracks every visited chapter and anchor link.
// Status lines beneath the toolbar show global tasks followed by dismissible
// per-book fetch outcomes, missing items, and newly discovered pages.

import { h, fill, count } from './dom.js';
import { missingText, searchWords, sourceOf } from './books.js';
import { engine, engineApart } from './messages.js';
import { enhanceChapter } from './reader.js';
import { ReadingTools } from './reading-tools.js';
import { SPEAKING_CSS, Speech } from './speech.js';
import { previewPlugin } from './plugins.js';
import { SETTINGS_TITLE, markingUpdates, openSettings } from './settings.js';
import { cssOf, newPagesOf, siteOf, sitesOf } from './preferences.js';
import { menu } from './menu.js';
import { ICONS, toolButton } from './icons.js';

/** Builds a status banner line with an optional dismiss button callback. */
export function statusLine(kind, content, { title = null, dismiss = null } = {}) {
  return h(`p.${kind}`, { title },
    ...content,
    dismiss ? h('button.dismiss', { type: 'button', title: 'Dismiss', 'aria-label': 'Dismiss', innerHTML: ICONS.dismiss, onclick: dismiss }) : null);
}

/** Preview stylesheet for the compact single-line chapter byline. */
const BYLINE_CSS = `.readknit-byline { display: flex; flex-wrap: wrap; align-items: center; margin: 0.5em 0 1.4em; font-size: 0.8em; line-height: 1.6; opacity: 0.72; }
.readknit-byline > span { display: inline-flex; align-items: center; gap: 0.4em; white-space: nowrap; }
.readknit-byline > span + span::before { content: "·"; margin: 0 0.3em 0 0.7em; font-weight: 700; }
.readknit-byline svg { flex: none; width: 1.05em; height: 1.05em; }`;

/** Average adult silent English reading speed (WPM) for reading-time estimates. */
const WORDS_A_MINUTE = 238;

/** Condenses the EPUB header's source/credits lines into a single preview
 * byline (author, publication date, estimated reading time, and Source link). */
function setByline(page, lang) {
  const source = page.querySelector('.source_host a[href]');
  const author = page.querySelector('.credits .author')?.textContent;
  const published = page.querySelector('.credits .published');
  const words = [...new Intl.Segmenter(lang || undefined, { granularity: 'word' }).segment(page.body.textContent)].filter((part) => part.isWordLike).length;
  const entry = (icon, ...content) => {
    const element = page.createElement('span');
    element.innerHTML = icon;
    element.append(...content);
    return element;
  };
  const link = source && Object.assign(page.createElement('a'), { href: source.getAttribute('href'), title: source.getAttribute('href'), textContent: 'Source' });
  const byline = Object.assign(page.createElement('div'), { className: 'readknit-byline' });
  byline.append(...[
    author ? entry(ICONS.author, `by ${author}`) : null,
    published ? entry(ICONS.day, published) : null,
    entry(ICONS.watch, `${Math.max(1, Math.round(words / WORDS_A_MINUTE))} min read`),
    link ? entry(ICONS.link, link) : null,
  ].filter(Boolean));
  const lines = page.querySelectorAll('.source_host, .credits');
  (lines[0] ?? page.body.firstChild)?.before(byline);
  lines.forEach((line) => line.remove());
}

/** Resolves a relative href inside EPUB package path `from`. */
const resolved = (href, from) => decodeURIComponent(new URL(href, `https://package.invalid/${from}`).pathname.slice(1));

/** Highlight style for in-chapter search matches. */
const FOUND_CSS = 'mark.readknit-found { background: rgb(250 204 21 / 0.45); color: inherit; border-radius: 2px; }';

/** Highlights case-insensitive occurrences of `query` words inside `document`
 * and returns the first `<mark>` element, or null. */
function markFound(document, query) {
  const words = searchWords(query);
  if (!words.length || !document.body) {
    return null;
  }
  const pattern = new RegExp(words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) {
    texts.push(walker.currentNode);
  }
  let first = null;
  for (const text of texts) {
    const value = text.nodeValue;
    const matches = [...value.matchAll(pattern)];
    if (!matches.length || text.parentElement?.closest('style, script, math, .rk-code-bar')) {
      continue;
    }
    const marked = document.createDocumentFragment();
    let from = 0;
    for (const match of matches) {
      const mark = Object.assign(document.createElement('mark'), { className: 'readknit-found', textContent: match[0] });
      marked.append(value.slice(from, match.index), mark);
      first ??= mark;
      from = match.index + match[0].length;
    }
    marked.append(value.slice(from));
    text.replaceWith(marked);
  }
  return first;
}

export class BookView {
  /** Mounts the reader view for book `id`.
   * - `state`: current library state from the engine.
   * - `place`: initial reading position (`{ chapter, fragment, scroll, found }`).
   * - `steps`: history controller for Back/Forward navigation and scroll persistence.
   * - `preferences()`: returns active user preferences.
   * - `bookMenu()`: returns context menu items for this book.
   * - `rename(label)`: activates inline title editing on `label`.
   * - `toggle`: toolbar slot hosting the sidebar toggle when collapsed.
   * - `tasks`: shared global task status container. */
  constructor(id, state, { toggle = null, tasks = null, place = null, steps, preferences, bookMenu, rename }) {
    this.id = id;
    this.tasks = tasks;
    this.rename = rename;
    this.state = state;
    this.preferences = preferences;
    this.bookMenu = bookMenu;
    this.toggle = toggle;
    this.steps = steps;
    this.chapters = [];
    /** Active chapter display order and target position. */
    this.selected = place?.chapter ?? null;
    this.place = place ?? {};
    /** Rendered EPUB layout (`sections`, chapter HTML map, asset blob URLs). */
    this.layout = null;
    /** In-flight layout promise and flag to coalesce trailing re-layouts. */
    this.layingOut = null;
    this.layOutAgain = false;
    this.tools = new ReadingTools(() => this.applyReading(), () => this.refreshHeader());
    /** AbortController cleaning up document listeners when the view closes. */
    this.listening = new AbortController();
    this.speech = new Speech({
      lang: state.books.find((book) => book.id === id)?.lang_code,
      next: () => this.speakNext(),
      changed: () => this.refreshHeader(),
      signal: this.listening.signal,
    });
    this.message = '';
    this.messageIsError = false;
    /** Dismissed status-line keys for this view instance. */
    this.dismissed = new Set();
    this.build();
    this.load();
  }

  /** Sends a book-scoped engine command and displays an error banner prefixed
   * with `couldnt` if it fails. */
  async ask(command, details, couldnt) {
    try {
      await engine(command, { id: this.id, ...details });
    } catch (error) {
      this.show(`${couldnt}: ${error.message}`, true);
    }
  }

  close() {
    this.speech.stop();
    this.listening.abort();
  }

  get summary() {
    return this.state.books.find((book) => book.id === this.id);
  }

  get refetch() {
    return this.state.refetches[this.id];
  }

  /** Syncs the view with updated library state from the engine. */
  update(state) {
    this.state = state;
    if (!this.summary) {
      return;
    }
    // Reload outline and preview when a fetch finishes or writes a new progressive snapshot.
    const fetch = this.refetch?.fetch;
    const readSoFar = fetch ? `${fetch.id}:${fetch.readSoFar}` : null;
    if ((fetch?.state === 'done' && this.lastFetched !== 'done') || (fetch?.readSoFar && readSoFar !== this.lastReadSoFar)) {
      this.load();
    }
    this.lastFetched = fetch?.state;
    this.lastReadSoFar = readSoFar;
    this.refreshHeader();
  }

  /** Displays an ephemeral status or error banner for this book. */
  show(message, isError = false) {
    this.message = message;
    this.messageIsError = isError;
    this.refreshHeader();
  }

  async load() {
    try {
      const outline = await engine('outline', { id: this.id });
      this.chapters = outline.sections;
      if (this.selected === null || !this.flatChapters().some(({ chapter }) => chapter.display_order === this.selected)) {
        this.selected = this.chapters[0]?.display_order ?? null;
      }
      this.refreshChapters();
      await this.layOutPreview();
    } catch (error) {
      this.show(`Couldn't open book: ${error.message}`, true);
    }
  }

  /** Effective custom CSS for this book (per-book override, else site CSS). */
  get css() {
    return cssOf(this.summary, this.preferences());
  }

  /** Refreshes header notices and re-renders the preview if custom CSS changed. */
  preferencesChanged() {
    // Watch notices (new pages) may have changed alongside CSS.
    this.refreshHeader();
    if (this.summary && (this.layout || this.layingOut) && this.css !== this.laidOutCss) {
      this.layOutPreview();
    }
  }

  /** Renders the preview via the active EPUB plugin, running at most one layout
   * at a time and coalescing overlapping requests so the latest CSS always wins. */
  layOutPreview() {
    this.layOutAgain = true;
    this.layingOut ??= this.layOut().finally(() => {
      this.layingOut = null;
    });
    return this.layingOut;
  }

  async layOut() {
    try {
      while (this.layOutAgain) {
        this.layOutAgain = false;
        this.laidOutCss = this.css;
        this.layout = await engineApart('preview', { id: this.id, css: this.laidOutCss, plugin: await previewPlugin() });
      }
    } catch (error) {
      this.show(`Couldn't render preview: ${error.message}`, true);
      return;
    }
    this.showChapter(this.place);
    this.refreshChapters();
  }

  /** Navigates the view to `place` (`{ chapter, fragment, scroll, found }`),
   * scrolling in place when the target chapter is already loaded. */
  go(place) {
    const chapter = place?.chapter ?? this.chapters[0]?.display_order ?? null;
    const shown = this.place;
    this.place = place ?? {};
    if (chapter === this.selected && this.preview.contentDocument?.body && (shown.found ?? null) === (this.place.found ?? null)) {
      this.scrollTo(this.place, this.preview.contentDocument.querySelector('mark.readknit-found'));
    } else {
      this.selected = chapter;
      this.refreshChapters();
      this.showChapter(this.place);
    }
    this.refreshHeader();
  }

  /** Pushes a new browser history step for `chapter` and optional `fragment`. */
  navigate(chapter, fragment = null) {
    this.steps.navigate({ book: this.id, chapter, fragment });
  }

  /** Scrolls the preview to the saved offset, target fragment, first search
   * match, or top of the chapter (in that priority order). */
  scrollTo({ scroll = null, fragment = null }, found = null) {
    const document = this.preview.contentDocument;
    const window = this.preview.contentWindow;
    if (!document || !window) {
      return;
    }
    if (scroll !== null) {
      window.scrollTo(0, scroll);
      return;
    }
    const target = fragment ? document.getElementById(fragment) ?? document.getElementsByName(fragment)[0] : found;
    if (target) {
      target.scrollIntoView({ block: fragment ? 'start' : 'center' });
    } else {
      window.scrollTo(0, 0);
    }
  }

  /** Renders the active chapter inside a fresh `srcdoc` iframe so iframe
   * navigations never pollute the parent tab's Back/Forward history. */
  showChapter(place = {}) {
    const path = this.layout?.sections.find((s) => s.display_order === this.selected)?.path;
    if (!path) {
      this.preview.srcdoc = '';
      this.readFill.style.width = '0';
      return;
    }
    const page = new DOMParser().parseFromString(this.layout.chapters[path], 'text/html');
    // Keep per-book CSS after the preview defaults.
    const custom = page.head.querySelector('link[href$="/book_stylesheet.css"]');
    for (const file of ['reader-assets/Temml-Local.css', 'reader.css']) {
      const link = Object.assign(page.createElement('link'), { rel: 'stylesheet', href: chrome.runtime.getURL(file) });
      page.head.insertBefore(link, custom);
    }
    // Rewrite relative stylesheet and image paths to package blob URLs.
    for (const [selector, attribute] of [['link[href]', 'href'], ['img[src]', 'src'], ['image[href]', 'href']]) {
      for (const element of page.querySelectorAll(selector)) {
        const address = this.layout.addresses[resolved(element.getAttribute(attribute), path)];
        if (address) {
          element.setAttribute(attribute, address);
        }
      }
    }
    page.head.append(Object.assign(page.createElement('style'), { id: 'readknit-reading', textContent: this.tools.css }));
    setByline(page, this.summary?.lang_code);
    page.head.append(Object.assign(page.createElement('style'), { textContent: `${FOUND_CSS}\n${SPEAKING_CSS}\n${BYLINE_CSS}` }));
    const frame = h('iframe.preview', { title: 'Chapter preview' });
    frame.style.colorScheme = this.tools.colorScheme;
    frame.onload = () => this.previewLoaded(frame, path, place);
    frame.srcdoc = `<!doctype html>${page.documentElement.outerHTML}`;
    this.preview.replaceWith(frame);
    this.preview = frame;
  }

  /** Wires scroll tracking, search highlighting, context menus, and link
   * interception once the preview iframe finishes loading. */
  previewLoaded(frame, path, place) {
    if (frame !== this.preview) {
      return;
    }
    const document = frame.contentDocument;
    enhanceChapter(document);
    const found = place.found ? markFound(document, place.found) : null;
    this.scrollTo(place, found);
    this.speech.shown(document, this.selected);
    // Recompute scroll progress as images load or Reading Tools change reflow.
    new frame.contentWindow.ResizeObserver(() => this.refreshProgress()).observe(document.documentElement);
    let keeping;
    frame.contentWindow.addEventListener('scroll', () => {
      this.refreshProgress();
      clearTimeout(keeping);
      keeping = setTimeout(() => {
        if (frame === this.preview) {
          this.steps.keepScroll(frame.contentWindow.scrollY);
        }
      }, 200);
    });
    // Close overlays on click; open the book context menu on right-click unless
    // text is selected or the target is a link/image (keep Chrome's native menu).
    // Capture selection state on mousedown because macOS selects the word under
    // the cursor before dispatching `contextmenu`.
    let chosen = false;
    document.addEventListener('mousedown', () => {
      chosen = !document.getSelection().isCollapsed;
      menu.close();
      this.closeContents();
    });
    document.addEventListener('contextmenu', (event) => {
      const textChosen = event.button === 2 ? chosen : !document.getSelection().isCollapsed;
      if (textChosen || event.target.closest?.('a[href], img, svg image')) {
        return;
      }
      event.preventDefault();
      document.getSelection().removeAllRanges();
      const box = frame.getBoundingClientRect();
      this.openMenu({ x: box.left + event.clientX, y: box.top + event.clientY });
    });
    document.addEventListener('click', (event) => {
      const link = event.target.closest?.('a[href]');
      const href = link?.getAttribute('href');
      if (!href) {
        return;
      }
      // Never navigate the srcdoc iframe directly.
      event.preventDefault();
      // Open external HTTP(S) links in a new tab; ignore other schemes.
      if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
        if (/^https?:/i.test(href)) {
          chrome.tabs.create({ url: href });
        }
        return;
      }
      const [file, hash = ''] = href.split('#');
      const target = file ? this.layout.sections.find((s) => s.path === resolved(file, path)) : { display_order: this.selected };
      if (target) {
        this.navigate(target.display_order, hash ? decodeURIComponent(hash) : null);
      }
    });
  }

  /** Updates the footer scroll progress bar (`0%` at top, `100%` at bottom). */
  refreshProgress() {
    const page = this.preview.contentDocument?.scrollingElement;
    const scrolls = page ? page.scrollHeight - page.clientHeight : 0;
    const read = scrolls > 0 ? Math.min(1, page.scrollTop / scrolls) : 0;
    this.readFill.style.width = `${read * 100}%`;
    this.readTrack.setAttribute('aria-valuenow', String(Math.round(read * 100)));
  }

  /** Applies Reading Tools style overrides in place without reloading the iframe. */
  applyReading() {
    this.preview.style.colorScheme = this.tools.colorScheme;
    const style = this.preview.contentDocument?.getElementById('readknit-reading');
    if (style) {
      style.textContent = this.tools.css;
    }
  }

  select(display_order) {
    this.closeContents();
    this.navigate(display_order);
  }

  // Actions

  /** Advances to the next chapter when Speak finishes the current one;
   * returns false at the end of the book. */
  speakNext() {
    const rows = this.flatChapters();
    const next = rows[rows.findIndex(({ chapter }) => chapter.display_order === this.selected) + 1]?.chapter;
    if (next) {
      this.navigate(next.display_order);
    }
    return Boolean(next);
  }

  /** Opens the book context menu at `{ x, y }`. */
  openMenu(at) {
    menu.open(this.bookMenu(), { name: 'Book', ...at });
  }

  // Drawing

  build() {
    this.statusLines = h('div.status-lines', { role: 'status' });
    this.chapterRows = h('div.chapter-rows');
    this.contents = h('nav.contents', { id: `contents-${this.id}`, 'aria-label': 'Chapters', hidden: true },
      h('div.contents-title', {}, 'Chapters'),
      this.chapterRows);
    this.buildToolbar();
    this.buildFoot();
    this.preview = h('iframe.preview', { title: 'Chapter preview' });
    this.element = h('section.book',
      h('header.book-header', this.toolbar, this.tools.element, this.tasks, this.statusLines),
      h('div.book-body', h('div.preview-area', this.preview, this.speech.element, this.foot)));
    const { signal } = this.listening;
    document.addEventListener('mousedown', (event) => {
      if (!this.contents.contains(event.target) && !this.chaptersButton.contains(event.target) && !menu.element.contains(event.target)) {
        this.closeContents();
      }
    }, { signal });
    document.addEventListener('keydown', (event) => event.key === 'Escape' && !menu.isOpen && this.closeContents(), { signal });
    this.refreshHeader();
  }

  /** Builds the book toolbar (sidebar toggle when collapsed, Back/Forward,
   * Refetch, double-click-to-rename title, Speak, Reading Tools, Settings). */
  buildToolbar() {
    const group = (...buttons) => h('div.tool-group', ...buttons);
    this.backButton = toolButton({ name: 'Back', icon: ICONS.back, title: 'Back to previous location', onclick: () => history.back() });
    this.forwardButton = toolButton({ name: 'Forward', icon: ICONS.forward, title: 'Forward to next location', onclick: () => history.forward() });
    this.settingsButton = markingUpdates(toolButton({
      name: 'Settings', icon: ICONS.settings, title: SETTINGS_TITLE, onclick: () => openSettings({ pane: 'sources', sites: sitesOf(this.state.books) }),
    }));
    this.toolsButton = toolButton({
      name: 'Reading Tools', icon: ICONS.text, title: 'Reading Tools: adjust preview theme, font, width, and text size',
      'aria-controls': this.tools.element.id,
      onclick: () => this.tools.toggle(),
    });
    this.speakButton = toolButton({
      name: 'Speak', icon: ICONS.speak, title: 'Speak: read this chapter aloud from your current position',
      onclick: () => (this.speech.open ? this.speech.stop() : this.speech.start(this.preview.contentDocument, this.selected)),
    });
    this.refetchButton = toolButton({ name: 'Refetch', icon: ICONS.refetch, onclick: () => this.ask('refetch', {}, 'Couldn\'t refetch book') });
    this.nameLabel = h('div.book-name', { ondblclick: () => this.rename(this.nameLabel) });
    this.toolbarStart = h('div.toolbar-start',
      this.toggle,
      group(this.backButton, this.forwardButton),
      group(this.refetchButton));
    this.toolbarEnd = h('div.toolbar-end',
      group(this.speakButton, this.toolsButton),
      group(this.settingsButton));
    this.toolbar = h('div.book-toolbar', { role: 'toolbar', 'aria-label': 'Book' },
      this.toolbarStart, h('div.book-heading', this.nameLabel), this.toolbarEnd);
  }

  /** Builds the chapter navigation footer with previous/next buttons, chapter
   * picker popover button, position counter, and top scroll progress bar. */
  buildFoot() {
    const to = (icon, before) => {
      const label = h('span');
      const arrow = h('span.tool-icon', { innerHTML: icon });
      return { label, button: h(before ? 'button.quiet' : 'button.quiet.after', { type: 'button', hidden: true }, before ? [arrow, label] : [label, arrow]) };
    };
    this.previous = to(ICONS.back, true);
    this.next = to(ICONS.forward, false);
    this.chapterLabel = h('span.chapter-label');
    this.chaptersButton = h('button.tool.chapters-button', {
      type: 'button', 'aria-label': 'Chapters', title: 'Chapters', 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-controls': this.contents.id,
      onclick: () => (this.contents.hidden ? this.openContents() : this.closeContents()),
    }, h('span.tool-icon', { innerHTML: ICONS.chapters }), this.chapterLabel, h('span.tool-icon.chevron', { innerHTML: ICONS.chevron }));
    this.placeLabel = h('span.book-place');
    this.readFill = h('div.read-fill');
    this.readTrack = h('div.read-track', { role: 'progressbar', 'aria-label': 'Chapter reading progress', 'aria-valuemin': '0', 'aria-valuemax': '100' }, this.readFill);
    this.foot = h('nav.chapter-foot', { 'aria-label': 'Chapter navigation' },
      this.readTrack,
      this.previous.button,
      h('div.foot-middle', h('div.contents-anchor', h('div.tool-group', this.chaptersButton), this.contents), this.placeLabel),
      this.next.button);
  }

  /** Updates the footer labels and previous/next navigation buttons. */
  refreshPlace() {
    const rows = this.flatChapters();
    const at = rows.findIndex(({ chapter }) => chapter.display_order === this.selected);
    const shown = rows[at]?.chapter;
    this.chapterLabel.textContent = shown?.title ?? '';
    this.chaptersButton.title = shown ? `Chapters: ${shown.title}` : 'Chapters';
    this.placeLabel.textContent = shown ? `${at + 1} of ${rows.length}` : '';
    const beside = [[this.previous, rows[at - 1]?.chapter, 'Previous chapter'], [this.next, rows[at + 1]?.chapter, 'Next chapter']];
    for (const [{ button, label }, chapter, name] of beside) {
      const there = Boolean(shown && chapter);
      button.hidden = !there;
      label.textContent = there ? chapter.title : '';
      button.title = there ? `${name}: ${chapter.title}` : '';
      button.onclick = there ? () => this.navigate(chapter.display_order) : null;
    }
  }

  /** Opens the chapter popover scrolled to the active chapter. */
  openContents() {
    this.contents.hidden = false;
    this.chaptersButton.setAttribute('aria-expanded', 'true');
    const selected = this.chapterRows.querySelector('button.chapter.selected') ?? this.chapterRows.querySelector('button.chapter');
    selected?.scrollIntoView({ block: 'center' });
    selected?.focus();
  }

  closeContents() {
    if (!this.contents.hidden) {
      this.contents.hidden = true;
      this.chaptersButton.setAttribute('aria-expanded', 'false');
    }
  }

  /** Returns a dismiss callback for status line `key`, or null if already dismissed. */
  dismissable(key) {
    return this.dismissed.has(key) ? null : () => {
      this.dismissed.add(key);
      this.refreshHeader();
    };
  }

  refreshHeader() {
    const summary = this.summary;
    if (!summary) {
      return;
    }
    const refetch = this.refetch;
    const source = sourceOf(summary);
    const lines = [];
    if (this.message) {
      lines.push(statusLine(this.messageIsError ? 'error' : 'ok', [this.message], { dismiss: () => this.show('') }));
    }
    // Active fetches display in the shared task area; terminal outcomes display here.
    if (refetch) {
      const fetch = refetch.fetch;
      const outcome = (kind, text) => {
        const dismiss = this.dismissable(`${fetch.id}:${fetch.state}`);
        return dismiss ? statusLine(kind, [text], { dismiss }) : null;
      };
      const state = refetch.finding ? 'finding' : fetch.state;
      if (state === 'cancelled') {
        lines.push(outcome('meta', refetch.first ? 'Canceled — downloaded chapters were kept; remaining pages are marked missing.' : 'Canceled — the book was left unchanged.'));
      } else if (state === 'failed') {
        lines.push(outcome('error', `Couldn't ${refetch.first ? 'fetch' : 'refetch'} book: ${fetch.reason}`));
      } else if (state === 'done' && !refetch.first && !(refetch.onlyMissing && missingText(summary.missing))) {
        lines.push(outcome('ok', refetch.onlyMissing ? 'Downloaded missing items.' : 'Refetched from source.'));
      }
      const dismissFailures = this.dismissable(`${fetch.id}:failures:${fetch.failures.length}`);
      if (fetch.failures.length && dismissFailures) {
        lines.push(statusLine('warning', [`${count(fetch.failures.length, 'item')} couldn't be downloaded`], {
          title: fetch.failures.slice(0, 20).join('\n'), dismiss: dismissFailures,
        }));
      }
    }
    // Missing items from the previous fetch, with an option to retry only those.
    const missing = missingText(summary.missing);
    const dismissMissing = this.dismissable(`missing:${missing}`);
    if (missing && !refetch?.isWorking && dismissMissing) {
      lines.push(statusLine('warning', [
        `⚠ ${missing}`,
        h('button.small', { onclick: () => this.ask('retryMissing', {}, 'Couldn\'t retry missing items'), title: 'Retry only the pages and images that failed to download' }, 'Retry Missing'),
      ], { title: summary.missing.slice(0, 20).map((m) => `${m.address}: ${m.reason}`).join('\n'), dismiss: dismissMissing }));
    }
    // Newly discovered pages at the book's source, with a button to fetch them.
    const newPages = newPagesOf(summary, this.preferences());
    const dismissNew = this.dismissable(`new:${newPages.join('\n')}`);
    if (newPages.length && !refetch?.isWorking && dismissNew) {
      lines.push(statusLine('new-pages', [
        `${count(newPages.length, 'new page')} found on ${siteOf(summary)}`,
        h('button.small.primary', { onclick: () => this.ask('refetch', {}, 'Couldn\'t refetch book'), title: newPages.slice(0, 10).join('\n') },
          newPages.length === 1 ? 'Fetch Page' : 'Fetch Pages'),
      ], { dismiss: dismissNew }));
    }
    fill(this.statusLines, lines);

    this.refetchButton.disabled = !source || Boolean(refetch?.isWorking);
    this.refetchButton.title = source
      ? `Refetch: update this book from ${source.address}. New pages are added while unchecked pages stay excluded and your title and author are kept.`
      : 'This book has no saved source URL. Create a new copy from New Book to update it.';
    this.nameLabel.textContent = summary.title;
    this.nameLabel.title = `${summary.author ? `${summary.title} — ${summary.author}` : summary.title}\nDouble-click to rename`;
    this.backButton.disabled = !this.steps.canGoBack;
    this.forwardButton.disabled = !this.steps.canGoForward;
    this.toolsButton.setAttribute('aria-pressed', String(this.tools.open));
    this.speakButton.setAttribute('aria-pressed', String(this.speech.open));
  }

  /** Returns the chapters in reading order, each with its nesting depth. */
  flatChapters() {
    const rows = [];
    const add = (sections, depth) => {
      for (const chapter of sections) {
        rows.push({ chapter, depth });
        add(chapter.sections, depth + 1);
      }
    };
    add(this.chapters, 0);
    return rows;
  }

  /** Returns the missing/failed record for `chapter`, marked `pending: true`
   * while an active fetch has not yet attempted or failed that page. */
  failureOf(chapter) {
    const missing = this.summary?.missing.find((item) => item.kind === 'page' && item.address === chapter.source_url);
    const fetch = this.refetch?.isWorking ? this.refetch.fetch : null;
    if (missing && fetch && !fetch.failedPages.includes(missing.address)) {
      return { ...missing, pending: true };
    }
    return missing ?? null;
  }

  /** Re-renders the nested chapter popover with active, pending, and failed indicators. */
  refreshChapters() {
    this.refreshPlace();
    const rows = this.flatChapters();
    fill(this.chapterRows, rows.length
      ? rows.map(({ chapter, depth }) => {
        const failure = this.failureOf(chapter);
        const selected = chapter.display_order === this.selected;
        return h('button.chapter', {
          type: 'button',
          className: `chapter${selected ? ' selected' : ''}${failure?.pending ? ' pending' : failure ? ' failed' : ''}`,
          'aria-current': selected ? 'page' : null,
          style: { paddingLeft: `${depth * 16 + 12}px` },
          title: failure?.pending ? `Not downloaded yet\n${chapter.source_url}`
            : failure ? `Failed to download: ${failure.reason}\n${chapter.source_url}` : chapter.source_url,
          onclick: () => this.select(chapter.display_order),
          oncontextmenu: (event) => this.chapterMenu(event, chapter),
        }, failure?.pending ? h('span.pending-mark', { 'aria-label': 'Not downloaded yet' }, '…')
          : failure ? h('span.failed-mark', { 'aria-label': 'Failed to download' }, '⚠') : null, chapter.title);
      })
      : h('p.hint', {}, 'No chapters'));
  }

  /** Opens a chapter's context menu with links to its original source page. */
  chapterMenu(event, chapter) {
    if (!chapter.source_url) {
      return;
    }
    event.preventDefault();
    menu.open([
      { label: 'Open Original Page', act: () => chrome.tabs.create({ url: chapter.source_url }) },
      { label: 'Copy Original URL', act: () => navigator.clipboard.writeText(chapter.source_url) },
    ], { name: 'Chapter', x: event.clientX, y: event.clientY });
  }
}
