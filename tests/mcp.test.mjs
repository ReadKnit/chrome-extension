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

test('connecting remembers the profile and disabling drops pending responses', async () => {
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
  await receive({ ready: true, protocol: 1, capabilities: ['collections'] });
  const { profile, collections } = await connecting;
  assert.ok(collections);
  assert.deepEqual(sent, [{ profile, remember: true, protocol: 1 }]);
  const pending = receive({ id: 1, query: { method: 'list_documents' } });
  await new Promise(setImmediate);
  stored.mcpSharing = { selected: true, ids: [], collections: [] };
  finish(['Private book']);
  await pending;
  assert.deepEqual(sent.pop(), { id: 1, error: 'Library sharing changed. Try again.' });
  const searching = receive({ id: 3, query: { method: 'search' } });
  await new Promise(setImmediate);
  stored.mcpDisabled = ['search'];
  finish(['Private hit']);
  await searching;
  assert.match(sent.pop().error, /disabled/);
  await receive({ id: 4, query: { method: 'search' } });
  assert.match(sent.pop().error, /disabled/);
  const reading = receive({ id: 2, query: { method: 'list_documents' } });
  await new Promise(setImmediate);
  assert.equal((await configure(false)).enabled, false);
  finish(['Private book']);
  await reading;
  assert.deepEqual(sent, [{ profile, remember: true, protocol: 1 }]);
  for (const ready of [{}, { protocol: 1 }, { protocol: 2, capabilities: ['collections'] }]) {
    const reconnecting = configure(true);
    await new Promise(setImmediate);
    await receive({ ready: true, ...ready });
    assert.equal((await reconnecting).collections, false);
    await configure(false);
  }
  delete globalThis.chrome;
});

test('only full collections follow new members, including after a rename', async (t) => {
  const { selectionFor, mcpAccess } = await import('../extension/mcp-sharing.js');
  const { renameCollection, removeCollection, saveBookOrder } = await import('../extension/preferences.js');
  const stored = { bookPreferences: { 1: { collection: 'Essays' }, 2: { collection: 'Essays' } } };
  globalThis.chrome = { storage: { local: {
    get: async () => structuredClone(stored),
    set: async (value) => Object.assign(stored, value),
  } } };
  t.after(() => { delete globalThis.chrome; });
  assert.equal((await mcpAccess()).allowed, null);
  const groups = new Map([['Essays', [{ id: 1 }, { id: 2 }]], ['', [{ id: 4 }]]]);
  stored.mcpSharing = selectionFor(groups, new Set([1, 4]), new Set());
  await saveBookOrder([1, 2, 3], [3], 'Essays');
  assert.deepEqual((await mcpAccess()).allowed, [1, 4]);
  groups.get('Essays').push({ id: 3 });
  stored.mcpSharing = selectionFor(groups, new Set([1, 2, 3]), new Set());
  await renameCollection('Essays', 'Reading');
  await saveBookOrder([1, 2, 3, 4], [4], 'Reading');
  assert.deepEqual((await mcpAccess()).allowed, [1, 2, 3, 4]);
  await saveBookOrder([1], [1], '');
  assert.deepEqual((await mcpAccess()).allowed, [2, 3, 4]);
  await removeCollection('Reading', [2, 3, 4]);
  await saveBookOrder([4], [4], 'Reading');
  assert.deepEqual((await mcpAccess()).allowed, []);
});

test('removing an empty collection ignores orphaned preferences for deleted books', async (t) => {
  const { removeCollection } = await import('../extension/preferences.js');
  const stored = {
    bookPreferences: { 1: { collection: 'Looks Empty' }, 2: { collection: 'Active' } },
    collectionPreferences: { 'Looks Empty': { collapsed: true }, Active: {} },
  };
  globalThis.chrome = { storage: { local: {
    get: async () => structuredClone(stored),
    set: async (value) => Object.assign(stored, value),
  } } };
  t.after(() => { delete globalThis.chrome; });
  await assert.rejects(() => removeCollection('Active', [], [2]), /still contains books/);
  await removeCollection('Looks Empty', [], [2]);
  assert.equal(Object.hasOwn(stored.collectionPreferences, 'Looks Empty'), false);
  assert.equal(Object.hasOwn(stored.bookPreferences, '1'), false);
  assert.deepEqual(stored.bookPreferences[2], { collection: 'Active' });
});

test('private hits do not consume the search limit or expose book contents', () => {
  const hits = [1, 2, 3, 4].map((document_id) => ({ document_id }));
  const library = {
    documents: () => [{ id: 1 }, { id: 2, title: 'Two', section_count: 1, favicon: 'large', source: 'large' }],
    search: (_, limit) => hits.slice(0, limit),
    section: () => assert.fail('private section read'),
    outline: () => assert.fail('private outline read'),
  };
  const ask = (method, ids = [2, 4]) => readBook(library, { method, query: 'apple', limit: 2, id: 1 }, ids);
  assert.deepEqual(ask('list_documents'), [{ id: 2, title: 'Two', section_count: 1 }]);
  assert.deepEqual(ask('search'), [hits[1], hits[3]]);
  assert.deepEqual(ask('search', []), []);
  assert.deepEqual(ask('list_documents', []), []);
  assert.throws(() => ask('get_document'), /Book not found/);
  assert.throws(() => ask('read_section'), /Book not found/);
});

test('checking registration uses a temporary profile and never serves books', async (t) => {
  const saved = 'a'.repeat(32);
  const sent = [];
  let receive, disconnected = false;
  const host = {
    onDisconnect: { addListener() {} },
    onMessage: { addListener(listener) { receive = listener; } },
    postMessage(message) { sent.push(message); },
    disconnect() { disconnected = true; },
  };
  globalThis.chrome = {
    runtime: { connectNative: () => host },
    storage: { local: { get: async () => ({ mcpProfile: saved }) } },
  };
  t.after(() => { delete globalThis.chrome; });
  const configure = mcpBridge(() => assert.fail('Registration check tried to read books'));
  const checking = configure(undefined, true);
  await new Promise(setImmediate);
  assert.match(sent[0].profile, /^[a-f0-9]{32}$/);
  assert.notEqual(sent[0].profile, saved);
  await receive({ ready: true });
  assert.deepEqual(await checking, { enabled: false, profile: saved, defaultProfile: false, collections: false });
  assert.ok(disconnected);
  await receive({ id: 1, query: { method: 'list_documents' } });
  assert.equal(sent.length, 1);
});

test('outlines keep useful metadata without embedded assets or fetch configuration', () => {
  const book = { id: 1, title: 'Book', author: 'Author', section_count: 2, description: 'Intro' };
  const library = {
    documents: () => [{ ...book, favicon: 'large', source: 'large', missing: [], reserved: [] }],
    outline: () => ({ sections: [] }),
  };
  assert.deepEqual(readBook(library, { method: 'get_document', id: 1 }), { ...book, sections: [] });
});

test('collection search intersects sharing and membership before limiting ranked hits', async (t) => {
  const { mcpAccess } = await import('../extension/mcp-sharing.js');
  const stored = { bookPreferences: {
    1: { collection: 'Other' }, 2: { collection: 'Research' }, 3: { collection: 'Research' },
  } };
  globalThis.chrome = { storage: { local: { get: async () => structuredClone(stored) } } };
  t.after(() => { delete globalThis.chrome; });
  const hits = [1, 2, 3].map((document_id) => ({ document_id }));
  const library = { search: (_, limit) => hits.slice(0, limit) };
  const search = async (collection) => {
    const { allowed } = await mcpAccess('search', collection);
    return readBook(library, { method: 'search', query: 'apple', limit: 1 }, allowed);
  };
  assert.deepEqual(await search('Research'), [hits[1]]);
  stored.mcpSharing = { selected: true, ids: [1, 3] };
  assert.deepEqual(await search('Research'), [hits[2]]);
  assert.deepEqual(await search('research'), []);
  assert.deepEqual(await search(), [hits[0]]);
});

test('assistant instructions target the active Chrome profile for every client', async () => {
  const { assistantSetups } = await import('../extension/mcp-assistants.js');
  const profile = '0123456789abcdef'.repeat(2);
  for (const defaultProfile of [true, false]) {
    const setups = assistantSetups({ profile, defaultProfile }, 'mac');
    const args = defaultProfile ? ['mcp', '--chrome'] : ['mcp', '--chrome', profile];
    const command = 'rknit ' + args.join(' ');
    for (const { id, snippet } of Object.values(setups).flat()) {
      if (['claude-desktop', 'gemini-cli', 'cursor'].includes(id)) {
        assert.deepEqual(JSON.parse(snippet).mcpServers.readknit, { command: 'rknit', args });
      } else if (id === 'codex-config') {
        assert.deepEqual(JSON.parse(snippet.split('args = ')[1]), args);
      } else {
        assert.ok(snippet.endsWith(command), id);
      }
    }
  }
  assert.throws(() => assistantSetups({ profile: 'invalid profile' }, 'mac'), /Invalid Chrome profile/);
});
