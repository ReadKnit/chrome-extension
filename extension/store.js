import { Engine } from './engine/bridge.js';
import { loaderFor } from './loading.js';
import { addressesOf, sourceJson } from './books.js';
import { coverPng } from './cover.js';
import { exportFolder, normalizeExportConfig } from './exports.js';
import { describedBy, renderingOf } from './plugin-host.js';
import { checkManifest, optionsOf, tokenizersOf } from './plugin-manifest.js';
import { UPDATE, checkPlugins, forgetUpdate, providedPlugins, updatePlugins } from './plugin-repository.js';
import { ASSETS, assetsOf } from './plugins.js';
import { zipOf } from './zip.js';
import { OPFS_DIR, TokenizerStore } from './tokenizers.js';

const MEDIA_TYPES = { css: 'text/css', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };

const EMPTY = {
  details: { title: '', author: '', publisher: '', description: '', lang_code: '' },
  identifier: '',
  date: { day: 1, month: 1, year: 1970 },
  sections: [],
  assets: [],
  missing: [],
};

function packageOf(written) {
  const [[, zipped] = []] = written;
  return new Map(written.length === 1 && Array.isArray(zipped) ? zipped : written.filter(([, data]) => !Array.isArray(data)));
}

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
        }
      }
      this.soFar = null;
      this.storing = null;
    })();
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

  cancel() {
    if (!this.isBusy || this.cancelling) {
      return;
    }
    this.cancelling = true;
    this.reading?.stop(CANCELLED);
    this.reading = null;
    this.changed();
  }

  async start(sitemap, source) {
    if (sitemap.length === 0) {
      return;
    }
    const request = { urls: sitemap, source: sourceJson(source), follow_internal_links: source.follow_internal_links };
    this.request = request;
    await this.run(async () => {
      const document = await this.read('readPages', request);
      await this.storing;
      return this.store.keep(document, this.bookId === null ? request : { replacing: this.bookId, source: request.source });
    });
    if (this.state === 'done') {
      this.store.tellFetched(this.bookId);
    }
  }

  async refetch(bookId) {
    await this.run(async () => {
      const source = this.store.book(bookId)?.source ?? 'null';
      return this.store.keep(await this.read('readPagesAgain', source), { replacing: bookId, source });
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

async function save(bytes, filename) {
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
  constructor() {
    this.engine = new Engine();
    this.tokenizers = new TokenizerStore((tokenizer) => this.countsWith(tokenizer));
    this.discovery = new Engine();
    this.books = [];
    this.errorMessage = '';
    this.refetches = new Map();
    this.fetches = [];
    this.previews = new Map();
  }

  async deleteAll({ everything = false } = {}) {
    this.mustBeIdle();
    this.engine.stop('Library was deleted');
    await deleteFiles(everything ? [] : NOT_THE_LIBRARY);
    this.engine = new Engine();
    this.fetches = [];
    this.refetches.clear();
    [...this.previews.keys()].forEach((id) => this.forgetPreview(id));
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
    this.forgetPreview(id);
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

  async newPages(id, unasked = false) {
    const book = this.book(id);
    if (!book) {
      throw new Error(`Book ${id} was not found in the library`);
    }
    const [listed, outline] = await Promise.all([
      this.discovery.call(unasked ? 'pagesUnasked' : 'pagesAgain', [book.source], { loader: this.loader() }),
      this.outline(id),
    ]);
    const page = (address) => address.split('#')[0];
    const chapters = (sections) => sections.flatMap((section) => [page(section.source_url), ...chapters(section.sections)]);
    const kept = new Set(chapters(outline.sections));
    return [...new Set(addressesOf(listed).map(page))].filter((address) => !kept.has(address));
  }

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
    const sections = paths.map((path, at) => ({ display_order: at + 1, path }));
    return { sections, chapters, addresses };
  }

  forgetPreview(id) {
    (this.previews.get(id) ?? []).forEach((address) => URL.revokeObjectURL(address));
    this.previews.delete(id);
  }

  async countsWith(tokenizer) {
    const { source } = (await providedPlugins()).plugins.find(({ id }) => id === 'chunks');
    const { manifest } = await this.plugin(source);
    const options = optionsOf(manifest);
    for (const name of tokenizersOf(manifest)) {
      options[name] = tokenizer;
    }
    await renderingOf(source, EMPTY, {}, { css: '', cover: null, options });
  }

  async plugin(source, library = null) {
    const { metadata, chrome } = await describedBy(source, library);
    return { metadata: await this.engine.call('checkPluginMetadata', [metadata]), manifest: checkManifest(chrome) };
  }

  async checkPlugins(repository) {
    const available = await checkPlugins(repository ?? undefined);
    return { version: (await providedPlugins()).version, available };
  }

  updatePlugins(revision, repository) {
    return updatePlugins((source, library) => this.plugin(source, library), revision, repository ?? undefined);
  }

  forgetPluginsUpdate() {
    return forgetUpdate();
  }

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

  async exportBundle(id, rawConfig, css, plugins) {
    const { bytes, filename, formats } = await this.exportOf(id, rawConfig, css, plugins);
    return { download: await save(bytes, filename), path: filename, formats };
  }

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
