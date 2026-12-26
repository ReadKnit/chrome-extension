import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NewBook } from '../extension/new-book.js';
import { addressesOf } from '../extension/books.js';

const page = { url: 'https://example.org/book#intro' };
const first = { url: 'https://example.org/one' };
const second = { url: 'https://example.org/two' };

function scanningBook() {
  const pending = [];
  const book = new NewBook({
    loader: () => ({}),
    discovery: { call: () => new Promise((resolve) => pending.push(resolve)) },
  });
  book.open(page);
  return { book, async answer(urls) { pending.shift()(urls); await Promise.resolve(); } };
}

test('Deselect All survives late results and Reload, keeping only explicit choices', async () => {
  const { book, answer } = scanningBook();
  await answer([first]);
  book.setChecked(book.ownId, false);
  assert.equal(book.source().includes_address, false);
  book.checkAll(false);
  assert.equal(book.snapshot().pageCount, 0);
  assert.throws(() => book.fetchPages(), /Select at least one page/);
  const id = book.entries[1].id;
  book.setChecked(id, true);
  const full = [first, { url: 'https://example.org/book' }, second];
  await answer(full);
  assert.deepEqual(addressesOf(book.sitemap), [first.url]);
  assert.equal(book.entries[0].id, id);
  assert.deepEqual(book.source().toc_pages, [first.url]);
  book.lookAgain(page);
  await answer(full);
  assert.deepEqual(book.source().excluded, ['https://example.org/book', second.url]);
  book.checkAll();
  assert.equal(book.snapshot().pageCount, 3);
});

test('late pages preserve manual order and repeated picked parents still contribute new children', async () => {
  const { book, answer } = scanningBook();
  await answer([first]);
  book.step(book.ownId, true);
  book.beginAdding(book.ownId, true);
  book.addLinks(second.url + '#excerpt');
  await answer([first, second, { url: 'https://example.org/three' }]);
  assert.deepEqual(addressesOf(book.source().arranged), [first.url, page.url, second.url + '#excerpt', 'https://example.org/three']);
  book.beginAdding(book.ownId, true);
  const picked = book.picked({ url: page.url, html: '<nav></nav>' });
  await answer([{ ...first, sub_urls: [second, { url: 'https://example.org/four' }] }]);
  await picked;
  assert.deepEqual(addressesOf(book.entries), [first.url, page.url, 'https://example.org/four', second.url + '#excerpt', 'https://example.org/three']);
});

test('answers from an earlier page cannot replace a newer scan', async () => {
  const { book, answer } = scanningBook();
  book.lookAgain(second);
  await answer([first]);
  await answer([]);
  await answer([]);
  assert.deepEqual(addressesOf(book.sitemap), [second.url]);
  assert.equal(book.discovering, false);
});

test('referenced pages default on and generic tab labels do not replace the current page title', async () => {
  const { book, answer } = scanningBook();
  assert.equal(book.snapshot().followInternalLinks, true);
  assert.equal(book.source().follow_internal_links, true);
  await answer([{ url: 'https://example.org/book', title: 'Read' }, first]);
  assert.equal(book.entry(book.ownId).title, '');
  book.setFollowInternalLinks(false);
  assert.equal(book.source().follow_internal_links, false);
});

test('an excluded parent still contributes checked children to the snapshot and fetch', async () => {
  const { book, answer } = scanningBook();
  await answer([{ ...first, sub_urls: [second] }]);
  book.checkAll(false);
  book.setChecked(book.entries[1].sub_urls[0].id, true);
  const { listedCount, pageCount } = book.snapshot();
  assert.deepEqual([listedCount, pageCount], [3, 1]);
  assert.deepEqual(addressesOf(book.sitemap), [second.url]);
  assert.deepEqual(book.source().toc_pages, [second.url]);
});

test('nested moves reject cycles and repeated picks replace only the previous selection', async () => {
  const { book, answer } = scanningBook();
  await answer([{ ...first, sub_urls: [second] }]);
  await answer([{ ...first, sub_urls: [second] }]);
  const parent = book.entries[1];
  const child = parent.sub_urls[0];
  book.move(parent.id, child.id, true);
  assert.deepEqual(addressesOf(book.entries), [page.url, first.url, second.url]);
  book.move(book.ownId, child.id, false);
  book.beginAdding(child.id, true);
  for (const suffix of ['three', 'four']) {
    const pick = book.picked({ url: page.url, html: '<nav></nav>' });
    const extra = { url: first.url + '/' + suffix };
    await answer([{ ...first, sub_urls: [extra] }]);
    assert.equal(await pick, 2);
    assert.deepEqual(addressesOf(parent.sub_urls), [page.url, second.url, extra.url]);
  }
});

test('a single selected page remembers exclusions when following references', async () => {
  const { book, answer } = scanningBook();
  await answer([first, second]);
  book.checkAll(false);
  book.setChecked(book.ownId, true);
  book.setFollowInternalLinks(true);
  assert.equal(book.source().toc, 'links');
  assert.deepEqual(book.source().excluded, [first.url, second.url]);
});
