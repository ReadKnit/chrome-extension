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
