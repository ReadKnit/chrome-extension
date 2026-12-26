import { ChapterPager } from './chapter-pager.js';
import { ChapterFlow } from './chapter-flow.js';
import { rememberPage, resumePlace } from './reading-history.js';
import { ReaderNavigation } from './navigation.js';
import { readerTour, closeTour } from './tour.js';
import { SETTINGS_TITLE, markingUpdates } from './settings-notices.js';
import { h, fill, count } from './dom.js';
import { chaptersIn, missingText, searchWords } from './books.js';
import { engine, engineApart } from './messages.js';
import { enhanceChapter } from './reader.js';
import { HeadingRail } from './heading-rail.js';
import { ReadingTools } from './reading-tools.js';
import { SPEAKING_CSS, Speech } from './speech.js';
import documents from './reader-assets/document.js';
import typography from './reader-assets/reader.js';
import { openSettings } from './settings.js';
import { cssOf, newPagesOf, setBookPreferences, siteOf } from './preferences.js';
import { menu } from './menu.js';
import { ICONS, toolButton } from './icons.js';

export function statusLine(kind, content, { title = null, dismiss = null } = {}) {
  return h(`p.${kind}`, { title },
    ...content,
    dismiss ? h('button.dismiss', { type: 'button', title: 'Dismiss', 'aria-label': 'Dismiss', innerHTML: ICONS.dismiss, onclick: dismiss }) : null);
}

const BYLINE_CSS = `.readknit-byline { display: flex; flex-wrap: wrap; align-items: center; margin: 0.5em 0 1.4em; font-size: 0.8em; line-height: 1.6; opacity: 0.72; }
.readknit-byline > span { display: inline-flex; align-items: center; gap: 0.4em; white-space: nowrap; }
.readknit-byline > span + span::before { content: "·"; margin: 0 0.3em 0 0.7em; font-weight: 700; }
.readknit-byline svg { flex: none; width: 1.05em; height: 1.05em; }`;

const WORDS_A_MINUTE = 238;
const SCROLL_THRESHOLD = 12;

function setByline(root, { author, source, published }, lang) {
  let words = 0;
  for (const part of new Intl.Segmenter(lang || undefined, { granularity: 'word' }).segment(root.textContent)) {
    if (part.isWordLike) words++;
  }
  const entry = (icon, ...content) => h('span', { innerHTML: icon }, ...content);
  const date = published?.date ? h('time', { dateTime: published.date }, published.text) : published?.text;
  root.firstElementChild.after(h('div.readknit-byline',
    author && entry(ICONS.author, `by ${author}`),
    published && entry(ICONS.day, h('span.published', 'Published ', date)),
    entry(ICONS.watch, `${Math.max(1, Math.round(words / WORDS_A_MINUTE))} min read`),
    source && entry(ICONS.link, h('a', { href: source, title: source }, 'Source'))));
}

const FOUND_CSS = 'mark.readknit-found { background: rgb(250 204 21 / 0.45); color: inherit; border-radius: 2px; }';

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
  constructor(id, state, { toggle = null, tasks = null, place = null, steps, preferences, bookMenu, rename }) {
    this.id = id;
    this.tasks = tasks;
    this.rename = rename;
    this.state = state;
    this.preferences = preferences;
    this.bookMenu = bookMenu;
    this.toggle = toggle;
    this.chapters = [];
    this.navigation = new ReaderNavigation(id, place, steps);
    this.outlineRequest = 0;
    this.tools = new ReadingTools(() => this.applyReading());
    this.listening = new AbortController();
    this.speech = new Speech({
      lang: state.books.find((book) => book.id === id)?.lang_code,
      next: () => this.nextChapter(),
      changed: () => this.updateSpeakButton(),
    });
    this.message = '';
    this.messageIsError = false;
    this.dismissed = new Set();
    this.build();
    this.headings = new HeadingRail({
      contents: this.contents, reader: this.reader, chapterHint: this.chapterHint, chapterRows: this.chapterRows,
      signal: this.listening.signal,
      navigation: this.navigation,
      exiting: () => Boolean(this.railExit),
      center: () => { if (!this.browsingRail) this.centerChapter(); },
      hint: (...args) => this.showChapterHint(...args),
      select: (order, index) => this.select(order, index),
    });
    this.ready = this.load();
  }

  get chapterIndex() {
    return this.chapters.findIndex(({ chapter }) => chapter.display_order === this.selected);
  }

  async ask(command, details, couldnt) {
    try {
      await engine(command, { id: this.id, ...details });
    } catch (error) {
      this.show(`${couldnt}: ${error.message}`, true);
    }
  }

  releaseChapters() {
    clearTimeout(this.saveTimer);
    this.flow?.close();
    this.flow = null;
    this.pendingChapter?.imageUrls.forEach(url => URL.revokeObjectURL(url));
    this.pendingChapter = null;
  }

  close() {
    closeTour('reader');
    this.flushScroll();
    this.headings.reset();
    this.releaseChapters();
    this.speech.stop();
    this.listening.abort();
  }

  get selected() {
    return this.navigation.selected;
  }

  get summary() {
    return this.state.books.find((book) => book.id === this.id);
  }

  get refetch() {
    return this.state.refetches[this.id];
  }

  update(state) {
    const previous = this.refetch?.fetch;
    this.state = state;
    if (!this.summary) {
      return;
    }
    const fetch = this.refetch?.fetch;
    if (fetch?.state === 'done' && previous?.state !== 'done') {
      this.load({ first: this.refetch.first });
    } else if (fetch?.readSoFar && (fetch.id !== previous?.id || fetch.readSoFar !== previous?.readSoFar)) {
      this.load({ live: true });
    }
    this.refreshHeader();
  }

  show(message, isError = false) {
    this.message = message;
    this.messageIsError = isError;
    this.refreshHeader();
  }

  async load({ live = false, first = false } = {}) {
    try {
      const request = ++this.outlineRequest;
      const outline = await engine('outline', { id: this.id });
      if (request !== this.outlineRequest || this.listening.signal.aborted) return;
      this.chapters = [...chaptersIn(outline.sections)];
      if (!this.navigation.shown && !this.navigation.loading) {
        this.navigation.place = resumePlace(this.id, this.chapters, this.navigation.place);
      }
      this.links = new documents.Links({
        sections: this.chapters.map(({ chapter }) => ({ attribution: { source: chapter.source_url }, sections: [] })),
      }, (order) => String(order));
      const selectedRow = this.chapters.find(({ chapter }) => chapter.display_order === this.selected)?.chapter
        ?? this.chapters[0]?.chapter;
      const action = this.navigation.refresh(selectedRow?.display_order ?? null,
        Boolean(selectedRow && !this.failureOf(selectedRow)), { live, first });
      if (action === 'reload') this.headings.reset();
      this.refreshChapters();
      if (action !== 'reload') {
        if (action === 'keep') {
          // Referenced pages join the outline after the initial chapter snapshots.
          if (first) this.localizeLinks(this.flow.active.root, this.selected);
          this.headings.render();
          this.refreshProgress();
        }
        return;
      }
      await this.showChapter(this.flow?.offset);
    } catch (error) {
      this.show(`Couldn't open book: ${error.message}`, true);
    }
  }

  get css() {
    return cssOf(this.summary, this.preferences());
  }

  preferencesChanged() {
    this.refreshHeader();
    const style = this.preview.contentDocument?.getElementById('readknit-custom');
    if (style && this.summary) style.textContent = this.css;
  }

  go(place) {
    this.flushScroll();
    place = resumePlace(this.id, this.chapters, place);
    if (this.navigation.go(place, this.chapters[0]?.chapter.display_order ?? null)) {
      this.scrollTo(this.navigation.place, this.flow.active.root.querySelector('mark.readknit-found'));
    } else {
      this.refreshPlace();
      this.showChapter();
    }
    this.refreshHeader();
  }

  navigate(chapter, fragment = null, heading = null) {
    this.navigation.navigate(chapter, fragment, heading, this.flow?.offset);
  }

  scrollTo(place, found = null) {
    const { scroll = null, fragment = null, heading = null } = place;
    const document = this.preview.contentDocument;
    const window = this.preview.contentWindow;
    if (!document || !window || !this.flow) {
      return;
    }
    const flow = this.flow;
    flow.jumping = false;
    const root = flow.active.root;
    const top = window.scrollY + root.getBoundingClientRect().top;
    if (scroll !== null) {
      window.scrollTo(0, top + scroll);
    } else if (heading != null && this.headings.targets[heading]) {
      this.headings.targets[heading].scrollIntoView({ block: 'start' });
      this.headings.track();
    } else {
      const target = fragment ? root.querySelector(`#${CSS.escape(fragment)}, [name="${CSS.escape(fragment)}"]`) : found;
      if (target) target.scrollIntoView({ block: fragment ? 'start' : 'center' });
      else window.scrollTo(0, top);
    }
    this.savePosition();
    // Chrome clamps a deep link near the bottom until the next chapter
    // supplies enough space. Finish the jump only if the reader hasn't moved.
    const y = window.scrollY;
    const location = this.navigation.place;
    if (y + window.innerHeight >= document.documentElement.scrollHeight - 1) {
      this.extendFlow(false)?.then(page => {
        if (page && this.flow === flow && location === this.navigation.place && Math.abs(y - window.scrollY) <= 2) {
          this.scrollTo(place, found);
        }
      });
    }
  }

  localizeLinks(root, order) {
    for (const link of root.querySelectorAll('a[href]:not(.readknit-byline a)')) {
      const href = link.getAttribute('href');
      const local = this.links.localize(href, String(order));
      if (href !== local) link.setAttribute('href', local);
    }
  }

  async showChapter(scroll) {
    const request = this.navigation.begin(scroll);
    if (!request) return;
    if (!this.navigation.current) {
      this.header.classList.remove('scroll-hide');
      this.header.classList.add('scroll-reveal');
    }
    try {
      const chapter = await engineApart('chapter', { id: this.id, order: request.chapter });
      if (this.listening.signal.aborted || !this.navigation.replaceFrame(request)) {
        for (const url of chapter.imageUrls) URL.revokeObjectURL(url);
        return;
      }
      this.releaseChapters();
      this.pendingChapter = chapter;
      const frame = h('iframe.preview', { title: 'Chapter preview' });
      frame.style.colorScheme = this.tools.colorScheme;
      frame.onload = () => {
        frame.onload = null;
        if (frame !== this.preview || this.listening.signal.aborted) return;
        this.previewLoaded(frame, chapter, request);
      };
      frame.srcdoc = `<!doctype html><html><head>
        <link rel="stylesheet" href="${chrome.runtime.getURL('reader-assets/Temml-Local.css')}">
        <link rel="stylesheet" href="${chrome.runtime.getURL('reader.css')}">
        </head><body><div class="rk-chapter"><h1 class="title_head"></h1>${chapter.body}</div></body></html>`;
      this.preview.replaceWith(frame);
      this.preview = frame;
    } catch (error) {
      if (this.navigation.finish(request)) {
        this.show(`Couldn't open chapter: ${error.message}`, true);
      }
    }
  }

  renderPage(document, chapter, index, root = null) {
    const order = this.chapters[index].chapter.display_order;
    if (!root) {
      root = document.createElement('div');
      root.className = 'rk-chapter';
      root.innerHTML = '<h1 class="title_head"></h1>' + chapter.body;
    }
    root.dataset.order = order;
    root.firstElementChild.textContent = chapter.title;
    this.localizeLinks(root, order);
    const failure = this.failureOf({ source_url: chapter.source });
    if (failure) {
      root.append(h('div.failed_page', h('b', "This page couldn't be read."), ' ', failure.reason));
    } else if (!chapter.body) {
      root.append(h('div', 'This page is blank.'));
    }
    setByline(root, chapter, this.summary?.lang_code);
    const players = (chapter.media ?? []).map(({ url, video }) => h(video ? 'video' : 'audio', {
      controls: true, preload: 'metadata', src: url, style: { width: '100%', maxHeight: '70vh' },
    }));
    if (chapter.missingMedia) players.push(h('p', 'This previously saved recording is unavailable.'));
    root.querySelector('.readknit-byline').after(...players);
    const disconnect = enhanceChapter(document, root);
    const { imageUrls, headings } = chapter;
    return {
      root, order, index, headings,
      state: { ready: !failure && Boolean(chapter.body), pendingImages: Boolean(chapter.hasPendingImages) },
      release() {
        disconnect();
        root.remove();
        for (const url of imageUrls) URL.revokeObjectURL(url);
      },
    };
  }

  activate(page) {
    this.flow.active.root.removeAttribute('aria-current');
    this.flow.active = page;
    page.root.setAttribute('aria-current', 'page');
    this.navigation.show(page.order, page.state);
    Object.assign(this.preview.dataset, { chapter: page.order, ...page.state });
    this.refreshPlace();
    this.headings.loaded(page.order, page.headings, page.root);
  }

  previewLoaded(frame, chapter, request) {
    if (request !== this.navigation.loading) return;
    const document = frame.contentDocument;
    document.head.prepend(h('style', { textContent: typography }));
    document.head.append(
      h('style', { id: 'readknit-custom', textContent: this.css }),
      h('style', { id: 'readknit-reading', textContent: this.readingCss }),
      h('style', { textContent: `${FOUND_CSS}\n${SPEAKING_CSS}\n${BYLINE_CSS}` }));
    const first = this.renderPage(document, chapter, this.chapterIndex, document.body.firstElementChild);
    this.pendingChapter = null;
    this.navigation.finish(request, first.state);
    this.flow = new ChapterFlow(first, {
      load: index => {
        const row = this.chapters[index]?.chapter;
        if (row) return engineApart('chapter', { id: this.id, order: row.display_order });
      },
      render: (chapter, index) => this.renderPage(document, chapter, index),
    });
    const found = request.found ? markFound(document, request.found) : null;
    this.activate(first);
    this.scrollTo(request, found);
    this.refreshProgress();
    this.speech.shown(first.root, this.selected);
    readerTour(this);
    // Pointer events in the chapter do not bubble to the surrounding reader.
    document.addEventListener('pointermove', (event) => {
      if (!this.chapterHint.hidden || this.hintTimer) this.hideChapterHint();
      this.peekTitleBar(event, frame);
    });
    // Prepare the previous chapter before the first wheel gesture. Chrome's
    // native scroll distance can differ from the reported wheel delta.
    document.documentElement.addEventListener('pointerenter', () => {
      if (frame.contentWindow.scrollY === 0) this.extendFlow(true);
    });
    frame.contentWindow.addEventListener('wheel', event => {
      // A short chapter or a scroll at the bottom won't fire a scroll event.
      this.pager.reveal();
      if (event.deltaY < 0 && !event.ctrlKey && !event.target.closest?.('pre, audio, video')) {
        const view = frame.contentWindow;
        const atTop = view.scrollY === 0 && this.flow?.pages[0].index > 0;
        const place = this.navigation.place;
        const loading = this.extendFlow(true);
        if (atTop && loading && event.cancelable) event.preventDefault();
        loading?.then(page => {
          // A direct link can open in the middle of a book. Preserve the
          // first wheel movement even if there was no content above it yet.
          if (page && atTop && place === this.navigation.place && frame === this.preview) {
            view.scrollBy(0, event.deltaY);
          }
        });
      }
      this.navigation.place.heading = null;
      menu.close();
    }, { passive: false });
    this.pager.watchPointer(document);
    this.navigation.steps.watchShortcuts(document);
    this.followTitleBarScroll(frame);
    new frame.contentWindow.ResizeObserver(() => this.refreshProgress()).observe(document.documentElement);
    // Rewrapping the previous chapter can move a newly opened title by
    // several screens. Keep that title in place as the reader is resized.
    const flow = this.flow;
    const titlePosition = () => Math.abs(flow.offset) < 2 ? flow.view.scrollY : null;
    let titleY = titlePosition();
    frame.contentWindow.addEventListener('resize', () => {
      // A scroll can already have moved the viewport before its event arrives.
      if (flow === this.flow && (flow.view.scrollY === titleY || flow.jumping)) {
        flow.view.scrollBy({ top: -flow.offset, behavior: 'instant' });
        titleY = titlePosition();
      }
    });
    document.addEventListener('touchstart', () => this.extendFlow(true), { passive: true });
    frame.contentWindow.addEventListener('scrollend', () => {
      if (frame !== this.preview || !this.flow) return;
      const jumped = this.flow.jumping;
      this.flow.jumping = false;
      this.flow.trim();
      this.followScroll();
      if (jumped) this.savePosition();
      this.refreshProgress();
    });
    document.addEventListener('keydown', (event) => {
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) this.extendFlow(true);
      this.pager.shortcut(event);
      if (event.key === 'Escape') {
        menu.close();
        this.closeContents();
        this.tools.element.hidePopover();
        this.speech.menu.hidePopover();
      }
    });
    frame.contentWindow.addEventListener('scroll', () => {
      if (frame !== this.preview || !this.flow) return;
      this.pager.reveal();
      this.followScroll();
      titleY = titlePosition();
      this.refreshProgress();
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => this.savePosition(), 200);
    });
    let chosen = false;
    document.addEventListener('mousedown', () => {
      this.tools.element.hidePopover();
      this.speech.menu.hidePopover();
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
      event.preventDefault();
      if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
        if (/^https?:/i.test(href)) {
          chrome.tabs.create({ url: href });
        }
        return;
      }
      const [file, hash = ''] = href.split('#');
      const order = file ? Number(file) : Number(link.closest('.rk-chapter').dataset.order);
      if (this.chapters.some(({ chapter }) => chapter.display_order === order)) {
        this.navigate(order, hash ? decodeURIComponent(hash) : null);
      }
    });
  }

  flushScroll(updateHistory = false) {
    if (this.saveTimer) this.savePosition(updateHistory);
  }

  savePosition(updateHistory = true) {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const flow = this.flow;
    if (!flow || flow.jumping || this.navigation.loading || !this.navigation.current || !this.summary) return;
    const scroll = flow.offset;
    if (updateHistory) this.navigation.steps.keepScroll(scroll);
    if (flow.active.state.ready) {
      const percent = Math.floor(this.bookProgress * 100);
      rememberPage(this.id, this.chapters[flow.active.index].chapter, scroll, percent);
      this.navigation.steps.showReading(this.id, percent);
    }
  }

  followScroll() {
    const flow = this.flow;
    if (flow.jumping || this.navigation.loading) return;
    const page = flow.reading();
    if (page === flow.active) return;
    const place = { book: this.id, chapter: page.order };
    this.navigation.go(place);
    this.activate(page);
    this.navigation.steps.followChapter({ ...place, scroll: flow.offset });
    this.savePosition(false);
    this.speech.shown(page.root, page.order, { scroll: false });
  }

  async turnChapter(order) {
    const flow = this.flow;
    if (!this.continuous || !flow || this.navigation.loading || this.refetch?.isWorking) {
      this.select(order);
      return;
    }
    const from = flow.active;
    let page = flow.pages.find(item => item.order === order);
    if (!page) {
      try {
        page = await flow.extend(order === this.chapters[from.index - 1]?.chapter.display_order);
      } catch {
        // The ordinary load path retries and reports the error if necessary.
      }
    }
    if (flow !== this.flow || from !== flow.active || this.navigation.loading) return;
    if (page?.order !== order) return this.select(order);
    this.dismissSelection();
    this.flushScroll();
    this.navigation.turn(order, flow.offset);
    this.activate(page);
    flow.jump(page);
    this.speech.shown(page.root, page.order, { scroll: false });
    this.savePosition();
    this.refreshHeader();
    this.refreshProgress();
  }

  extendFlow(backward) {
    const flow = this.flow;
    if (!this.continuous || !flow || flow.jumping || this.navigation.loading || this.refetch?.isWorking ||
        !flow.nearEdge(backward) || flow.pending.size) return;
    return flow.extend(backward).catch(() => {
      // An explicit chapter jump can retry a failed preload.
    });
  }

  get bookProgress() {
    return (this.flow.active.index + this.flow.progress) / this.chapters.length;
  }

  refreshProgress() {
    if (!this.flow) return;
    this.headings.track();
    this.extendFlow(false);
    const read = this.bookProgress;
    const percent = Math.floor(read * 100);
    this.readFill.style.width = `${read * 100}%`;
    if (this.readTrack.ariaValueNow !== String(percent)) {
      this.readTrack.ariaValueNow = String(percent);
      this.pager.percent.textContent = `${percent}%`;
    }
  }

  get readingCss() {
    // Leave room for the revealed bar without shifting the heading on scroll.
    const clearance = (this.toolbar.offsetHeight + 12) / this.tools.settings.size;
    return this.tools.css + `\n@media (hover: hover) and (pointer: fine) {
      html { scroll-padding-top: ${clearance}px; }
      h1.title_head { margin-top: max(1.2em, ${clearance}px); }
    }`;
  }

  applyReading() {
    const continuous = this.tools.settings.mode === 'continuous';
    if (this.continuous !== continuous) {
      this.continuous = continuous;
      this.continuousButton.setAttribute('aria-pressed', String(continuous));
      this.singleButton.setAttribute('aria-pressed', String(!continuous));
      if (this.flow) {
        if (!continuous) this.flow.keepActive();
        this.refreshProgress();
      }
    }
    this.preview.style.colorScheme = this.tools.colorScheme;
    const style = this.preview.contentDocument?.getElementById('readknit-reading');
    if (style) {
      style.textContent = this.readingCss;
    }
  }

  select(display_order, heading = null) {
    this.dismissSelection();
    this.navigate(display_order, null, heading);
  }

  get nextRow() {
    const index = this.chapterIndex;
    return index < 0 ? null : this.chapters[index + 1]?.chapter;
  }

  nextChapter() {
    const next = this.nextRow;
    if (next) {
      this.turnChapter(next.display_order);
    }
    return Boolean(next);
  }

  openMenu(at) {
    menu.open(this.bookMenu(), { name: 'Book', ...at });
  }


  build() {
    this.statusLines = h('div.status-lines', { role: 'status' });
    this.buildToolbar();
    this.readFill = h('div.read-fill');
    this.readTrack = h('div.read-track', { role: 'progressbar', 'aria-label': 'Book reading progress', 'aria-valuemin': '0', 'aria-valuemax': '100' }, this.readFill);
    // Create the browsing context only once, when the chapter HTML is ready.
    this.preview = h('div', { style: { flex: '1' } });
    this.reader = h('div.reader-stage', this.preview, this.readTrack);
    this.buildRail();
    this.pager = new ChapterPager(this.reader, order => this.turnChapter(order), this.listening.signal);
    this.applyReading();
    this.header = h('header.book-header.scroll-reveal', this.toolbar, this.tools.element, this.speech.menu, this.speech.status, this.tasks, this.statusLines);
    this.element = h('section.book', this.header,
      h('div.book-body', h('div.preview-area', this.reader)));
    const { signal } = this.listening;
    this.element.addEventListener('pointermove', (event) => this.peekTitleBar(event));
    this.element.addEventListener('pointerleave', () => this.header.classList.remove('reveal'));
    window.addEventListener('blur', () => this.header.classList.remove('reveal'), { signal });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.saveTimer) this.savePosition();
    }, { signal });
    window.addEventListener('pagehide', event => {
      this.flushScroll();
      if (!event.persisted) this.releaseChapters();
    }, { signal });
    document.addEventListener('mousedown', (event) => {
      if (!this.contents.contains(event.target) && !menu.element.contains(event.target) && !event.target.closest('.tour')) {
        this.closeContents();
      }
    }, { signal });
    document.addEventListener('keydown', (event) => event.key === 'Escape' && !menu.isOpen && this.closeContents(), { signal });
    this.refreshHeader();
  }

  followTitleBarScroll(frame) {
    const view = frame.contentWindow;
    const header = this.header;
    let previous = view.scrollY;
    let distance = 0;
    let manualUntil = 0;
    let scrollingUp;
    const reveal = (show) => {
      header.classList.toggle('scroll-reveal', show);
      header.classList.toggle('scroll-hide', !show && !header.classList.contains('reveal'));
      distance = 0;
    };
    // A gesture at a scroll boundary may never fire scrollend. Expire that input
    // so a later jump from speech or navigation cannot inherit it.
    const begin = (up) => {
      scrollingUp = up;
      if (up && view.scrollY <= 0) {
        manualUntil = 0;
        reveal(true);
        return;
      }
      manualUntil = performance.now() + 200;
    };
    view.addEventListener('wheel', (event) => {
      if (!event.deltaY || event.ctrlKey) return;
      // A chapter that fits on screen never emits a scroll event.
      if (event.deltaY > 0 && view.document.documentElement.scrollHeight <= view.innerHeight) {
        if (event.target.closest?.('pre, audio, video')) return;
        if (performance.now() > manualUntil) distance = 0;
        distance += event.deltaY;
        if (distance >= SCROLL_THRESHOLD) reveal(false);
      }
      begin(event.deltaY < 0);
    }, { passive: true });
    view.addEventListener('keydown', (event) => {
      if (event.defaultPrevented) return;
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) begin(true);
      if (['ArrowDown', 'PageDown', 'End'].includes(event.key)) begin(false);
      if (event.key === ' ') begin(event.shiftKey);
    });
    view.addEventListener('pointerdown', (event) => {
      if (event.clientX >= frame.contentDocument.documentElement.clientWidth) begin();
    });
    view.addEventListener('scrollend', () => { manualUntil = 0; });
    view.addEventListener('scroll', () => {
      const y = Math.max(0, view.scrollY);
      const delta = y - previous;
      previous = y;
      if (performance.now() > manualUntil) {
        distance = 0;
        return;
      }
      manualUntil = performance.now() + 200;
      // Overscroll can bounce back against the gesture. Don't count that as a reversal.
      if (scrollingUp !== undefined && scrollingUp !== (delta < 0)) return;
      if (delta * distance < 0) distance = 0;
      distance += delta;
      if (y > 0 && Math.abs(distance) < SCROLL_THRESHOLD) return;
      reveal(y === 0 || distance < 0);
    });
  }

  peekTitleBar(event, frame) {
    const header = this.header;
    if (event.buttons || event.pointerType === 'touch') return;
    const height = this.toolbar.offsetHeight;
    let y = event.clientY;
    if (y < height && frame) y += frame.getBoundingClientRect().top;
    // Let users click a notice without sliding it out from under the pointer.
    if (!frame && y > 6 && event.target.closest('.status-lines')) return;
    if (y < height) header.classList.remove('scroll-hide');
    header.classList.toggle('reveal', y < height);
  }

  anchorPopover(button, panel) {
    // A missing implicit CSS anchor puts a top-layer popover at the viewport origin.
    const position = () => {
      const { right } = button.getBoundingClientRect();
      panel.style.top = `${this.element.getBoundingClientRect().top + this.toolbar.offsetHeight + 1}px`;
      panel.style.setProperty('--button-right', `${window.innerWidth - right}px`);
    };
    const resize = new ResizeObserver(position);
    panel.addEventListener('beforetoggle', (event) => {
      resize.disconnect();
      if (event.newState === 'open') {
        position();
        resize.observe(this.toolbar);
        resize.observe(this.toolbarEnd);
      }
    });
    this.listening.signal.addEventListener('abort', () => resize.disconnect());
  }

  buildToolbar() {
    const group = (...buttons) => h('div.tool-group', ...buttons);
    this.backButton = toolButton({ name: 'Back', icon: ICONS.back, 'aria-keyshortcuts': 'Meta+[', 'data-shortcut': '⌘[', title: 'Back to previous location', onclick: () => history.back() });
    this.forwardButton = toolButton({ name: 'Forward', icon: ICONS.forward, 'aria-keyshortcuts': 'Meta+]', 'data-shortcut': '⌘]', title: 'Forward to next location', onclick: () => history.forward() });
    this.continuousButton = toolButton({
      name: 'Continuous', icon: ICONS.continuous, title: 'Continuous — scroll across chapter breaks',
      onclick: () => this.tools.set('mode', 'continuous'),
    });
    this.singleButton = toolButton({
      name: 'Single page', icon: ICONS.singlePage, title: 'Single page — read one chapter at a time',
      onclick: () => this.tools.set('mode', 'single'),
    });
    this.settingsButton = markingUpdates(toolButton({
      name: 'Settings', icon: ICONS.settings, title: SETTINGS_TITLE, onclick: () => openSettings({ getBooks: () => this.state.books }),
    }));
    this.toolsButton = toolButton({
      name: 'Reading Tools', icon: ICONS.text, title: 'Reading Tools: adjust preview theme, font, width, and text zoom',
      'aria-controls': this.tools.element.id,
      popoverTargetElement: this.tools.element,
    });
    this.speakButton = toolButton({
      name: 'Speak', icon: ICONS.speak, 'aria-pressed': 'false', title: 'Speak: read this chapter aloud from your current position',
      onclick: () => (this.speech.open ? this.speech.stop() : this.speech.start(this.flow?.active.root, this.selected)),
    });
    this.nameLabel = h('div.book-name', { ondblclick: () => this.rename(this.nameLabel) });
    this.toolbarStart = h('div.toolbar-start',
      this.toggle,
      group(this.backButton, this.forwardButton));
    this.modeButtons = h('div.tool-group', { role: 'group', 'aria-label': 'Reading mode' }, this.continuousButton, this.singleButton);
    this.toolbarEnd = h('div.toolbar-end',
      this.modeButtons,
      group(this.speakButton, this.toolsButton),
      group(this.settingsButton));
    this.toolbar = h('div.book-toolbar', { role: 'toolbar', 'aria-label': 'Book' },
      this.toolbarStart, h('div.book-heading', this.nameLabel), this.toolbarEnd);
    this.anchorPopover(this.toolsButton, this.tools.element);
    this.anchorPopover(this.speech.voiceButton, this.speech.menu);
  }

  refreshPlace() {
    const rows = this.chapters;
    const at = this.chapterIndex;
    const previous = this.chapterRows.querySelector('.selected');
    const current = this.chapterRows.querySelectorAll('.chapter')[at];
    if (previous) {
      previous.classList.remove('selected');
      previous.removeAttribute('aria-current');
      previous.tabIndex = -1;
    }
    if (current) {
      current.classList.add('selected');
      current.setAttribute('aria-current', 'page');
      current.tabIndex = 0;
      if (!this.browsingRail) this.centerChapter();
    }
    this.pager.update(rows, at);
    // A stationary pointer won't trigger another pointerenter after navigation.
    this.refreshRailHint();
  }

  buildRail() {
    this.chapterHints = {
      onpointerenter: (event) => this.showChapterHint(event.currentTarget),
      onfocus: (event) => this.showChapterHint(event.currentTarget, { immediate: true }),
    };
    this.chapterRows = h('div.chapter-rows', { id: `chapters-${this.id}` });
    this.chaptersButton = h('button.chapters-button', {
      type: 'button', 'aria-label': 'Chapters', 'aria-expanded': 'false', 'aria-controls': this.chapterRows.id,
      onclick: () => {
        if (this.contents.classList.contains('expanded')) return this.closeContents();
        this.setRailExpanded(true);
        this.chapterRows.querySelector('.selected')?.focus({ preventScroll: true });
      },
    }, h('span.tool-icon', { innerHTML: ICONS.chapters }), h('span.rail-title', 'Table of Contents'));
    this.chapterHint = h('div.chapter-hint', {
      hidden: true,
      onclick: (event) => {
        if (this.chapterHint.classList.contains('show-headings') || event.target.closest('button')) return;
        const row = this.headings.hintRow;
        if (row && this.chapterHint.classList.contains('previewable')) this.headings.preview(row);
      },
      onwheel: () => {
        if (!this.chapterHint.classList.contains('show-headings')) this.hideChapterHint();
      },
    });
    this.contents = h('nav.contents', { 'aria-label': 'Table of Contents', hidden: true },
      this.chaptersButton, this.chapterRows, this.chapterHint);
    this.reader.prepend(this.contents);
    let recenterTimer;
    this.contents.onpointerenter = (event) => {
      if (event.pointerType === 'touch') return;
      clearTimeout(recenterTimer);
      cancelAnimationFrame(this.recenterFrame);
      this.browsingRail = true;
    };
    this.contents.onpointerleave = () => {
      this.hideChapterHint();
      if (!this.browsingRail) return;
      recenterTimer = setTimeout(() => {
        this.browsingRail = false;
        if (!this.contents.classList.contains('expanded')) this.centerChapter({ animate: true });
      }, 500);
    };
    const resize = new ResizeObserver(() => this.centerChapter());
    resize.observe(this.reader);
    this.listening.signal.addEventListener('abort', () => {
      clearTimeout(recenterTimer);
      this.hideChapterHint();
      cancelAnimationFrame(this.recenterFrame);
      resize.disconnect();
    });
    this.chapterRows.onkeydown = (event) => {
      cancelAnimationFrame(this.recenterFrame);
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const rows = [...this.chapterRows.querySelectorAll('.chapter, .rail-heading')].filter(row => row.offsetHeight);
      const at = rows.indexOf(event.target.closest('.rail-toggle')?.previousElementSibling ?? event.target);
      const next = {
        ArrowUp: rows[at - 1], ArrowDown: rows[at + 1],
        Home: rows[0], End: rows[rows.length - 1],
      }[event.key];
      if (next instanceof HTMLButtonElement) {
        event.preventDefault();
        next.focus();
      }
    };
    this.chapterRows.onfocusout = (event) => {
      if (!this.chapterHint.contains(event.relatedTarget)) this.hideChapterHint();
    };
    this.chapterRows.onscroll = () => this.refreshRailHint();
  }

  hideChapterHint() {
    clearTimeout(this.hintTimer);
    this.hintTimer = null;
    this.headings.hintRow = null;
    if (!this.railExit) this.chapterHint.hidden = true;
  }

  refreshRailHint() {
    const button = this.contents.querySelector('button:hover') ?? this.contents.querySelector('button:focus-visible');
    this.showChapterHint(button === this.chaptersButton ? null : button, { immediate: true });
  }

  showChapterHint(row, { immediate = false } = {}) {
    if (this.railExit) return;
    const wait = !immediate && this.chapterHint.hidden;
    this.hideChapterHint();
    if (!row || row.disabled || this.contents.classList.contains('expanded')) return;
    if (wait) {
      this.hintTimer = setTimeout(() => {
        this.hintTimer = null;
        if (row.isConnected && row.matches(':hover')) this.showChapterHint(row, { immediate: true });
      }, 110);
      return;
    }
    this.chapterHint.hidden = false;
    this.headings.hintRow = row.matches('.chapter:not(.failed, .pending)') ? row : null;
    this.chapterHint.classList.remove('show-headings', 'previewable');
    if (this.headings.hintRow) {
      this.headings.read(Number(row.dataset.order)).then(nodes => {
        if (nodes?.length && this.headings.hintRow === row) this.chapterHint.classList.add('previewable');
      }, (error) => {
        if (this.headings.hintRow !== row || this.listening.signal.aborted || error.message === `The library has no document ${this.id}`) return;
        throw error;
      });
    }
    this.chapterHint.style.maxHeight = '';
    this.chapterHint.textContent = row.ariaDescription ?? row.textContent;
    const bounds = row.getBoundingClientRect();
    const edge = this.chapterHint.offsetHeight / 2 + 4;
    const center = Math.max(edge, Math.min(bounds.top + bounds.height / 2, window.innerHeight - edge));
    this.chapterHint.style.top = `${center - this.contents.getBoundingClientRect().top}px`;
  }

  centerChapter({ animate = false } = {}) {
    cancelAnimationFrame(this.recenterFrame);
    const rows = this.chapterRows;
    const targetSelector = this.contents.classList.contains('expanded') ? ':focus' : '.rail-heading[aria-current]';
    const selected = rows.querySelector(targetSelector) || rows.querySelector('.selected');
    if (!selected || !selected.offsetHeight) return;
    const visible = Math.floor(rows.clientHeight / selected.offsetHeight);
    const centered = selected.offsetTop - Math.floor(visible / 2) * selected.offsetHeight;
    const target = Math.max(0, Math.min(centered, rows.scrollHeight - rows.clientHeight));
    const from = rows.scrollTop;
    if (from === target) return;
    if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      rows.scrollTop = target;
      return;
    }
    const start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, Math.max(0, now - start) / 300);
      const eased = t * t * (3 - 2 * t);
      rows.scrollTop = from + (target - from) * eased;
      if (t < 1) this.recenterFrame = requestAnimationFrame(tick);
    };
    this.recenterFrame = requestAnimationFrame(tick);
  }

  setRailExpanded(expanded) {
    this.railExit?.cancel();
    this.railExit = null;
    // Keep the same first chapter even though the spacing changes.
    const rows = this.chapterRows;
    const step = rows.firstElementChild?.offsetHeight;
    const first = step ? rows.scrollTop / step : 0;
    this.hideChapterHint();
    this.contents.classList.toggle('expanded', expanded);
    this.headings.render();
    this.chaptersButton.setAttribute('aria-expanded', String(expanded));
    this.contents.dispatchEvent(new ToggleEvent('toggle', { newState: expanded ? 'open' : 'closed' }));
    if (this.browsingRail && step) rows.scrollTop = first * rows.firstElementChild.offsetHeight;
    else this.centerChapter();
  }

  dismissSelection() {
    const expanded = this.contents.classList.contains('expanded');
    const panel = expanded ? this.contents : this.chapterHint;
    if (panel.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.closeContents();
      return;
    }

    // Keep the outgoing outline intact while the new chapter loads behind it.
    this.railExit?.cancel();
    const exit = panel.animate([
      { opacity: 1, transform: 'translateX(0)' },
      { opacity: 0, transform: 'translateX(-8px)' },
    ], { duration: 170, easing: 'ease-out', fill: 'forwards' });
    this.railExit = exit;
    exit.onfinish = () => {
      if (this.railExit !== exit) return;
      this.closeContents();
      // The panel has already faded. Finish the ordinary fold transitions
      // before the next paint so its background and titles don't flash back.
      if (expanded) {
        for (const animation of panel.getAnimations({ subtree: true })) {
          if (animation instanceof CSSTransition) animation.finish();
        }
      }
    };
  }

  closeContents() {
    this.railExit?.cancel();
    this.railExit = null;
    if (this.contents.classList.contains('expanded')) {
      this.setRailExpanded(false);
      if (this.contents.contains(document.activeElement)) this.chaptersButton.focus({ preventScroll: true });
    } else {
      this.hideChapterHint();
    }
  }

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
    const lines = [];
    if (this.message) {
      lines.push(statusLine(this.messageIsError ? 'error' : 'ok', [this.message], { dismiss: () => this.show('') }));
    }
    const missing = missingText(summary.missing);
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
        lines.push(outcome('error', `Couldn't download book: ${fetch.reason}`));
      } else if (state === 'done' && !refetch.first && !(refetch.onlyMissing && missing)) {
        lines.push(outcome('ok', refetch.onlyMissing ? 'Downloaded missing items.' : 'Downloaded from source.'));
      }
      const dismissFailures = this.dismissable(`${fetch.id}:failures:${fetch.failures.length}`);
      if (refetch.isWorking && fetch.failures.length && dismissFailures) {
        lines.push(statusLine('warning', [`${count(fetch.failures.length, 'item')} couldn't be downloaded`], {
          title: fetch.failures.slice(0, 20).join('\n'), dismiss: dismissFailures,
        }));
      }
    }
    const dismissMissing = this.dismissable(`missing:${missing}`);
    if (missing && !refetch?.isWorking && dismissMissing && !this.preferences().books[this.id]?.hideMissing) {
      lines.push(statusLine('warning', [
        `⚠ ${missing}`,
        h('button.small', { onclick: () => this.ask('retryMissing', {}, 'Couldn\'t retry missing items'), title: 'Retry only the pages and images that failed to download' }, 'Retry Missing'),
        h('button.small', {
          title: 'Hide missing page and image warnings for this book',
          onclick: () => setBookPreferences(this.id, { hideMissing: true }).catch(error => this.show(error.message, true)),
        }, "Don't show again"),
      ], { title: summary.missing.slice(0, 20).map((m) => `${m.address}: ${m.reason}`).join('\n'), dismiss: dismissMissing }));
    }
    const newPages = newPagesOf(summary, this.preferences());
    const dismissNew = this.dismissable(`new:${newPages.join('\n')}`);
    if (newPages.length && !refetch?.isWorking && dismissNew) {
      lines.push(statusLine('new-pages', [
        `${count(newPages.length, 'new page')} found on ${siteOf(summary)}`,
        h('button.small.primary', { onclick: () => this.ask('refetch', {}, 'Couldn\'t download book'), title: newPages.slice(0, 10).join('\n') },
          newPages.length === 1 ? 'Download Page' : 'Download Pages'),
      ], { dismiss: dismissNew }));
    }
    fill(this.statusLines, lines);

    this.nameLabel.textContent = summary.title;
    this.nameLabel.title = `${summary.author ? `${summary.title} — ${summary.author}` : summary.title}\nDouble-click to rename`;
    this.backButton.disabled = !this.navigation.steps.canGoBack;
    this.forwardButton.disabled = !this.navigation.steps.canGoForward;
  }

  updateSpeakButton() {
    const active = this.speech.open;
    if (!active && this.flow) {
      this.followScroll();
      this.refreshProgress();
    }
    if (active) this.speakButton.before(this.speech.element);
    else this.speech.element.remove();
    this.speakButton.setAttribute('aria-pressed', String(active));
    this.speakButton.setAttribute('aria-label', active ? 'Stop speaking' : 'Speak');
    this.speakButton.title = active ? 'Stop speaking' : 'Speak: read this chapter aloud from your current position';
    this.speakButton.querySelector('.tool-icon').innerHTML = active ? ICONS.stop : ICONS.speak;
  }

  failureOf(chapter) {
    const missing = this.summary?.missing.find((item) => item.kind === 'page' && item.address === chapter.source_url);
    const fetch = this.refetch?.isWorking ? this.refetch.fetch : null;
    if (missing && fetch && !fetch.failedPages.includes(missing.address)) {
      return { ...missing, pending: true };
    }
    return missing ?? null;
  }

  refreshChapters() {
    const rows = this.chapters;
    this.contents.hidden = !rows.length;
    this.hideChapterHint();
    fill(this.chapterRows, rows.map(({ chapter, depth }, index) => {
      const failure = this.failureOf(chapter);
      return h('button.chapter', {
        type: 'button',
        'data-order': chapter.display_order,
        'data-depth': depth,
        className: `chapter${failure?.pending ? ' pending' : failure ? ' failed' : ''}`,
        tabIndex: -1,
        style: { transitionDelay: `${Math.min(index, 12) * 10}ms`, '--depth': String(Math.min(depth, 4)) },
        ...this.chapterHints,
        title: failure?.pending ? `Not downloaded yet\n${chapter.source_url}`
          : failure ? `Failed to download: ${failure.reason}\n${chapter.source_url}` : null,
        onclick: () => this.select(chapter.display_order),
        oncontextmenu: (event) => this.chapterMenu(event, chapter),
      }, h('span.rail-title', { style: { paddingLeft: `${Math.min(depth, 5) * 12}px` } },
        failure?.pending ? h('span.pending-mark', { 'aria-label': 'Not downloaded yet' }, '…')
        : failure ? h('span.failed-mark', { 'aria-label': 'Failed to download' }, '⚠') : null, chapter.title));
    }));
    this.refreshPlace();
  }

  chapterMenu(event, chapter) {
    if (!chapter.source_url) {
      return;
    }
    event.preventDefault();
    menu.open([
      { label: 'Open Original Page', icon: ICONS.link, act: () => chrome.tabs.create({ url: chapter.source_url }) },
      { label: 'Copy Original URL', icon: ICONS.copy, act: () => navigator.clipboard.writeText(chapter.source_url) },
    ], { name: 'Chapter', x: event.clientX, y: event.clientY });
  }
}
