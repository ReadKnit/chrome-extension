import { askBackground } from './messages.js';
import { exportStep } from './export-job.js';
import { Engine } from './engine/bridge.js';
import { loaderFor } from './loading.js';
import { attachMedia, removeMedia } from './media.js';
import { chaptersIn, pageOf, pageUpdates, sourceJson, sourceOf } from './books.js';
import { coverPng, faviconPng } from './cover.js';
import { exportFolder } from './exports.js';
import { describedBy, renderingOf } from './plugin-host.js';
import { checkManifest, optionsOf, tokenizersOf } from './plugin-manifest.js';
import { UPDATE, checkPlugins, forgetUpdate, providedPlugins, updatePlugins } from './plugin-repository.js';
import { ASSETS, assetsOf } from './plugins.js';
import { saveArchive } from './zip.js';
import { OPFS_DIR, TokenizerStore } from './tokenizers.js';

const EMPTY = {
  details: { title: '', author: '', publisher: '', description: '', lang_code: '' },
  identifier: '',
  date: { day: 1, month: 1, year: 1970 },
  sections: [],
  assets: [],
  missing: [],
};

const KEPT_FETCHES = 5;

const SEARCH_LIMIT = 50;

let fetchIds = 0;

const CANCELLED = 'Download was canceled';

class BookFetch {
  constructor(store, name = '') {
    this.store = store;
    this.id = ++fetchIds;
    this.name = name;
    this.reading = null;
    this.begin('idle');
  }

  begin(state) {
    Object.assign(this, {
      state, reason: '', bookId: null, replacing: false,
      exportOnly: false, exporting: false, filename: '',
      pagesDone: 0, pagesTotal: 0, imagesDone: 0, imagesTotal: 0, failures: [], currentPage: null,
      failedPages: [], readSoFar: 0, soFar: null, storing: null, cancelling: false,
    });
    this.store.changed();
  }

  get isBusy() {
    return this.state === 'fetching';
  }

  get title() {
    return this.store.book(this.bookId)?.title ?? this.name;
  }

  get hasTotals() {
    return this.pagesTotal + this.imagesTotal > 0;
  }

  get fraction() {
    const total = this.pagesTotal + this.imagesTotal;
    return total ? Math.min(1, (this.pagesDone + this.imagesDone) / total) : 0;
  }

  get progressText() {
    if (this.cancelling) return 'Canceling…';
    if (this.exporting) return this.exportStage;
    const counted = [[this.pagesDone, this.pagesTotal, 'pages'], [this.imagesDone, this.imagesTotal, 'images']]
      .filter(([, total]) => total > 0)
      .map(([done, total, name]) => this.state === 'done' && done === total
        ? `${done} ${done === 1 ? name.slice(0, -1) : name}`
        : `${done} of ${total} ${name}`);
    return counted.join(' · ') || 'Starting…';
  }

  get summary() {
    const { id, title, state, reason, bookId, failures, failedPages, readSoFar, fraction, progressText, cancelling } = this;
    return {
      id, title, state, reason, bookId, replacing: this.replacing,
      exportOnly: this.exportOnly, exporting: this.exporting, filename: this.filename,
      failures, failedPages, readSoFar, fraction, progressText, cancelling,
    };
  }

  observe({ event, download, reason, document, count, url }) {
    if (event === 'readSoFar') return this.keepSoFar(document);
    if (event === 'processing') this.currentPage = url;
    if (event === 'pages') this.pagesTotal += count;
    if (event === 'images') this.imagesTotal += count;
    if (download) {
      const page = download.media_type.includes('html');
      if (page) {
        this.pagesDone++;
        this.processed?.push({ url: download.url, failed: event === 'failure' });
        this.currentPage = null;
      } else this.imagesDone++;
      if (event === 'failure') {
        this.failures.push(`${download.url}: ${reason}`);
        if (page) this.failedPages.push(download.url);
      }
    }
    this.store.changed({ progressOnly: true });
  }

  read(method, argument) {
    if (this.cancelling) {
      throw new Error(CANCELLED);
    }
    this.reading ??= new Engine();
    return this.reading.call(method, [argument], { loader: this.store.loader(), observer: (message) => this.observe(message) });
  }

  async save(document, request) {
    const origin = sourceOf(this.store.book(request.replacing));
    if (request.merge) return this.store.keep(document, { ...request, origin });
    if (!origin?.media?.length) return this.store.keep(document, request);

    // Retain recordings from older versions only for chapters that survive the update.
    const pages = new Set(Array.from(chaptersIn(document.sections), ({ chapter }) => pageOf(chapter.attribution.source)));
    const media = origin.media.filter(entry => pages.has(entry.page));
    const source = sourceJson({ ...JSON.parse(request.source), media });
    const id = await this.store.keep(document, { ...request, source });
    await removeMedia(origin.media.filter(entry => !pages.has(entry.page)))
      .catch(() => this.failures.push('Could not remove old media files'));
    return id;
  }

  async keep(document, partial = false) {
    const request = await this.saveRequest;
    if (this.cancelling) throw new Error(CANCELLED);
    const options = { ...request, replacing: this.bookId ?? undefined };
    return partial ? this.store.keep(document, options) : this.save(document, options);
  }

  keepSoFar(document) {
    this.soFar = document;
    if (!this.storing) {
      const work = (async () => {
        try {
          while (this.soFar && !this.cancelling && this.isBusy) {
            const latest = this.soFar;
            this.soFar = null;
            try {
              this.bookId = await this.keep(latest, true);
              this.readSoFar += 1;
              await this.store.reload();
            } catch (error) {
              if (error?.message === CANCELLED || this.cancelling) {
                break;
              }
              this.reading?.stop(error.message);
              throw error;
            }
          }
        } finally {
          this.soFar = null;
        }
      })();
      this.storing = work;
      work.then(() => {
        if (this.storing === work) this.storing = null;
      }, () => {});
    }
    return this.storing;
  }

  run(work) {
    if (this.isBusy) return this.finished;
    this.finished = this.perform(work);
    return this.finished;
  }

  async perform(work) {
    this.begin('fetching');
    try {
      let bookId;
      try {
        bookId = await work();
      } finally {
        this.reading?.stop(CANCELLED);
        this.reading = null;
        try {
          await this.storing;
        } finally {
          await this.store.reload();
        }
      }
      this.bookId = bookId;
      this.state = 'done';
    } catch (error) {
      this.state = this.cancelling ? 'cancelled' : 'failed';
      if (!this.cancelling) this.reason = error.message;
    } finally {
      this.cancelling = false;
      this.store.changed();
    }
  }

  cancel() {
    if (!this.isBusy || this.cancelling) return;
    if (this.exporting) {
      this.exportController.abort(new Error('Export canceled'));
      return;
    }
    this.cancelling = true;
    this.reading?.stop(CANCELLED);
    this.reading = null;
    this.store.changed();
  }

  async start(sitemap, source, faviconUrl, { replacing, merge, exportOnly = false, plugins, css } = {}) {
    if (!sitemap.length) return;
    const request = { replacing, merge, urls: sitemap, source: sourceJson(source), follow_internal_links: source.follow_internal_links, exportOnly };
    await this.run(async () => {
      this.exportOnly = exportOnly;
      if (!exportOnly) {
        this.bookId = replacing ?? null;
        this.replacing = replacing != null;
        this.saveRequest = faviconPng(source.address, faviconUrl).then((favicon) => ({
          ...request, source: sourceJson({ ...source, favicon }),
        }));
      }
      const document = await this.read('readPages', request);
      await this.storing;
      if (this.cancelling) throw new Error(CANCELLED);
      if (!exportOnly) this.bookId = await this.keep(document);
      if (plugins) {
        this.exporting = true;
        this.exportController = new AbortController();
        const { signal } = this.exportController;
        this.exportStage = 'Preparing export…';
        this.store.changed();
        try {
          // Merge exports the full updated book. Export alone never touches the library.
          const book = exportOnly ? { ...document.details, document }
            : merge ? this.store.requireBook(this.bookId) : { ...document.details, id: this.bookId };
          const render = await exportStep(signal, 'preparing export formats', () => this.store.prepareExport(plugins, signal));
          this.exportStage = 'Exporting…';
          this.store.changed();
          const file = await renderFile(render, book, css, plugins, signal);
          this.exportStage = 'Saving to Downloads…';
          this.store.changed();
          this.filename = (await save(file.bytes, file.filename, signal)).filename;
        } catch (error) {
          this.reason = signal.aborted ? 'Export canceled.' : "Couldn't export: " + error.message;
          if (exportOnly) throw new Error(this.reason);
        } finally {
          this.exportController = null;
          this.exporting = false;
        }
      }
      return this.bookId;
    });
    if (this.state === 'done' && !exportOnly) this.store.tellFetched(this.bookId);
  }

  async refetch(bookId) {
    await this.run(async () => {
      const source = this.store.book(bookId)?.source ?? 'null';
      const origin = JSON.parse(source);
      const icon = origin?.address && !origin.favicon ? faviconPng(origin.address) : null;
      const document = await this.read('readPagesAgain', source);
      const favicon = await icon;
      if (this.cancelling) throw new Error(CANCELLED);
      return this.save(document, { replacing: bookId, source: favicon ? sourceJson({ ...origin, favicon }) : source });
    });
  }

  async retryMissing(bookId) {
    await this.run(async () => {
      const document = await this.store.engine.call('document', [bookId]);
      const recovered = await this.read('readMissingOf', document);
      if (this.cancelling) throw new Error(CANCELLED);
      await this.store.engine.call('storeMissingRead', [bookId, recovered]);
      return bookId;
    });
  }
}

class BookRefetch {
  constructor(store, bookId) {
    this.bookId = bookId;
    this.onlyMissing = false;
    this.fetch = new BookFetch(store);
  }

  get isWorking() {
    return this.fetch.isBusy;
  }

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

const NOT_THE_LIBRARY = [ASSETS, UPDATE, OPFS_DIR];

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

const DOWNLOAD_TYPES = new Map([
  ['zip', 'application/zip'],
  ['epub', 'application/epub+zip'],
  ['json', 'application/json'],
  ['html', 'text/html'],
  ['txt', 'text/plain'],
]);

// Chrome rejects invisible formatting characters, including soft hyphens and
// direction marks copied from a page title. Keep them in the book itself.
const downloadName = name => name.replace(/[\p{Cc}\p{Cf}\p{Noncharacter_Code_Point}]/gu, '-');

function renderFile(render, book, css, plugins, signal) {
  // Each plugin gets up to a minute in the sandbox.
  return exportStep(signal, 'rendering the book', () => render(book, css), 120_000 + plugins.length * 60_000);
}

async function save(bytes, filename, signal) {
  signal?.throwIfAborted();
  const extension = filename.split('.').pop().toLowerCase();
  const blob = new Blob([bytes], { type: DOWNLOAD_TYPES.get(extension) ?? 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  try {
    return await askBackground('download', { url, filename: downloadName(filename), signal });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export class Store {
  constructor() {
    this.engine = new Engine();
    this.tokenizers = new TokenizerStore((tokenizer) => this.countsWith(tokenizer));
    this.discovery = new Engine();
    this.books = [];
    this.errorMessage = '';
    this.refetches = new Map();
    this.fetches = [];
    this.deleting = new Set();
    this.resetting = false;
  }

  async deleteAll({ everything = false } = {}) {
    this.requireAvailable();
    if (this.running.length || this.deleting.size) {
      throw new Error('A book is currently being downloaded or deleted. Try again after it finishes.');
    }
    this.resetting = true;
    try {
      this.engine.stop('Library is being reset');
      try {
        await deleteFiles(everything ? [] : NOT_THE_LIBRARY);
      } finally {
        this.engine = new Engine();
        this.fetches = [];
        this.refetches.clear();
        await this.reload();
      }
    } finally {
      this.resetting = false;
    }
  }

  requireAvailable(id) {
    if (this.resetting || this.deleting.has(id)) throw new Error('Deletion in progress. Try again shortly.');
  }

  loader() {
    return loaderFor();
  }

  keep(document, request) {
    this.requireAvailable(request.replacing);
    return this.engine.call('store', [document, request]);
  }

  get everyFetch() {
    return [...this.fetches, ...[...this.refetches.values()].map((refetch) => refetch.fetch)];
  }

  cancel(id) {
    this.everyFetch.find((fetch) => fetch.id === id)?.cancel();
  }

  requireIdle(id) {
    this.requireAvailable(id);
    if (id == null) return;
    if (this.refetches.get(id)?.isWorking || this.fetches.some((fetch) => fetch.isBusy && fetch.bookId === id)) {
      throw new Error('This book is already being downloaded. Try again after it finishes.');
    }
  }

  newFetch(name, replacing) {
    this.requireIdle(replacing);
    if (replacing != null) {
      this.requireBook(replacing);
      this.refetches.delete(replacing);
    }
    const fetch = new BookFetch(this, name);
    // Only popup jobs retain link history, never background refetches.
    fetch.processed = [];
    const kept = this.fetches.filter((other) => other.isBusy);
    const ended = this.fetches.filter((other) => !other.isBusy).slice(0, KEPT_FETCHES - 1);
    this.fetches = [fetch, ...kept, ...ended];
    return fetch;
  }

  dismiss(id) {
    this.fetches = this.fetches.filter((fetch) => fetch.id !== id || fetch.isBusy);
    this.changed();
  }

  fetchList() {
    return this.fetches.map((fetch) => fetch.summary);
  }

  // Only an expanded popup asks for history. Keep it out of progress broadcasts.
  fetchLinks(id, offset = 0) {
    const fetch = this.fetches.find((item) => item.id === id);
    if (!fetch) return null;
    const active = fetch.isBusy && !fetch.cancelling;
    return {
      current: active ? fetch.currentPage : null,
      processed: fetch.processed.slice(offset, offset + 200),
      total: fetch.processed.length,
    };
  }

  get running() {
    return this.everyFetch.filter((fetch) => fetch.isBusy);
  }

  changed({ progressOnly = false } = {}) {
    if (!progressOnly) this.needsReload = true;
    this.telling ??= setTimeout(() => {
      this.telling = null;
      const running = this.running;
      const fraction = running.length
        ? running.reduce((sum, fetch) => sum + fetch.fraction, 0) / running.length : null;
      const refetches = this.needsReload ? undefined : this.fetchProgress();
      this.needsReload = false;
      chrome.runtime.sendMessage({ type: 'changed', fraction, refetches }).catch(() => {});
    }, 100);
  }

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

  async chapter(id, order) {
    const chapter = await this.engine.call('chapter', [id, order]);
    return attachMedia(chapter, sourceOf(this.book(id))?.media);
  }

  outline(id) {
    return this.engine.call('outline', [id]);
  }

  search(query) {
    return this.engine.call('search', [query, SEARCH_LIMIT]);
  }

  async update(id, details) {
    await this.engine.call('updateDetails', [id, details]);
    await this.reload();
  }

  async deleteBooks(ids) {
    const selected = new Set(ids);
    for (const id of selected) this.requireAvailable(id);
    for (const id of selected) this.deleting.add(id);
    try {
      const active = this.fetches.filter((fetch) => fetch.isBusy && selected.has(fetch.bookId));
      for (const id of selected) {
        const refetch = this.refetches.get(id);
        if (refetch?.isWorking) active.push(refetch.fetch);
      }
      for (const fetch of active) fetch.cancel();
      await Promise.all(active.map((fetch) => fetch.finished));
      const failed = {};
      for (const id of selected) {
        try {
          await this.engine.call('deleteDocument', [id]);
          this.refetches.delete(id);
          await removeMedia(sourceOf(this.book(id))?.media);
        } catch (error) {
          failed[id] = error.message;
        }
      }
      await this.reload();
      return failed;
    } finally {
      for (const id of selected) this.deleting.delete(id);
    }
  }

  refetchOf(id) {
    this.requireIdle(id);
    if (!this.refetches.has(id)) {
      this.refetches.set(id, new BookRefetch(this, id));
    }
    return this.refetches.get(id);
  }

  refetch(id) {
    if (this.book(id)) {
      this.refetchOf(id).start();
    }
  }

  retryMissing(id) {
    if (this.book(id)?.missing.length) {
      this.refetchOf(id).retryMissing();
    }
  }

  requireBook(id) {
    const book = this.book(id);
    if (!book) throw new Error(`Book ${id} was not found in the library`);
    return book;
  }

  async newPages(id, unasked = false, withTitles = false) {
    const book = this.requireBook(id);
    const [listed, outline] = await Promise.all([
      this.discovery.call(unasked ? 'pagesUnasked' : 'pagesAgain', [book.source], { loader: this.loader() }),
      this.outline(id),
    ]);
    const updates = pageUpdates(listed, outline.sections);
    return withTitles ? updates : updates.newPages;
  }

  async countsWith(tokenizer) {
    const { source, library } = (await providedPlugins()).plugins.find(({ id }) => id === 'chunks');
    const { manifest } = await this.plugin(source, library);
    const options = optionsOf(manifest);
    for (const name of tokenizersOf(manifest)) {
      options[name] = tokenizer;
    }
    await renderingOf(source, EMPTY, {}, { css: '', cover: null, options }, library);
  }

  async plugin(source, library = null) {
    const { metadata, chrome } = await describedBy(source, library);
    return { metadata: await this.engine.call('checkPluginMetadata', [metadata]), manifest: checkManifest(chrome) };
  }

  async checkPlugins(repository) {
    const available = await checkPlugins(repository ?? undefined);
    return { version: (await providedPlugins()).version, available };
  }

  updatePlugins(revision, repository, ids, complete) {
    return updatePlugins((source, library) => this.plugin(source, library), revision, repository ?? undefined, ids, complete);
  }

  forgetPluginsUpdate() {
    return forgetUpdate();
  }

  async exportBooks(ids, css, plugins, signal) {
    if (!ids.length) throw new Error('Select at least one book');
    if (!plugins.length) throw new Error('Select at least one export format');
    const render = await exportStep(signal, 'preparing export formats', () => this.prepareExport(plugins, signal));
    const failed = [];
    const renderBook = (id) => {
      this.requireIdle(id);
      return renderFile(render, this.requireBook(id), css[id] ?? '', plugins, signal);
    };
    if (ids.length === 1) {
      const { bytes, filename } = await renderBook(ids[0]);
      const saved = await save(bytes, filename, signal);
      return { download: saved.id, path: saved.filename, failed };
    }
    const root = await exportStep(signal, 'opening temporary storage', () => navigator.storage.getDirectory());
    const saved = await saveArchive(root, async (add) => {
      for (const id of ids) {
        let file;
        try {
          file = await renderBook(id);
        } catch (error) {
          signal?.throwIfAborted();
          failed.push({ id, title: this.book(id)?.title ?? String(id), reason: error.message });
          continue;
        }
        // A write error invalidates the entire archive.
        await exportStep(signal, 'writing the archive', () => add(downloadName(file.filename), file.bytes));
      }
      if (failed.length === ids.length) {
        throw new Error(`None of the ${ids.length} books could be exported (e.g. “${failed[0].title}”: ${failed[0].reason})`);
      }
    }, file => save(file, `ReadKnit ${ids.length - failed.length} books.zip`, signal), signal);
    return { download: saved.id, path: saved.filename, failed };
  }

  async prepareExport(plugins, signal) {
    const formats = new Map();
    const tokenizers = new Map();
    for (const { metadata, manifest, source, library, options: set } of plugins) {
      const options = optionsOf(manifest, set);
      for (const name of tokenizersOf(manifest)) {
        const spec = options[name];
        if (!tokenizers.has(spec)) tokenizers.set(spec, await this.tokenizers.ensure(spec));
        options[name] = tokenizers.get(spec);
      }
      formats.set(metadata.id, { name: metadata.name, source, library, options });
    }
    const exports = await Promise.all(plugins.map(async (plugin) => ({
      metadata: plugin.metadata, assets: await assetsOf(plugin, signal), folder: exportFolder(plugin.group),
    })));
    const all = exports.length > 1 && (await providedPlugins()).plugins.every(({ id }) => formats.has(id));
    return async (book, css) => {
      const cover = { type: 'png', data: await coverPng(book.title, book.publisher) };
      signal?.throwIfAborted();
      const loader = {
        async render(plugin, document, assets) {
          const { name, source, library, options } = formats.get(plugin);
          try {
            return await renderingOf(source, document, assets, { css, cover, options }, library, signal);
          } catch (error) {
            throw Object.assign(error, { message: `${name}: ${error.message}` });
          }
        },
      };
      return this.engine.call('exportBook', [book.id ?? book.document, exports, all], { loader });
    };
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

  fetchProgress() {
    return Object.fromEntries([
      ...this.fetches.filter((fetch) => fetch.bookId !== null).reverse()
        .map((fetch) => [fetch.bookId, { first: !fetch.replacing, finding: false, onlyMissing: false, fetch: fetch.summary, isWorking: fetch.isBusy }]),
      ...[...this.refetches].map(([id, refetch]) => [id, { ...refetch.summary, isWorking: refetch.isWorking }]),
    ]);
  }

  state() {
    return { books: this.books, errorMessage: this.errorMessage, refetches: this.fetchProgress() };
  }
}
