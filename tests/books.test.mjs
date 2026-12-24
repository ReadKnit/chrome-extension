import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chaptersIn, compareBooks, pageUpdates } from '../extension/books.js';

const books = [
  { id: 1, title: 'Volume 10', created_at: 100 },
  { id: 2, title: 'Alpha', created_at: 100 },
  { id: 3, title: 'Volume 2', created_at: 200 },
  { id: 4, title: 'Alpha', created_at: 300 },
];

function order(added, title, primary) {
  return books.toSorted(compareBooks({ added, title, primary })).map((book) => book.id);
}

test('date uses the full time added and title uses natural alphabetical order', () => {
  assert.deepEqual(order('desc', 'off'), [4, 3, 2, 1]);
  assert.deepEqual(order('asc', 'off'), [1, 2, 3, 4]);
  assert.deepEqual(order('off', 'asc'), [4, 2, 3, 1]);
  assert.deepEqual(order('off', 'desc'), [1, 3, 4, 2]);
});

test('the other sort breaks ties in the primary sort', () => {
  assert.deepEqual(order('asc', 'asc', 'added'), [2, 1, 3, 4]);
  assert.deepEqual(order('asc', 'desc', 'added'), [1, 2, 3, 4]);
  assert.deepEqual(order('desc', 'asc', 'added'), [4, 3, 2, 1]);
  assert.deepEqual(order('desc', 'desc', 'added'), [4, 3, 1, 2]);
  assert.deepEqual(order('asc', 'asc', 'title'), [2, 4, 3, 1]);
  assert.deepEqual(order('asc', 'desc', 'title'), [1, 3, 2, 4]);
  assert.deepEqual(order('desc', 'asc', 'title'), [4, 2, 3, 1]);
  assert.deepEqual(order('desc', 'desc', 'title'), [1, 3, 4, 2]);
});

test('page updates retain discovery order and titles across nested links and fragments', () => {
  const listed = [
    { url: 'a', sub_urls: [{ url: 'b#top' }, { url: 'c#one', title: ' ' }] },
    { url: 'd' }, { url: 'c#two', title: ' Chapter C ' }, { url: 'c', title: 'Other' },
  ];
  const sections = [{ source_url: 'a', sections: [{ source_url: 'b#end' }] }];
  assert.deepEqual(pageUpdates(listed, sections), { newPages: ['c', 'd'], pageTitles: ['Chapter C', ''] });
});

test('chapter traversal preserves reading order and nesting depth across siblings', () => {
  const sections = [
    { title: 'A', sections: [{ title: 'B', sections: [{ title: 'C' }] }, { title: 'D' }] },
    { title: 'E' },
  ];
  assert.deepEqual(Array.from(chaptersIn(sections), ({ chapter, depth }) => [chapter.title, depth]), [
    ['A', 0], ['B', 1], ['C', 2], ['D', 1], ['E', 0],
  ]);
});
