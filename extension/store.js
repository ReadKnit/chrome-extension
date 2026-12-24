import { Engine } from './engine/bridge.js';
import { loaderFor } from './loading.js';
import { pageUpdates, sourceJson } from './books.js';
import { coverPng, faviconPng } from './cover.js';
import { exportFolder, normalizeExportConfig } from './exports.js';
import { describedBy, renderingOf } from './plugin-host.js';
import { checkManifest, optionsOf, tokenizersOf } from './plugin-manifest.js';
import { UPDATE, checkPlugins, forgetUpdate, providedPlugins, updatePlugins } from './plugin-repository.js';
import { ASSETS, assetsOf } from './plugins.js';
import { zipOf } from './zip.js';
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
    this.runs = 0;
    this.reading = null;
    this.begin('idle');
  }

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

  changed() {
    this.store.changed();
  }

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
        try {
          await this.storing;
        } finally {
          await this.store.reload();
        }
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

  cancel() {
    if (!this.isBusy || this.cancelling) {
      return;
    }
    this.cancelling = true;
    this.reading?.stop(CANCELLED);
    this.reading = null;
    this.changed();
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
      await this.store.engine.call('storeMissingRead', [bookId, await this.read('readMissingOf', document)]);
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
  constructor() {
    this.engine = new Engine();
    this.tokenizers = new TokenizerStore((tokenizer) => this.countsWith(tokenizer));
    this.discovery = new Engine();
    this.books = [];
    this.errorMessage = '';
    this.refetches = new Map();
    this.fetches = [];
  }

  async deleteAll({ everything = false } = {}) {
    this.mustBeIdle();
    this.engine.stop('Library was deleted');
    await deleteFiles(everything ? [] : NOT_THE_LIBRARY);
    this.engine = new Engine();
    this.fetches = [];
    this.refetches.clear();
    await this.reload();
  }

  mustBeIdle() {
    if (this.running.length) {
      throw new Error('A book is currently being fetched. Try again after it finishes.');
    }
  }

  loader() {
    return loaderFor();
  }

  keep(document, request) {
    return this.engine.call('store', [document, request]);
  }

  get everyFetch() {
    return [...this.fetches, ...[...this.refetches.values()].map((refetch) => refetch.fetch)];
  }

  cancel(id) {
    this.everyFetch.find((fetch) => fetch.id === id)?.cancel();
  }

  newFetch(name) {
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

  changed() {
    this.telling ??= setTimeout(() => {
      this.telling = null;
      const running = this.running;
      const fraction = running.length ? running.reduce((sum, fetch) => sum + fetch.fraction, 0) / running.length : null;
      chrome.runtime.sendMessage({ type: 'changed', fraction }).catch(() => {});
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

  async delete(id) {
    await this.engine.call('deleteDocument', [id]);
    this.refetches.delete(id);
    await this.reload();
  }

  refetchOf(id) {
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

  async newPages(id, unasked = false, withTitles = false) {
    const book = this.book(id);
    if (!book) {
      throw new Error(`Book ${id} was not found in the library`);
    }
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

  async exportBooks(ids, rawConfig, css, plugins) {
    if (!ids.length) {
      throw new Error('Select at least one book');
    }
    const config = normalizeExportConfig(rawConfig ?? {}, undefined, plugins.map(({ metadata }) => metadata.id));
    const exporting = plugins.filter(({ metadata }) => config.formats.includes(metadata.id));
    if (!exporting.length) {
      throw new Error('Select at least one export format');
    }
    const files = [];
    const failed = [];
    for (const id of ids) {
      try {
        const book = this.book(id);
        if (!book) {
          throw new Error(`Book ${id} was not found in the library`);
        }
        const { bytes, filename } = await this.exportPlugins(id, book, css[id] ?? '', exporting);
        files.push([filename, bytes]);
      } catch (error) {
        if (ids.length === 1) {
          throw error;
        }
        failed.push({ id, title: this.book(id)?.title ?? String(id), reason: error.message });
      }
    }
    if (!files.length) {
      throw new Error(`None of the ${ids.length} books could be exported (e.g. “${failed[0].title}”: ${failed[0].reason})`);
    }
    const [path, bytes] = ids.length === 1 ? files[0] : [`ReadKnit ${files.length} books.zip`, zipOf(files)];
    return { download: await save(bytes, path), path, failed };
  }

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

  async exportPlugins(id, book, css, plugins) {
    const [extensions, assets, provided] = await Promise.all([
      this.forPlugins(book, css, plugins),
      Promise.all(plugins.map(assetsOf)),
      providedPlugins(),
    ]);
    const added = new Map(plugins.map((plugin, at) => [plugin.metadata.id, { ...plugin, extension: extensions[at] }]));
    const loader = {
      render: async (plugin, document, handed) => {
        const { metadata, source, extension, library } = added.get(plugin);
        try {
          return await renderingOf(source, document, handed, extension, library);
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

  state() {
    return {
      books: this.books,
      errorMessage: this.errorMessage,
      refetches: Object.fromEntries([
        ...this.fetches.filter((fetch) => fetch.bookId !== null)
          .map((fetch) => [fetch.bookId, { first: true, finding: false, onlyMissing: false, fetch: fetch.summary, isWorking: fetch.isBusy }]),
        ...[...this.refetches].map(([id, refetch]) => [id, { ...refetch.summary, isWorking: refetch.isWorking }]),
      ]),
    };
  }
}
