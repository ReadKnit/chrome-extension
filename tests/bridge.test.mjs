import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { Engine, Mailbox } from '../extension/engine/bridge.js';

if (!isMainThread) {
  const mailbox = new Mailbox();
  parentPort.on('message', ({ id, method }) => {
    try {
      const result = mailbox.ask(message => parentPort.postMessage(message), id,
        { kind: 'file', url: method }, method === 'stalled' ? 100 : 3000);
      parentPort.postMessage({ type: 'result', id, result });
    } catch (error) {
      parentPort.postMessage({ type: 'result', id, error: { message: error.message } });
    }
  });
} else {
  // Adapt the Node worker to the browser's message events. Use real shared
  // memory and a blocking wait on the worker thread.
  globalThis.Worker = class extends Worker {
    constructor() {
      super(new URL(import.meta.url));
      this.on('message', data => this.onmessage({ data }));
    }
  };

  for (const stalled of ['stalled', 'canceled']) {
    test('a ' + stalled + ' loader cannot wake the next request with a late reply', async t => {
      const engine = new Engine();
      t.after(() => engine.stop('finished'));
      const started = Promise.withResolvers();
      const late = Promise.withResolvers();
      let aborts = 0;
      const first = engine.call(stalled, [], {
        loader: {
          file() { started.resolve(); return late.promise; },
          abort() { aborts++; },
        },
      });
      const rejected = assert.rejects(first, stalled === 'stalled' ? /timed out/ : /aborted/i);
      await started.promise;
      if (stalled === 'canceled') engine.stop('aborted');
      await rejected;
      assert.equal(aborts, 1);
      // Cancellation stops the dedicated fetch worker. A timeout leaves it usable.
      const next = stalled === 'canceled' ? new Engine() : engine;
      if (next !== engine) t.after(() => next.stop('finished'));
      const result = await next.call('next', [], { loader: {
        async file() {
          late.resolve(Uint8Array.of(1));
          await new Promise(resolve => setImmediate(resolve));
          return Uint8Array.of(2);
        },
      } });
      assert.deepEqual(result, Uint8Array.of(2));
      assert.equal(engine.calls.size, 0);
      assert.equal(next.calls.size, 0);
    });
  }
}
