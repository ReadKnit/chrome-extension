// The view of one book in the library: a preview of each chapter as it will
// be exported, and the book's exports. The book stays in the library, so it
// can be exported again at any time and to any format.
//
// The toolbar contains, in groups of icons that are named on hover:
// - the library's toggle, first, while the library is collapsed;
// - Back and Forward, then Refetch;
// - the book's name in the middle, which a double-click renames;
// - Speak and Reading Tools (which open in a separate bar under this one),
//   and Settings.
//
// The book's menu opens on a right-click on the preview, as it does on the
// book's row. Export is in that menu and on the book's cover in the library.
//
// A footer under the preview has a button for the previous chapter and one
// for the next. Between them is the chapters button. It shows the current
// chapter and its position among the book's chapters, and opens the chapter
// list over it. A line along the top of the footer shows how far the chapter
// has been read.
//
// The preview follows the reading tools' settings. Speak reads it aloud,
// chapter after chapter (`speech.js`). Each chapter opened, and each place
// in a chapter that a link leads to, is a step that the library stores
// (`steps`). Back and Forward move through these steps.
//
// Under the toolbar is the library's status area, which shows the tasks
// running for any book. Under that are the status lines for this book: the
// result of its fetch, what it is missing, and the new pages its source
// lists. Each is on its own line, and a line that is no longer needed can
// be dismissed.

import { h, fill, count } from './dom.js';
import { missingText, searchWords, sourceOf } from './books.js';
import { engine, engineApart } from './messages.js';
import { ReadingTools } from './reading-tools.js';
import { SPEAKING_CSS, Speech } from './speech.js';
import { previewPlugin } from './plugins.js';
import { SETTINGS_TITLE, markingUpdates, openSettings } from './settings.js';
import { cssOf, newPagesOf, siteOf, sitesOf } from './preferences.js';
import { menu } from './menu.js';
import { ICONS, toolButton } from './icons.js';

/** Returns a status line for the area under the toolbar. It shows `content`,
 * and a dismiss button when `dismiss` is given: `dismiss` is the function
 * the button calls. */
export function statusLine(kind, content, { title = null, dismiss = null } = {}) {
  return h(`p.${kind}`, { title },
    ...content,
    dismiss ? h('button.dismiss', { type: 'button', title: 'Dismiss', 'aria-label': 'Dismiss', innerHTML: ICONS.dismiss, onclick: dismiss }) : null);
}

/** The CSS of a chapter's byline in the preview: one line of entries, each
 * preceded by its icon, with a dot between entries. */
const BYLINE_CSS = `.readknit-byline { display: flex; flex-wrap: wrap; align-items: center; margin: 0.5em 0 1.4em; font-size: 0.8em; line-height: 1.6; opacity: 0.72; }
.readknit-byline > span { display: inline-flex; align-items: center; gap: 0.4em; white-space: nowrap; }
.readknit-byline > span + span::before { content: "·"; margin: 0 0.3em 0 0.7em; font-weight: 700; }
.readknit-byline svg { flex: none; width: 1.05em; height: 1.05em; }`;

/** The reading speed, in words per minute, used to estimate a chapter's
 * reading time. This is the speed at which adults read English prose
 * silently. */
const WORDS_A_MINUTE = 238;

/** Rewrites the chapter's byline in `page`. The EPUB plugin lays it out on
 * two lines: the source on one, the author and date on another. This
 * function puts it on one line under the title: the author, the publication
 * date, the reading time, and Source, a link to the page the chapter was
 * read from. */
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

/** Returns the path, within the package, of the file that a link in the
 * package file `from` points to. */
const resolved = (href, from) => decodeURIComponent(new URL(href, `https://package.invalid/${from}`).pathname.slice(1));

/** The CSS of a search match in the preview. */
const FOUND_CSS = 'mark.readknit-found { background: rgb(250 204 21 / 0.45); color: inherit; border-radius: 2px; }';

/** Marks every place in `document` where the text contains one of the search
 * words of `query`, ignoring case. Returns the first mark. */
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
    if (!matches.length || text.parentElement?.closest('style, script')) {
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
  /** Creates the view of book `id`.
   * - `state`: the library state the engine reports.
   * - `place`: where in the book to open (`{ chapter, fragment, scroll, found }`).
   * - `steps`: the library's navigation steps, used to go to a place and back.
   * - `preferences()`: returns the user's preferences for the books.
   * - `bookMenu()`: returns the items of the book's menu.
   * - `rename(label)`: turns `label`, the book's title, into a field for
   *   renaming the book.
   * - `toggle`: where the library puts its toggle while it is collapsed.
   * - `tasks`: the library's status area. */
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
    /** The chapter shown, and the place it was opened at */
    this.selected = place?.chapter ?? null;
    this.place = place ?? {};
    /** The laid-out package: each chapter's page, and the URLs of the other files */
    this.layout = null;
    /** The layout in progress, and whether to lay out again when it finishes */
    this.layingOut = null;
    this.layOutAgain = false;
    this.tools = new ReadingTools(() => this.applyReading(), () => this.refreshHeader());
    /** Aborts the view's listeners on the page when the view is closed */
    this.listening = new AbortController();
    this.speech = new Speech({
      lang: state.books.find((book) => book.id === id)?.lang_code,
      next: () => this.speakNext(),
      changed: () => this.refreshHeader(),
      signal: this.listening.signal,
    });
    this.message = '';
    this.messageIsError = false;
    /** The dismissed status lines, keyed by their text */
    this.dismissed = new Set();
    this.build();
    this.load();
  }

  /** Sends `command` for this book to the engine. If the command cannot be
   * sent, shows an error that names the action as `couldnt`. */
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

  /** Updates the view with the library state the engine now reports. */
  update(state) {
    this.state = state;
    if (!this.summary) {
      return;
    }
    // The book's new chapters are in the library: either all of them, or, for a
    // new book that is being fetched, the ones read so far.
    const fetch = this.refetch?.fetch;
    const readSoFar = fetch ? `${fetch.id}:${fetch.readSoFar}` : null;
    if ((fetch?.state === 'done' && this.lastFetched !== 'done') || (fetch?.readSoFar && readSoFar !== this.lastReadSoFar)) {
      this.load();
    }
    this.lastFetched = fetch?.state;
    this.lastReadSoFar = readSoFar;
    this.refreshHeader();
  }

  /** Shows `message`, the result of an action. */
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
      this.show(`Couldn't read the book: ${error.message}`, true);
    }
  }

  /** The CSS applied on top of the reader stylesheet: the book's CSS, or
   * otherwise its site's CSS. */
  get css() {
    return cssOf(this.summary, this.preferences());
  }

  /** Handles a change to the user's preferences. If the CSS changed, a preview
   * that is laid out, or being laid out, is laid out again. */
  preferencesChanged() {
    // The new pages the source lists may have changed.
    this.refreshHeader();
    if (this.summary && (this.layout || this.layingOut) && this.css !== this.laidOutCss) {
      this.layOutPreview();
    }
  }

  /** Lays the book out for the preview, with its current CSS. Only one layout
   * runs at a time. A call made while a layout is running causes one more
   * layout when that one finishes, so the final layout uses the book and CSS
   * of the latest call. */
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
      this.show(`Couldn't lay out the preview: ${error.message}`, true);
      return;
    }
    this.showChapter(this.place);
    this.refreshChapters();
  }

  /** Goes to `place` (`{ chapter, fragment, scroll, found }`), one of the
   * library's steps. If the place is in the chapter shown, the chapter is not
   * opened again. */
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

  /** Opens a place in the book as a new step: `chapter`, and the `fragment`
   * in it that a link leads to. */
  navigate(chapter, fragment = null) {
    this.steps.navigate({ book: this.id, chapter, fragment });
  }

  /** Scrolls the chapter shown to `place`. It uses the reader's saved scroll
   * position, otherwise the link's fragment, otherwise the search match,
   * otherwise the top. */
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

  /** Shows the selected chapter in the preview, as the EPUB will show it, at
   * `place`. Each chapter gets a new frame, so the frame adds no entry of its
   * own to the tab's history. */
  showChapter(place = {}) {
    const path = this.layout?.sections.find((s) => s.display_order === this.selected)?.path;
    if (!path) {
      this.preview.srcdoc = '';
      this.readFill.style.width = '0';
      return;
    }
    const page = new DOMParser().parseFromString(this.layout.chapters[path], 'text/html');
    // The chapter's stylesheets and images are files of the package.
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
    const frame = h('iframe.preview', { title: 'Preview of the chapter' });
    frame.style.colorScheme = this.tools.colorScheme;
    frame.onload = () => this.previewLoaded(frame, path, place);
    frame.srcdoc = `<!doctype html>${page.documentElement.outerHTML}`;
    this.preview.replaceWith(frame);
    this.preview = frame;
  }

  /** Sets up the chapter shown, at its place. A link to a place in the chapter
   * goes to that place, a link to another chapter opens that chapter, and a
   * link to the web opens a tab. Each of these is a step. The reader's scroll
   * position is stored with the step. */
  previewLoaded(frame, path, place) {
    if (frame !== this.preview) {
      return;
    }
    const document = frame.contentDocument;
    const found = place.found ? markFound(document, place.found) : null;
    this.scrollTo(place, found);
    this.speech.shown(document, this.selected);
    // The chapter grows as its images load and as the reading tools restyle it.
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
    // A click in the frame closes anything that is open over it. A right-click
    // opens the book's menu there, unless text is selected or the target is a
    // link or an image: the browser's own menu copies or saves those.
    // On macOS a right-click first selects the word under it, so the selection
    // is checked as it was before the button went down.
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
      // The page's URL is the library's, so a link is never followed in the frame.
      event.preventDefault();
      // A link to the web opens in a tab. A link with any other scheme opens
      // nothing.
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

  /** Updates the reading progress of the chapter shown: the scrolled distance
   * as a fraction of the scrollable distance. At the top it is zero,
   * regardless of how much of the chapter is in view. */
  refreshProgress() {
    const page = this.preview.contentDocument?.scrollingElement;
    const scrolls = page ? page.scrollHeight - page.clientHeight : 0;
    const read = scrolls > 0 ? Math.min(1, page.scrollTop / scrolls) : 0;
    this.readFill.style.width = `${read * 100}%`;
    this.readTrack.setAttribute('aria-valuenow', String(Math.round(read * 100)));
  }

  /** Applies the reading tools' settings to the chapter shown, keeping the
   * reader's position. */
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

  /** Called when Speak has read the chapter to its end. Opens the next
   * chapter, which is read once it is shown. Returns false at the end of the
   * book. */
  speakNext() {
    const rows = this.flatChapters();
    const next = rows[rows.findIndex(({ chapter }) => chapter.display_order === this.selected) + 1]?.chapter;
    if (next) {
      this.navigate(next.display_order);
    }
    return Boolean(next);
  }

  /** Opens the book's menu at the point `at`. */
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
    this.preview = h('iframe.preview', { title: 'Preview of the chapter' });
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

  /** Builds the toolbar over the book: the library's toggle while the library
   * is collapsed, Back and Forward through the reading steps, and Refetch;
   * the book's name in the middle, which a double-click renames; Speak and
   * Reading Tools; and Settings. */
  buildToolbar() {
    const group = (...buttons) => h('div.tool-group', ...buttons);
    this.backButton = toolButton({ name: 'Back', icon: ICONS.back, title: 'Back to what you read before (Alt+←)', onclick: () => history.back() });
    this.forwardButton = toolButton({ name: 'Forward', icon: ICONS.forward, title: 'Forward again (Alt+→)', onclick: () => history.forward() });
    this.settingsButton = markingUpdates(toolButton({
      name: 'Settings', icon: ICONS.settings, title: SETTINGS_TITLE, onclick: () => openSettings({ pane: 'sources', sites: sitesOf(this.state.books) }),
    }));
    this.toolsButton = toolButton({
      name: 'Reading Tools', icon: ICONS.text, title: 'Reading Tools: theme, font, width and text size of the preview',
      'aria-controls': this.tools.element.id,
      onclick: () => this.tools.toggle(),
    });
    this.speakButton = toolButton({
      name: 'Speak', icon: ICONS.speak, title: 'Speak: read the chapter aloud, from where you are',
      onclick: () => (this.speech.open ? this.speech.stop() : this.speech.start(this.preview.contentDocument, this.selected)),
    });
    this.refetchButton = toolButton({ name: 'Refetch', icon: ICONS.refetch, onclick: () => this.ask('refetch', {}, 'Couldn\'t fetch again') });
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

  /** Builds the footer under the preview. It has a button for the previous
   * chapter and one for the next. Between them is the chapters button, which
   * shows the current chapter and its position among the book's chapters, and
   * opens the chapter list over it. A line along the top of the footer shows
   * how far the current chapter has been read. */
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
    this.readTrack = h('div.read-track', { role: 'progressbar', 'aria-label': 'How far the chapter is read', 'aria-valuemin': '0', 'aria-valuemax': '100' }, this.readFill);
    this.foot = h('nav.chapter-foot', { 'aria-label': 'The chapters' },
      this.readTrack,
      this.previous.button,
      h('div.foot-middle', h('div.contents-anchor', h('div.tool-group', this.chaptersButton), this.contents), this.placeLabel),
      this.next.button);
  }

  /** Updates the footer to the chapter shown: the chapters button, the
   * position beside it, and the previous and next chapter buttons. */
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

  /** Opens the chapter list over its button, scrolled to the chapter shown. */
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

  /** Returns a function that dismisses a status line until its text changes,
   * or null if the line is already dismissed. `key` identifies the line by
   * its text. */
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
    // A fetch in progress is shown in the library's status area. Its result is
    // shown here.
    if (refetch) {
      const fetch = refetch.fetch;
      const outcome = (kind, text) => {
        const dismiss = this.dismissable(`${fetch.id}:${fetch.state}`);
        return dismiss ? statusLine(kind, [text], { dismiss }) : null;
      };
      const state = refetch.finding ? 'finding' : fetch.state;
      if (state === 'cancelled') {
        lines.push(outcome('meta', refetch.first ? 'Cancelled: the book has what was read, the rest missing' : 'Cancelled: the book is as it was'));
      } else if (state === 'failed') {
        lines.push(outcome('error', `Couldn't fetch${refetch.first ? '' : ' again'}: ${fetch.reason}`));
      } else if (state === 'done' && !refetch.first && !(refetch.onlyMissing && missingText(summary.missing))) {
        lines.push(outcome('ok', refetch.onlyMissing ? 'Fetched what was missing' : 'Fetched again from the source'));
      }
      const dismissFailures = this.dismissable(`${fetch.id}:failures:${fetch.failures.length}`);
      if (fetch.failures.length && dismissFailures) {
        lines.push(statusLine('warning', [`${fetch.failures.length} could not be downloaded`], {
          title: fetch.failures.slice(0, 20).join('\n'), dismiss: dismissFailures,
        }));
      }
    }
    // What the last fetch could not get for a temporary reason, with a way to
    // fetch only that.
    const missing = missingText(summary.missing);
    const dismissMissing = this.dismissable(`missing:${missing}`);
    if (missing && !refetch?.isWorking && dismissMissing) {
      lines.push(statusLine('warning', [
        `⚠ ${missing}`,
        h('button.small', { onclick: () => this.ask('retryMissing', {}, 'Couldn\'t fetch what was missing'), title: 'Fetch only what didn\'t download, in its place' }, 'Retry Missing'),
      ], { title: summary.missing.slice(0, 20).map((m) => `${m.address}: ${m.reason}`).join('\n'), dismiss: dismissMissing }));
    }
    // The pages the source lists that the book does not have yet, with a way to
    // fetch them.
    const newPages = newPagesOf(summary, this.preferences());
    const dismissNew = this.dismissable(`new:${newPages.join('\n')}`);
    if (newPages.length && !refetch?.isWorking && dismissNew) {
      lines.push(statusLine('new-pages', [
        `${count(newPages.length, 'new page')} at ${siteOf(summary)}`,
        h('button.small.primary', { onclick: () => this.ask('refetch', {}, 'Couldn\'t fetch again'), title: newPages.slice(0, 10).join('\n') },
          newPages.length === 1 ? 'Fetch It' : 'Fetch Them'),
      ], { dismiss: dismissNew }));
    }
    fill(this.statusLines, lines);

    this.refetchButton.disabled = !source || Boolean(refetch?.isWorking);
    this.refetchButton.title = source
      ? `Refetch: fetch the book again from ${source.address}. Its table of contents is found again, so new pages come in. Pages you unchecked stay out, and the title and author stay.`
      : 'This book doesn\'t say where its pages came from. Fetch it again from New Book.';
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

  /** Returns the reason the page of `chapter` could not be read, if it could
   * not. Returns `pending` while the book's fetch has not read it yet. */
  failureOf(chapter) {
    const missing = this.summary?.missing.find((item) => item.kind === 'page' && item.address === chapter.source_url);
    const fetch = this.refetch?.isWorking ? this.refetch.fetch : null;
    if (missing && fetch && !fetch.failedPages.includes(missing.address)) {
      return { ...missing, pending: true };
    }
    return missing ?? null;
  }

  /** Updates the chapter list. Each chapter is nested under its parent. The
   * chapter shown is marked, and a page that could not be read is marked with
   * the reason. */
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
          title: failure?.pending ? `Not read yet\n${chapter.source_url}`
            : failure ? `Couldn't be read: ${failure.reason}\n${chapter.source_url}` : chapter.source_url,
          onclick: () => this.select(chapter.display_order),
          oncontextmenu: (event) => this.chapterMenu(event, chapter),
        }, failure?.pending ? h('span.pending-mark', { 'aria-label': 'Not read yet' }, '…')
          : failure ? h('span.failed-mark', { 'aria-label': 'Couldn\'t be read' }, '⚠') : null, chapter.title);
      })
      : h('p.hint', {}, 'No chapters'));
  }

  /** Opens a chapter's menu, which has the page the chapter was read from. */
  chapterMenu(event, chapter) {
    if (!chapter.source_url) {
      return;
    }
    event.preventDefault();
    menu.open([
      { label: 'Open the Original Page', act: () => chrome.tabs.create({ url: chapter.source_url }) },
      { label: 'Copy the Original Address', act: () => navigator.clipboard.writeText(chapter.source_url) },
    ], { name: 'Chapter', x: event.clientX, y: event.clientY });
  }
}
