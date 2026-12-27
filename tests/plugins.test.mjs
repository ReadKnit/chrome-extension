import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { unzipped } from './zip.mjs';
import { initSync, Library, checkPluginMetadata, readPages } from '../extension/engine/generated/rknit_wasm.js';
import { exportFolder } from '../extension/exports.js';
import { checkManifest as validateManifest, optionsOf } from '../extension/plugin-manifest.js';

initSync({ module: readFileSync(new URL('../extension/engine/generated/rknit_wasm_bg.wasm', import.meta.url)) });

const fixtures = new URL('../../rknit/fixtures/', import.meta.url);
const plugins = new URL('../extension/plugins/', import.meta.url);
const index = JSON.parse(readFileSync(new URL('index.json', plugins), 'utf8'));
const FORMATS = index.plugins;
const extensionVersion = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8')).version;
const checkManifest = (manifest) => validateManifest(manifest, extensionVersion);

const HANDBOOK = 'https://handbook.example/book/';
const CHAPTERS = [
  'ch04-00-understanding-tallies.html',
  'ch04-01-what-is-a-tally.html',
  'ch04-02-counting-and-borrowing.html',
  'ch04-03-windows.html',
  'ch05-03-method-syntax.html',
  'ch08-02-labels.html',
  'ch10-03-lifetimes.html',
  'ch15-02-merging.html',
];

const savedName = (url) => url.replace('://', '_').replace(/[.\-/]/g, '_');

const failure = (reason, code) => Object.assign(new Error(reason), { code });

const observer = () => ({ didDownload() {}, didFail: () => true, willDownloadPages() {}, willDownloadImages() {} });

function stored(library, loader, title, publisher, urls) {
  const document = readPages({ urls: urls.map((url) => ({ url })) }, loader, observer());
  return library.store(document, { details: { title, publisher }, source: '{}' });
}

async function sandboxed(library, id, plugin) {
  const document = library.document(id);
  const written = [];
  await plugin.render(
    { ...document, identifier: document.identifier.replace(/-\d+$/, '-1700000000'), date: { day: 14, month: 11, year: 2023 } },
    { downloader: (asset) => { throw new Error(`Plugin did not declare asset dependency ${JSON.stringify(asset)}`); } },
    { write: (path, data) => written.push([path, data]), zip: (path, files) => written.push([path, [...files]]) },
  );
  return {
    metadata: plugin.metadata,
    render: (handed, capabilities, output) => {
      for (const [path, data] of written) {
        if (Array.isArray(data)) {
          output.zip(path, data);
        } else {
          output.write(path, data);
        }
      }
    },
  };
}

const writtenInNode = (library, format, id) => format !== 'epub' || !library.document(id).assets.some(({ mime_type }) => mime_type === 'WEBP');

const storedHandbook = (library) => stored(library, savedSites(), 'The Tally Handbook', 'handbook.example', CHAPTERS.map((chapter) => HANDBOOK + chapter));

function loaded(source, extension) {
  const module = { exports: {} };
  const require = (name) => (name === 'readknit-chrome' && extension ? extension : libraryModule(name));
  new Function('module', 'exports', 'require', source)(module, module.exports, require);
  return module.exports;
}

const libraryModules = new Map();
function libraryModule(name) {
  const file = /^readknit\/([a-z]+)$/.exec(name)?.[1];
  if (!file || !existsSync(new URL(`../plugin-library/${file}.js`, plugins))) {
    throw new Error(`Unknown ReadKnit plugin module ${JSON.stringify(name)}`);
  }
  if (!libraryModules.has(file)) {
    libraryModules.set(file, loaded(readFileSync(new URL(`../plugin-library/${file}.js`, plugins), 'utf8')));
  }
  return libraryModules.get(file);
}

function zipEntries(bytes) {
  return Object.fromEntries([...unzipped(bytes)].filter(([name]) => !name.endsWith('/')));
}

const KEPT = new URL('fixtures/plugin-exports.json', import.meta.url);
const updating = Boolean(process.env.READKNIT_UPDATE_EXPORTS);
const kept = updating ? {} : JSON.parse(readFileSync(KEPT, 'utf8'));
after(() => {
  if (updating) {
    writeFileSync(KEPT, `${JSON.stringify(kept, null, 1)}\n`);
  }
});

function digests(path, data) {
  if (data[0] !== 0x50 || data[1] !== 0x4b) {
    return [[path, createHash('sha256').update(data).digest('hex').slice(0, 20)]];
  }
  return Object.entries(zipEntries(data)).flatMap(([name, file]) => digests(path ? `${path} > ${name}` : name, file));
}

function assertKept(name, { filename, bytes }) {
  const data = Buffer.from(bytes);
  const zipped = data[0] === 0x50 && data[1] === 0x4b;
  const written = { filename, files: Object.fromEntries(digests(zipped ? '' : filename, data).sort(([a], [b]) => (a < b ? -1 : 1))) };
  if (updating) {
    kept[name] = written;
    return;
  }
  assert.ok(kept[name], `Missing expected fixture entry "${name}" in ${KEPT.pathname}`);
  assert.equal(written.filename, kept[name].filename);
  assert.deepEqual(Object.keys(written.files), Object.keys(kept[name].files));
  for (const [path, digest] of Object.entries(kept[name].files)) {
    assert.equal(written.files[path], digest, `Output digest mismatch for ${path}`);
  }
}

const json = (value) => new TextEncoder().encode(JSON.stringify(value));

const WORD_PIECE = json({
  normalizer: { type: 'BertNormalizer', lowercase: true },
  pre_tokenizer: { type: 'BertPreTokenizer' },
  model: { type: 'WordPiece', vocab: { '[UNK]': 0, tally: 1, tallies: 2, borrow: 3, window: 4 } },
});

const TOKENIZERS = {
  'a WordPiece tokenizer': WORD_PIECE,
  'a BPE tokenizer': json({
    pre_tokenizer: { type: 'Whitespace' },
    model: { type: 'BPE', vocab: { r: 0, u: 1, s: 2, t: 3, ru: 4, st: 5, rust: 6, e: 7, h: 8, th: 9, the: 10 }, merges: [['r', 'u'], ['s', 't'], ['ru', 'st'], 't h', 'th e'] },
  }),
  'a Unigram tokenizer': json({
    pre_tokenizer: { type: 'Metaspace', add_prefix_space: true },
    model: { type: 'Unigram', vocab: [['<unk>', 0], ['▁read', -1], ['knit', -1.2], ['▁', -3], ['r', -5], ['▁the', -2], ['e', -4], ['t', -4], ['a', -4], ['▁a', -3]] },
  }),
};

function savedSites() {
  const folders = ['handbook', 'tutorials', 'formulas'].map((folder) => new URL(`${folder}/`, fixtures));
  const pages = {
    'https://markup.example/every-kind': new URL('markup/every-kind.html', fixtures),
    'https://u.example/page': new URL('edge_cases/unicode.html', fixtures),
  };
  const saved = (url, name) => folders.map((folder) => new URL(name, folder)).find(existsSync);
  const read = (file, url) => {
    if (!file) {
      throw failure(`No saved file for ${url}`, 'content_not_found');
    }
    return readFileSync(file);
  };
  return {
    page: (url) => read(pages[url] ?? saved(url, `${savedName(url)}.html`), url).toString('utf8'),
    file: (url) => new Uint8Array(read(saved(url, savedName(url)), url)),
  };
}

function documentsIn(library) {
  const named = (folder, prefix) => readdirSync(new URL(`${folder}/`, fixtures))
    .filter((name) => name.startsWith(savedName(prefix)) && name.endsWith('.html'))
    .map((name) => prefix + name.slice(savedName(prefix).length, -'.html'.length));
  const fetched = (title, urls) => stored(library, savedSites(), title, 'x', urls);
  const handbook = storedHandbook(library);
  const edge = JSON.parse(readFileSync(new URL('edge_cases/document.json', fixtures), 'utf8'));
  for (const asset of edge.assets) {
    asset.data = new Uint8Array(asset.data);
  }
  return {
    'the handbook': handbook,
    'the tutorials': fetched('Tutorials: a "set"', named('tutorials', 'https://www.tutorials.example/').map((url) => url.replaceAll('_', '-'))),
    'the formulas': fetched('Formulas', [
      ...named('formulas', 'https://notes.example/posts/').map((url) => url.replaceAll('_', '-')),
      ...named('formulas', 'https://notes.example/wiki/'),
    ]),
    'every kind of markup': fetched('Every kind', ['https://markup.example/every-kind']),
    'a page of every script': fetched('  ...Ünïcode: a/b <c>?\u0007  ', ['https://u.example/page']),
    'a document of edge cases': library.store(edge, { details: edge.details }),
    'a document of one empty section': library.store(
      { ...edge, details: { title: '...', author: '', publisher: '', description: '', lang_code: '' }, assets: [], missing: [], sections: [{ ...edge.sections[0], title: 'Only', blocks: [], sections: [] }] },
      { details: { title: '...' } },
    ),
  };
}

const TIKTOKEN = new TextEncoder().encode([
  ...Array.from({ length: 256 }, (_, byte) => [Buffer.from([byte]), byte]),
  ...['th', 'he', 'the', ' t', ' the', 'in', 'ing', 'er', ' a', 'an', 'al', 'ly', 'ally', ' tally'].map((piece, at) => [Buffer.from(piece), 256 + at]),
].map(([token, rank]) => `${token.toString('base64')} ${rank}`).join('\n'));

const SETTINGS_TOKENIZERS = {
  'a tiktoken': { name: 'mini-tiktoken', format: 'tiktoken', bytes: TIKTOKEN },
  'a tokenizer.json': { name: 'settings-wordpiece', format: 'hugging_face_json', bytes: WORD_PIECE },
};

const COVER = new Uint8Array(readFileSync(new URL('test_book/images/book.png', fixtures)));
const CHUNKS = { max_tokens: 512, overlap_tokens: 64, prepend_heading_path: true, include_image_alt: true };

const settingsGive = ({ css = '', cover = null, chunks = CHUNKS, tokenizer = null } = {}) => (
  { css, cover: cover && { type: 'png', data: cover }, options: { ...chunks, tokenizer } });

const SIZES = {
  'of default sizes': CHUNKS,
  'of small sizes': { max_tokens: 60, overlap_tokens: 10, prepend_heading_path: true, include_image_alt: true },
  'without heading paths or image descriptions': { max_tokens: 120, overlap_tokens: 0, prepend_heading_path: false, include_image_alt: false },
};

const ASKED = {
  epub: { 'with the book\'s CSS and its cover': settingsGive({ css: 'p { color: #333; }\n', cover: COVER }) },
  chunks: Object.fromEntries([
    ...Object.entries(TOKENIZERS).flatMap(([kind, bytes]) => Object.entries(SIZES).map(([sizes, chunks]) => [
      `with ${kind}, ${sizes}`, settingsGive({ chunks, tokenizer: { name: 'tokenizer', bytes } }),
    ])),
    ...Object.entries(SETTINGS_TOKENIZERS).map(([kind, tokenizer]) => [
      `counted with ${kind} Export chose`, settingsGive({ chunks: { ...CHUNKS, max_tokens: 90, overlap_tokens: 12 }, tokenizer }),
    ]),
  ]),
};

test('export inputs retain chapter targets, display equations and unpaired terms', (t) => {
  const library = Library.inMemory();
  t.after(() => library.free());
  const ids = documentsIn(library);
  const sections = (name) => library.document(ids[name]).sections;
  const anchors = sections('the handbook').slice(0, 5).map(({ blocks }) => blocks[0].anchors[0]);
  assert.deepEqual(anchors, ['understanding-tallies', 'what-is-a-tally', 'counting-and-borrowing', 'the-window-type', 'method-syntax']);
  const harmonic = sections('the formulas').find((s) => s.attribution.source.endsWith('/Harmonic_mean'));
  const equations = harmonic.blocks.filter((block) => block.type === 'paragraph' && block.content[0]?.type === 'math');
  assert.equal(equations.length, 2);
  assert.ok(equations.every(({ content }) => content[0].display && content[0].mathml && content[0].tex));
  const [{ blocks }] = sections('a page of every script');
  const definitions = blocks.findIndex((block) => block.type === 'definitions');
  assert.deepEqual(blocks[definitions].entries.map(({ type }) => type), ['term', 'term', 'description', 'description']);
  assert.deepEqual(blocks[definitions + 1], { type: 'paragraph', content: [{ type: 'text', text: 'Lonely' }] });
});

for (const format of FORMATS) {
  test(`${format} plugin matches the reviewed export snapshots`, async (t) => {
    const library = Library.inMemory();
    const script = readFileSync(new URL(`${format}.js`, plugins), 'utf8');
    assert.equal(checkPluginMetadata(loaded(script).metadata).id, format);
    const manifest = checkManifest(loaded(script).chrome);
    if (index['min-extension-version'] !== undefined) {
      assert.ok(manifest['min-extension-version']);
      validateManifest(manifest, index['min-extension-version']);
    }
    assert.notEqual(manifest.group, null, 'manifest declares an export group');
    for (const [name, id] of Object.entries(documentsIn(library)).filter(([, id]) => writtenInNode(library, format, id))) {
      for (const [asked, extension] of Object.entries({ '': settingsGive(), ...ASKED[format] })) {
        const what = [name, asked].filter(Boolean).join(', ');
        await t.test(what, async () => {
          assertKept(`${format}, ${what}`, library.exportPlugin(id, await sandboxed(library, id, loaded(script, extension)), {}));
        });
      }
    }
  });
}

test('multi-format exports bundle into group folders and use -all-formats.zip when all built-in formats are selected', async () => {
  const library = Library.inMemory();
  const id = storedHandbook(library);
  const extension = settingsGive({ css: 'p { color: #333; }\n', cover: COVER });
  for (const formats of [FORMATS, ['epub', 'obsidian', 'chunks']]) {
    const exporting = await Promise.all(formats.map(async (format) => {
      const plugin = loaded(readFileSync(new URL(`${format}.js`, plugins), 'utf8'), extension);
      return { plugin: await sandboxed(library, id, plugin), assets: {}, folder: exportFolder(checkManifest(plugin.chrome).group) };
    }));
    assertKept(`together: ${formats.join(', ')}`, library.exportPlugins(id, exporting, formats.length === FORMATS.length));
  }
});

test('individual plugins can require a minimum extension version', () => {
  const manifest = { 'min-extension-version': '1.10.0' };
  assert.throws(() => validateManifest(manifest, '1.9.9'), /requires ReadKnit 1\.10\.0/);
  assert.throws(() => checkManifest({ 'min-extension-version': null }), /Invalid min-extension-version/);
  assert.equal(validateManifest(manifest, '1.10.0')['min-extension-version'], '1.10.0');
});

test('plugin manifest validates schemas, applies option defaults, enforces bounds, and rejects unknown fields or groups', () => {
  const manifest = checkManifest(loaded(readFileSync(new URL('chunks.js', plugins), 'utf8')).chrome);
  assert.deepEqual(optionsOf(manifest), { tokenizer: 'heuristic', ...CHUNKS });
  assert.deepEqual(optionsOf(manifest, { max_tokens: '96', include_image_alt: false, tokenizer: 'cl100k_base' }),
    { ...CHUNKS, tokenizer: 'cl100k_base', max_tokens: 96, include_image_alt: false });
  assert.throws(() => optionsOf(manifest, { max_tokens: 0 }), { message: 'Max tokens must be at least 1' });
  assert.throws(() => optionsOf(manifest, { overlap_tokens: 'many' }), { message: 'Overlap tokens must be a whole number' });
  const field = (type, more = {}) => ({ options: [{ fields: [{ name: 'title', desc: 'Title', type, ...more }] }] });
  assert.deepEqual(optionsOf(checkManifest(field({ string: { maxLength: 5 } }))), {});
  assert.throws(() => optionsOf(checkManifest(field({ string: { maxLength: 5 } }, { required: true }))), { message: 'Title is required' });
  assert.throws(() => optionsOf(checkManifest(field({ string: { maxLength: 5 } })), { title: 'too long' }), { message: 'Title must be at most 5 characters' });
  assert.throws(() => checkManifest(field({ color: {} })), { message: 'Option "title"\'s type must be one of number, string, bool, tokenizer' });
  assert.throws(() => checkManifest({ group: 'games' }), { message: 'The plugin\'s group must be one of reading, embedding, pkb, cloud_docs, plugins' });
});

const documentOf = (title, sections, identifier = '') => (
  { identifier, date: { day: 0, month: 0, year: 0 }, details: { title, author: '', publisher: '', description: '', lang_code: '' }, sections, assets: [], missing: [] });
const sectionOf = (title, source, blocks = [], sections = [], credits = {}) => (
  { title, attribution: { source, author: '', site: '', published: '', description: '', language: '', ...credits }, blocks, sections });
const text = (text) => ({ type: 'text', text });
const paragraph = (...content) => ({ type: 'paragraph', content });
const link = (href, label) => ({ type: 'link', href, content: [text(label)] });
const cell = (label, header = false) => ({ header, content: [text(label)] });

test('byte token budgets preserve all text or fail', async () => {
  const script = readFileSync(new URL('chunks.js', plugins), 'utf8');
  for (const { text: value, max_tokens, fits, blocks, expected, overlap_tokens = 0 } of JSON.parse(readFileSync(new URL('chunk-budgets.json', fixtures)))) {
    const chunks = { ...CHUNKS, max_tokens, overlap_tokens, prepend_heading_path: false };
    const tokenizer = { name: 'bytes', format: 'tiktoken', bytes: new TextEncoder().encode('YQ== 0') };
    const plugin = loaded(script, settingsGive({ chunks, tokenizer }));
    const book = documentOf('', [sectionOf('', 'https://example.org/', blocks ?? [paragraph(text(value))])]);
    let result;
    const render = async () => plugin.render(book, {}, { write: (_, data) => { result = data; } });
    if (fits || expected) {
      await render();
      const records = result.trim().split('\n').map(line => JSON.parse(line));
      if (expected) assert.deepEqual(records.map(({ markdown, text }) => [markdown, text]), expected);
      else assert.equal(records.map(record => record.text).join(''), value);
    } else {
      await assert.rejects(render, /max_tokens/);
      assert.equal(result, undefined);
    }
  }
});

async function writes(script, document) {
  const files = {};
  const keep = (path, data) => { files[path] = typeof data === 'string' ? data : Buffer.from(data).toString('utf8'); };
  const zip = (path, entries) => { for (const [name, data] of entries) { keep(name, data); } };
  await loaded(readFileSync(new URL(script, plugins), 'utf8'), settingsGive()).render(document, {}, { write: keep, zip });
  return files;
}

test('export filenames and numbered note titles follow the shared naming examples', () => {
  const cases = JSON.parse(readFileSync(new URL('export-names.json', fixtures), 'utf8'));
  const { safeExportStem } = libraryModule('readknit/document');
  const { noteStems } = libraryModule('readknit/pkb');
  assert.deepEqual(cases.map(({ title }) => safeExportStem(title)), cases.map(item => item.export));
  assert.deepEqual(noteStems(cases), cases.map(item => item.note));
});

test('HTML and TextPack prefix nested anchors but leave literal section markers alone', async () => {
  const source = 'https://example.org/notes';
  const heading = { type: 'heading', id: 'topic', anchors: ['alias'], level: 6, content: [{ type: 'anchor', id: 'inside' }, text('Notes')] };
  const chapter = sectionOf('', source, [{ type: 'definitions', entries: [{ type: 'description', blocks: [heading] }] }]);
  const book = documentOf('Book', [sectionOf('Start', 'https://example.org/', [
    paragraph(link('__sec_9__#zz', 'literal'), link(source + '#inside', 'jump')),
  ], [chapter])]);
  const original = structuredClone(book);
  const html = (await writes('html.js', book))['Book.html'];
  const markdown = (await writes('textpack.js', book))['text.md'];
  assert.ok(html.includes('href="__sec_9__#zz"'));
  assert.ok(markdown.includes('[literal](__sec_9__#zz)'));
  for (const output of [html, markdown]) {
    assert.ok(output.includes('#s2-inside'));
    assert.ok(output.includes('id="s2-inside"'));
  }
  assert.deepEqual(book, original);
});

test('shared library splits lines consistently, places Markdown anchors accurately, and clamps heading levels to 1–6', () => {
  assert.deepEqual(libraryModule('readknit/document').lines('a\r\nb\n\nc\r'), ['a', 'b', '', 'c\r']);
  const { Markdown } = libraryModule('readknit/markdown');
  const write = (blocks, anchors = []) => new Markdown({ href: (href) => href, linkedAnchors: new Set(anchors) }).blocks(blocks);
  const blocks = [
    { type: 'table', id: 'sizes', caption: [], rows: [[cell('Name', true)], [cell('a')]] },
    { type: 'table', id: 'named', caption: [text('Named')], rows: [[cell('Name', true)]] },
    { type: 'quote', id: 'said', blocks: [paragraph(text('A wise quote'))] },
    { type: 'rule', id: 'break' },
    { type: 'definitions', id: 'terms', entries: [{ type: 'term', content: [text('Term')] }, { type: 'description', blocks: [paragraph(text('Meaning'))] }] },
  ];
  assert.equal(write(blocks, ['sizes', 'named', 'said', 'break', 'terms']), [
    '<a id="sizes"></a>\n\n| Name |\n| --- |\n| a |',
    '<a id="named"></a>Named\n\n| Name |\n| --- |',
    '<a id="said"></a>\n\n> A wise quote',
    '<a id="break"></a>\n\n---',
    '<a id="terms"></a>**Term**\n\nMeaning',
  ].join('\n\n'));
  const heading = (level) => ({ type: 'heading', level, content: [text('Title')] });
  assert.equal(write([heading(0), heading(9)]), '# Title\n\n###### Title');
});

test('untitled sections fall back to numbered labels across Markdown, EPUB, and Notion, and EPUB escapes XML control characters cleanly', async () => {
  const markdown = await writes('markdown.js', documentOf('', [sectionOf('One', ''), sectionOf(' ', ''), sectionOf('Three', '')]));
  assert.ok(markdown['README.md'].endsWith('- [One](01-one.md)\n- [Section 2](02-chapter.md)\n- [Three](03-three.md)\n'));
  assert.equal(markdown['02-chapter.md'], '# Section 2\n\n---\n\n[← One](01-one.md) · [Contents](README.md) · [Three →](03-three.md)\n');
  assert.ok(markdown['01-one.md'].endsWith('[Contents](README.md) · [Section 2 →](02-chapter.md)\n'));
  assert.ok(markdown['03-three.md'].endsWith('[← Section 2](02-chapter.md) · [Contents](README.md)\n'));

  const epub = await writes('epub.js', documentOf('Tom\'s \u0001<Book>', [
    sectionOf('It\'s \u0001"so" <b>', 'https://example.com/a\u0008?q="x"', [], [], { author: 'O\'Neil\u001f' }),
    sectionOf(' ', ''),
  ], 'id-"1"\u0002'));
  const first = epub['Texts/file-1.html'];
  assert.ok(first.includes('<title>It\'s "so" &lt;b&gt;</title>'), first);
  assert.ok(first.includes('<a href="https://example.com/a?q=&quot;x&quot;">example.com</a>'), first);
  assert.ok(first.includes('<span class="author">O\'Neil</span>'), first);
  assert.ok(first.includes('</div>\n<div>This page has no content.</div>\n    </body>'), first);
  assert.ok(epub['Texts/file-2.html'].includes('<title>Section 2</title>\n'));
  assert.ok(epub['Texts/file-2.html'].includes('<h1 class="title_head">Section 2</h1>\n'));
  assert.ok(epub['nav.xhtml'].includes('<title>Tom\'s &lt;Book&gt;</title>'));
  assert.ok(epub['nav.xhtml'].includes('<li><a href="Texts/file-1.html">It\'s "so" &lt;b&gt;</a></li>'));
  assert.ok(epub['nav.xhtml'].includes('<li><a href="Texts/file-2.html">Section 2</a></li>'));
  assert.ok(epub['toc.ncx'].includes('<meta content="id-&quot;1&quot;" name="dtb:uid"/>'));
  assert.ok(epub['toc.ncx'].includes('<docTitle><text>Tom\'s &lt;Book&gt;</text></docTitle>'));
  assert.ok(epub['toc.ncx'].includes('<text>Section 2</text>'));
  assert.ok(epub['content.opf'].includes('<dc:identifier id="bookid">id-"1"</dc:identifier>'));
  assert.ok(epub['content.opf'].includes('<dc:title>Tom\'s &lt;Book&gt;</dc:title>'));

  const notion = await writes('notion.js', documentOf('Notion Guide', [
    sectionOf('', ''),
    sectionOf('Part 1', 'https://site.example/p1', [paragraph(link('tel:+15550100', 'Call'), link('notes.html#more', 'Notes'))]),
  ]));
  assert.ok(notion['Notion Guide.md'].includes('- [Section 1](Notion%20Guide/01%20Chapter.md)\n- [Part 1]('), notion['Notion Guide.md']);
  assert.ok(notion['Notion Guide/02 Part 1.md'].includes('[Call](tel:+15550100)[Notes](notes.html#more)'));
});

test('Notion equations never replace literal markers in prose, code or math', async () => {
  const math = tex => ({ type: 'math', display: false, tex, text: tex });
  const content = paragraph(text('NOTIONMATH0END '), { type: 'code', text: 'NOTIONMATH1END' }, math('NOTIONMATH1END'), math('x'));
  const files = await writes('notion.js', documentOf('Guide', [sectionOf('One', '', [content])]));
  assert.ok(files['Guide/01 One.md'].includes('NOTIONMATH0END `NOTIONMATH1END`$$NOTIONMATH1END$$$$x$$'));
});

test('Obsidian escapes line-leading syntax, separates adjacent code spans, and sanitizes brackets inside link aliases', async () => {
  const vault = await writes('obsidian.js', documentOf('Tally Guide', [
    sectionOf('What Is a Tally?', 'https://handbook.example/one'),
    sectionOf('Borrowing', 'https://handbook.example/two', [paragraph(
      text('#not-a-tag, then '), { type: 'code', text: 'a' }, { type: 'code', text: 'b|c' }, { type: 'line_break' },
      text('> no quote, '), link('https://handbook.example/one', 'see [1]'),
    )]),
  ]));
  const note = vault['02 Borrowing.md'];
  assert.ok(note.includes('\n\\#not-a-tag, then `a`<code>b|c</code>\\\n\\> no quote, [[01 What Is a Tally|see  1]]\n'), note);
});

test('Logseq and Roam handle u32-max ordered lists, Logseq attaches block IDs cleanly, and Roam lengthens backtick fences as needed', async () => {
  const named = (id, block) => ({ id, ...block });
  const code = (text, language = '') => ({ type: 'code', language, text });
  const kinds = await writes('logseq.js', documentOf('Kinds', [
    sectionOf('A', 'https://site.example/a', [paragraph(...['listing', 'sizes', 'said', 'last'].map((id) => link(`https://site.example/b#${id}`, id)))]),
    sectionOf('B', 'https://site.example/b', [
      named('listing', code('let a = 1;\nlet b = 2;', 'rust')),
      named('sizes', { type: 'table', caption: [], rows: [[cell('Name')], [cell('a')]] }),
      named('said', { type: 'quote', blocks: [paragraph(text('one'), { type: 'line_break' }, text('two'))] }),
      { type: 'list', ordered: true, start: 4294967295, items: [[paragraph(text('first'))], [named('last', code('x'))]] },
    ]),
  ], 'kinds'));
  const page = kinds['pages/Kinds___02 B.md'].replace(/id:: [0-9a-f-]{36}\n/g, 'id:: ID\n');
  assert.ok(page.endsWith([
    '- id:: ID\n  ```rust\n  let a = 1;\n  let b = 2;\n  ```\n',
    '- id:: ID\n  | Name |\n  | --- |\n  | a |\n',
    '- id:: ID\n  > one\\\n  > two\n',
    '- 4294967295. first\n',
    '- id:: ID\n  4294967296. ```\n  x\n  ```\n',
  ].join('')), page);

  const graph = await writes('roam.js', documentOf('Refs', [
    sectionOf('B', 'https://site.example/b', [
      { type: 'list', ordered: true, start: 4294967295, items: [[paragraph(text('last'))], [code('a ``` b')]] },
    ]),
  ], 'refs'));
  const written = JSON.parse(graph['Refs.roam.json'])[1].children.map((block) => block.string);
  assert.deepEqual(written.slice(-2), ['4294967295. last', '4294967296. ````plain text\na ``` b\n````']);
});

test('example AsciiDoc plugin renders one file per chapter, table of contents, cross-links, and sibling images inside a zip archive', () => {
  const library = Library.inMemory();
  const id = storedHandbook(library);
  const exported = library.exportPlugin(id, loaded(readFileSync(new URL('../examples/asciidoc.js', import.meta.url), 'utf8')), {});
  assert.equal(exported.filename, 'The Tally Handbook.asciidoc.zip');
  const files = Object.fromEntries(Object.entries(zipEntries(Buffer.from(exported.bytes))).map(([name, data]) => [name, data.toString('utf8')]));
  const chapters = Object.keys(files).filter((name) => name.endsWith('.adoc') && !name.endsWith('/index.adoc'));
  assert.equal(chapters.length, CHAPTERS.length);
  assert.ok(chapters.every((name) => name.startsWith('The Tally Handbook/')));
  const index = files['The Tally Handbook/index.adoc'];
  assert.match(index, /^= The Tally Handbook\n/);
  for (const name of chapters) {
    assert.ok(index.includes(`xref:${name.slice('The Tally Handbook/'.length)}[`), `index lists ${name}`);
  }
  const xrefs = chapters.flatMap((name) => [...files[name].matchAll(/xref:([^#\[]+\.adoc)/g)].map((match) => match[1]));
  assert.ok(xrefs.length > chapters.length * 2, 'chapters include prev/next and index cross-references');
  assert.deepEqual(xrefs.filter((xref) => !(`The Tally Handbook/${xref}` in files)), []);
  assert.ok(chapters.every((name) => files[name].includes('Source: link:++https://handbook.example/book/')));
  const plus = loaded(readFileSync(new URL('../examples/asciidoc.js', import.meta.url), 'utf8'));
  const written = {};
  plus.render(
    documentOf('C', [sectionOf('One', 'https://c.example/c++/a]b', [paragraph(link('https://c.example/c++', 'C++'), link('https://c.example/c', 'C'))])]),
    {},
    { write: (path, data) => { written[path] = data; } },
  );
  assert.ok(written['01-one.adoc'].includes('Source: link:pass:[https://c.example/c++/a\\]b][c.example]'), written['01-one.adoc']);
  assert.ok(written['01-one.adoc'].includes('link:pass:[https://c.example/c++][C&#43;&#43;]link:++https://c.example/c++[C]'), written['01-one.adoc']);
  const images = chapters.flatMap((name) => [...files[name].matchAll(/image:([^\[]+)\[/g)].map((match) => match[1]))
    .filter((src) => !src.includes(':'));
  assert.ok(images.length > 0);
  assert.deepEqual(images.filter((src) => !(`The Tally Handbook/${src.replaceAll('%20', ' ')}` in files)), []);
});


test('browser and native EPUB and HTML share the same chapter CSS', () => {
  const native = readFileSync(new URL('../plugins/src/epub/reader.css', fixtures), 'utf8');
  assert.equal(libraryModule('readknit/reader'), native);
});
