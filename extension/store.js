// Central library store and fetch/export orchestrator running in the offscreen
// document (`engine.js`). Operates on either the browser's OPFS SQLite library
// or the shared local `rknit` library (`shared-library.js`).
//
// Each active fetch executes in its own library-free Web Worker and hands
// snapshots/results to the library worker so users can browse, preview, and
// export books while fetches run, and canceling a fetch terminates its worker
// immediately. Export plugins run inside the isolated sandbox (`plugin-host.js`).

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

/** Empty document passed to the `chunks` plugin to validate a tokenizer
 * without processing any chapters. */
const EMPTY = {
  details: { title: '', author: '', publisher: '', description: '', lang_code: '' },
  identifier: '',
  date: { day: 1, month: 1, year: 1970 },
  sections: [],
  assets: [],
  missing: [],
};

/** Extracts the file map from EPUB plugin output (`renderingOf`), unwrapping
 * a single-entry `.epub` zip or reading flat output files directly. */
function packageOf(written) {
  const [[, zipped] = []] = written;
  return new Map(written.length === 1 && Array.isArray(zipped) ? zipped : written.filter(([, data]) => !Array.isArray(data)));
}

/** Resolves chapter file paths in reading order from `META-INF/container.xml`
 * and the OPF package spine. */
function spineOf(files) {
  const xml = (path) => {
    const data = files.get(path);
    if (data === undefined) {
      throw new Error(`EPUB plugin did not output ${path}`);
    }
    return new DOMParser().parseFromString(typeof data === 'string' ? data : new TextDecoder().decode(data), 'application/xml');
  };
  const opf = xml('META-INF/container.xml').getElementsByTagName('rootfile')[0]?.getAttribute('full-path') ?? '';
  const folder = opf.slice(0, opf.lastIndexOf('/') + 1);
  const pack = xml(opf);
  const items = new Map([...pack.getElementsByTagName('item')].map((item) => [item.getAttribute('id'), item.getAttribute('href')]));
  return [...pack.getElementsByTagName('itemref')].map((itemref) => folder + items.get(itemref.getAttribute('idref')));
}

/** Maximum number of recently finished New Book fetches retained in the popup. */
const KEPT_FETCHES = 5;

/** Maximum number of chapter matches returned by library search. */
const SEARCH_LIMIT = 50;

let fetchIds = 0;

/** Error message used when the user cancels a fetch. */
const CANCELLED = 'Fetch was canceled';

/** Tracks a single book fetch and its progress. Multiple fetches run in
 * parallel in separate engine workers while sharing the loader concurrency
 * pool (`loading.js`). */
class BookFetch {
  constructor(store, name = '') {
    this.store = store;
    this.id = ++fetchIds;
    /** Display name until the book is stored in the library. */
    this.name = name;
    /** Monotonic run counter used to ignore callbacks from superseded runs. */
    this.runs = 0;
    /** Dedicated engine worker for the active read, if running. */
    this.reading = null;
    this.begin('idle');
  }

  /** Resets fetch state to `state` (`idle`, `fetching`, `cancelled`, `failed`,
   * or `done`). New-book fetches store progressive snapshots (`readSoFar` count)
   * with unread chapters marked missing, and record failed URLs in `failedPages`. */
  begin(state) {
    Object.assign(this, {
      state, reason: '', bookId: null, pagesDone: 0, pagesTotal: 0, imagesDone: 0, imagesTotal: 0, failures: [],
      failedPages: [], readSoFar: 0, soFar: null, storing: null, cancelling: false,
    });
    this.changed();
  }

  get isBusy() {
    return this.state === 'fetching';
  }

  /** Stored book title if saved in the library, else the initial fetch name. */
  get title() {
    return this.store.book(this.bookId)?.title ?? this.name;
  }

  /** True once the engine has announced at least one page or image batch. */
  get hasTotals() {
    return this.pagesTotal + this.imagesTotal > 0;
  }

  /** Fraction of announced downloads that have finished, including failures.
   * The engine can discover more pages or images after a batch completes. */
  get fraction() {
    const total = this.pagesTotal + this.imagesTotal;
    return total ? Math.min(1, (this.pagesDone + this.imagesDone) / total) : 0;
  }

  /** Human-readable progress string (for example, "3 of 12 pages · 1 of 5 images"),
   * or "Starting…" before any batch totals arrive. */
  get progressText() {
    if (this.cancelling) {
      return 'Canceling…';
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

  /** Processes an engine progress event and updates completion state. */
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
    this.changed();
  }

  /** Runs a fetch method in a dedicated engine worker with progress observation.
   * Rejects immediately if the fetch has already been canceled. */
  read(method, argument) {
    if (this.cancelling) {
      throw new Error(CANCELLED);
    }
    this.reading ??= new Engine();
    return this.reading.call(method, [argument], { loader: this.store.loader(), observer: (message) => this.observe(message) });
  }

  /** Persists a progressive snapshot (`document`) so chapters can be read while
   * remaining pages download. Serializes writes and coalesces queued snapshots
   * to keep only the latest; stops immediately if canceled. */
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
          // Ignore transient snapshot write errors; the next snapshot or final save will retry.
        }
      }
      this.soFar = null;
      this.storing = null;
    })();
  }

  /** Executes fetch `work` (which resolves to the saved book ID), reloads the
   * library before finalizing, and records the terminal status. */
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

  /** Cancels the fetch and immediately terminates its worker and downloads.
   * Any partial snapshot already saved stays in the library with unread pages
   * marked missing; if all pages already finished and are being saved, the
   * fetch completes normally. */
  cancel() {
    if (!this.isBusy || this.cancelling) {
      return;
    }
    this.cancelling = true;
    this.reading?.stop(CANCELLED);
    this.reading = null;
    this.changed();
  }

  /** Fetches the pages in `sitemap` into a new book, saving `source` metadata
   * and optionally following same-site links. */
  async start(sitemap, source) {
    if (sitemap.length === 0) {
      return;
    }
    const request = { urls: sitemap, source: sourceJson(source), follow_internal_links: source.follow_internal_links };
    this.request = request;
    await this.run(async () => {
      const document = await this.read('readPages', request);
      // Wait for any in-flight progressive snapshot before saving the final book.
      await this.storing;
      return this.store.keep(document, this.bookId === null ? request : { replacing: this.bookId, source: request.source });
    });
    if (this.state === 'done') {
      this.store.tellFetched(this.bookId);
    }
  }

  /** Re-discovers and refetches book `bookId` from its stored source, replacing it. */
  async refetch(bookId) {
    await this.run(async () => {
      const source = this.store.book(bookId)?.source ?? 'null';
      return this.store.keep(await this.read('readPagesAgain', source), { replacing: bookId, source });
    });
  }

  /** Retries only the missing pages and images for book `bookId`. */
  async retryMissing(bookId) {
    await this.run(async () => {
      const document = await this.store.engine.call('document', [bookId]);
      await this.store.engine.call('storeMissingRead', [bookId, await this.read('readMissingOf', document)]);
      return bookId;
    });
  }
}

/** Manages full refetches and retry-missing operations for an existing book. */
class BookRefetch {
  constructor(store, bookId) {
    this.bookId = bookId;
    /** True when the active or most recent operation only retries missing items. */
    this.onlyMissing = false;
    this.fetch = new BookFetch(store);
  }

  get isWorking() {
    return this.fetch.isBusy;
  }

  /** True during the TOC-rediscovery phase before any download batches arrive. */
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

/** OPFS directories kept intact when deleting only library books (plugin
 * assets, downloaded built-in plugin updates, and cached tokenizers). */
const NOT_THE_LIBRARY = [ASSETS, UPDATE, OPFS_DIR];

/** Removes all top-level OPFS entries except `kept`, retrying briefly if a
 * recently terminated worker has not yet released its file handle. */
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

/** Saves `bytes` to the user's Downloads folder as `filename` via the service
 * worker (offscreen documents cannot call `chrome.downloads`) and returns the
 * download ID. */
async function save(bytes, filename) {
  // Chrome can save untyped ZIP downloads as .txt. Keep EPUB and TextPack suffixes intact.
  const blob = new Blob([bytes], { type: /\.zip$/i.test(filename) ? 'application/zip' : '' });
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
  /** Initializes the store using either the shared local `rknit` library
   * (`shared: true`) or browser-internal OPFS storage. */
  constructor({ shared = false } = {}) {
    /** Browser-internal SQLite library worker. */
    this.own = new Engine();
    /** Active library backend (browser-internal or shared native host). */
    this.engine = shared ? new SharedLibrary(this.own) : this.own;
    /** OPFS-backed tokenizer cache validated by the built-in `chunks` plugin. */
    this.tokenizers = new TokenizerStore((tokenizer) => this.countsWith(tokenizer));
    /** Dedicated library-free worker for TOC discovery so fetches never block it. */
    this.discovery = new Engine();
    this.books = [];
    this.errorMessage = '';
    /** Active or most recent refetches keyed by book ID. */
    this.refetches = new Map();
    /** New Book fetches, newest first. */
    this.fetches = [];
    /** Object URLs allocated for each book's active preview, for cleanup. */
    this.previews = new Map();
  }

  get isShared() {
    return this.engine !== this.own;
  }

  /** Returns the filesystem path of the shared library, or null if using browser storage. */
  sharedPath() {
    return this.isShared ? this.engine.path() : null;
  }

  async mcpAccess({ action, filter, ids }) {
    if (!this.isShared) throw new Error('Connect the local library first.');
    if (action === 'restrict') await this.engine.ask({ method: 'setMcpScope', filter, ids });
    if (action === 'allowAll') await this.engine.ask({ method: 'allowAllMcp' });
    return this.engine.ask({ method: 'mcpScope' });
  }

  /** Switches the active library backend, clearing fetch history and preview
   * URLs from the previous library. Caller must ensure no fetch is running. */
  async turnTo(library) {
    this.engine = library;
    this.fetches = [];
    this.refetches.clear();
    [...this.previews.keys()].forEach((id) => this.forgetPreview(id));
    await this.reload();
  }

  /** Enables sharing with ReadKnit on this computer, migrating browser books
   * oldest-first to preserve order and returning `{ moved, failed }` where
   * `moved` maps old IDs to new shared IDs. If a migration step fails, stops
   * and keeps the browser library active. Throws if unreachable or busy. */
  async share() {
    this.mustBeIdle();
    const moved = {};
    if (this.isShared) {
      return { moved, failed: '' };
    }
    const shared = new SharedLibrary(this.own);
    // Verify host support and close access before moving any private books.
    // Keep an existing restricted selection on reconnect.
    if (await shared.ask({ method: 'mcpScope' }) === null) {
      await shared.ask({ method: 'setMcpScope', filter: '', ids: [] });
    }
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

  /** Switches back to the browser's internal library without touching books in
   * the shared library file. */
  async unshare() {
    this.mustBeIdle();
    if (this.isShared) await this.engine.ask({ method: 'setMcpScope', filter: '', ids: [] });
    await this.turnTo(this.own);
  }

  /** Deletes all books in the active library (including the shared file if
   * enabled) and recreates the browser database. When `everything` is true,
   * also clears plugin assets, built-in plugin updates, and cached tokenizers,
   * and switches back to browser storage. Returns `{ failed }` if deleting
   * shared books fails. Throws if a fetch is currently running. */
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
    this.own.stop('Library was deleted');
    await deleteFiles(everything ? [] : NOT_THE_LIBRARY);
    this.own = new Engine();
    await this.turnTo(shared && !everything ? new SharedLibrary(this.own) : this.own);
    return { failed };
  }

  mustBeIdle() {
    if (this.running.length) {
      throw new Error('A book is currently being fetched. Try again after it finishes.');
    }
  }

  /** Creates a new download loader for a single engine call. */
  loader() {
    return loaderFor();
  }

  /** Persists a fetched document (new or replacing an existing book) and returns its ID. */
  keep(document, request) {
    return this.engine.call('store', [document, request]);
  }

  /** All tracked fetches across New Book and per-book refetches. */
  get everyFetch() {
    return [...this.fetches, ...[...this.refetches.values()].map((refetch) => refetch.fetch)];
  }

  /** Cancels fetch `id` (either a New Book fetch or a book refetch). */
  cancel(id) {
    this.everyFetch.find((fetch) => fetch.id === id)?.cancel();
  }

  /** Creates and registers a New Book fetch, trimming older finished entries. */
  newFetch(name) {
    const fetch = new BookFetch(this, name);
    const kept = this.fetches.filter((other) => other.isBusy);
    const ended = this.fetches.filter((other) => !other.isBusy).slice(0, KEPT_FETCHES - 1);
    this.fetches = [fetch, ...kept, ...ended];
    return fetch;
  }

  /** Dismisses a finished fetch from the popup list. */
  dismiss(id) {
    this.fetches = this.fetches.filter((fetch) => fetch.id !== id || fetch.isBusy);
    this.changed();
  }

  /** Returns New Book fetch summaries for the popup, newest first. */
  fetchList() {
    return this.fetches.map((fetch) => fetch.summary);
  }

  /** Currently active fetches across New Book and refetches. */
  get running() {
    return this.everyFetch.filter((fetch) => fetch.isBusy);
  }

  changed() {
    // Coalesce bursty fetch-progress updates into at most one broadcast every 100 ms.
    this.telling ??= setTimeout(() => {
      this.telling = null;
      const running = this.running;
      const fraction = running.length ? running.reduce((sum, fetch) => sum + fetch.fraction, 0) / running.length : null;
      chrome.runtime.sendMessage({ type: 'changed', fraction }).catch(() => {});
    }, 100);
  }

  /** Notifies the service worker that book `id` was freshly fetched so its
   * watch schedule resets (`background.js`). */
  tellFetched(id) {
    chrome.runtime.sendMessage({ type: 'fetched', id }).catch(() => {});
  }

  async reload() {
    try {
      this.books = await this.engine.call('documents');
      this.errorMessage = '';
    } catch (error) {
      this.books = [];
      this.errorMessage = `Couldn't load library: ${error.message}`;
    }
    this.changed();
  }

  book(id) {
    return this.books.find((book) => book.id === id);
  }

  outline(id) {
    return this.engine.call('outline', [id]);
  }

  /** Searches all chapters for `query`, returning up to `SEARCH_LIMIT` ranked snippets. */
  search(query, all = false) {
    return this.engine.call('search', [query, all ? 0x7fffffff : SEARCH_LIMIT]);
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

  /** Refetches book `id` from its source, replacing it on completion. */
  refetch(id) {
    if (this.book(id)) {
      this.refetchOf(id).start();
    }
  }

  /** Retries only missing pages and images for book `id`. */
  retryMissing(id) {
    if (this.book(id)?.missing.length) {
      this.refetchOf(id).retryMissing();
    }
  }

  /** Rediscovers book `id`'s source listing without downloading chapters and
   * returns URLs not yet present in the book. */
  async newPages(id, unasked = false) {
    const book = this.book(id);
    if (!book) {
      throw new Error(`Book ${id} was not found in the library`);
    }
    const [listed, outline] = await Promise.all([
      this.discovery.call(unasked ? 'pagesUnasked' : 'pagesAgain', [book.source], { loader: this.loader() }),
      this.outline(id),
    ]);
    // Strip URL fragments so different anchors on the same page deduplicate.
    const page = (address) => address.split('#')[0];
    const chapters = (sections) => sections.flatMap((section) => [page(section.source_url), ...chapters(section.sections)]);
    const kept = new Set(chapters(outline.sections));
    return [...new Set(addressesOf(listed).map(page))].filter((address) => !kept.has(address));
  }

  /** Renders book `id` for preview via the active EPUB plugin (`plugin` from
   * `previewPlugin`), returning chapter HTML strings and blob URLs for assets. */
  async preview(id, css, plugin) {
    const book = this.book(id);
    if (!book) {
      throw new Error(`Book ${id} was not found in the library`);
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
    // Map OPF spine paths to 1-based chapter display order.
    const sections = paths.map((path, at) => ({ display_order: at + 1, path }));
    return { sections, chapters, addresses };
  }

  /** Revokes blob URLs allocated for book `id`'s previous preview. */
  forgetPreview(id) {
    (this.previews.get(id) ?? []).forEach((address) => URL.revokeObjectURL(address));
    this.previews.delete(id);
  }

  /** Validates `tokenizer` (`{ name, format, bytes }`) by running the built-in
   * `chunks` plugin against an empty document; throws if the tokenizer is invalid. */
  async countsWith(tokenizer) {
    const { source } = (await providedPlugins()).plugins.find(({ id }) => id === 'chunks');
    const { manifest } = await this.plugin(source);
    const options = optionsOf(manifest);
    for (const name of tokenizersOf(manifest)) {
      options[name] = tokenizer;
    }
    await renderingOf(source, EMPTY, {}, { css: '', cover: null, options });
  }

  /** Evaluates plugin script `source` in the sandbox (optionally against a
   * custom `library`) and validates both engine `metadata` and Chrome `manifest`. */
  async plugin(source, library = null) {
    const { metadata, chrome } = await describedBy(source, library);
    return { metadata: await this.engine.call('checkPluginMetadata', [metadata]), manifest: checkManifest(chrome) };
  }

  /** Checks `repository` for built-in plugin updates and returns
   * `{ version, available }` (`available` is null when already up to date). */
  async checkPlugins(repository) {
    const available = await checkPlugins(repository ?? undefined);
    return { version: (await providedPlugins()).version, available };
  }

  /** Downloads, validates, and activates built-in plugins at commit `revision`. */
  updatePlugins(revision, repository) {
    return updatePlugins((source, library) => this.plugin(source, library), revision, repository ?? undefined);
  }

  /** Discards downloaded built-in plugin updates and reverts to bundled plugins. */
  forgetPluginsUpdate() {
    return forgetUpdate();
  }

  /** Exports book `id` using the selected enabled `plugins` and effective `css`,
   * returning `{ bytes, filename, formats }`. */
  async exportOf(id, rawConfig, css, plugins) {
    const book = this.book(id);
    if (!book) {
      throw new Error(`Book ${id} was not found in the library`);
    }
    const config = normalizeExportConfig(rawConfig ?? {}, undefined, plugins.map(({ metadata }) => metadata.id));
    const exporting = plugins.filter(({ metadata }) => config.formats.includes(metadata.id));
    if (!exporting.length) {
      throw new Error('Select at least one export format');
    }
    const exported = await this.exportPlugins(id, book, css, exporting);
    return { ...exported, formats: config.formats };
  }

  /** Exports book `id` and saves the result to the user's Downloads folder. */
  async exportBundle(id, rawConfig, css, plugins) {
    const { bytes, filename, formats } = await this.exportOf(id, rawConfig, css, plugins);
    return { download: await save(bytes, filename), path: filename, formats };
  }

  /** Batch-exports books `ids` into a single uncompressed `.zip`. Omits failed
   * books (returned in `failed`) and throws only if every book fails. */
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
      throw new Error(failed.length === 1 ? `“${failed[0].title}”: ${failed[0].reason}` : `None of the ${ids.length} books could be exported (e.g. “${failed[0].title}”: ${failed[0].reason})`);
    }
    const path = `ReadKnit ${files.length} books.zip`;
    return { download: await save(zipOf(files), path), path, failed };
  }

  /** Builds the `require("readknit-chrome")` context for each plugin (`css`,
   * generated PNG `cover`, and resolved `options` with downloaded tokenizers). */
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

  /** Runs `plugins` through the engine to export book `id`, returning
   * `{ bytes, filename }`. Single-plugin exports save directly; multi-plugin
   * exports bundle into group folders (named `-all-formats.zip` when all
   * built-in formats are included). */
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

  /** Returns the serializable library state snapshot for UI pages. */
  state() {
    return {
      books: this.books,
      errorMessage: this.errorMessage,
      // Expose in-progress New Book fetches as book refetches once stored;
      // a subsequent manual refetch of the same book takes precedence.
      refetches: Object.fromEntries([
        ...this.fetches.filter((fetch) => fetch.bookId !== null)
          .map((fetch) => [fetch.bookId, { first: true, finding: false, onlyMissing: false, fetch: fetch.summary, isWorking: fetch.isBusy }]),
        ...[...this.refetches].map(([id, refetch]) => [id, { ...refetch.summary, isWorking: refetch.isWorking }]),
      ]),
    };
  }
}
