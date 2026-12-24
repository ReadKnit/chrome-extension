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
const { onEngineChange } = await import('../extension/messages.js');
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
