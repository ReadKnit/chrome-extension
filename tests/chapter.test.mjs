import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chapterHeadings, renderChapter } from '../extension/engine/chapter.js';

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
  const { imageUrls, body, hasPendingImages } = renderChapter(library, 7, 2);
  try {
    assert.deepEqual(calls, [[7, 2], [7, 'one.png']]);
    assert.equal(imageUrls.length, 1);
    assert.equal(hasPendingImages, true);
    assert.equal(body.split(imageUrls[0]).length, 3);
    assert.equal((await fetch(imageUrls[0])).headers.get('content-type'), 'image/png');
  } finally {
    imageUrls.forEach((url) => URL.revokeObjectURL(url));
  }
});

test('heading previews preserve document order, skipped levels and repeated names without anchors', () => {
  const heading = (level, text) => ({ type: 'heading', level, content: [{ type: 'text', text }] });
  assert.deepEqual(chapterHeadings([
    heading(2, 'First'),
    { type: 'quote', blocks: [heading(4, 'Example')] },
    { type: 'list', items: [[heading(4, 'Example')]] },
    { type: 'definitions', entries: [{ type: 'description', blocks: [heading(3, 'More')] }] },
  ]), [
    { level: 2, title: 'First' },
    { level: 4, title: 'Example' },
    { level: 4, title: 'Example' },
    { level: 3, title: 'More' },
  ]);
});
