import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFilter, matches, suggestions } from '../extension/filters.js';

const data = {
  folders: [
    { id: 'a', name: 'Full Stack' }, { id: 'b', name: 'AI Research' },
    { id: 'c', name: 'Backend', parent: 'a' },
  ],
  books: {
    1: { topics: ['rust'], folder: 'c' }, 2: { topics: ['pytorch'], folder: 'b' },
    3: { topics: ['css', 'java'], folder: 'a' }, 4: { topics: ['rust'] },
  },
  filters: { dev: 'collection: Full Stack, AI Research, topic: rust, pytorch', more: '@dev, topic: java' },
};
function ids(query) {
  const filter = parseFilter(query, data.filters);
  return Object.keys(data.books).filter((id) => matches({ id }, data, filter));
}
test('unions within a facet, intersects facets, includes subcollections', () => {
  assert.deepEqual(ids('@dev'), ['1', '2']);
  assert.deepEqual(ids('css, java'), ['3']);
  assert.deepEqual(ids('@more'), ['1', '2', '3']);
  assert.deepEqual(ids('topic: rust'), ['1', '4']);
  assert.equal(parseFilter('@dev, text: hash maps', data.filters).text, 'hash maps');
  assert.deepEqual(suggestions('topic: Java, @d', data), ['topic: Java, @dev']);
});
test('invalid filters do not silently expand to the entire library', () => {
  assert.throws(() => ids('@missing'));
  assert.throws(() => ids('topic:'));
  assert.throws(() => parseFilter('@a', { a: '@b', b: '@a' }));
});
