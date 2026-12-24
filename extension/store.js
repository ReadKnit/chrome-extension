import { askBackground } from './messages.js';
import { Engine } from './engine/bridge.js';
import { loaderFor } from './loading.js';
import { pageUpdates, sourceJson } from './books.js';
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

const CANCELLED = 'Fetch was canceled';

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
      state, reason: '', bookId: null, pagesDone: 0, pagesTotal: 0, imagesDone: 0, imagesTotal: 0, failures: [],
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

  observe({ event, download, reason, document, count }) {
    if (event === 'readSoFar') return this.keepSoFar(document);
    if (event === 'pages') this.pagesTotal += count;
    if (event === 'images') this.imagesTotal += count;
    if (download) {
      const page = download.media_type.includes('html');
      if (page) this.pagesDone++;
      else this.imagesDone++;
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

  async keep(document) {
    const request = await this.saveRequest;
    if (this.cancelling) throw new Error(CANCELLED);
    return this.store.keep(document, this.bookId === null ? request : { replacing: this.bookId, source: request.source });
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
              this.bookId = await this.keep(latest);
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
    if (!this.isBusy || this.cancelling) {
      return;
    }
    this.cancelling = true;
    this.reading?.stop(CANCELLED);
    this.reading = null;
    this.store.changed();
  }

  async start(sitemap, source, faviconUrl) {
    if (sitemap.length === 0) {
      return;
    }
    const request = { urls: sitemap, source: sourceJson(source), follow_internal_links: source.follow_internal_links };
    await this.run(async () => {
      this.saveRequest = faviconPng(source.address, faviconUrl).then((favicon) => ({
        ...request, source: sourceJson({ ...source, favicon }),
      }));
      const document = await this.read('readPages', request);
      await this.storing;
      return this.keep(document);
    });
    if (this.state === 'done') {
      this.store.tellFetched(this.bookId);
    }
  }

  async refetch(bookId) {
    await this.run(async () => {
      const source = this.store.book(bookId)?.source ?? 'null';
      const origin = JSON.parse(source);
      const icon = origin?.address && !origin.favicon ? faviconPng(origin.address) : null;
      const document = await this.read('readPagesAgain', source);
      const favicon = await icon;
      if (this.cancelling) throw new Error(CANCELLED);
      return this.store.keep(document, { replacing: bookId, source: favicon ? sourceJson({ ...origin, favicon }) : source });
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

async function save(bytes, filename) {
  const extension = filename.split('.').pop().toLowerCase();
  const blob = new Blob([bytes], { type: DOWNLOAD_TYPES.get(extension) ?? 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  try {
    return await askBackground('download', { url, filename });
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
      throw new Error('A book is currently being fetched or deleted. Try again after it finishes.');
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

  newFetch(name) {
    this.requireAvailable();
    const fetch = new BookFetch(this, name);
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

  get running() {
    return this.everyFetch.filter((fetch) => fetch.isBusy);
  }

  changed({ progressOnly = false } = {}) {
    if (!progressOnly) this.needsReload = true;
    this.telling ??= setTimeout(() => {
      this.telling = null;
      const running = this.running;
      const fraction = running.length ? running.reduce((sum, fetch) => sum + fetch.fraction, 0) / running.length : null;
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
    this.requireAvailable(id);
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

  async exportBooks(ids, css, plugins) {
    if (!ids.length) throw new Error('Select at least one book');
    if (!plugins.length) throw new Error('Select at least one export format');
    const render = await this.prepareExport(plugins);
    const failed = [];
    const renderBook = (id) => render(this.requireBook(id), css[id] ?? '');
    if (ids.length === 1) {
      const { bytes, filename } = await renderBook(ids[0]);
      const saved = await save(bytes, filename);
      return { download: saved.id, path: saved.filename, failed };
    }
    const saved = await saveArchive(await navigator.storage.getDirectory(), async (add) => {
      for (const id of ids) {
        let file;
        try {
          file = await renderBook(id);
        } catch (error) {
          failed.push({ id, title: this.book(id)?.title ?? String(id), reason: error.message });
          continue;
        }
        // A write error invalidates the entire archive.
        await add(file.filename, file.bytes);
      }
      if (failed.length === ids.length) {
        throw new Error(`None of the ${ids.length} books could be exported (e.g. “${failed[0].title}”: ${failed[0].reason})`);
      }
    }, file => save(file, `ReadKnit ${ids.length - failed.length} books.zip`));
    return { download: saved.id, path: saved.filename, failed };
  }

  async prepareExport(plugins) {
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
      metadata: plugin.metadata, assets: await assetsOf(plugin), folder: exportFolder(plugin.group),
    })));
    const all = exports.length > 1 && (await providedPlugins()).plugins.every(({ id }) => formats.has(id));
    return async (book, css) => {
      const cover = { type: 'png', data: await coverPng(book.title, book.publisher) };
      const loader = {
        async render(plugin, document, assets) {
          const { name, source, library, options } = formats.get(plugin);
          try {
            return await renderingOf(source, document, assets, { css, cover, options }, library);
          } catch (error) {
            throw Object.assign(error, { message: `${name}: ${error.message}` });
          }
        },
      };
      return exports.length === 1
        ? this.engine.call('exportPlugin', [book.id, exports[0].metadata, exports[0].assets], { loader })
        : this.engine.call('exportPlugins', [book.id, exports, all], { loader });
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
      ...this.fetches.filter((fetch) => fetch.bookId !== null)
        .map((fetch) => [fetch.bookId, { first: true, finding: false, onlyMissing: false, fetch: fetch.summary, isWorking: fetch.isBusy }]),
      ...[...this.refetches].map(([id, refetch]) => [id, { ...refetch.summary, isWorking: refetch.isWorking }]),
    ]);
  }

  state() {
    return { books: this.books, errorMessage: this.errorMessage, refetches: this.fetchProgress() };
  }
}
