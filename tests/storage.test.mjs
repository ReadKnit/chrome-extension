import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshBrowser, libraryPage } from './browser.mjs';

test('deletion drains an active refetch before a reset can reuse its book ID', async (t) => {
  const page = await libraryPage(await freshBrowser(t));
  const result = await page.evaluate(async () => {
    const { Store } = await import('./store.js');
    const { saveSample } = await import('./sample.js');
    await chrome.runtime.sendMessage({ to: 'background', command: 'stopEngine' });
    const store = new Store();
    store.changed = store.tellFetched = () => {};
    const original = await saveSample(store);
    const previous = await store.engine.call('document', [original]);
    const refetch = store.refetchOf(original);
    const reading = Promise.withResolvers();
    refetch.fetch.read = () => reading.promise;
    const running = refetch.start();
    const deletion = store.deleteBooks([original]);
    const cancelling = refetch.fetch.cancelling;
    reading.resolve(previous);
    await deletion;
    await store.deleteAll();
    const replacement = structuredClone(previous);
    replacement.sections[0].title = 'Replacement';
    const id = await store.keep(replacement, { source: '{}', details: replacement.details });
    await running;
    const title = (await store.outline(id)).sections[0].title;
    return { reused: original === id, cancelling, title };
  });
  assert.deepEqual(result, { reused: true, cancelling: true, title: 'Replacement' });
});

test('a failed plugin replacement leaves the previous assets available offline', async (t) => {
  const page = await libraryPage(await freshBrowser(t));
  const result = await page.evaluate(async () => {
    const { addPlugin, assetsOf, ASSETS } = await import('./plugins.js');
    const metadata = { id: 'words', name: 'Words', approved_deps: ['one', 'two'].map(id => ({
      id, dependency: { asset_download: { asset_type: 'text' } },
    })) };
    const urls = { one: 'https://words.example/one', two: 'https://words.example/two' };
    window.fetch = async () => new Response('original');
    await addPlugin('first', metadata, {}, urls);
    window.fetch = async url => {
      if (url === urls.two) throw new Error('unavailable');
      return new Response('replacement');
    };
    let error;
    try {
      await addPlugin('second', metadata, {}, urls);
    } catch (failure) {
      error = failure.message;
    }
    window.fetch = async () => { throw new Error('offline'); };
    const { plugins: [kept] } = await chrome.storage.local.get('plugins');
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(ASSETS);
    const folders = [];
    for await (const name of root.keys()) folders.push(name);
    const words = Object.values(await assetsOf(kept)).map(bytes => new TextDecoder().decode(bytes));
    return { error, source: kept.source, words, folders: folders.length };
  });
  assert.match(result.error, /reach .*two/);
  assert.equal(result.source, 'first');
  assert.deepEqual(result.words, ['original', 'original']);
  assert.equal(result.folders, 1);
});

test('tokenizers with colliding sanitized names remain independent across imports and removals', async (t) => {
  const page = await libraryPage(await freshBrowser(t));
  const values = await page.evaluate(async () => {
    const { TokenizerStore } = await import('./tokenizers.js');
    const store = new TokenizerStore(async () => {});
    const read = async id => new TextDecoder().decode((await store.ensure(id)).bytes);
    const first = await store.importText({ filename: 'my model.json', text: 'one' });
    const second = await store.importText({ filename: 'my_model.json', text: 'two' });
    const original = await read(first.id);
    await store.remove(first.id);
    window.fetch = async url => new Response(new URL(url).pathname.split('/')[1]);
    return [original, await read(second.id), await read('a_b/c'), await read('a/b_c')];
  });
  assert.deepEqual(values, ['one', 'two', 'a_b', 'a']);
});

test('per-book positions outlive recent pages, follow reordered chapters and clear on deletion', async (t) => {
  const page = await libraryPage(await freshBrowser(t));
  const result = await page.evaluate(async () => {
    const { rememberPage, recentPages, resumePlace, savedPercent, forgetReading } = await import('./reading-history.js');
    const chapter = (n, order = n) => ({ display_order: order, source_url: `https://example.org/${n}`, title: `Page ${n}` });
    rememberPage(1, chapter(2), 140, 45);
    for (let n = 1; n <= 21; n++) rememberPage(2, chapter(n), 0, n);
    rememberPage(2, chapter(18), 120, 88);
    const recent = recentPages();
    const moved = resumePlace(1, [{ chapter: chapter(2, 6) }], { book: 1 });
    const replaced = resumePlace(1, [{ chapter: chapter(4, 2) }], { book: 1 });
    const percent = savedPercent(1);
    forgetReading([2]);
    const remaining = recentPages();
    forgetReading();
    return { moved, replaced, percent, count: recent.length, latest: recent[0].scroll,
      duplicates: recent.filter(row => row.chapter === 18).length, remaining, cleared: savedPercent(1) == null };
  });
  assert.deepEqual(result, {
    moved: { book: 1, chapter: 6, scroll: 140 }, replaced: { book: 1 }, percent: 45,
    count: 20, latest: 120, duplicates: 1, remaining: [], cleared: true,
  });
});
