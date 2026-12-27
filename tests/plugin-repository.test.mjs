import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import manifest from '../extension/manifest.json' with { type: 'json' };
import { checkPlugins, updatePlugins } from '../extension/plugin-repository.js';

const revision = 'ab'.repeat(20);
const repository = { head: 'https://example.org/head', blobs: 'https://example.org/blobs', files: 'https://example.org/files' };
const source = 'approved script';
const blob = createHash('sha1').update(`blob ${source.length}\0${source}`).digest('hex');
const current = { version: '1.0.0', notes: 'Current', blob };
const released = { ...current, version: '1.0.1', notes: 'New' };
const bundled = { version: '0.0.7', plugins: ['html', 'jsonl'], releases: { html: current, jsonl: current } };

function serve(t, index, body = source) {
  const original = manifest.version;
  manifest.version = '1.9.2';
  t.after(() => { manifest.version = original; });
  return t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === repository.head) return new Response(revision);
    if (url instanceof URL) {
      if (url.pathname.endsWith('/plugins/index.json')) return Response.json(bundled);
      return new Response('local script');
    }
    if (url === `${repository.blobs}/${blob}`) return new Response(body);
    assert.equal(url, `${repository.files}/${revision}/index.json`);
    return Response.json(index);
  });
}

test('hides incompatible updates and rejects direct installation before downloading scripts', async (t) => {
  const fetch = serve(t, { ...bundled, 'min-extension-version': '1.10.0' });
  assert.equal(await checkPlugins(repository), null);
  await assert.rejects(updatePlugins(null, revision, repository, ['html']), /requires ReadKnit 1\.10\.0/);
  assert.equal(fetch.mock.callCount(), 3);
});

test('a different file, older version or collection bump cannot publish an update', async t => {
  serve(t, { ...bundled, version: '10.0.0', releases: {
    html: { ...current, blob: 'b'.repeat(40) }, jsonl: { ...current, version: '0.0.8' },
  } });
  assert.equal(await checkPlugins(repository), null);
  await assert.rejects(updatePlugins(null, revision, repository, ['html']), /No compatible newer/);
});

test('only eligible releases appear and incompatible direct installs are blocked', async t => {
  serve(t, { ...bundled, releases: {
    html: released, jsonl: { ...released, 'min-extension-version': '1.10.0' },
  } });
  assert.deepEqual(await checkPlugins(repository), { revision, ids: ['html'], releases: { html: released } });
  await assert.rejects(updatePlugins(null, revision, repository, ['jsonl']), /No compatible newer/);
});

test('an unapproved script cannot replace the pinned release', async t => {
  serve(t, { ...bundled, releases: { html: released } }, 'unreleased edits');
  await assert.rejects(updatePlugins(null, revision, repository, ['html']), /Unexpected file/);
});

test('the approved file must declare its advertised version', async t => {
  serve(t, { ...bundled, releases: { html: released } });
  const read = async () => ({ metadata: { id: 'html', version: current.version } });
  await assert.rejects(updatePlugins(read, revision, repository, ['html']), /Unexpected version/);
});

test('rejects an invalid minimum extension version', async (t) => {
  serve(t, { ...bundled, 'min-extension-version': 'invalid' });
  await assert.rejects(checkPlugins(repository), /Invalid min-extension-version/);
});
