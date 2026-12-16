import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync, Library, readPages } from '../extension/engine/generated/rknit_wasm.js';
import { readBook } from '../extension/mcp-read.js';
import { mcpBridge } from '../extension/mcp-bridge.js';

test('reads one section at a time and rejects every unsupported operation', () => {
  initSync({ module: readFileSync(new URL('../extension/engine/generated/rknit_wasm_bg.wasm', import.meta.url)) });
  const library = Library.inMemory();
  const url = 'https://example.com/';
  const page = readFileSync(new URL('fixtures/reader.html', import.meta.url), 'utf8');
  const document = readPages({ urls: [{ url }] }, { page: () => page }, {
    didDownload() {}, didFail: () => true, willDownloadPages() {}, willDownloadImages() {},
  });
  const id = library.store(document, { details: { title: 'Example' }, source: '{}' });
  const list = () => readBook(library, { method: 'list_documents' });
  const before = list();
  assert.equal(before[0].id, id);
  const outline = readBook(library, { method: 'get_document', id });
  assert.equal(outline.sections[0].display_order, 1);
  const section = readBook(library, { method: 'read_section', id, section: 1 });
  assert.deepEqual(section.sections, []);
  assert.ok(section.blocks.length);
  assert.ok(!('assets' in section));
  assert.equal(readBook(library, { method: 'search', query: 'Orchard' })[0].document_id, id);
  assert.throws(() => readBook(library, { method: 'read_section', id, section: 0 }));
  for (const method of ['delete_document', 'store', 'fetch', 'export', 'update_details', 'refetch', 'retry_missing', 'deleteDocument']) {
    assert.throws(() => readBook(library, { method, id }), /Unsupported/);
  }
  assert.deepEqual(list(), before);
  library.free();
});

test('connecting sends only a profile ID and disabling drops pending responses', async () => {
  const sent = [];
  const stored = {};
  let receive;
  const host = {
    onDisconnect: { addListener() {} },
    onMessage: { addListener(listener) { receive = listener; } },
    postMessage(message) { sent.push(message); },
    disconnect() {},
  };
  globalThis.chrome = {
    runtime: { connectNative: () => host },
    storage: { local: {
      get: async () => stored,
      set: async (value) => Object.assign(stored, value),
      remove: async (key) => delete stored[key],
    } },
  };
  let finish;
  const configure = mcpBridge(() => new Promise((resolve) => { finish = resolve; }));
  assert.equal((await configure()).enabled, false);
  assert.deepEqual(sent, []);
  const connecting = configure(true);
  await new Promise(setImmediate);
  await receive({ ready: true });
  const { profile } = await connecting;
  assert.deepEqual(sent, [{ profile }]);
  const reading = receive({ id: 1, query: { method: 'list_documents' } });
  assert.equal((await configure(false)).enabled, false);
  finish(['Private book']);
  await reading;
  assert.deepEqual(sent, [{ profile }]);
  delete globalThis.chrome;
});
