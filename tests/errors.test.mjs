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
  const rail = new HeadingRail({ id: 42 });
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
    throw new Error('Fetch was canceled');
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
  await assert.rejects(engine('delete', { id: 7 }), /library engine disconnected/);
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
