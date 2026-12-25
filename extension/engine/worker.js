import { matchingBooks, mergePages } from './merge.js';
import { serial } from '../serial.js';
import { renderChapter, chapterHeadings } from './chapter.js';
import { readBook } from '../mcp-read.js';

import init, * as wasm from './generated/rknit_wasm.js';
import { Mailbox, decodeWrites } from './bridge.js';

const LIBRARY_NAME = 'library.sqlite3';

let ready;
let library;
const mailbox = new Mailbox();
let current = 0;

function ask(question) {
  try {
    return mailbox.ask((message) => postMessage(message), current, question);
  } catch (error) {
    error.code ??= error.status ? wasm.errorCodeForHttpStatus(error.status) : 'unspecified';
    throw error;
  }
}

const loader = {
  page(url, chapter) {
    // The worker consumes one chapter at a time, even when the loader prefetches others.
    if (chapter !== false) postMessage({ type: 'progress', call: current, event: 'processing', url });
    const page = JSON.parse(new TextDecoder().decode(ask({ kind: 'page', url })));
    // Older engines call page(url) and expect a string.
    return chapter === undefined ? page.text : page;
  },
  file: (url) => ask({ kind: 'file', url }),
  willDownload: (urls) => postMessage({ type: 'willDownload', call: current, urls }),
  hold: (site, seconds) => postMessage({ type: 'hold', call: current, site, seconds: seconds ?? null }),
  courtesy: undefined,
};

const soFar = { taking: false, pages: 0, done: 0, takenAt: -1 };

function downloaded(event, download, reason) {
  if (download.media_type.includes('html')) soFar.done++;
  postMessage({ type: 'progress', call: current, event, download, reason });
}

const observer = {
  didDownload: (download) => downloaded('download', download),
  didFail: (download, reason) => {
    downloaded('failure', download, reason);
    return true;
  },
  willDownloadPages: (count) => {
    soFar.pages += count;
    postMessage({ type: 'progress', call: current, event: 'pages', count });
  },
  willDownloadImages: (count) => postMessage({ type: 'progress', call: current, event: 'images', count }),
  wantsReadSoFar: () => {
    const { taking, pages, done, takenAt } = soFar;
    const wanted = taking && done !== takenAt
      && (takenAt < 0 || done >= pages || done - takenAt >= Math.max(1, Math.floor(takenAt / 8)));
    if (wanted) {
      soFar.takenAt = done;
    }
    return wanted;
  },
  readSoFar: (document) => postMessage({ type: 'progress', call: current, event: 'readSoFar', document }),
};

function readPages(request) {
  Object.assign(soFar, { taking: !request.exportOnly && request.replacing == null, pages: 0, done: 0, takenAt: -1 });
  try {
    return wasm.readPages(request, loader, observer);
  } finally {
    soFar.taking = false;
  }
}

const pluginOf = (metadata) => ({
  metadata,
  render(document, capabilities, output) {
    const assets = Object.fromEntries((metadata.approved_deps ?? []).map(({ id }) => [id, capabilities.downloader(id).download()]));
    for (const [path, data] of decodeWrites(ask({ kind: 'render', plugin: metadata.id, document, assets }))) {
      if (Array.isArray(data)) {
        output.zip(path, data);
      } else {
        output.write(path, data);
      }
    }
  },
});

async function opened() {
  library ??= await wasm.Library.open(LIBRARY_NAME);
  return library;
}

const calls = {
  mcpRead: async (query, allowed) => readBook(await opened(), query, allowed),
  documents: async () => (await opened()).documents(),
  headings: async (id, order) => chapterHeadings((await opened()).section(id, order).blocks),
  chapter: async (id, order) => renderChapter(await opened(), id, order),
  outline: async (id) => (await opened()).outline(id),
  search: async (query, limit) => (await opened()).search(query, limit),
  updateDetails: async (id, details) => (await opened()).updateDetails(id, details),
  deleteDocument: async (id) => (await opened()).deleteDocument(id),
  document: async (id) => (await opened()).document(id),
  matchingBooks: async (urls) => matchingBooks(await opened(), urls),
  store: async (document, request) => {
    const library = await opened();
    if (!request.merge) return library.store(document, request);
    const saved = library.document(request.replacing);
    const source = mergePages(saved, document, request.source, request.origin);
    return library.store(saved, { replacing: request.replacing, source });
  },
  storeMissingRead: async (id, document) => (await opened()).storeMissingRead(id, document),
  readPages: async (request) => readPages(request),
  readPagesAgain: async (source) => wasm.readPagesAgain(source, loader, observer),
  readMissingOf: async (document) => wasm.readMissingOf(document, loader, observer),
  pagesAgain: async (source) => wasm.pagesAgain(source, loader),
  pagesUnasked: async (source) => wasm.pagesUnasked(source, loader),
  exportBook: async (book, exports, every) => {
    const saved = typeof book === 'number';
    if (exports.length === 1) {
      const [{ metadata, assets }] = exports;
      const plugin = pluginOf(metadata);
      return saved ? (await opened()).exportPlugin(book, plugin, assets) : wasm.exportPluginOf(book, plugin, assets);
    }
    const plugins = exports.map(({ metadata, assets, folder }) => ({ plugin: pluginOf(metadata), assets, folder }));
    return saved ? (await opened()).exportPlugins(book, plugins, every) : wasm.exportPluginsOf(book, plugins, every);
  },
  checkPluginMetadata: async (metadata) => wasm.checkPluginMetadata(metadata),
  discoverPages: async (html, url, searchSite) => wasm.discoverPages(html, url, searchSite, loader),
  linksInHtml: async (html, url) => wasm.linksInHtml(html, url),
};

const enqueue = serial();

onmessage = ({ data: message }) => {
  const { id, method, args, courtesy } = message;
  enqueue(async () => {
    try {
      await (ready ??= init());
      current = id;
      loader.courtesy = courtesy;
      postMessage({ type: 'result', id, result: await calls[method](...args) });
    } catch (error) {
      postMessage({ type: 'result', id, error: { message: error.message ?? String(error), code: error.code ?? 'unspecified' } });
    }
  });
};
