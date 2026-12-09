// Tests the plugins the extension ships (extension/plugins/<id>.js). Each
// must write exactly what the Rust plugin of its format wrote: given a
// document and what the extension provides to its plugins, it writes the
// same files, byte for byte. The tests cover the documents of the engine's
// fixtures (rknit/fixtures) and every tokenizer Settings counts with.
// fixtures/plugin-exports.json stores the expected output. The plugins run
// here as the sandbox runs them (sandbox.js), through the extension's
// engine (extension/engine/generated; `npm install`, or the engine's
// `scripts/build_wasm.sh`). This file also tests the example of a plugin
// that a user adds (examples/asciidoc.js).

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { initSync, Library, checkPluginMetadata, readPages } from '../extension/engine/generated/rknit_wasm.js';
import { exportFolder } from '../extension/exports.js';
import { checkManifest, optionsOf } from '../extension/plugin-manifest.js';

initSync({ module: readFileSync(new URL('../extension/engine/generated/rknit_wasm_bg.wasm', import.meta.url)) });

const fixtures = new URL('../../rknit/fixtures/', import.meta.url);
const plugins = new URL('../extension/plugins/', import.meta.url);
/** ReadKnit's formats, as the plugins' index lists them. */
const FORMATS = JSON.parse(readFileSync(new URL('index.json', plugins), 'utf8')).plugins;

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

/** Returns the file name under which a saved site stores a URL, as fixtures/test_sites.rs names it. */
const savedName = (url) => url.replace('://', '_').replace(/[.\-/]/g, '_');

/** Returns a failure in the form a loader reports it: an Error with a code. */
const failure = (reason, code) => Object.assign(new Error(reason), { code });

/** Returns an observer for a fetch that continues without the items that fail. */
const observer = () => ({ didDownload() {}, didFail: () => true, willDownloadPages() {}, willDownloadImages() {} });

/** Reads the pages at `urls` through `loader` and stores them in `library`
 * as the document titled `title`. Returns the document's id. */
function stored(library, loader, title, publisher, urls) {
  const document = readPages({ urls: urls.map((url) => ({ url })) }, loader, observer());
  return library.store(document, { details: { title, publisher }, source: '{}' });
}

/** Runs `plugin` as the sandbox runs it, for document `id` of `library`.
 * It awaits the plugin's rendering, then passes what the plugin wrote to
 * the engine, as the extension's worker does. The document is passed with
 * a fixed storage time. The library dates and identifies a document by the
 * time it was stored (`readknit-<id>-<seconds>`), and the exports contain
 * that value. */
async function sandboxed(library, id, plugin) {
  const document = library.document(id);
  const written = [];
  await plugin.render(
    { ...document, identifier: document.identifier.replace(/-\d+$/, '-1700000000'), date: { day: 14, month: 11, year: 2023 } },
    { downloader: (asset) => { throw new Error(`The plugin depends on no ${JSON.stringify(asset)}`); } },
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

/** Returns whether the plugin of `format` can write document `id` with what
 * Node provides. The EPUB plugin redraws a WebP picture with the browser's
 * decoder (extension.test.mjs tests that in Chrome). */
const writtenInNode = (library, format, id) => format !== 'epub' || !library.document(id).assets.some(({ mime_type }) => mime_type === 'WEBP');

const storedHandbook = (library) => stored(library, savedSites(), 'The Tally Handbook', 'handbook.example', CHAPTERS.map((chapter) => HANDBOOK + chapter));

/** Runs the script `source` as the sandbox runs a plugin, and returns what
 * it sets `module.exports` to. `require("readknit/<name>")` returns a
 * module of the library that the extension provides to plugins
 * (plugins/library). `require("readknit-chrome")` returns what the
 * extension itself provides to its plugins (`extension`). */
function loaded(source, extension) {
  const module = { exports: {} };
  const require = (name) => (name === 'readknit-chrome' && extension ? extension : libraryModule(name));
  new Function('module', 'exports', 'require', source)(module, module.exports, require);
  return module.exports;
}

const libraryModules = new Map();
function libraryModule(name) {
  const file = /^readknit\/([a-z]+)$/.exec(name)?.[1];
  if (!file || !existsSync(new URL(`library/${file}.js`, plugins))) {
    throw new Error(`No module ${JSON.stringify(name)} for a plugin`);
  }
  if (!libraryModules.has(file)) {
    libraryModules.set(file, loaded(readFileSync(new URL(`library/${file}.js`, plugins), 'utf8')));
  }
  return libraryModules.get(file);
}

/** Returns the files of a zip as bytes, keyed by name. It reads the central
 * directory and inflates each entry that is deflated. */
function zipEntries(bytes) {
  const files = {};
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = bytes.readUInt32LE(end + 16);
  for (let left = bytes.readUInt16LE(end + 10); left > 0; left -= 1) {
    const method = bytes.readUInt16LE(at + 10);
    const size = bytes.readUInt32LE(at + 20);
    const [nameLength, extraLength, commentLength] = [28, 30, 32].map((offset) => bytes.readUInt16LE(at + offset));
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const data = bytes.subarray(start, start + size);
    if (!name.endsWith('/')) {
      files[name] = method === 8 ? inflateRawSync(data) : Buffer.from(data);
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

/** The expected output of each export, keyed by the name of its test: the
 * file name it is saved under, and a digest of each file it writes, keyed
 * by path. The files of a zip are each listed under the zip's path. The
 * values are what the Rust plugins of the same formats wrote for the same
 * documents when these plugins replaced them in the extension.
 * `READKNIT_UPDATE_EXPORTS=1` regenerates them from what the plugins write
 * now, for an intended change to a format. */
const KEPT = new URL('fixtures/plugin-exports.json', import.meta.url);
const updating = Boolean(process.env.READKNIT_UPDATE_EXPORTS);
const kept = updating ? {} : JSON.parse(readFileSync(KEPT, 'utf8'));
after(() => {
  if (updating) {
    writeFileSync(KEPT, `${JSON.stringify(kept, null, 1)}\n`);
  }
});

/** Returns the digests of the file `data` at `path`: its own digest, or the digests of its files when it is a zip. */
function digests(path, data) {
  if (data[0] !== 0x50 || data[1] !== 0x4b) {
    return [[path, createHash('sha256').update(data).digest('hex').slice(0, 20)]];
  }
  return Object.entries(zipEntries(data)).flatMap(([name, file]) => digests(path ? `${path} > ${name}` : name, file));
}

/** Asserts that the export `{filename, bytes}` matches the expected output stored as `name`. */
function assertKept(name, { filename, bytes }) {
  const data = Buffer.from(bytes);
  const zipped = data[0] === 0x50 && data[1] === 0x4b;
  const written = { filename, files: Object.fromEntries(digests(zipped ? '' : filename, data).sort(([a], [b]) => (a < b ? -1 : 1))) };
  if (updating) {
    kept[name] = written;
    return;
  }
  assert.ok(kept[name], `${name} is kept in ${KEPT.pathname}`);
  assert.equal(written.filename, kept[name].filename);
  assert.deepEqual(Object.keys(written.files), Object.keys(kept[name].files));
  for (const [path, digest] of Object.entries(kept[name].files)) {
    assert.equal(written.files[path], digest, `${path} is what the exporter wrote`);
  }
}

const json = (value) => new TextEncoder().encode(JSON.stringify(value));

/** A WordPiece tokenizer.json, as a user would download one for Embedding Chunks. */
const WORD_PIECE = json({
  normalizer: { type: 'BertNormalizer', lowercase: true },
  pre_tokenizer: { type: 'BertPreTokenizer' },
  model: { type: 'WordPiece', vocab: { '[UNK]': 0, tally: 1, tallies: 2, borrow: 3, window: 4 } },
});

/** Tokenizers of each kind that Embedding Chunks reads, as a user downloads them. */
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

/** Returns the saved sites of the fixtures, served by URL, and a page
 * written to contain what the exporters handle specially. */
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

/** Stores in `library` the documents over which each plugin is compared with its exporter, and returns them by name. */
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

/** A .tiktoken file: every byte, and a few common pieces of English, ranked. */
const TIKTOKEN = new TextEncoder().encode([
  ...Array.from({ length: 256 }, (_, byte) => [Buffer.from([byte]), byte]),
  ...['th', 'he', 'the', ' t', ' the', 'in', 'ing', 'er', ' a', 'an', 'al', 'ly', 'ally', ' tally'].map((piece, at) => [Buffer.from(piece), 256 + at]),
].map(([token, rank]) => `${token.toString('base64')} ${rank}`).join('\n'));

/** The tokenizers that Chrome's Settings counts with, in the form it provides them. */
const SETTINGS_TOKENIZERS = {
  'a tiktoken': { name: 'mini-tiktoken', format: 'tiktoken', bytes: TIKTOKEN },
  'a tokenizer.json': { name: 'settings-wordpiece', format: 'hugging_face_json', bytes: WORD_PIECE },
};

const COVER = new Uint8Array(readFileSync(new URL('test_book/images/book.png', fixtures)));
const CHUNKS = { max_tokens: 512, overlap_tokens: 64, prepend_heading_path: true, include_image_alt: true };

/** Returns what the extension provides to a plugin (`readknit-chrome`) for
 * an export: the book's CSS (`css`), its cover (`cover`), and the plugin's
 * options (`options`). Here the options are those the chunks plugin
 * declares: the chunk sizes (`chunks`) and the tokenizer they are counted
 * with (`tokenizer`, in the form the extension provides it, or none for
 * the estimate). */
const settingsGive = ({ css = '', cover = null, chunks = CHUNKS, tokenizer = null } = {}) => (
  { css, cover: cover && { type: 'png', data: cover }, options: { ...chunks, tokenizer } });

const SIZES = {
  'of Settings\' first sizes': CHUNKS,
  'of small sizes': { max_tokens: 60, overlap_tokens: 10, prepend_heading_path: true, include_image_alt: true },
  'without heading paths or image descriptions': { max_tokens: 120, overlap_tokens: 0, prepend_heading_path: false, include_image_alt: false },
};

/** The inputs each format is tested with, keyed by a description. Every
 * format is tested as a book with no CSS or cover of its own. EPUB is
 * also tested with both. Embedding Chunks is tested at each size, counted
 * with each kind of tokenizer.json and with each tokenizer Settings counts
 * with. */
const ASKED = {
  epub: { 'with the book\'s CSS and its cover': settingsGive({ css: 'p { color: #333; }\n', cover: COVER }) },
  chunks: Object.fromEntries([
    ...Object.entries(TOKENIZERS).flatMap(([kind, bytes]) => Object.entries(SIZES).map(([sizes, chunks]) => [
      `with ${kind}, ${sizes}`, settingsGive({ chunks, tokenizer: { name: 'tokenizer', bytes } }),
    ])),
    ...Object.entries(SETTINGS_TOKENIZERS).map(([kind, tokenizer]) => [
      `counted with ${kind} Settings chose`, settingsGive({ chunks: { ...CHUNKS, max_tokens: 90, overlap_tokens: 12 }, tokenizer }),
    ]),
  ]),
};

for (const format of FORMATS) {
  test(`the ${format} plugin writes what the engine's ${format} exporter wrote`, async (t) => {
    const library = Library.inMemory();
    const script = readFileSync(new URL(`${format}.js`, plugins), 'utf8');
    assert.equal(checkPluginMetadata(loaded(script).metadata).id, format);
    assert.notEqual(checkManifest(loaded(script).chrome).group, null, 'its manifest names its group');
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

test('the plugins together are saved as one zip, laid out as the engine\'s was: each in the folder of its format\'s group, named for every format when they are all', async () => {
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

test('a plugin\'s options are those its manifest declares: each as it declares it until it is set, and set only to a value of its field; a manifest that declares what the extension doesn\'t know is refused', () => {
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
  assert.throws(() => checkManifest(field({ colour: {} })), { message: 'The option title\'s type is not one of number, string, bool, tokenizer' });
  assert.throws(() => checkManifest({ group: 'games' }), { message: 'The plugin\'s group is not one of reading, embedding, pkb, cloud_docs, plugins' });
});

/** Returns a document made of `sections`, in the form the engine passes one to a plugin. */
const documentOf = (title, sections, identifier = '') => (
  { identifier, date: { day: 0, month: 0, year: 0 }, details: { title, author: '', publisher: '', description: '', lang_code: '' }, sections, assets: [], missing: [] });
const sectionOf = (title, source, blocks = [], sections = [], credits = {}) => (
  { title, attribution: { source, author: '', site: '', published: '', description: '', language: '', ...credits }, blocks, sections });
const text = (text) => ({ type: 'text', text });
const paragraph = (...content) => ({ type: 'paragraph', content });
const link = (href, label) => ({ type: 'link', href, content: [text(label)] });
const cell = (label, header = false) => ({ header, content: [text(label)] });

/** Returns what the plugin at `script` writes for `document`, as text keyed
 * by path. The files of a zip are each keyed by their own path. */
async function writes(script, document) {
  const files = {};
  const keep = (path, data) => { files[path] = typeof data === 'string' ? data : Buffer.from(data).toString('utf8'); };
  const zip = (path, entries) => { for (const [name, data] of entries) { keep(name, data); } };
  await loaded(readFileSync(new URL(script, plugins), 'utf8'), settingsGive()).render(document, {}, { write: keep, zip });
  return files;
}

// The cases that the exporters' own tests cover in Rust, compared here with the same text.
test('the library reads lines as the engine does, and writes an anchor on a line of text or on a line of its own, and a heading of one of Markdown\'s six levels', () => {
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

test('a section without a title is listed and headed by its place: in the Markdown folder, the EPUB and Notion\'s contents; and an EPUB is well formed whatever its book says', async () => {
  const markdown = await writes('markdown.js', documentOf('', [sectionOf('One', ''), sectionOf(' ', ''), sectionOf('Three', '')]));
  assert.ok(markdown['README.md'].endsWith('- [One](01-one.md)\n- [Section 2](02-chapter.md)\n- [Three](03-three.md)\n'));
  assert.equal(markdown['02-chapter.md'], '# Section 2\n\n---\n\n[← One](01-one.md) · [Contents](README.md) · [Three →](03-three.md)\n');
  assert.ok(markdown['01-one.md'].endsWith('[Contents](README.md) · [Section 2 →](02-chapter.md)\n'));
  assert.ok(markdown['03-three.md'].endsWith('[← Section 2](02-chapter.md) · [Contents](README.md)\n'));

  // Control characters that XML cannot represent, and quotes.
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

  // A link to a page that is not in the book is left unchanged.
  const notion = await writes('notion.js', documentOf('Notion Guide', [
    sectionOf('', ''),
    sectionOf('Part 1', 'https://site.example/p1', [paragraph(link('tel:+15550100', 'Call'), link('notes.html#more', 'Notes'))]),
  ]));
  assert.ok(notion['Notion Guide.md'].includes('- [Section 1](Notion%20Guide/01%20Chapter.md)\n- [Part 1]('), notion['Notion Guide.md']);
  assert.ok(notion['Notion Guide/02 Part 1.md'].includes('[Call](tel:+15550100)[Notes](notes.html#more)'));
});

test('a note of Obsidian\'s reads its lines as text, a code span right after another is not one longer span, and a bracket does not end a link\'s alias', async () => {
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

test('Logseq and Roam count a list on from the largest start, Logseq writes the id of a listing, a table or a quote before it, and Roam\'s fence is longer than the backticks it holds', async () => {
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

test('the example, AsciiDoc, renders the stored document as a plugin the user adds: a file per chapter, the index and the images, zipped in a folder named after it', () => {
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
    assert.ok(index.includes(`xref:${name.slice('The Tally Handbook/'.length)}[`), `the index lists ${name}`);
  }
  // Every cross reference names a file of the export, the chapters credit
  // their source, and the pictures the chapters show are next to them.
  const xrefs = chapters.flatMap((name) => [...files[name].matchAll(/xref:([^#\[]+\.adoc)/g)].map((match) => match[1]));
  assert.ok(xrefs.length > chapters.length * 2, 'each chapter links to the ones around it and to the index');
  assert.deepEqual(xrefs.filter((xref) => !(`The Tally Handbook/${xref}` in files)), []);
  assert.ok(chapters.every((name) => files[name].includes('Source: link:++https://handbook.example/book/')));
  // An address that contains `++` would end that passthrough early.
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

