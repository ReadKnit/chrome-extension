import assert from 'node:assert/strict';
import { test } from 'node:test';

let onMessage;
let replies;
const alarms = [];
const writes = [];
const event = { addListener() {} };
const watched = { 7: { seen: ['saved'], newPages: ['saved'] } };
globalThis.chrome = {
  runtime: {
    onStartup: event, onInstalled: event,
    onMessage: { addListener(listener) { onMessage = listener; } },
    getContexts: async () => [{}],
    sendMessage: async ({ command }) => ({ value: command === 'ready' ? true : replies.shift() }),
  },
  storage: {
    onChanged: event,
    local: {
      get: async () => ({ watched: structuredClone(watched), sourcePreferences: { watchHours: 1 } }),
      set: async data => writes.push(data),
    },
  },
  tabs: { onRemoved: event },
  alarms: { onAlarm: event, create: async (...args) => alarms.push(args), clear: async name => alarms.push(name) },
};
await import('../extension/background.js');

test('erasing an active download ends the export and releases both listeners', async () => {
  const listeners = new Set();
  const event = () => ({
    addListener(listener) { listeners.add(listener); },
    removeListener(listener) { listeners.delete(listener); },
  });
  const started = Promise.withResolvers();
  globalThis.chrome.downloads = {
    download: async () => 7,
    search: async () => {
      started.resolve();
      return [{ state: 'in_progress' }];
    },
    onChanged: event(), onErased: event(),
  };
  const result = new Promise(resolve => onMessage({ to: 'background', command: 'download', filename: 'one.epub' }, {}, resolve));
  await started.promise;
  assert.equal(listeners.size, 2);
  for (const listener of listeners) listener(7);
  assert.match((await result).error, /Download was removed/);
  assert.equal(listeners.size, 0);
});

test('download deadlines follow byte progress and release a stalled save for retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const listeners = new Set();
  const event = {
    addListener: fn => listeners.add(fn),
    removeListener: fn => listeners.delete(fn),
  };
  const canceled = [];
  let bytesReceived = 0, complete = false;
  chrome.downloads = {
    download: async () => 12,
    cancel: async id => canceled.push(id),
    search: async () => [{ state: complete ? 'complete' : 'in_progress', bytesReceived, filename: 'book.epub' }],
    onChanged: event, onErased: event,
  };
  const save = () => new Promise(resolve =>
    onMessage({ to: 'background', command: 'download', filename: 'book.epub' }, {}, resolve));
  const result = save();
  await flush();
  bytesReceived = 200;
  t.mock.timers.tick(100_000);
  await flush();
  t.mock.timers.tick(100_000);
  await flush();
  assert.deepEqual(canceled, []);
  t.mock.timers.tick(20_001);
  assert.match((await result).error, /Download timed out after 2 minutes without progress/);
  await flush();
  assert.deepEqual(canceled, [12]);
  assert.equal(listeners.size, 0);
  complete = true;
  assert.deepEqual(await save(), { id: 12, filename: 'book.epub' });
  assert.equal(listeners.size, 0);
});

test('cancel stops an active download without waiting for the idle deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const canceled = [];
  const started = Promise.withResolvers();
  const event = { addListener() {}, removeListener() {} };
  chrome.downloads = {
    download: async () => 23,
    search: async () => {
      started.resolve();
      return [{ state: 'in_progress', bytesReceived: 100 }];
    },
    cancel: async id => canceled.push(id),
    onChanged: event, onErased: event,
  };
  const request = { to: 'background', command: 'download', jobId: 'active', filename: 'book.epub' };
  const result = new Promise(resolve => onMessage(request, {}, resolve));
  await started.promise;
  onMessage({ ...request, command: 'cancelExport' }, {}, () => {});
  assert.match((await result).error, /Export canceled/);
  assert.deepEqual(canceled, [23]);
});

test('a pending Save As prompt reports a timeout and stops the late download', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  const canceled = [];
  chrome.downloads = { download: () => pending.promise, cancel: async id => canceled.push(id) };
  const request = { to: 'background', command: 'download', jobId: 'prompt', filename: 'book.epub' };
  const result = new Promise(resolve => onMessage(request, {}, resolve));
  t.mock.timers.tick(119_999);
  const status = await new Promise(resolve => onMessage({ ...request, command: 'exportStatus' }, {}, resolve));
  assert.equal(status.pending, true);
  t.mock.timers.tick(1);
  assert.match((await result).error, /Download timed out after 2 minutes waiting for Chrome.*Save As/);
  pending.resolve(72);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(canceled, [72]);
});

test('cancel before Chrome assigns a download ID stops the late download', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  const canceled = [];
  chrome.downloads = { download: () => pending.promise, cancel: async id => canceled.push(id) };
  const request = { to: 'background', command: 'download', jobId: 'pending', filename: 'book.epub' };
  const result = new Promise(resolve => onMessage(request, {}, resolve));
  onMessage({ ...request, command: 'cancelExport' }, {}, () => {});
  assert.match((await result).error, /Export canceled/);
  pending.resolve(71);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(canceled, [71]);
});

test('failed snapshots preserve watch history and schedule another check', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const unavailable = { errorMessage: 'Library unavailable', books: [], refetches: {} };
  const healthy = { books: [{ id: 7 }], refetches: {} };
  for (const snapshots of [[unavailable], [healthy, { newPages: [] }, unavailable]]) {
    replies = snapshots;
    const result = await new Promise(resolve => onMessage({ to: 'background', command: 'checkSource', id: 7 }, {}, resolve));
    assert.equal(result.error, 'Library unavailable');
    assert.deepEqual(writes, []);
    assert.deepEqual(alarms.splice(0), [['watch', { delayInMinutes: 1 }]]);
  }
  assert.equal(log.mock.callCount(), 2);
});
