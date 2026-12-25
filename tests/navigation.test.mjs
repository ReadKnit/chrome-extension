import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReaderNavigation } from '../extension/navigation.js';
import { ChapterFlow } from '../extension/chapter-flow.js';

test('a preload cancelled by single page cannot replace a later continuous request', async () => {
  const loads = [];
  const added = [];
  const root = {
    ownerDocument: { defaultView: { scrollTo() {} } },
    isConnected: true,
    getBoundingClientRect: () => ({ top: 0 }),
    after: node => added.push(node),
  };
  const flow = new ChapterFlow({ index: 0, root }, {
    load: () => new Promise(resolve => loads.push(resolve)),
    render: chapter => chapter,
  });
  const stale = flow.extend();
  flow.keepActive();
  const current = flow.extend();
  loads[0]({ root: 'stale', imageUrls: [] });
  await stale;
  assert.deepEqual(added, []);
  loads[1]({ root: 'current', imageUrls: [] });
  await current;
  assert.deepEqual(added, ['current']);
});

test('partial saves keep a live reader, final images and refetches reload it', () => {
  const nav = new ReaderNavigation(5, { chapter: 1 }, {});
  const pending = nav.begin();
  assert.equal(nav.refresh(1, true, { live: true }), 'loading');
  assert.ok(nav.finish(pending, { ready: true, pendingImages: true }));
  assert.equal(nav.refresh(1, true, { live: true }), 'keep');
  assert.equal(nav.refresh(1, true, { first: true }), 'reload');
  const final = nav.begin(310);
  assert.equal(final.scroll, 310);
  nav.finish(final, { ready: true, pendingImages: false });
  assert.equal(nav.refresh(1, true, { first: true }), 'keep');
  assert.equal(nav.refresh(1, true, { first: false }), 'reload');
  assert.equal(nav.refresh(2, true, { live: true }), 'reload');
});

test('history saves the current scroll before a jump and reloads only for a different highlight', () => {
  const events = [];
  const nav = new ReaderNavigation(7, { chapter: 1, found: 'word' }, {
    keepScroll: scroll => events.push(scroll),
    navigate: place => events.push(place),
  });
  nav.finish(nav.begin(), { ready: true, pendingImages: false });
  nav.navigate(2, null, 4, 650);
  assert.deepEqual(events, [650, { book: 7, chapter: 2, fragment: null, heading: 4 }]);
  assert.ok(nav.go({ chapter: 1, found: 'word', scroll: 650 }));
  assert.equal(nav.go({ chapter: 1, found: 'new' }), false);
  const stale = nav.begin();
  nav.go({ chapter: 2 });
  const latest = nav.begin();
  assert.equal(nav.finish(stale), false);
  assert.equal(nav.replaceFrame(stale), false);
  assert.equal(nav.shown.order, 1);
  assert.equal(nav.finish(stale, { ready: true, pendingImages: false }), false);
  assert.ok(nav.replaceFrame(latest));
  assert.equal(nav.shown, null);
  assert.ok(nav.finish(latest, { ready: true, pendingImages: false }));
  assert.equal(nav.shown.order, 2);
});
