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

test('merging keeps order, failed pages and referenced assets, refreshes overlaps and appends new pages once', async () => {
  const { matchingBooks, mergePages } = await import('../extension/engine/merge.js');
  const page = (title, source, sections = []) => ({
    title, attribution: { source: 'https://example.org/' + source }, sections,
    blocks: [{ type: 'paragraph', content: [{ type: 'image', source: { type: 'asset', path: title } }] }],
  });
  const doc = (sections, paths) => ({ sections, assets: paths.map((path) => ({ path })), missing: [], reserved: [] });
  const saved = doc([page('A', 'a', [page('Old', 'b')]), page('C', 'c')], ['A', 'Old', 'C']);
  const incoming = doc([page('New', 'b#one', [page('D', 'd')]), page('Failed', 'c')], ['New', 'D']);
  incoming.missing.push({ kind: 'page', address: 'https://example.org/c' });
  const book = { id: 2, title: 'My book', source: JSON.stringify({ address: 'https://example.org/a' }) };
  const library = {
    documents: () => [book],
    outline: () => ({ sections: [{ source_url: 'https://example.org/a', sections: [{ source_url: 'https://example.org/b' }] }] }),
  };
  assert.deepEqual(matchingBooks(library, ['https://example.org/b#one']), [{ id: 2, title: 'My book' }]);
  assert.deepEqual(matchingBooks(library, ['https://example.org/b?page=2']), []);
  const source = JSON.parse(mergePages(saved, incoming, book.source));
  assert.deepEqual(saved.sections.map((s) => s.title), ['A', 'C', 'D']);
  assert.equal(saved.sections[0].sections[0].title, 'New');
  assert.deepEqual(saved.missing, []);
  assert.deepEqual(saved.assets.map((a) => a.path), ['A', 'C', 'New', 'D']);
  assert.deepEqual(source.links.map((p) => p.title), ['A', 'C', 'D']);
  assert.equal(source.links[0].sub_urls[0].url, 'https://example.org/b#one');
});

test('a merge preserves source discovery, updates the arrangement and clears only obsolete exclusions', async () => {
  const { mergePages } = await import('../extension/engine/merge.js');
  const page = (source) => ({ title: source, attribution: { source }, sections: [], blocks: [] });
  const doc = (url) => ({ sections: [page(url)], assets: [], missing: [], reserved: [] });
  const origin = { address: 'https://a.org/', toc: 'merged', excluded: ['https://a.org/new', 'https://a.org/excluded'] };
  const saved = doc('https://a.org/first');
  const next = doc('https://a.org/new');
  const source = JSON.parse(mergePages(saved, next, '{"address":"https://a.org/new"}', origin));
  assert.equal(source.address, origin.address);
  assert.equal(source.toc, 'merged');
  assert.deepEqual(source.excluded, ['https://a.org/excluded']);
  assert.deepEqual(source.arranged.map(({ url }) => url), ['https://a.org/first', 'https://a.org/new']);
  next.missing.push({ kind: 'page', address: 'https://a.org/new' });
  assert.throws(() => mergePages(saved, next, '{}', origin), /None of the pages/);
});
