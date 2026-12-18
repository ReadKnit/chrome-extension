import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareBooks } from '../extension/books.js';

test('date and title can sort independently or by local day then title', () => {
  const books = ['Volume 10', 'Volume 2', 'Alpha', 'Beta'].map((title, id) => ({
    id, title, created_at: new Date(2026, 0, id < 2 ? 1 : 2, id + 10).getTime() / 1000,
  }));
  const order = (date, title) => books.toSorted(compareBooks(date, title)).map((book) => book.id);
  assert.deepEqual(order('desc', 'off'), [3, 2, 1, 0]);
  assert.deepEqual(order('asc', 'off'), [0, 1, 2, 3]);
  assert.deepEqual(order('off', 'asc'), [2, 3, 1, 0]);
  assert.deepEqual(order('off', 'desc'), [0, 1, 3, 2]);
  assert.deepEqual(order('desc', 'asc'), [2, 3, 1, 0]);
  assert.deepEqual(order('desc', 'desc'), [3, 2, 0, 1]);
  assert.deepEqual(order('asc', 'asc'), [1, 0, 2, 3]);
  assert.deepEqual(order('asc', 'desc'), [0, 1, 3, 2]);
});
