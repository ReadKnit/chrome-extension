// The engine, running in its own worker. The engine's calls block until
// they finish, and so do its downloads. The page's thread must not block.
//
// A download is passed to the page that started the worker, which loads it
// with the user's session. The worker waits for the answer with
// Atomics.wait, on memory shared with the page (see bridge.js).
//
// The library is opened on the first call that needs it. One worker has the
// library open. The pages of a fetch are read in a second worker
// (`readPages`, `readPagesAgain`, `readMissingOf`), which does not need the
// library, and are stored by the library's worker (`store`,
// `storeMissingRead`). The library can therefore be read while a fetch
// downloads. A library stored elsewhere (shared-library.js) passes in a
// document to export (`exportPluginOf`, `exportPluginsOf`).
//
// While a new book is read, the worker periodically passes the page the book
// as read so far, to store while the read continues. A plugin that an
// export uses is also rendered by the page, in its sandbox, and its output
// comes back the same way as a download.

import init, * as wasm from './generated/rknit_wasm.js';
import { STATE, LENGTH, WAITING, FAILED, decodeWrites } from './bridge.js';

/** The name of the library file in the extension's origin private file system. */
const LIBRARY_NAME = 'library.sqlite3';

const ready = init();
let library;
let bridge;
/** The id of the call the worker is running. Loads and progress are reported for it. */
let current = 0;

/** Sends `question` to the page and waits for the answer. `question` is
 * `{kind: 'page' or 'file', url}` or `{kind: 'render', plugin, document,
 * assets}`. Returns the answer's bytes, or throws the failure the page
 * reported. */
function ask(question) {
  const { control, data } = bridge;
  Atomics.store(control, STATE, WAITING);
  postMessage({ type: 'load', call: current, ...question });
  Atomics.wait(control, STATE, WAITING);
  // Copy the bytes out of the shared memory: text cannot be decoded from it.
  const bytes = new Uint8Array(data, 0, control[LENGTH]).slice();
  if (control[STATE] === FAILED) {
    const { message, code, status, retryAfter } = JSON.parse(new TextDecoder().decode(bytes));
    // A failure that the page reports by its HTTP status is classified by the
    // engine, which also reads the status and the wait the server requested.
    throw Object.assign(new Error(message), { code: code ?? wasm.errorCodeForHttpStatus(status), status, retryAfter });
  }
  return bytes;
}

const loader = {
  page: (url) => new TextDecoder().decode(ask({ kind: 'page', url })),
  file: (url) => ask({ kind: 'file', url }),
  // The page starts the downloads in parallel. The worker requests each in turn.
  willDownload: (urls) => postMessage({ type: 'willDownload', call: current, urls }),
  // The page pauses the downloads it started early for a site that asked to wait or keeps refusing.
  hold: (site, seconds) => postMessage({ type: 'hold', call: current, site, seconds: seconds ?? null }),
  /** What the running call respects, as the page's loader states it */
  courtesy: undefined,
};

/** Controls when the running read passes the page the book as read so far,
 * so the page can store it while the read continues. Only the read of a new
 * book does this (`readPages`). A book that is read again stays unchanged
 * until the read finishes.
 *
 * The book is passed the first time it is offered, then each time an eighth
 * more of its pages have arrived since the last time (every page, for a
 * book of a few pages), and once when all the pages the read was told of
 * have arrived. A slow page therefore delays few of the pages before it,
 * and a long book is not passed in full after every page.
 *
 * `pages` and `done` count those pages. `takenAt` is the value of `done`
 * when the book was last passed. */
const soFar = { taking: false, pages: 0, done: 0, takenAt: -1 };

const isPage = (download) => download.media_type.includes('html');

/** Reports the progress of the running fetch to the page. Every failure is
 * reported, and the fetch continues without the item that failed. */
const observer = {
  didDownload: (download) => {
    soFar.done += isPage(download) ? 1 : 0;
    postMessage({ type: 'progress', call: current, event: 'download', download });
  },
  didFail: (download, reason) => {
    soFar.done += isPage(download) ? 1 : 0;
    postMessage({ type: 'progress', call: current, event: 'failure', download, reason });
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

/** Reads a new book, passing the page the book as read so far. */
function readPages(request) {
  Object.assign(soFar, { taking: true, pages: 0, done: 0, takenAt: -1 });
  try {
    return wasm.readPages(request, loader, observer);
  } finally {
    soFar.taking = false;
  }
}

/** Returns the plugin for `metadata`, in the form the engine renders
 * (`ReadKnitPlugin`). Its `render` asks the page, which has the plugin's
 * sandbox render the document. The sandbox receives the assets that the
 * engine's capabilities provide for what the user approved. The plugin's
 * writes are then applied to the engine's output. */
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

/** The handler of each call. The ones that download receive the loader and the observer. */
const calls = {
  documents: async () => (await opened()).documents(),
  outline: async (id) => (await opened()).outline(id),
  search: async (query, limit) => (await opened()).search(query, limit),
  updateDetails: async (id, details) => (await opened()).updateDetails(id, details),
  deleteDocument: async (id) => (await opened()).deleteDocument(id),
  document: async (id) => (await opened()).document(id),
  store: async (document, request) => (await opened()).store(document, request),
  storeMissingRead: async (id, document) => (await opened()).storeMissingRead(id, document),
  readPages: async (request) => readPages(request),
  readPagesAgain: async (source) => wasm.readPagesAgain(source, loader, observer),
  readMissingOf: async (document) => wasm.readMissingOf(document, loader, observer),
  pagesAgain: async (source) => wasm.pagesAgain(source, loader),
  pagesUnasked: async (source) => wasm.pagesUnasked(source, loader),
  exportPlugin: async (id, metadata, assets) => (await opened()).exportPlugin(id, pluginOf(metadata), assets),
  exportPlugins: async (id, exports, every) => (await opened()).exportPlugins(
    id, exports.map(({ metadata, assets, folder }) => ({ plugin: pluginOf(metadata), assets, folder })), every),
  exportPluginOf: async (document, metadata, assets) => wasm.exportPluginOf(document, pluginOf(metadata), assets),
  exportPluginsOf: async (document, exports, every) => wasm.exportPluginsOf(
    document, exports.map(({ metadata, assets, folder }) => ({ plugin: pluginOf(metadata), assets, folder })), every),
  checkPluginMetadata: async (metadata) => wasm.checkPluginMetadata(metadata),
  discoverToc: async (html, url, searchSite) => wasm.discoverToc(html, url, searchSite, loader),
  linksInHtml: async (html, url) => wasm.linksInHtml(html, url),
};

// Calls run one at a time, in the order they arrive.
let queue = Promise.resolve();

onmessage = ({ data: message }) => {
  if (message.type === 'bridge') {
    bridge = { control: new Int32Array(message.control), data: message.data };
    return;
  }
  const { id, method, args, courtesy } = message;
  queue = queue.then(async () => {
    await ready;
    current = id;
    loader.courtesy = courtesy;
    try {
      postMessage({ type: 'result', id, result: await calls[method](...args) });
    } catch (error) {
      postMessage({ type: 'result', id, error: { message: error.message ?? String(error), code: error.code ?? 'unspecified' } });
    }
  });
};
