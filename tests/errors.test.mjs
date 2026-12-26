import assert from 'node:assert/strict';
import { test } from 'node:test';

const listeners = [];
let sendHandler = async () => ({ value: true });

globalThis.Worker = class Worker {
  addEventListener() {}
  postMessage() {}
  terminate() {}
};
globalThis.Node = class Node {};
globalThis.document = {
  createElement: () => ({
    classList: { add() {} },
    setAttribute() {},
    addEventListener() {},
    append() {},
    style: {},
  }),
  addEventListener() {},
};
globalThis.chrome = {
  runtime: {
    getManifest: () => ({}),
    sendMessage: (message) => Promise.resolve(sendHandler(message)),
    onMessage: {
      addListener: (listener) => listeners.push(listener),
    },
    getContexts: async () => [{ contextType: 'OFFSCREEN_DOCUMENT' }],
  },
  offscreen: {
    createDocument: async () => {},
  },
};

const { HeadingRail } = await import('../extension/heading-rail.js');
const { serial } = await import('../extension/serial.js');
const { askBackground, engine, onEngineChange } = await import('../extension/messages.js');
const { Store } = await import('../extension/store.js');

test('HeadingRail.read propagates engine failures and clears failed cache entries for retry', async () => {
  sendHandler = async (message) => {
    if (message.command === 'ready') return { value: true };
    if (message.command === 'headings') return { error: 'headings database unreadable' };
    return { value: null };
  };
  const rail = new HeadingRail({ navigation: { book: 42 } });
  await assert.rejects(() => rail.read(3), /headings database unreadable/);
  assert.equal(rail.pages.has(3), false);

  sendHandler = async (message) => {
    if (message.command === 'ready') return { value: true };
    if (message.command === 'headings') return { value: [{ level: 2, title: 'Recovered' }] };
    return { value: null };
  };
  const nodes = await rail.read(3);
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].title, 'Recovered');
});

test('onEngineChange surfaces refresh rejections instead of swallowing them and still handles later updates', async () => {
  let calls = 0;
  const active = onEngineChange(async () => {
    calls += 1;
    if (calls === 1) {
      throw new Error('refresh failed');
    }
  });
  const listener = listeners.at(-1);
  listener({ type: 'changed' });
  await assert.rejects(() => active(), /refresh failed/);

  listener({ type: 'changed' });
  await active();
  assert.equal(calls, 2);
});

test('Store incremental keepSoFar propagates real storage errors and stays quiet on cancellation', async () => {
  const store = new Store();
  store.changed = () => {};
  store.reload = async () => {};

  let mode = 'fail';
  store.keep = async () => {
    if (mode === 'fail') throw new Error('storage quota exceeded');
    throw new Error('Download was canceled');
  };

  const failingFetch = store.newFetch('Broken Book');
  failingFetch.begin('fetching');
  failingFetch.saveRequest = Promise.resolve({ source: '{}' });
  await assert.rejects(() => failingFetch.keepSoFar({ title: 'Broken' }), /storage quota exceeded/);

  mode = 'cancel';
  const cancelledFetch = store.newFetch('Cancelled Book');
  cancelledFetch.begin('fetching');
  cancelledFetch.saveRequest = Promise.resolve({ source: '{}' });
  await assert.doesNotReject(() => cancelledFetch.keepSoFar({ title: 'Cancelled' }));
});

test('page link history follows chapter processing, excludes images and stays out of progress broadcasts', () => {
  const store = new Store();
  store.changed = () => {};
  const task = store.newFetch('Long book');
  task.begin('fetching');
  const first = 'https://example.org/first';
  const next = 'https://example.org/next';
  const page = (url) => ({ url, media_type: 'text/html' });
  const read = (offset = 0) => store.fetchLinks(task.id, offset);
  task.observe({ event: 'processing', url: first });
  task.observe({ event: 'processing', url: first });
  task.observe({ event: 'download', download: { url: 'image', media_type: 'image/png' } });
  assert.deepEqual(read(), { current: first, processed: [], total: 0 });
  task.observe({ event: 'failure', download: page(first), reason: 'offline' });
  task.observe({ event: 'processing', url: next });
  assert.deepEqual(read(), { current: next, processed: [{ url: first, failed: true }], total: 1 });
  task.observe({ event: 'download', download: page(next) });
  for (let i = 0; i < 200; i++) task.observe({ event: 'download', download: page(next + i) });
  assert.equal(read().processed.length, 200);
  assert.deepEqual(read(200).processed.map(item => item.url), [next + '198', next + '199']);
  assert.equal(read().current, null);
  assert.ok(!JSON.stringify(store.fetchList()).includes(next));
  task.state = 'done';
  store.dismiss(task.id);
  assert.equal(read(), null);
});

test('batch deletion keeps failed books and refreshes the listing once', async () => {
  const store = new Store();
  store.changed = () => {};
  const calls = [];
  store.engine.call = async (method, [id] = []) => {
    calls.push(method);
    if (id === 2) throw new Error('busy');
    if (method === 'documents') return [{ id: 2 }];
  };
  store.refetchOf(1);
  store.refetchOf(2);
  assert.deepEqual(await store.deleteBooks([1, 2, 3]), { 2: 'busy' });
  assert.deepEqual(calls, ['deleteDocument', 'deleteDocument', 'deleteDocument', 'documents']);
  assert.deepEqual([...store.refetches.keys()], [2]);
  assert.deepEqual(store.books, [{ id: 2 }]);
});

test('independent queues keep their order and recover from a rejected job', async () => {
  const watch = serial();
  const plugins = serial();
  let release;
  const first = watch(() => new Promise((_, reject) => { release = reject; }));
  let resumed = false;
  const next = watch(() => { resumed = true; });
  assert.equal(await plugins(() => 42), 42);
  assert.equal(resumed, false);
  release(new Error('offline'));
  await assert.rejects(first, /offline/);
  await next;
  assert.equal(resumed, true);
});

test('snapshots probe directly and recover a lost response without replaying writes', async () => {
  const commands = [];
  sendHandler = async ({ command }) => {
    commands.push(command);
    if (command === 'ready') return { value: true };
    if (command === 'state' && commands.length > 1) return { value: { books: [] } };
  };
  assert.deepEqual(await engine('state'), { books: [] });
  await assert.rejects(engine('delete', { ids: [7] }), /library engine disconnected/);
  assert.deepEqual(commands, ['state', 'state', 'ready', 'delete']);
});

test('a closed channel can be retried but an engine error ends the read', async () => {
  let attempts = 0;
  sendHandler = async () => {
    if (++attempts === 1) throw new Error('Could not establish connection. Receiving end does not exist.');
    return { error: 'Library unavailable', code: 'BUSY' };
  };
  await assert.rejects(engine('session', { tabId: 1 }), { message: 'Library unavailable', code: 'BUSY' });
  assert.equal(attempts, 2);
});

test('background calls preserve response data and report lost replies and error codes', async () => {
  sendHandler = async ({ to, command }) => {
    assert.equal(to, 'background');
    if (command === 'download') return { id: 9 };
    if (command === 'checkSource') return { error: 'Access denied', code: 'DENIED' };
  };
  assert.deepEqual(await askBackground('download'), { id: 9 });
  await assert.rejects(askBackground('checkSource'), { message: 'Access denied', code: 'DENIED' });
  await assert.rejects(askBackground('stopEngine'), /background worker disconnected/);
});

test('deletion waits for a running retry and rejects new work on the same book', async () => {
  const store = new Store();
  store.changed = () => {};
  store.books = [{ id: 1, missing: [{}] }];
  const reading = Promise.withResolvers();
  const started = Promise.withResolvers();
  const calls = [];
  store.engine.call = async (method) => {
    calls.push(method);
    if (method === 'documents') return store.books;
  };
  store.refetchOf(1).fetch.read = () => {
    started.resolve();
    return reading.promise;
  };
  store.retryMissing(1);
  await started.promise;
  const deleting = store.deleteBooks([1]);
  assert.throws(() => store.refetch(1), /Deletion in progress/);
  await assert.rejects(store.deleteAll(), /being downloaded or deleted/);
  assert.deepEqual(calls, ['document']);
  reading.resolve({});
  await deleting;
  assert.deepEqual(calls, ['document', 'documents', 'deleteDocument', 'documents']);
  assert.equal(store.running.length, 0);
});

test('reset failure reopens the library and stopped workers reject calls', async (t) => {
  const store = new Store();
  store.changed = () => {};
  const old = store.engine;
  const blocked = Promise.withResolvers();
  navigator.storage = { getDirectory: () => blocked.promise };
  t.after(() => { delete navigator.storage; });
  t.mock.method(Worker.prototype, 'postMessage', function (message) {
    if (message.method === 'documents') {
      queueMicrotask(() => this.onmessage({ data: { type: 'result', id: message.id, result: [{ id: 7 }] } }));
    }
  });
  const reset = store.deleteAll();
  assert.throws(() => store.newFetch('late'), /Deletion in progress/);
  await assert.rejects(old.call('documents'), /being reset/);
  blocked.reject(new Error('storage unavailable'));
  await assert.rejects(reset, /storage unavailable/);
  assert.deepEqual(store.books, [{ id: 7 }]);
  assert.doesNotThrow(() => store.newFetch('ready'));
  const pending = store.engine.call('pending');
  store.engine.worker.onerror({ message: 'worker failed' });
  await assert.rejects(pending, /worker failed/);
  await assert.rejects(store.engine.call('documents'), /worker failed/);
});

test('batch export writes each book before rendering the next and cleans up canceled downloads', async t => {
  const { unzipped } = await import('./zip.mjs');
  const files = new Map();
  const root = {
    async getFileHandle(name) {
      const writes = [];
      files.set(name, writes);
      return {
        async createWritable() {
          return {
            async write(bytes) { writes.push(bytes.slice()); },
            async close() {},
            async abort() {},
          };
        },
        async getFile() { return new Blob(writes); },
      };
    },
    async removeEntry(name) { assert.ok(files.delete(name)); },
  };
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => root } });
  const previous = sendHandler;
  t.after(() => { delete navigator.storage; sendHandler = previous; });
  const store = new Store();
  store.books = [1, 2, 3].map(id => ({ id, title: String(id) }));
  store.prepareExport = async () => async book => {
    if (book.id === 2) throw new Error('render failed');
    if (book.id === 3) assert.equal([...files.values()][0].at(-1)[0], 1);
    return { filename: 'one.epub', bytes: Uint8Array.of(book.id) };
  };
  const run = () => store.exportBooks([1, 2, 3], {}, [{}]);
  sendHandler = async ({ url, filename }) => {
    const archive = unzipped(Buffer.from(await (await fetch(url)).arrayBuffer()));
    assert.deepEqual([...archive.keys()], ['one.epub', 'one (2).epub']);
    assert.deepEqual([...archive.values()].map(bytes => bytes[0]), [1, 3]);
    return { id: 8, filename };
  };
  assert.deepEqual(await run(), { download: 8, path: 'ReadKnit 2 books.zip',
    failed: [{ id: 2, title: '2', reason: 'render failed' }] });
  assert.equal(files.size, 0);
  sendHandler = async () => ({ error: 'download canceled' });
  await assert.rejects(run(), /download canceled/);
  assert.equal(files.size, 0);
  store.prepareExport = async () => async () => { throw new Error('no renderer'); };
  await assert.rejects(run(), /None of the 3 books/);
  assert.equal(files.size, 0);
});

test('an in-place fetch blocks concurrent writes and can be canceled before the original book changes', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const store = new Store();
  store.changed = () => {};
  store.books = [{ id: 1, title: 'Original' }];
  const fetch = store.newFetch('Edited', 1);
  const pending = Promise.withResolvers();
  fetch.read = () => pending.promise;
  store.reload = async () => {};
  let writes = 0;
  store.keep = () => { writes++; };
  const work = fetch.start([{ url: 'https://example.org/' }], { address: 'https://example.org/' }, null, { replacing: 1 });
  assert.throws(() => store.newFetch('Another', 1), /already being downloaded/);
  assert.throws(() => store.refetch(1), /already being downloaded/);
  store.prepareExport = async () => () => assert.fail('Rendered an unfinished book');
  await assert.rejects(store.exportBooks([1], {}, [{}]), /already being downloaded/);
  fetch.cancel();
  pending.resolve({});
  await work;
  assert.equal(fetch.state, 'cancelled');
  assert.equal(writes, 0);
  assert.equal(store.books[0].title, 'Original');
});

test('an export failure leaves a completed library copy only when storage was selected', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const store = new Store();
  const saved = [];
  const notified = [];
  store.changed = store.reload = () => {};
  store.tellFetched = id => notified.push(id);
  store.keep = document => saved.push(document);
  store.prepareExport = async () => { throw new Error('plugin unavailable'); };
  const page = { url: 'https://example.org/' };
  const book = { details: { title: 'Example' } };
  for (const exportOnly of [true, false]) {
    const task = store.newFetch('Example');
    task.read = async () => book;
    await task.start([page], { address: page.url }, null, { plugins: [{}], exportOnly });
    assert.equal(task.state, exportOnly ? 'failed' : 'done');
    assert.equal(task.reason, "Couldn't export: plugin unavailable");
    assert.equal(task.bookId, exportOnly ? null : 1);
    assert.equal(task.summary.exporting, false);
  }
  assert.deepEqual(saved, [book]);
  assert.deepEqual(notified, [1]);
});
