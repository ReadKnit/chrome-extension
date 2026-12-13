// Dedicated Web Worker hosting the WebAssembly engine. Engine calls and their
// network callbacks execute synchronously here without blocking the offscreen
// document's UI/messaging thread.
//
// Download and plugin-render callbacks are delegated back to the offscreen
// document and awaited synchronously via `Atomics.wait` over shared memory
// (`bridge.js`).
//
// One worker keeps the SQLite library open; each active fetch runs in its own
// library-free worker (`readPages`, `readPagesAgain`, `readMissingOf`) and
// hands results to the library worker (`store`, `storeMissingRead`), allowing
// the library to stay responsive while fetches run. For shared external
// libraries (`shared-library.js`), exports operate on a passed-in document
// (`exportPluginOf`, `exportPluginsOf`).
//
// During a new-book fetch, progressive snapshots are emitted periodically so
// users can start reading downloaded chapters while remaining pages download.

import init, * as wasm from './generated/rknit_wasm.js';
import { STATE, LENGTH, WAITING, FAILED, decodeWrites } from './bridge.js';

/** SQLite database filename inside the Origin Private File System (OPFS). */
const LIBRARY_NAME = 'library.sqlite3';

const ready = init();
let library;
let bridge;
/** Active call ID used to tag outgoing load and progress messages. */
let current = 0;

/** Sends a synchronous callback (`{ kind: 'page' | 'file', url }` or
 * `{ kind: 'render', plugin, document, assets }`) to the parent page and
 * blocks until the response arrives, returning its bytes or throwing the error. */
function ask(question) {
  const { control, data } = bridge;
  Atomics.store(control, STATE, WAITING);
  postMessage({ type: 'load', call: current, ...question });
  Atomics.wait(control, STATE, WAITING);
  // Copy bytes out of the SharedArrayBuffer (`TextDecoder` rejects shared views).
  const bytes = new Uint8Array(data, 0, control[LENGTH]).slice();
  if (control[STATE] === FAILED) {
    const { message, code, status, retryAfter } = JSON.parse(new TextDecoder().decode(bytes));
    // Classify HTTP status failures through the engine while preserving status and Retry-After.
    throw Object.assign(new Error(message), { code: code ?? wasm.errorCodeForHttpStatus(status), status, retryAfter });
  }
  return bytes;
}

const loader = {
  page: (url) => new TextDecoder().decode(ask({ kind: 'page', url })),
  file: (url) => ask({ kind: 'file', url }),
  // Hint upcoming URLs so the parent page can prefetch them in parallel.
  willDownload: (urls) => postMessage({ type: 'willDownload', call: current, urls }),
  // Pause or drop prefetched downloads for a site that sent Retry-After or repeated refusals.
  hold: (site, seconds) => postMessage({ type: 'hold', call: current, site, seconds: seconds ?? null }),
  /** Active crawler-courtesy flags forwarded from the parent loader. */
  courtesy: undefined,
};

/** Schedules progressive snapshots during a new-book fetch (`readPages`) so the
 * library can store downloaded chapters while remaining pages finish. Refetches
 * do not emit partial snapshots; they leave the existing book intact until done.
 *
 * Emits a snapshot on the first completed page, whenever an eighth more pages
 * have finished since the previous snapshot (every page for the first 16), and
 * once all known pages finish—balancing responsiveness against write overhead.
 *
 * `pages` tracks announced pages, `done` tracks finished pages, and `takenAt`
 * records `done` at the last emitted snapshot. */
const soFar = { taking: false, pages: 0, done: 0, takenAt: -1 };

const isPage = (download) => download.media_type.includes('html');

/** Forwards fetch progress events to the parent page; logs failures and
 * continues fetching remaining items. */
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

/** Fetches a new book while emitting progressive snapshots to the parent page. */
function readPages(request) {
  Object.assign(soFar, { taking: true, pages: 0, done: 0, takenAt: -1 });
  try {
    return wasm.readPages(request, loader, observer);
  } finally {
    soFar.taking = false;
  }
}

/** Builds a `ReadKnitPlugin` adapter for `metadata` whose `render()` delegates
 * to the parent page's sandbox, passes approved asset bytes from the engine's
 * capabilities, and writes the returned files into `output`. */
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

/** Engine method dispatch table; download methods receive `loader` and `observer`. */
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

// Execute incoming calls sequentially in FIFO order.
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
