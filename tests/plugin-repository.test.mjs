import assert from 'node:assert/strict';
import { test } from 'node:test';
import manifest from '../extension/manifest.json' with { type: 'json' };
import { checkPlugins, updatePlugins } from '../extension/plugin-repository.js';

const revision = 'ab'.repeat(20);
const repository = { head: 'https://example.org/head', trees: 'https://example.org/trees', files: 'https://example.org/files' };
const index = { version: '1.0.0', plugins: [], library: [], changes: [] };

function serve(t, minimum) {
  const original = manifest.version;
  manifest.version = '1.9.2';
  t.after(() => { manifest.version = original; });
  return t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === `${repository.trees}/${revision}?recursive=1`) return Response.json({ tree: [{ path: 'html.js', sha: revision }] });
    if (url === repository.head) return new Response(revision);
    if (url instanceof URL && url.pathname.endsWith('/plugins/index.json')) return Response.json(index);
    assert.equal(url, `${repository.files}/${revision}/index.json`);
    return Response.json({ ...index, version: '1.0.1', plugins: ['html'], 'min-extension-version': minimum });
  });
}

test('hides incompatible updates and rejects direct installation before downloading scripts', async (t) => {
  const fetch = serve(t, '1.10.0');
  assert.equal(await checkPlugins(repository), null);
  await assert.rejects(updatePlugins(null, revision, repository), /requires ReadKnit 1\.10\.0/);
  assert.equal(fetch.mock.callCount(), 3);
});

for (const minimum of [undefined, '1.8.9', '1.9.2']) {
  test(`offers updates with minimum extension version ${minimum ?? 'unspecified'}`, async (t) => {
    serve(t, minimum);
    assert.deepEqual(await checkPlugins(repository), { revision, version: '1.0.1', ids: ['html'], updates: { html: `html.js:${revision}` }, changes: [] });
  });
}

test('rejects an invalid minimum extension version', async (t) => {
  serve(t, 'invalid');
  await assert.rejects(checkPlugins(repository), /Invalid min-extension-version/);
});
