import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderChapter } from '../extension/engine/chapter.js';

test('rendering requests only the selected section and each referenced image once', async () => {
  const calls = [];
  const image = { type: 'image', source: { type: 'asset', path: 'one.png' }, alt: 'One' };
  const library = {
    section(id, order) {
      calls.push([id, order]);
      return {
        title: 'Two',
        attribution: { source: '', author: '', published: '' },
        blocks: [
          { type: 'paragraph', content: [image, { type: 'image', source: { type: 'remote', url: 'https://example.com/missing' }, alt: 'Missing' }] },
          { type: 'quote', blocks: [{ type: 'paragraph', content: [image] }] },
        ],
      };
    },
    asset(id, path) {
      calls.push([id, path]);
      return { mime_type: 'PNG', data: Uint8Array.of(1, 2, 3) };
    },
  };
  const { imageUrls, body } = renderChapter(library, 7, 2);
  try {
    assert.deepEqual(calls, [[7, 2], [7, 'one.png']]);
    assert.equal(imageUrls.length, 1);
    assert.equal(body.split(imageUrls[0]).length, 3);
    assert.equal((await fetch(imageUrls[0])).headers.get('content-type'), 'image/png');
  } finally {
    imageUrls.forEach((url) => URL.revokeObjectURL(url));
  }
});
