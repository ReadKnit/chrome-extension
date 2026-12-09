// The library's books and the operations on them. The library itself is
// either the engine's, in its worker, or the one shared with ReadKnit on
// this computer (shared-library.js), depending on the user's choice. This
// module lists the library, fetches into it, and requests exports from it.
//
// A fetch reads its pages in a separate worker, which has no library open,
// and passes what it read to the library's worker to store. The library can
// therefore be read while a fetch downloads, and a fetch is cancelled by
// terminating its worker.
//
// The store runs in the extension's offscreen document (engine.js), which
// the popup and the library page call through messages. The plugins that an
// export uses run in the sandbox (plugin-host.js). They receive the book
// and the assets the user approved for them.

import { Engine } from './engine/bridge.js';
import { loaderFor } from './loading.js';
import { addressesOf, sourceJson } from './books.js';
import { coverPng } from './cover.js';
import { exportFolder, normalizeExportConfig } from './exports.js';
import { describedBy, renderingOf } from './plugin-host.js';
import { checkManifest, optionsOf, tokenizersOf } from './plugin-manifest.js';
import { UPDATE, checkPlugins, forgetUpdate, providedPlugins, updatePlugins } from './plugin-repository.js';
import { ASSETS, assetsOf } from './plugins.js';
import { SharedLibrary } from './shared-library.js';
import { zipOf } from './zip.js';
import { OPFS_DIR, TokenizerStore } from './tokenizers.js';

const MEDIA_TYPES = { css: 'text/css', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };

/** An empty book. The chunks plugin receives it to load a tokenizer
 * without counting anything. */
const EMPTY = {
  details: { title: '', author: '', publisher: '', description: '', lang_code: '' },
  identifier: '',
  date: { day: 1, month: 1, year: 1970 },
  sections: [],
  assets: [],
  missing: [],
};

/** Returns the files of the package that an EPUB plugin wrote (`written`,
 * as `renderingOf` returns it), keyed by path. If the plugin wrote one zip
 * (its EPUB), they are the files in the zip. Otherwise they are the files
 * it wrote: a folder with the layout of an EPUB's contents. */
function packageOf(written) {
  const [[, zipped] = []] = written;
  return new Map(written.length === 1 && Array.isArray(zipped) ? zipped : written.filter(([, data]) => !Array.isArray(data)));
}

/** Returns the chapter files of the package `files`, in reading order. The
 * order is that of the spine in the package file that the container names.
 * The package file also identifies which file each spine item is. */
function spineOf(files) {
  const xml = (path) => {
    const data = files.get(path);
    if (data === undefined) {
      throw new Error(`the EPUB plugin wrote no ${path}`);
    }
    return new DOMParser().parseFromString(typeof data === 'string' ? data : new TextDecoder().decode(data), 'application/xml');
  };
  const opf = xml('META-INF/container.xml').getElementsByTagName('rootfile')[0]?.getAttribute('full-path') ?? '';
  const folder = opf.slice(0, opf.lastIndexOf('/') + 1);
  const pack = xml(opf);
  const items = new Map([...pack.getElementsByTagName('item')].map((item) => [item.getAttribute('id'), item.getAttribute('href')]));
  return [...pack.getElementsByTagName('itemref')].map((itemref) => folder + items.get(itemref.getAttribute('idref')));
}

/** The number of New Book's finished fetches that the popup keeps showing. */
const KEPT_FETCHES = 5;

/** The maximum number of chapters a search of the library returns. */
const SEARCH_LIMIT = 50;

let fetchIds = 0;

/** The error message of a fetch that the user cancelled. */
const CANCELLED = 'The fetch was cancelled';

/** One fetch of pages into the library, with its progress. Fetches run in
 * parallel. Each reads in its own engine, and their downloads share the
 * loader's limit (loading.js). */
class BookFetch {
  constructor(store, name = '') {
    this.store = store;
    this.id = ++fetchIds;
    /** The name of the fetch until its book is in the library */
    this.name = name;
    /** The number of times the fetch was run. A callback from an earlier run is ignored */
    this.runs = 0;
    /** The engine the fetch reads in, while it reads */
    this.reading = null;
    this.begin('idle');
  }

  /** Resets the fetch to `state`: idle, fetching, cancelled (by the user:
   * nothing more is stored), failed (with `reason`) or done (with `bookId`).
   * A new book is in the library (`bookId`) once its read passes on what it
   * has read so far. This happens `readSoFar` times as the read continues,
   * with the pages not read yet recorded as missing. `failedPages` are the
   * pages that failed. */
  begin(state) {
    Object.assign(this, {
      state, reason: '', bookId: null, pagesDone: 0, pagesTotal: 0, imagesDone: 0, imagesTotal: 0, fraction: 0, failures: [],
      failedPages: [], readSoFar: 0, soFar: null, storing: null, cancelling: false,
    });
    this.changed();
  }

  get isBusy() {
    return this.state === 'fetching';
  }

  /** The book's title once it is in the library, and the fetch's name until then. */
  get title() {
    return this.store.book(this.bookId)?.title ?? this.name;
  }

  /** Whether the engine has reported how much is coming. It reports this in
   * batches: the pages requested, then the pages they link to when links
   * are followed, then the images. */
  get hasTotals() {
    return this.pagesTotal + this.imagesTotal > 0;
  }

  /** The completed fraction of what the engine has reported is coming, from
   * 0 to 1. The pages are the first half. Their images, which come after
   * them, are the second half. A failed download counts as completed. */
  get shareDone() {
    const part = (done, total) => (total === 0 ? null : Math.min(1, done / total));
    const pages = part(this.pagesDone, this.pagesTotal);
    const images = part(this.imagesDone, this.imagesTotal);
    return images === null ? (pages ?? 0) / 2 : ((pages ?? 1) + images) / 2;
  }

  /** The progress of what the engine has reported is coming, such as
   * "3 of 12 pages · 1 of 5 images". Before the engine has reported
   * anything, the text says that the fetch is starting. */
  get progressText() {
    if (this.cancelling) {
      return 'Cancelling…';
    }
    const counted = [[this.pagesDone, this.pagesTotal, 'pages'], [this.imagesDone, this.imagesTotal, 'images']]
      .filter(([, total]) => total > 0)
      .map(([done, total, name]) => `${done} of ${total} ${name}`);
    return counted.join(' · ') || 'Starting…';
  }

  get summary() {
    const { id, title, state, reason, bookId, failures, failedPages, readSoFar, fraction, progressText, cancelling } = this;
    return { id, title, state, reason, bookId, failures, failedPages, readSoFar, fraction, progressText, cancelling };
  }

  changed() {
    this.store.changed();
  }

  /** Updates the fetch's progress from a message the engine reports. */
  observe(message) {
    const isPage = () => message.download.media_type.includes('html');
    switch (message.event) {
      case 'download':
      case 'failure':
        if (isPage()) {
          this.pagesDone += 1;
        } else {
          this.imagesDone += 1;
        }
        if (message.event === 'failure') {
          this.failures.push(`${message.download.url}: ${message.reason}`);
          if (isPage()) {
            this.failedPages.push(message.download.url);
          }
        }
        break;
      case 'readSoFar':
        this.keepSoFar(message.document);
        return;
      case 'pages':
        this.pagesTotal += message.count;
        break;
      case 'images':
        this.imagesTotal += message.count;
        break;
    }
    // The fetch's progress, from 0 to 1, is the highest value it has reached.
    // A batch that the engine adds to what is coming does not reduce it.
    this.fraction = Math.max(this.fraction, this.shareDone);
    this.changed();
  }

  /** Runs a downloading read in the fetch's own engine and observes its
   * progress. Returns the result of the read. A cancelled fetch reads
   * nothing more. */
  read(method, argument) {
    if (this.cancelling) {
      throw new Error(CANCELLED);
    }
    this.reading ??= new Engine();
    return this.reading.call(method, [argument], { loader: this.store.loader(), observer: (message) => this.observe(message) });
  }

  /** Stores the book as read so far (`document`), replacing what was stored
   * before. The book is therefore in the library while the fetch continues.
   * One document is stored at a time. Of the documents that arrive in the
   * meantime, only the latest is stored. A cancelled fetch stores nothing
   * more. */
  keepSoFar(document) {
    this.soFar = document;
    this.storing ??= (async () => {
      while (this.soFar && !this.cancelling && this.isBusy) {
        const latest = this.soFar;
        this.soFar = null;
        try {
          this.bookId = await this.store.keep(latest, this.bookId === null ? this.request : { replacing: this.bookId, source: this.request.source });
          this.readSoFar += 1;
          await this.store.reload();
        } catch {
          // The next document, or the complete read, is stored next.
        }
      }
      this.soFar = null;
      this.storing = null;
    })();
  }

  /** Runs `work`, which returns the book's id, and records its result. The
   * library is reloaded before the fetch reports that it is done, so the
   * book is in the list by then. */
  async run(work) {
    if (this.isBusy) {
      return;
    }
    const run = ++this.runs;
    this.begin('fetching');
    await (async () => {
      try {
        return await work();
      } finally {
        this.reading?.stop(CANCELLED);
        this.reading = null;
        await this.storing;
        await this.store.reload();
      }
    })().then(
      (bookId) => this.runs === run && Object.assign(this, { state: 'done', bookId }),
      (error) => this.runs === run && Object.assign(this, this.cancelling
        ? { state: 'cancelled' } : { state: 'failed', reason: error.message }),
    );
    if (this.runs === run) {
      this.cancelling = false;
    }
    this.changed();
  }

  /** Cancels the fetch and stores nothing more. The read stops immediately,
   * together with its downloads. A new book that was read partially stays in
   * the library, with the unread pages missing. A fetch whose pages have all
   * been read is already being stored, and ends as done. */
  cancel() {
    if (!this.isBusy || this.cancelling) {
      return;
    }
    this.cancelling = true;
    this.reading?.stop(CANCELLED);
    this.reading = null;
    this.changed();
  }

  /** Fetches the pages of `sitemap` into a new book. The engine takes the
   * book's title and credits from its first page. `source` is stored with
   * the book. When `source` requests it, the pages of the same site that
   * those pages link to are fetched too. */
  async start(sitemap, source) {
    if (sitemap.length === 0) {
      return;
    }
    const request = { urls: sitemap, source: sourceJson(source), follow_internal_links: source.follow_internal_links };
    this.request = request;
    await this.run(async () => {
      const document = await this.read('readPages', request);
      // Replace the book as read so far, once that has been stored.
      await this.storing;
      return this.store.keep(document, this.bookId === null ? request : { replacing: this.bookId, source: request.source });
    });
    if (this.state === 'done') {
      this.store.tellFetched(this.bookId);
    }
  }

  /** Fetches book `bookId` again from the start, replacing it. The engine
   * finds the book's pages again from the source stored with it, and fails
   * with the reason when it cannot. */
  async refetch(bookId) {
    await this.run(async () => {
      const source = this.store.book(bookId)?.source ?? 'null';
      return this.store.keep(await this.read('readPagesAgain', source), { replacing: bookId, source });
    });
  }

  /** Fetches only what book `bookId` is missing, updating the book. */
  async retryMissing(bookId) {
    await this.run(async () => {
      const document = await this.store.engine.call('document', [bookId]);
      await this.store.engine.call('storeMissingRead', [bookId, await this.read('readMissingOf', document)]);
      return bookId;
    });
  }
}

/** A refetch of a book in the library, which updates the book. It either
 * starts from the beginning, repeating how the book was made (its table of
 * contents is found again in its page, the pages the user unchecked are
 * excluded, and new pages are included), or fetches only what the book is
 * missing. */
class BookRefetch {
  constructor(store, bookId) {
    this.bookId = bookId;
    /** Whether the running fetch, or the last one, reads only what was missing */
    this.onlyMissing = false;
    this.fetch = new BookFetch(store);
  }

  get isWorking() {
    return this.fetch.isBusy;
  }

  /** Whether the engine is still finding the book's pages again: it has not
   * yet reported how many are coming. */
  get isFinding() {
    return !this.onlyMissing && this.fetch.isBusy && !this.fetch.hasTotals;
  }

  get summary() {
    return { finding: this.isFinding, onlyMissing: this.onlyMissing, fetch: this.fetch.summary };
  }

  async retryMissing() {
    if (this.isWorking) {
      return;
    }
    this.onlyMissing = true;
    await this.fetch.retryMissing(this.bookId);
  }

  async start() {
    if (this.isWorking) {
      return;
    }
    this.onlyMissing = false;
    await this.fetch.refetch(this.bookId);
    if (this.fetch.state === 'done') {
      this.fetch.store.tellFetched(this.bookId);
    }
  }
}

/** The folders in the extension's origin private file system that are not
 * the library: plugin dependencies, the plugins installed from their
 * repository, and the tokenizers. */
const NOT_THE_LIBRARY = [ASSETS, UPDATE, OPFS_DIR];

/** Deletes what the extension stores in its origin private file system,
 * except `kept`. Deleting a file is retried when the worker that had it
 * open has not released it yet. */
async function deleteFiles(kept = []) {
  const root = await navigator.storage.getDirectory();
  for await (const name of root.keys()) {
    if (kept.includes(name)) {
      continue;
    }
    for (let tries = 0; ; tries += 1) {
      try {
        await root.removeEntry(name, { recursive: true });
        break;
      } catch (error) {
        if (tries === 20) {
          throw new Error(`Couldn't delete ${name}: ${error.message}`);
        }
        await new Promise((resolve) => { setTimeout(resolve, 100); });
      }
    }
  }
}

/** Saves `blob` to the user's downloads folder as `filename` (a path in
 * that folder). Returns the download's id. The service worker performs the
 * download, because this document cannot start downloads. */
async function save(blob, filename) {
  const url = URL.createObjectURL(blob);
  try {
    const answer = await chrome.runtime.sendMessage({ to: 'background', command: 'download', url, filename });
    if (answer?.error) {
      throw new Error(answer.error);
    }
    return answer.id;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export class Store {
  /** `shared` states that the library is the one shared with ReadKnit on
   * this computer, instead of the browser's own. */
  constructor({ shared = false } = {}) {
    /** The browser's own library */
    this.own = new Engine();
    /** The library in use, where the fetches store what they read */
    this.engine = shared ? new SharedLibrary(this.own) : this.own;
    /** Runtime tokenizers cached in the extension's OPFS */
    this.tokenizers = new TokenizerStore((tokenizer) => this.countsWith(tokenizer));
    /** The engine for discovery. It needs no library, so discovery continues while a fetch runs */
    this.discovery = new Engine();
    this.books = [];
    this.errorMessage = '';
    /** The refetches of books, running or most recent, keyed by book id */
    this.refetches = new Map();
    /** The fetches New Book started, latest first */
    this.fetches = [];
    /** The URLs of the files of each book's last preview */
    this.previews = new Map();
  }

  get isShared() {
    return this.engine !== this.own;
  }

  /** Returns the path of the shared library's file, or null while the
   * library is the browser's own. */
  sharedPath() {
    return this.isShared ? this.engine.path() : null;
  }

  /** Switches to `library`: from now on the books are its books. The
   * fetches and previews of the previous library are discarded. No fetch may
   * be running. */
  async turnTo(library) {
    this.engine = library;
    this.fetches = [];
    this.refetches.clear();
    [...this.previews.keys()].forEach((id) => this.forgetPreview(id));
    await this.reload();
  }

  /** Shares the library with ReadKnit on this computer. The browser's own
   * books are moved into the shared library, oldest first, in their order.
   * From then on the books are the shared library's. `moved` maps each
   * book's previous id to its id in the shared library. When a book cannot
   * be moved, `failed` states why, the books after it stay where they are,
   * and the library remains the browser's own. Throws when the shared
   * library cannot be reached, or while a fetch is running. */
  async share() {
    this.mustBeIdle();
    const moved = {};
    if (this.isShared) {
      return { moved, failed: '' };
    }
    const shared = new SharedLibrary(this.own);
    await shared.call('documents');
    try {
      for (const book of (await this.own.call('documents')).reverse()) {
        const { id, title, author, publisher, description, lang_code, source } = book;
        const document = await this.own.call('document', [id]);
        moved[id] = await shared.call('store', [document, { details: { title, author, publisher, description, lang_code }, source }]);
        await this.own.call('deleteDocument', [id]);
      }
    } catch (error) {
      return { moved, failed: error.message };
    }
    await this.turnTo(shared);
    return { moved, failed: '' };
  }

  /** Switches back to the browser's own library. The books of the shared
   * library stay in it. */
  async unshare() {
    this.mustBeIdle();
    await this.turnTo(this.own);
  }

  /** Deletes every book: the books of the library in use, and the file of
   * the browser's own library, whatever its state. That library starts
   * empty again. With `everything`, all other files the extension stores
   * are deleted too (plugin dependencies, the plugins installed from their
   * repository, and the tokenizers), and the library becomes the browser's
   * own. `failed` states why the books of a shared library could not be
   * deleted, when that happens. The browser's data is deleted regardless.
   * Throws while a fetch is running. */
  async deleteAll({ everything = false } = {}) {
    this.mustBeIdle();
    let failed = '';
    const shared = this.isShared;
    if (shared) {
      try {
        for (const { id } of await this.engine.call('documents')) {
          await this.engine.call('deleteDocument', [id]);
        }
      } catch (error) {
        failed = error.message;
      }
    }
    this.own.stop('The library was deleted');
    await deleteFiles(everything ? [] : NOT_THE_LIBRARY);
    this.own = new Engine();
    await this.turnTo(shared && !everything ? new SharedLibrary(this.own) : this.own);
    return { failed };
  }

  mustBeIdle() {
    if (this.running.length) {
      throw new Error('A book is being fetched: once it is done, the library can change.');
    }
  }

  /** Returns a loader for one call of the engine. */
  loader() {
    return loaderFor();
  }

  /** Stores what a fetch read, as `request` specifies (a new book, or a
   * replacement for an existing one). Returns the book's id. */
  keep(document, request) {
    return this.engine.call('store', [document, request]);
  }

  /** Every fetch, running or finished: New Book's fetches and the
   * refetches of books. */
  get everyFetch() {
    return [...this.fetches, ...[...this.refetches.values()].map((refetch) => refetch.fetch)];
  }

  /** Cancels fetch `id`, which is one of New Book's fetches or a book's refetch. */
  cancel(id) {
    this.everyFetch.find((fetch) => fetch.id === id)?.cancel();
  }

  /** Creates a fetch for New Book, named `name` until its book is in the
   * library. Of the finished fetches, only the latest few are kept to show. */
  newFetch(name) {
    const fetch = new BookFetch(this, name);
    const kept = this.fetches.filter((other) => other.isBusy);
    const ended = this.fetches.filter((other) => !other.isBusy).slice(0, KEPT_FETCHES - 1);
    this.fetches = [fetch, ...kept, ...ended];
    return fetch;
  }

  /** Stops showing a finished fetch. */
  dismiss(id) {
    this.fetches = this.fetches.filter((fetch) => fetch.id !== id || fetch.isBusy);
    this.changed();
  }

  /** Returns New Book's fetches as the popup shows them, latest first. */
  fetchList() {
    return this.fetches.map((fetch) => fetch.summary);
  }

  /** Every running fetch. */
  get running() {
    return this.everyFetch.filter((fetch) => fetch.isBusy);
  }

  changed() {
    // Many changes arrive together while a fetch runs. Changes that arrive
    // within a short interval are reported together, and a fetch that keeps
    // changing is still reported as it progresses.
    this.telling ??= setTimeout(() => {
      this.telling = null;
      const running = this.running;
      const fraction = running.length ? running.reduce((sum, fetch) => sum + fetch.fraction, 0) / running.length : null;
      chrome.runtime.sendMessage({ type: 'changed', fraction }).catch(() => {});
    }, 100);
  }

  /** Tells the service worker that book `id` was just fetched from its
   * source, so none of the pages the source lists is new (background.js). */
  tellFetched(id) {
    chrome.runtime.sendMessage({ type: 'fetched', id }).catch(() => {});
  }

  async reload() {
    try {
      this.books = await this.engine.call('documents');
      this.errorMessage = '';
    } catch (error) {
      this.books = [];
      this.errorMessage = `Couldn't read the library: ${error.message}`;
    }
    this.changed();
  }

  book(id) {
    return this.books.find((book) => book.id === id);
  }

  outline(id) {
    return this.engine.call('outline', [id]);
  }

  /** Returns the chapters of the library that contain every word of `query`,
   * best match first. Each has its book and the text around the match. */
  search(query) {
    return this.engine.call('search', [query, SEARCH_LIMIT]);
  }

  async update(id, details) {
    await this.engine.call('updateDetails', [id, details]);
    await this.reload();
  }

  async delete(id) {
    await this.engine.call('deleteDocument', [id]);
    this.refetches.delete(id);
    this.forgetPreview(id);
    await this.reload();
  }

  refetchOf(id) {
    if (!this.refetches.has(id)) {
      this.refetches.set(id, new BookRefetch(this, id));
    }
    return this.refetches.get(id);
  }

  /** Fetches the book again from its source, replacing it. */
  refetch(id) {
    if (this.book(id)) {
      this.refetchOf(id).start();
    }
  }

  /** Fetches only what the book is missing, updating the book. */
  retryMissing(id) {
    if (this.book(id)?.missing.length) {
      this.refetchOf(id).retryMissing();
    }
  }

  /** Returns the pages that the source of book `id` lists now and that the
   * book does not have: the pages Refetch would add. The source is found
   * again the way Refetch finds it, and none of its pages is read. */
  async newPages(id, unasked = false) {
    const book = this.book(id);
    if (!book) {
      throw new Error(`The library has no document ${id}`);
    }
    const [listed, outline] = await Promise.all([
      this.discovery.call(unasked ? 'pagesUnasked' : 'pagesAgain', [book.source], { loader: this.loader() }),
      this.outline(id),
    ]);
    // Two entries that differ only in the fragment are the same page.
    const page = (address) => address.split('#')[0];
    const chapters = (sections) => sections.flatMap((section) => [page(section.source_url), ...chapters(section.sections)]);
    const kept = new Set(chapters(outline.sections));
    return [...new Set(addressesOf(listed).map(page))].filter((address) => !kept.has(address));
  }

  /** Lays the book out for the preview, as its EPUB contains it. The layout
   * is produced by the plugin that writes EPUB (`plugin`, plugins.js
   * `previewPlugin`), which receives what an export passes it. Returns each
   * chapter's page as text, and every other file as a URL. `css` is the
   * book's CSS, applied on top of the reader stylesheet. */
  async preview(id, css, plugin) {
    const book = this.book(id);
    if (!book) {
      throw new Error(`The library has no document ${id}`);
    }
    const [document, [extension], assets] = await Promise.all([
      this.engine.call('document', [id]),
      this.forPlugins(book, css, [plugin]),
      assetsOf(plugin),
    ]);
    const files = packageOf(await renderingOf(plugin.source, document, assets, extension));
    const paths = spineOf(files);
    this.forgetPreview(id);
    const chapters = {};
    const addresses = {};
    for (const [path, data] of files) {
      const extension = path.split('.').pop().toLowerCase();
      if (extension === 'html') {
        chapters[path] = typeof data === 'string' ? data : new TextDecoder().decode(data);
      } else {
        addresses[path] = URL.createObjectURL(new Blob([data], { type: MEDIA_TYPES[extension] ?? '' }));
      }
    }
    this.previews.set(id, Object.values(addresses));
    // The file of each chapter, in reading order. A chapter's display order
    // is its position, starting from 1.
    const sections = paths.map((path, at) => ({ display_order: at + 1, path }));
    return { sections, chapters, addresses };
  }

  /** Releases the files of the last preview of book `id`. */
  forgetPreview(id) {
    (this.previews.get(id) ?? []).forEach((address) => URL.revokeObjectURL(address));
    this.previews.delete(id);
  }

  /** Checks that the chunks plugin ReadKnit provides can count with
   * `tokenizer` (`{name, format, bytes}`). Throws the reason when it cannot.
   * A tokenizer belongs to the chunks format, so the plugin that loads it
   * decides whether it is valid. It does so the same way as when it renders
   * a book: here it renders an empty book, with its options at their
   * declared defaults and `tokenizer` for every tokenizer option. */
  async countsWith(tokenizer) {
    const { source } = (await providedPlugins()).plugins.find(({ id }) => id === 'chunks');
    const { manifest } = await this.plugin(source);
    const options = optionsOf(manifest);
    for (const name of tokenizersOf(manifest)) {
      options[name] = tokenizer;
    }
    await renderingOf(source, EMPTY, {}, { css: '', cover: null, options });
  }

  /** Returns the description of the plugin with script `source`, once it is
   * a valid plugin: `{ metadata, manifest }`. `metadata` is in the form the
   * engine accepts. `manifest` is its manifest for this extension
   * (plugin-manifest.js). Throws the reason when the plugin is not valid.
   * The script runs with `library`, when one is given. */
  async plugin(source, library = null) {
    const { metadata, chrome } = await describedBy(source, library);
    return { metadata: await this.engine.call('checkPluginMetadata', [metadata]), manifest: checkManifest(chrome) };
  }

  /** Returns the version in use of the plugins ReadKnit provides, and the
   * later version that `repository` has, with its changes
   * (plugin-repository.js; the plugins' own repository when none is given).
   * The result is `{ version, available }`, where `available` is null when
   * there is no later version. */
  async checkPlugins(repository) {
    const available = await checkPlugins(repository ?? undefined);
    return { version: (await providedPlugins()).version, available };
  }

  /** Installs the plugins ReadKnit provides at `revision` of `repository`, a
   * commit that a check read. Each plugin is read the way `plugin` reads
   * one. The revision becomes the version in use. */
  updatePlugins(revision, repository) {
    return updatePlugins((source, library) => this.plugin(source, library), revision, repository ?? undefined);
  }

  /** Discards the plugins installed from their repository. The plugins are
   * again the ones the extension shipped with. */
  forgetPluginsUpdate() {
    return forgetUpdate();
  }

  /** Returns the export of the book `id` in the selected formats:
   * `{ bytes, filename, formats }`, as `exportPlugins` produces it. Each
   * format is written by the plugin enabled for it. `plugins` are the
   * enabled plugins: those the extension ships (ReadKnit's formats) and
   * those the user added. `css` is the book's CSS, which the extension
   * passes to its plugins. */
  async exportOf(id, rawConfig, css, plugins) {
    const book = this.book(id);
    if (!book) {
      throw new Error(`The library has no document ${id}`);
    }
    const config = normalizeExportConfig(rawConfig ?? {}, undefined, plugins.map(({ metadata }) => metadata.id));
    const exporting = plugins.filter(({ metadata }) => config.formats.includes(metadata.id));
    if (!exporting.length) {
      throw new Error('Select at least one export format');
    }
    const exported = await this.exportPlugins(id, book, css, exporting);
    return { ...exported, formats: config.formats };
  }

  /** Exports the book `id` (`exportOf`) and saves it under the export's file name. */
  async exportBundle(id, rawConfig, css, plugins) {
    const { bytes, filename, formats } = await this.exportOf(id, rawConfig, css, plugins);
    return { download: await save(new Blob([bytes]), filename), path: filename, formats };
  }

  /** Exports the books `ids`, each as `exportOf` exports it, with its own
   * CSS (`css`, keyed by book id). The exports are saved together as one
   * zip, which contains each book's export as it would be saved alone. A
   * book that cannot be exported is omitted, and the others are saved.
   * `failed` lists each omitted book (`{ id, title, reason }`). Throws only
   * when no book could be exported. */
  async exportBooks(ids, rawConfig, css, plugins) {
    const files = [];
    const failed = [];
    for (const id of ids) {
      try {
        const { bytes, filename } = await this.exportOf(id, rawConfig, css[id] ?? '', plugins);
        files.push([filename, bytes]);
      } catch (error) {
        failed.push({ id, title: this.book(id)?.title ?? String(id), reason: error.message });
      }
    }
    if (!files.length) {
      throw new Error(failed.length === 1 ? `“${failed[0].title}”: ${failed[0].reason}` : `none of the ${ids.length} books could be exported. “${failed[0].title}”: ${failed[0].reason}`);
    }
    const path = `ReadKnit ${files.length} books.zip`;
    // The type is set to zip explicitly: Chrome names a download with no type according to its content.
    return { download: await save(new Blob([zipOf(files)], { type: 'application/zip' }), path), path, failed };
  }

  /** Returns what the extension itself provides to each of `plugins` for an
   * export of `book` (`require("readknit-chrome")`), in their order:
   * - `css`: the CSS the book is styled with.
   * - `cover`: the cover the extension draws for the book (`{type, data}`).
   * - `options`: the plugin's options. They are the options its manifest
   *   declares, keyed by name, with the values the user set
   *   (plugin-manifest.js `optionsOf`). A tokenizer option has the tokenizer
   *   it is set to, `{name, format, bytes}`, which is downloaded if it is
   *   not stored, or null for the estimate. */
  async forPlugins(book, css, plugins) {
    const cover = { type: 'png', data: await coverPng(book.title, book.publisher) };
    return Promise.all(plugins.map(async ({ manifest, options: set }) => {
      const options = optionsOf(manifest, set);
      for (const name of tokenizersOf(manifest)) {
        options[name] = await this.tokenizers.ensure(options[name]);
      }
      return { css: css ?? '', cover, options };
    }));
  }

  /** Returns what `plugins` write for the book `id`, to save
   * (`{ bytes, filename }`). One plugin's output is saved as written: its
   * single file under the name the plugin gave it, or a zip of its files.
   * The output of several plugins is saved as one zip, with each format in
   * the folder of its group. The zip is named for every format when the
   * plugins write all the formats ReadKnit provides. Each plugin receives
   * its assets and what the extension provides to it. */
  async exportPlugins(id, book, css, plugins) {
    const [extensions, assets, provided] = await Promise.all([
      this.forPlugins(book, css, plugins),
      Promise.all(plugins.map(assetsOf)),
      providedPlugins(),
    ]);
    const added = new Map(plugins.map((plugin, at) => [plugin.metadata.id, { ...plugin, extension: extensions[at] }]));
    const loader = {
      render: async (plugin, document, handed) => {
        const { metadata, source, extension } = added.get(plugin);
        try {
          return await renderingOf(source, document, handed, extension);
        } catch (error) {
          throw Object.assign(error, { message: `${metadata.name}: ${error.message}` });
        }
      },
    };
    const exported = plugins.length === 1
      ? await this.engine.call('exportPlugin', [id, plugins[0].metadata, assets[0]], { loader })
      : await this.engine.call('exportPlugins', [
        id,
        plugins.map(({ metadata, group }, at) => ({
          metadata,
          assets: assets[at],
          folder: exportFolder(group),
        })),
        provided.plugins.every((plugin) => added.has(plugin.id)),
      ], { loader });
    return { bytes: exported.bytes, filename: exported.filename };
  }

  listTokenizers() {
    return this.tokenizers.list();
  }

  async pullTokenizer(spec) {
    await this.tokenizers.ensure(spec);
    return this.tokenizers.list();
  }

  async importTokenizer({ filename, text }) {
    const imported = await this.tokenizers.importText({ filename, text });
    return { imported, tokenizers: await this.tokenizers.list() };
  }

  async deleteTokenizer(id) {
    await this.tokenizers.remove(id);
    return this.tokenizers.list();
  }

  /** Returns the library state that the pages show. */
  state() {
    return {
      books: this.books,
      errorMessage: this.errorMessage,
      // New Book's fetches whose book is in the library are listed like a
      // book's refetch. A later refetch of the same book takes precedence.
      refetches: Object.fromEntries([
        ...this.fetches.filter((fetch) => fetch.bookId !== null)
          .map((fetch) => [fetch.bookId, { first: true, finding: false, onlyMissing: false, fetch: fetch.summary, isWorking: fetch.isBusy }]),
        ...[...this.refetches].map(([id, refetch]) => [id, { ...refetch.summary, isWorking: refetch.isWorking }]),
      ]),
    };
  }
}
