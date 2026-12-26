import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { basename, join, resolve } from 'node:path';
import { everyEntry } from '../extension/books.js';
import { unzipped } from './zip.mjs';
import { fileURLToPath } from 'node:url';
import { extension, id, installed, launch, openingLibrary } from './browser.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const handbook = resolve(here, '../../rknit/fixtures/handbook');
const site = resolve(here, 'fixtures');

const savedName = (url) => url.replace('://', '_').replace(/[.\-/]/g, '_');

const MEDIA_TYPES = {
  html: 'text/html; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', xml: 'application/xml', js: 'text/javascript', json: 'application/json',
};

const PICTURES = {
  '/pictures/pie.webp': readFileSync(resolve(here, '../../rknit/fixtures/tutorials/https_media_tutorials_example_uploads_2024_03_pie_chart_webp')),
  '/pictures/clear.webp': Buffer.from('UklGRsQAAABXRUJQVlA4TLgAAAAvP8ALEM1VICICHoggAAAAAIAAAADAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAQAYAOaBSAAAAAAAnH8AAAAAAAAAAAAYAAAAAAAAAAAAAAAMAAAAAAAAAAAAADyQAAAAAACA8w8gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8EACAAAAAADOfwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgM7C24d0D', 'base64'),
};
const PICTURES_PAGE = `<!doctype html><html lang="en"><head><title>Pictures in WebP</title></head><body><article><h1>Pictures in WebP</h1>
<p>${'A budget drawn as a pie, each slice a share of what is spent. '.repeat(6)}</p>
<p><img src="/pictures/pie.webp" alt="A pie chart of a budget" width="640" height="400"></p>
<p>${'A mark half of which lets the page show through it. '.repeat(6)}</p>
<p><img src="/pictures/clear.webp" alt="A mark half see-through" width="64" height="48"></p>
<p>${'Older readers of books show neither as the site served it. '.repeat(6)}</p>
</article></body></html>`;

const DRAWING = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48" viewBox="0 0 64 48"><!-- ${'a line of the drawing left out; '.repeat(40_000)} --><rect width="64" height="48" fill="#2266aa"/></svg>`);
const DRAWING_PAGE = `<!doctype html><html lang="en"><head><title>A large drawing</title></head><body><article><h1>A large drawing</h1>
<p>${'A drawing of many lines, which a site serves as it was drawn. '.repeat(6)}</p>
<p><img src="/pictures/drawing.svg" alt="The drawing" width="64" height="48"></p>
<p>${'A book that shows it keeps every one of its lines. '.repeat(6)}</p>
</article></body></html>`;

const HEADERS = { '/book/filled.html': { 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'" } };

const feedEntries = [];
const unavailable = new Map();
const load = { now: 0, most: 0 };
const requests = new Map();
const timesAsked = (path) => requests.get(path) ?? 0;
const chaptersAsked = () => [...requests.keys()].filter((path) => /\/ch\d/.test(path)).sort();
const PACE = 40;
const pace = { ms: PACE };
const slower = new Map();
const thrown = [];
const watched = (page, name) => page.on('pageerror', (error) => thrown.push(`${name}: ${error.message}`));

const pluginsRepository = { revision: '', changed: (path, text) => text };
const robots = { text: null };
const episodeNotes = Promise.withResolvers();
const refusal = { pattern: null, status: 403, retryAfter: null, left: Infinity, at: [], then: null };
const refusing = (pattern, details = {}) => Object.assign(refusal, { status: 403, retryAfter: null, left: Infinity, at: [], then: null, ...details, pattern });

const PLUGIN_ASSETS = {
  '/assets/common.txt': 'tally count',
  '/assets/mine.txt': 'borrow window',
  '/assets/languages.html': '<ul><li><a href="english.json">English</a><li><a href="{origin}/assets/french.json">French</a><li><a href="ftp://example.com/x">Old</a></ul>',
  '/assets/english.json': '{"words": "window"}',
  '/assets/french.json': '{"words": "fenêtre"}',
  '/assets/tokenizer.json': JSON.stringify({
    normalizer: { type: 'BertNormalizer', lowercase: true },
    pre_tokenizer: { type: 'BertPreTokenizer' },
    model: { type: 'WordPiece', vocab: { '[UNK]': 0, tally: 1, tallies: 2, borrow: 3, window: 4 } },
  }),
};

function fileFor(path) {
  if (['/book/reader.html', '/book/news.html', '/book/shell.html', '/book/feed.xml', '/sitemap.xml', '/book/filled.html', '/book/filled.js', '/book/filled.json'].includes(path)) {
    return { file: join(site, path.split('/').pop()), filled: true };
  }
  if (path.startsWith('/book/')) {
    const name = savedName(`https://handbook.example${path}`);
    return { file: join(handbook, path.endsWith('.html') ? `${name}.html` : name) };
  }
  return null;
}

function serve() {
  const server = createServer((request, response) => {
    const address = new URL(request.url, `http://${request.headers.host}`);
    let path = address.pathname;
    requests.set(path, timesAsked(path) + 1);
    const answer = (status, type, body, headers = {}) => {
      load.now += 1;
      load.most = Math.max(load.most, load.now);
      setTimeout(() => {
        load.now -= 1;
        response.writeHead(status, { 'content-type': type, ...(status === 200 ? HEADERS[path] : {}), ...headers });
        response.end(body);
      }, pace.ms + (slower.get(path) ?? 0));
    };
    if (refusal.pattern?.test(path) && request.headers['sec-fetch-dest'] !== 'iframe') {
      if (refusal.left > 0) {
        refusal.left -= 1;
        refusal.at.push(Date.now());
        answer(refusal.status, 'text/plain', 'Not for you', refusal.retryAfter === null ? {} : { 'retry-after': String(refusal.retryAfter) });
        return;
      }
      refusal.then ??= Date.now();
    }
    if (unavailable.has(path)) {
      answer(unavailable.get(path), 'text/plain', 'Unavailable');
      return;
    }
    if (path.startsWith('/private/')) {
      if (!/(^|; )session=signed-in(;|$)/.test(request.headers.cookie ?? '')) {
        answer(403, 'text/plain', 'Sign in first');
        return;
      }
      path = path.replace('/private/', '/book/');
    }
    if (path === '/book/episode.html') {
      answer(200, 'text/html', `<!doctype html><html><head><title>Episode one</title></head><body>
        <article><h1>Episode one</h1><p>In this episode, we review the models and explain the measurements in the study.</p>
        <video controls preload="none"><source src="/private/episode.webm?token=temporary"></video>
        <audio controls preload="none" src="/private/episode.mp3"></audio>
        <p>The <a href="/private/notes.html">study notes</a> stay available even if the original recording can no longer be downloaded.</p>
        </article></body></html>`);
      return;
    }
    if (path === '/book/notes.html') {
      episodeNotes.promise.then(() => answer(200, 'text/html', '<title>Study notes</title><article><p>The measurements and study results are listed here.</p></article>'));
      return;
    }
    if (path === '/book/episode.webm' || path === '/book/episode.mp3') {
      answer(404, 'text/plain', 'No recording');
      return;
    }
    if (path in PLUGIN_ASSETS) {
      answer(200, path.endsWith('.html') ? 'text/html' : 'text/plain', PLUGIN_ASSETS[path].replaceAll('{origin}', address.origin));
      return;
    }
    if (path === '/robots.txt' && robots.text !== null) {
      answer(200, 'text/plain', robots.text);
      return;
    }
    if (path === '/js-plugins/head') {
      answer(200, 'text/plain', `${pluginsRepository.revision}\n`);
      return;
    }
    if (path === `/js-plugins/trees/${pluginsRepository.revision}`) {
      const read = (file) => pluginsRepository.changed(file, readFileSync(resolve(extension, 'plugins', file), 'utf8'));
      const { plugins, library } = JSON.parse(read('index.json'));
      const files = [...plugins.map((id) => `${id}.js`), ...library.map((id) => `library/${id}.js`)];
      const tree = files.map((path) => {
        const text = read(path);
        const sha = createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex');
        return { path, sha };
      });
      answer(200, MEDIA_TYPES.json, JSON.stringify({ tree }));
      return;
    }
    if (path.startsWith(`/js-plugins/files/${pluginsRepository.revision}/`)) {
      const file = path.slice(`/js-plugins/files/${pluginsRepository.revision}/`.length);
      answer(200, 'text/plain', pluginsRepository.changed(file, readFileSync(resolve(here, '../extension/plugins', file), 'utf8')));
      return;
    }
    if (path === '/old-chapter') {
      answer(302, 'text/plain', '', { location: '/moved/chapter' });
      return;
    }
    if (path === '/moved/chapter') {
      answer(200, MEDIA_TYPES.html,
        '<!doctype html><title>Story</title><article><p>Read the <a href="next.html">next chapter</a> to continue this story about tallying.</p></article>',
        { 'Cross-Origin-Embedder-Policy': 'credentialless', 'Cross-Origin-Resource-Policy': 'cross-origin' });
      return;
    }
    if (path === '/shadow.html') {
      answer(200, MEDIA_TYPES.html, `<!doctype html><html lang="en"><head><title>Shadow Components Guide</title></head><body>
        <shadow-nav>
          <li><a href="/book/ch04-01-what-is-a-tally.html">Shadow Chapter One</a></li>
          <li><a href="/book/ch04-02-counting-and-borrowing.html">Shadow Chapter Two</a></li>
          <li><a href="/book/ch04-03-windows.html">Shadow Chapter Three</a></li>
        </shadow-nav>
        <main><article>
          <h1>Shadow Components Guide</h1>
          <p>Modern documentation sites often render interactive code samples inside custom elements with open shadow roots so copy buttons and styles stay encapsulated.</p>
          <p>When a reader extracts the article, every example inside those shadow roots should remain readable while scoped stylesheets stay out of the text.</p>
          <shadow-code-example></shadow-code-example>
          <p>After the example, the guide explains how chaining promises keeps asynchronous control flow flat and predictable across network requests.</p>
        </article></main>
        <script>
          class ShadowNav extends HTMLElement {
            constructor() {
              super();
              const root = this.attachShadow({ mode: 'open' });
              root.innerHTML = '<style>.hidden-css-token { color: red; }</style><nav><ul><slot></slot></ul></nav>';
            }
          }
          class ShadowCodeExample extends HTMLElement {
            constructor() {
              super();
              const root = this.attachShadow({ mode: 'open' });
              root.innerHTML = '<style>.shadow-only-style-leak { display: block; }</style><div class="code-example"><pre class="language-js"><code>const result = await doSomething();\\nreturn result * 2;</code></pre></div>';
            }
          }
          customElements.define('shadow-nav', ShadowNav);
          customElements.define('shadow-code-example', ShadowCodeExample);
        </script>
      </body></html>`);
      return;
    }
    if (path === '/references.html') {
      answer(200, MEDIA_TYPES.html, `<!doctype html><title>Plain Links</title><article>
        <p>More chapters are available now. Read the new material on
        <a href="/extra/one">counting</a>, <a href="/extra/two">borrowing</a>
        and <a href="/extra/three">windows</a>.</p>
        </article>`);
      return;
    }
    if (path.startsWith('/extra/')) {
      answer(200, MEDIA_TYPES.html, '<title>New chapter</title><article><p>New material on counting, borrowing and windows.</p></article>');
      return;
    }
    if (path === '/unlabeled.html') {
      answer(200, MEDIA_TYPES.html, `<!doctype html><html lang="en"><head><title>Plain Links</title></head><body>
        <div><ul>
          <li><a href="/book/ch04-01-what-is-a-tally.html">Chapter One</a></li>
          <li><a href="/book/ch04-02-counting-and-borrowing.html">Chapter Two</a></li>
          <li><a href="/book/ch04-03-windows.html">Chapter Three</a></li>
        </ul></div>
      </body></html>`);
      return;
    }
    if (path === '/pictures.html') {
      answer(200, MEDIA_TYPES.html, PICTURES_PAGE);
      return;
    }
    if (address.hostname === 'other.test' && path === '/site-icon.png') {
      answer(200, 'image/png', readFileSync(join(extension, 'icons/icon32.png')));
      return;
    }
    if (path === '/drawing.html') {
      answer(200, MEDIA_TYPES.html, DRAWING_PAGE);
      return;
    }
    if (path === '/pictures/drawing.svg') {
      answer(200, MEDIA_TYPES.svg, DRAWING);
      return;
    }
    if (path in PICTURES) {
      answer(200, 'image/webp', PICTURES[path]);
      return;
    }
    if (path === '/tokenizers/no-model.json') {
      answer(200, 'application/json', JSON.stringify({ normalizer: { type: 'BertNormalizer', lowercase: true } }));
      return;
    }
    if (path === '/tokenizers/tally-wp.json') {
      answer(200, 'application/json', JSON.stringify({
        normalizer: { type: 'BertNormalizer', lowercase: true },
        pre_tokenizer: { type: 'BertPreTokenizer' },
        model: {
          type: 'WordPiece',
          continuing_subword_prefix: '##',
          vocab: { '[UNK]': 0, tally: 1, tallies: 2, borrow: 3, window: 4, count: 5, label: 6, '##s': 7 },
        },
      }));
      return;
    }
    const found = fileFor(path);
    if (!found || !existsSync(found.file)) {
      answer(404, 'text/plain', 'Not saved');
      return;
    }
    const body = found.filled
      ? readFileSync(found.file, 'utf8')
        .replace('</channel>', `${feedEntries.map(({ title, path: entry }) => `<item><title>${title}</title><link>{origin}${entry}</link></item>`).join('')}</channel>`)
        .replaceAll('{origin}', address.origin)
      : readFileSync(found.file);
    if (address.hostname === 'other.test' && path.endsWith('.html')) {
      answer(200, MEDIA_TYPES.html, body.toString().replace(/<head>/i, '<head><link rel="icon" href="/site-icon.png">'));
      return;
    }
    answer(200, MEDIA_TYPES[path.split('.').pop()] ?? 'application/octet-stream', body);
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

let server;
let base;
let context;
let profile;
let library;
const CRAWLED_PAGES = [
  '/book/ch04-01-what-is-a-tally.html', '/book/ch04-02-counting-and-borrowing.html', '/book/ch04-03-windows.html', '/book/ch08-02-labels.html',
];

async function screenshot(page, name) {
  if (process.env.READKNIT_SCREENSHOTS) {
    await page.screenshot({ path: join(process.env.READKNIT_SCREENSHOTS, `${name}.png`) });
  }
}

before(async () => {
  server = await serve();
  base = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(async () => {
  library = null;
  requests.clear();
  // Keep the native host's profile pointer isolated and its Unix socket path short.
  profile = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'readknit-profile-'));
  const downloads = join(profile, 'playwright-artifacts');
  mkdirSync(downloads);
  mkdirSync(join(profile, 'Default'));
  writeFileSync(join(profile, 'Default', 'Preferences'), JSON.stringify({
    download: { default_directory: downloads, prompt_for_download: false },
  }));
  context = await launch(profile);
  const welcome = await installed(context);
  await welcome.evaluate(() => localStorage.setItem('readknit.tour', 'off'));
  await welcome.close();
  const cdp = await context.newCDPSession(context.pages()[0]);
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
});

// Await the browser API result on each poll, including false and null results.
async function waitUntil(read, description, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${description}`);
}

after(() => {
  server?.close();
});

afterEach(async () => {
  await context?.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  slower.clear();
  unavailable.clear();
  feedEntries.length = 0;
  refusal.pattern = null;
  robots.text = null;
  pace.ms = PACE;
  assert.deepEqual(thrown.splice(0), []);
});

async function tabShowing(address) {
  const tab = await context.newPage();
  await tab.goto(address);
  return tab;
}

async function popupOver(tab) {
  const popup = await tab.context().newPage();
  watched(popup, 'popup');
  await popup.goto(`chrome-extension://${id}/popup.html?tab=0`);
  const tabId = await popup.evaluate(async (address) => (await chrome.tabs.query({ url: address }))[0].id, tab.url());
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  await popup.locator('.popup-body .page-line').waitFor();
  return popup;
}

async function keepOnly(popup, titles, { includeReferenced = false } = {}) {
  if (!includeReferenced) {
    await popup.getByLabel('Include referenced pages').uncheck();
  }
  if (!titles.length && !await popup.getByRole('button', { name: 'Deselect All' }).count()) return;
  await popup.getByRole('button', { name: 'Deselect All' }).click();
  await popup.locator('.outline-bar', { hasText: /^0 of / }).waitFor();
  assert.ok(await popup.locator('.fetch-row .primary').isDisabled());
  await rowOf(popup, 'This page').locator('input').check();
  for (const title of titles) {
    const box = popup.locator('label.entry', { hasText: title }).first().locator('input');
    await box.check();
  }
}

const rowOf = (popup, title) => popup.locator('.entry-row', { hasText: title }).first();

async function addingBeside(popup, title, where) {
  const row = rowOf(popup, title);
  await row.hover();
  await row.getByRole('button', { name: new RegExp(`^Add pages ${where} `) }).click();
  const adding = popup.locator('.adding');
  await adding.waitFor();
  return adding;
}

async function dragAbove(popup, title, onto) {
  const row = rowOf(popup, title);
  await row.hover();
  const from = await row.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  });
  await popup.mouse.down();
  await popup.mouse.move(from.x, from.y + 6, { steps: 2 });
  const to = await rowOf(popup, onto).evaluate((target) => {
    target.scrollIntoView({ block: 'nearest' });
    const { x, y } = target.getBoundingClientRect();
    return { x, y };
  });
  await popup.mouse.move(to.x + 120, to.y + 3, { steps: 3 });
  await popup.mouse.up();
}

async function putFirst(popup, title) {
  await dragAbove(popup, title, 'This page');
  await popup.waitForFunction((title) => document.querySelector('.entry-row .entry-title')?.textContent.startsWith(title), title);
}

function applyTo(popup, pages) {
  const name = pages === 1 ? 'Apply to 1 Page' : `Apply to ${pages} Pages`;
  return popup.getByRole('button', { name, exact: true });
}

async function thisPageAlone(popup, options) {
  await popup.getByText('Scanning for pages…').waitFor({ state: 'detached', timeout: 30_000 });
  await keepOnly(popup, [], options);
  return applyTo(popup, 1);
}

async function started(popup, button) {
  const before = await popup.locator('.fetch-item').evaluateAll((items) => Math.max(0, ...items.map((item) => Number(item.dataset.fetch))));
  await button.click();
  const latest = await popup.waitForFunction(
    (before) => Number(document.querySelector('.fetch-item')?.dataset.fetch) > before && document.querySelector('.fetch-item').dataset.fetch,
    before,
  );
  return popup.locator(`.fetch-item[data-fetch="${await latest.jsonValue()}"]`);
}

const showInLibrary = (fetch) => fetch.getByRole('button', { name: 'Show in library', disabled: false });

async function openFetchedBook(fetch) {
  const opened = openingLibrary(fetch.page().context());
  await showInLibrary(fetch).click();
  return opened;
}

async function libraryPage() {
  if (!library || library.isClosed()) {
    library = await context.newPage();
    watched(library, 'library page');
    await library.goto(`chrome-extension://${id}/library.html`);
  }
  return library;
}

const chaptersOf = (page) => page.locator('nav.contents button.chapter');

async function openChapters(page) {
  const button = page.getByRole('button', { name: 'Chapters', exact: true });
  if (await button.getAttribute('aria-expanded') !== 'true') {
    await button.click();
  }
  await page.locator('nav.contents').waitFor();
}

// Use the same discovery and fetch commands as the popup. Only popup tests
// need to drive checkboxes and drag rows to prepare a book.
async function seedPage(url, { crawl = false, links = [] } = {}) {
  const page = await libraryPage();
  const tabId = -1;
  const ask = (command, details) => page.evaluate(async args => {
    const { engine } = await import('./messages.js');
    return engine(args.command, args.details);
  }, { command, details: { tabId, ...details } });
  const address = new URL(url);
  const html = readFileSync(fileFor(address.pathname).file, 'utf8');
  const faviconUrl = address.hostname === 'other.test' ? address.origin + '/site-icon.png' : undefined;
  await ask('open', { page: { url, html, faviconUrl } });
  const session = await waitUntil(async () => {
    const scan = await ask('session');
    return !scan.discovering && scan;
  }, 'fixture discovery');
  await ask('followInternalLinks', { follow: false });
  await ask('checkAll', { checked: false });
  await ask('setChecked', { id: session.ownId, checked: true });
  if (crawl) {
    const entries = [...everyEntry(session.entries)];
    for (const path of CRAWLED_PAGES) {
      const { id } = entries.find(entry => entry.url === base + path);
      await ask('setChecked', { id, checked: true });
      if (path === CRAWLED_PAGES[0]) await ask('move', { id, beside: session.ownId, below: false });
    }
  } else if (links.length) {
    await ask('beginAdding', { id: session.ownId, below: true });
    await ask('addLinks', { text: links.join(' ') });
  }
  await ask('fetchPages');
  const saved = await waitUntil(async () => {
    const [latest] = await ask('fetches');
    return latest.state !== 'fetching' && latest;
  }, 'fixture download');
  assert.equal(saved.state, 'done', saved.reason);
  await ask('closeSession');
  await page.close();
  return saved.bookId;
}

const seedHandbook = () => seedPage(base + '/book/toc.html?crawl', { crawl: true });
const openHandbook = async () => openBookWithId(await seedHandbook());

async function openBookWithId(bookId) {
  const page = await libraryPage();
  await page.goto(`chrome-extension://${id}/library.html?book=${bookId}`);
  await chaptersOf(page).first().waitFor({ state: 'attached' });
  return page;
}

async function openBook(title) {
  const page = await libraryPage();
  await page.reload();
  const row = page.locator('#sidebar .book-row', { hasText: title }).first();
  await row.waitFor({ timeout: 60_000 });
  await row.click();
  return page;
}

test('empty library explains how to create a book and opens Settings across tabs', async () => {
  const page = await libraryPage();
  await page.getByRole('heading', { name: 'Welcome to ReadKnit' }).waitFor();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.locator('dialog.settings-sheet');
  await settings.getByRole('checkbox', { name: 'Check sources for new pages' }).waitFor();
  assert.equal(await settings.getByRole('tab', { name: 'Reading', exact: true }).count(), 0);
  await settings.getByRole('tab', { name: 'Plugins', exact: true }).click();
  await addedPlugins(settings, 0);
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  await page.close();
});

test('popup on a new tab, Chrome Extensions and the Web Store offers relevant actions and can scan a chosen tab', async () => {
  const article = await tabShowing(base + '/drawing.html');
  const popup = await context.newPage();
  watched(popup, 'popup');
  // Loading popup.html in a test tab doesn't issue a toolbar click's activeTab grant.
  await popup.addInitScript(() => {
    const get = chrome.tabs.get.bind(chrome.tabs);
    chrome.tabs.get = async (id) => id === 0
      ? { id, url: new URLSearchParams(location.search).get('source') } : get(id);
  });
  const show = (source) => popup.goto(`chrome-extension://${id}/popup.html?tab=0&source=${encodeURIComponent(source)}`);
  await show('chrome://extensions/');
  await popup.getByText('Show steps').click();
  await popup.getByText(/Under Site access/).waitFor();
  await show('https://chromewebstore.google.com/detail/example');
  await popup.locator('.tab-choices button', { hasText: article.url() }).waitFor();
  assert.equal(await popup.getByText('Read a sample →').count(), 0);
  await show('chrome://newtab/');
  await popup.getByText('Read a sample →').waitFor();
  const surface = popup.locator('.popup-surface');
  assert.equal(await surface.locator('.popup-header, .popup-body, .fetches').count(), 3);
  assert.ok(await surface.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    return bounds.left === 0 && bounds.top === 0 && bounds.width === document.body.clientWidth;
  }));
  if (process.env.READKNIT_SCREENSHOTS) {
    await popup.locator('body').screenshot({ path: join(process.env.READKNIT_SCREENSHOTS, 'popup-surface.png') });
  }
  await popup.getByText('Choose a tab').click();
  await popup.locator('.tab-choices button', { hasText: article.url() }).click();
  await popup.locator('.page-line', { hasText: article.url() }).waitFor();
  await scanned(popup);
  await popup.close();
  await article.close();
});

test('the ReadKnit popup offers a sample in an empty library and contents in the reader', async (t) => {
  const page = await libraryPage();
  const popup = await context.newPage();
  t.after(() => Promise.all([popup.close(), page.close()]));
  const tab = await page.evaluate(async () => (await chrome.tabs.getCurrent()).id);
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tab}`);
  await popup.getByText('Start a new book').waitFor();
  await popup.getByRole('button', { name: 'Library', exact: true }).locator('svg').waitFor();
  await popup.getByRole('button', { name: 'Read a sample' }).waitFor();
  assert.equal(await page.locator('.welcome a').count(), 0);
  await page.getByRole('button', { name: 'Download sample book' }).click();
  await page.locator('.book-row.selected', { hasText: 'The Living Coast' }).waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Reading Tools' }).waitFor();
  await page.locator('iframe.preview[data-ready="true"]').waitFor();
  await popup.reload();
  await popup.locator('.tab-context').waitFor({ timeout: 5000 });
  assert.match(await popup.locator('.context-head').innerText(), /The Living Coast · Chapter 1 of 3/);
  await popup.getByRole('button', { name: 'Contents' }).click();
  await page.locator('nav.contents.expanded').waitFor();
  assert.equal(await chaptersOf(page).count(), 3);
  const book = Number(new URL(page.url()).searchParams.get('book'));
  const again = await page.evaluate(() => chrome.runtime.sendMessage({ to: 'engine', command: 'sample' }));
  assert.equal(again.value, book);
  await page.evaluate((id) => chrome.runtime.sendMessage({ to: 'engine', command: 'delete', ids: [id] }), book);
  await page.getByRole('button', { name: 'Download sample book' }).waitFor();
});

test('Debugging simulates new pages in multiple books without changing watched sources', async () => {
  const page = await libraryPage();
  try {
    const stored = () => page.evaluate(() => chrome.storage.local.get('watched'));
    const before = await stored();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.locator('dialog.settings-sheet');
    await settings.getByRole('tab', { name: 'Debugging' }).click();
    const picker = settings.getByRole('group', { name: 'Books to simulate' });
    const all = picker.getByLabel('All books');
    const start = settings.getByRole('button', { name: 'Simulate new pages' });
    assert.ok(await all.evaluate((input) => input.indeterminate));
    await all.check();
    await all.uncheck();
    assert.ok(await start.isDisabled());
    await all.check();
    await picker.getByRole('checkbox', { name: 'Web Accessibility Guide' }).uncheck();
    await picker.getByLabel('New pages in GitHub Docs').selectOption('4');
    await start.click();
    const tab = settings.getByRole('tab', { name: 'Content Updates' });
    await tab.getByText('9').waitFor();
    await tab.click();
    await tab.locator('.notice-count').waitFor({ state: 'hidden' });
    await settings.getByText('9 new pages in 3 books').waitFor();
    const preview = settings.getByRole('button', { name: /^Preview 3 new pages/ });
    await preview.click();
    assert.equal(await settings.locator('.page-list li').count(), 3);
    await screenshot(page, 'simulated-content');
    await preview.click();
    await settings.locator('.page-list li').first().waitFor({ state: 'hidden' });
    await settings.getByRole('button', { name: 'Download GitHub Docs' }).click();
    await settings.getByText('4 pages added').waitFor();
    await settings.getByText('5 new pages in 2 books').waitFor();
    await settings.getByRole('button', { name: 'Download all' }).click();
    await settings.getByText('All selected books are up to date.').waitFor();
    await settings.getByRole('button', { name: 'End content simulation' }).click();
    await settings.locator('.content-notices').waitFor({ state: 'hidden' });
    assert.deepEqual(await stored(), before);
  } finally {
    await page.close();
  }
});

test('MCP setup follows the host platform and keeps browser-only users out of native setup', async () => {
  const page = await libraryPage();
  for (const [os, platform] of [['linux', 'Linux'], ['mac', 'macOS'], ['win', null]]) {
    await page.evaluate((os) => { chrome.runtime.getPlatformInfo = async () => ({ os }); }, os);
    const { settings, share } = await mcpSettings(page);
    if (platform) {
      await settings.getByRole('heading', { name: 'Connect Chrome to ReadKnit' }).waitFor();
      assert.equal(await share.count(), 0);
      assert.equal(await settings.locator('.mcp-steps > li').count(), 3);
    } else {
      await settings.getByText(/supported on macOS and Linux/).waitFor();
      assert.equal(await share.count(), 0);
      assert.equal(await settings.locator('code.command').count(), 0);
    }
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
    await settings.waitFor({ state: 'detached' });
  }
  await page.close();
});

test('New Book scans the current page immediately and persists the concurrent download limit', async () => {
  const tab = await tabShowing(`${base}/book/news.html`);
  let popup = await popupOver(tab);
  await popup.locator('.popup-body .page-line').waitFor();
  // The scan replaces the controls when its results arrive.
  await scanned(popup);
  assert.equal(await popup.getByLabel('Concurrent downloads').count(), 0);
  await popup.getByRole('button', { name: 'Settings', exact: true }).click();
  const atATime = popup.getByLabel('Concurrent downloads');
  assert.equal(await atATime.inputValue(), '6');
  await atATime.fill('2');
  await popup.getByRole('button', { name: 'Done' }).click();
  await popup.close();

  popup = await popupOver(tab);
  await popup.getByRole('button', { name: 'Settings', exact: true }).click();
  assert.equal(await popup.getByLabel('Concurrent downloads').inputValue(), '2');
  await popup.getByLabel('Concurrent downloads').fill('6');
  await popup.getByRole('button', { name: 'Done' }).click();
  await popup.close();
  await tab.close();
});

async function scanned(popup) {
  await popup.locator('button.reload:enabled').waitFor({ timeout: 30_000 });
}

test('Apply cannot submit the previous selection while popup edits are pending', async () => {
  const tab = await tabShowing(base + '/book/toc.html?pending-edits');
  const popup = await popupOver(tab);
  await scanned(popup);
  await popup.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    const pending = Promise.withResolvers();
    window.releaseEdit = pending.resolve;
    window.submitted = [];
    chrome.runtime.sendMessage = async message => {
      if (message.command === 'checkAll') await pending.promise;
      if (message.command === 'submitPages') {
        window.submitted.push(message.request.selection.pageCount);
        return {};
      }
      return send(message);
    };
  });
  await popup.getByRole('button', { name: 'Deselect All' }).click();
  const apply = popup.locator('.fetch-row .primary');
  await apply.evaluate(button => button.click());
  assert.deepEqual(await popup.evaluate(() => window.submitted), []);
  await popup.evaluate(() => window.releaseEdit());
  await popup.locator('.outline-bar', { hasText: /^0 of / }).waitFor();
  assert.ok(await apply.isDisabled());
  await rowOf(popup, 'This page').locator('input').check();
  await applyTo(popup, 1).click();
  assert.deepEqual(await popup.evaluate(() => window.submitted), [1]);
});

test('combines the feed and sitemap into one list with each page shown once', async () => {
  const tab = await tabShowing(`${base}/book/news.html`);
  const popup = await popupOver(tab);
  await scanned(popup);
  assert.equal(await popup.locator('select.candidates').count(), 0);
  const urls = await popup.locator('label.entry').evaluateAll((rows) => rows.map((row) => row.title));
  assert.equal(urls.length, 9);
  assert.equal(new Set(urls).size, urls.length);
  assert.ok(urls.includes(`${base}/book/ch15-02-merging.html`));
  await popup.getByText('What Is a Tally?', { exact: true }).waitFor();
  await popup.close();
  await tab.close();
});

test('keeps in-page link titles when the sitemap repeats their addresses', async () => {
  const tab = await tabShowing(`${base}/unlabeled.html`);
  const popup = await popupOver(tab);
  await scanned(popup);
  assert.equal(await popup.locator('label.entry', { hasText: 'Chapter One' }).count(), 1);
  await popup.close();
  await tab.close();
});

test('crawls a discovered table of contents in parallel without opening tabs or windows and titles the book after its first chapter', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?crawl`);
  const popup = await popupOver(tab);
  await scanned(popup);
  await keepOnly(popup, ['4.1. What Is a Tally?', '4.2. Counting and Borrowing', '4.3. The Window Type', '8.2. Storing Labels as UTF-8 Text']);
  await putFirst(popup, '4.1. What Is a Tally?');
  await applyTo(popup, 5).waitFor();
  await screenshot(popup, 'popup');
  const pages = context.pages().length;
  const windows = await popup.evaluate(async () => (await chrome.windows.getAll()).length);
  load.most = 0;
  requests.clear();
  await started(popup, applyTo(popup, 5));
  await popup.close();

  const book = await openBook('What Is a Tally?');
  await chaptersOf(book).nth(4).waitFor({ state: 'attached' });
  assert.equal(await chaptersOf(book).count(), 5);
  assert.equal(context.pages().length, pages);
  assert.equal(await book.evaluate(async () => (await chrome.windows.getAll()).length), windows);
  assert.ok(load.most > 1, `${load.most} request at a time`);
  assert.equal(await book.locator('.book-row.selected').first().getAttribute('title'), 'What Is a Tally? - The Tally Handbook');
  const asked = CRAWLED_PAGES.map(timesAsked);
  assert.ok(asked[0] > 0 && asked.every((times) => times === asked[0]), `asked for ${asked} times`);

  const preview = book.frameLocator('iframe.preview');
  await preview.locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  await book.waitForFunction(() => {
    const images = document.querySelector('iframe.preview')?.contentDocument?.images;
    return images?.length && [...images].every(image => image.complete && image.naturalWidth > 0);
  });
  await screenshot(book, 'book');
  await tab.close();
});

test('library stays readable while fetching, and canceling a fetch stops immediately without creating a book', async () => {
  const crawled = await seedHandbook();
  const slow = '/book/ch04-03-windows.html';
  const tab = await tabShowing(`${base}${slow}?cancel`);
  const popup = await popupOver(tab);
  await popup.getByText('Scanning for pages…').waitFor({ state: 'detached', timeout: 30_000 });
  slower.set(slow, 20_000);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.locator('progress').waitFor();
  await fetch.locator('summary').click();
  await fetch.locator('.processing a', { hasText: slow }).waitFor();

  const book = await openBookWithId(crawled);
  await book.frameLocator('iframe.preview').locator('h3', { hasText: 'Moving a Tally' }).waitFor({ timeout: 5_000 });
  await book.locator('#sidebar .book-row').first().waitFor({ timeout: 5_000 });
  const books = await book.locator('#sidebar .book-row').count();
  assert.equal(await fetch.locator('progress').count(), 1, 'the fetch is still under way');
  const show = fetch.getByRole('button', { name: 'Show in library' });
  assert.ok(await show.isVisible());
  assert.ok(await show.isDisabled());

  const cancel = fetch.getByRole('button', { name: 'Cancel', exact: true });
  const keep = fetch.getByRole('button', { name: 'Keep downloading' });
  const confirm = fetch.getByRole('button', { name: 'Confirm cancellation' });
  const footer = fetch.locator('.fetch-actions');
  await footer.scrollIntoViewIfNeeded();
  const bounds = await footer.boundingBox();
  await cancel.dblclick();
  await waitUntil(() => confirm.isEnabled(), 'confirmation after a double click');
  assert.deepEqual(await footer.boundingBox(), bounds);
  assert.ok(await keep.evaluate(el => document.activeElement === el));
  await keep.press('Escape');
  assert.ok(await cancel.evaluate(el => document.activeElement === el));
  await cancel.click();
  await keep.click();
  await fetch.locator('.processing a', { hasText: slow }).waitFor();
  await cancel.click();
  await confirm.click();
  await fetch.getByText('Canceled — no book was created.').waitFor({ timeout: 5_000 });
  assert.ok(await show.isHidden());
  assert.equal(await fetch.locator('details').count(), 0);
  assert.equal(await fetch.locator('.page-link').count(), 0);
  slower.clear();
  await book.reload();
  await book.locator('#sidebar .book-row').first().waitFor();
  assert.equal(await book.locator('#sidebar .book-row').count(), books);

  const next = await started(popup, await thisPageAlone(popup));
  await next.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  await popup.close();
  await tab.close();
});

test('new book appears progressively in the library with unread chapters marked pending until complete', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?so-far`);
  const popup = await popupOver(tab);
  await scanned(popup);
  await keepOnly(popup, ['4.2. Counting and Borrowing', '4.3. The Window Type', '8.2. Storing Labels as UTF-8 Text']);
  slower.set('/book/ch08-02-labels.html', 15_000);
  const fetch = await started(popup, applyTo(popup, 4));
  await showInLibrary(fetch).waitFor({ timeout: 30_000 });
  const controls = await popup.locator('.fetch-row').boundingBox();
  const card = await fetch.boundingBox();
  assert.ok(card.y >= controls.y + controls.height);
  assert.ok(card.height < 110, 'collapsed download stays compact');
  assert.equal(await fetch.locator('.page-links').evaluate(el => el.open), false);
  await fetch.getByText('Progress details', { exact: true }).click();
  await fetch.locator('.processing a', { hasText: '/book/ch08-02-labels.html' }).waitFor();
  await fetch.locator('.processed a').nth(2).waitFor();
  assert.equal(await fetch.locator('.processed a').count(), 3);
  const summary = await fetch.locator('summary').boundingBox();
  const log = await fetch.locator('.fetch-log').boundingBox();
  assert.equal(log.x, summary.x);
  const footer = await fetch.locator('.fetch-actions').boundingBox();
  assert.ok(footer.y >= log.y + log.height && footer.width >= card.width - 2);
  const buttons = await fetch.locator('.fetch-actions button:visible').evaluateAll(items => items.map(b => [b.offsetTop, b.offsetWidth]));
  assert.equal(buttons.length, 2);
  assert.deepEqual(buttons[0], buttons[1]);
  const bookId = await popup.evaluate(async () => {
    const { refetches } = (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value;
    return Number(Object.entries(refetches).find(([, fetch]) => fetch.first && fetch.isWorking)[0]);
  });

  const book = await openBookWithId(bookId);
  await book.locator('nav.contents button.chapter.pending', { hasText: 'Storing Labels' }).waitFor({ state: 'attached', timeout: 30_000 });
  assert.equal(await chaptersOf(book).count(), 4);
  assert.equal(await book.locator('nav.contents button.chapter.failed').count(), 0);
  await book.locator('#sidebar .book-row.selected progress.book-progress').waitFor();
  assert.match(await book.locator('#sidebar .book-row.selected .book-title').textContent(), /The Tally Handbook/);
  await book.frameLocator('iframe.preview').getByText('Borrowing').first().waitFor({ timeout: 30_000 });
  assert.equal(await fetch.locator('progress').count(), 1, 'the fetch is still under way');

  // Reopening over the reader should restore this job's history, collapsed by default.
  const readerTab = await book.evaluate(async () => (await chrome.tabs.getCurrent()).id);
  await popup.evaluate(() => localStorage.setItem('readingTools', JSON.stringify({ theme: 'dusk' })));
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${readerTab}`);
  await popup.getByText('Continue reading').waitFor();
  assert.equal(await fetch.locator('.page-links').evaluate(el => el.open), false);
  const context = await popup.locator('.tab-context').boundingBox();
  assert.ok((await fetch.boundingBox()).y >= context.y + context.height);
  await fetch.locator('summary').click();
  await fetch.locator('.processed a').nth(2).waitFor();
  await fetch.locator('.processing a[href$="ch08-02-labels.html"]').waitFor();
  if (process.env.READKNIT_SCREENSHOTS) {
    await popup.locator('body').screenshot({ path: join(process.env.READKNIT_SCREENSHOTS, 'progress-details.png') });
  }
  await fetch.getByRole('button', { name: 'Cancel', exact: true }).click();
  await fetch.getByRole('button', { name: 'Keep downloading' }).waitFor();
  if (process.env.READKNIT_SCREENSHOTS) {
    await fetch.screenshot({ animations: 'disabled', path: join(process.env.READKNIT_SCREENSHOTS, 'confirm-cancel.png') });
  }
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  await fetch.getByRole('button', { name: 'Dismiss' }).waitFor();
  await fetch.getByRole('button', { name: 'Confirm cancellation' }).waitFor({ state: 'hidden' });
  assert.equal(await fetch.locator('details').count(), 0);
  assert.ok((await fetch.boundingBox()).height < 90);
  slower.clear();
  await book.locator('nav.contents button.chapter.pending').waitFor({ state: 'detached', timeout: 30_000 });
  assert.equal(await chaptersOf(book).count(), 4);
  assert.equal(await book.locator('nav.contents button.chapter.failed').count(), 0);
  assert.equal(await book.locator('#sidebar .book-row.selected progress').count(), 0);
  const [stored] = await popup.evaluate(async (id) => (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books.filter((b) => b.id === id), bookId);
  assert.deepEqual([stored.section_count, stored.missing.length], [4, 0]);
  await popup.close();
  await tab.close();
});

test('unreachable selected link appears as a failed chapter showing the HTTP error reason', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?failed`);
  const popup = await popupOver(tab);
  await scanned(popup);
  await keepOnly(popup, ['4.1. What Is a Tally?', '1.1. Installation']);
  await putFirst(popup, '1.1. Installation');
  slower.set('/book/ch04-01-what-is-a-tally.html', 3000);
  const fetch = await started(popup, applyTo(popup, 3));
  await fetch.locator('summary').click();
  await fetch.locator('.page-link', { hasText: 'Failed' }).locator('a[href$="ch01-01-installation.html"]').waitFor();
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  await fetch.getByText('1 item couldn\'t be downloaded').waitFor();
  assert.equal(await fetch.locator('details').count(), 0);
  const book = await openFetchedBook(fetch);
  const failed = book.locator('nav.contents button.chapter.failed');
  await failed.waitFor({ state: 'attached' });
  assert.equal(await chaptersOf(book).count(), 3);
  assert.match(await failed.textContent(), /Installation/);
  assert.equal(await book.locator('.book-row.selected').first().getAttribute('title'), 'The Tally Handbook');
  assert.match(await failed.getAttribute('title'), /^Failed to download: HTTP error with code 404 for .*ch01-01-installation\.html/);
  const warning = book.locator('.status-lines p.warning', { hasText: '1 page couldn\'t be read' });
  await warning.waitFor();
  assert.equal(await book.locator('.status-lines p.warning').count(), 1);
  await openChapters(book);
  await failed.click();
  await book.frameLocator('iframe.preview').getByText('This page couldn\'t be read.').waitFor();
  await screenshot(book, 'failed-chapter');
  await warning.getByRole('button', { name: 'Dismiss' }).click();
  await warning.waitFor({ state: 'detached' });
  await book.reload();
  await warning.getByRole('button', { name: "Don't show again" }).click();
  await warning.waitFor({ state: 'detached' });
  await book.reload();
  await failed.waitFor({ state: 'attached' });
  assert.equal(await book.locator('.status-lines p.warning').count(), 0);
  await book.close();
  await popup.close();
  await tab.close();
});

test('page with no readable content appears as a failed chapter explaining why', async () => {
  const tab = await tabShowing(`${base}/book/ch04-03-windows.html?shell`);
  const popup = await popupOver(tab);
  await thisPageAlone(popup);
  const adding = await addingBeside(popup, 'This page', 'above');
  await adding.getByLabel('Page URLs to add').fill(`${base}/book/shell.html`);
  await adding.getByLabel('Page URLs to add').press('Enter');
  await rowOf(popup, `${base}/book/shell.html`).locator('input:checked').waitFor();
  const fetch = await started(popup, applyTo(popup, 2));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const book = await openFetchedBook(fetch);
  const failed = book.locator('nav.contents button.chapter.failed');
  await failed.waitFor({ state: 'attached' });
  assert.match(await failed.getAttribute('title'), /^Failed to download: No readable content was found on the page\n.*shell\.html$/);
  await book.locator('.status-lines p.warning', { hasText: '1 page couldn\'t be read' }).waitFor();
  await openChapters(book);
  await failed.click();
  await book.frameLocator('iframe.preview').getByText('No readable content was found on the page').waitFor();
  await book.close();
  await popup.close();
  await tab.close();
});

test('chapter anchor and cross-chapter links navigate within the preview and integrate with Back/Forward history', async () => {
  const book = await openHandbook();
  const preview = () => book.frames().find((frame) => frame.url() === 'about:srcdoc');
  const scrolled = () => preview().evaluate(() => window.scrollY);
  const selected = book.locator('nav.contents button.chapter.selected');
  const back = book.getByRole('button', { name: 'Back', exact: true });
  const forward = book.getByRole('button', { name: 'Forward', exact: true });
  const address = book.url();
  const previousImage = await book.frameLocator('iframe.preview').locator('img').first().getAttribute('src');
  const readable = () => book.evaluate((url) => fetch(url).then((r) => r.ok, () => false), previousImage);
  assert.ok(await readable());

  await openChapters(book);
  await chaptersOf(book).filter({ hasText: 'Counting and Borrowing' }).click();
  await book.frameLocator('iframe.preview').getByText('The Borrow Rules').first().waitFor();
  const countingChapter = await book.locator('iframe.preview[data-chapter]').getAttribute('data-chapter');
  assert.equal(await readable(), false);
  const anchor = preview().locator('a[href="#the-borrow-rules"]').first();
  // A click can scroll the link again after scrollIntoViewIfNeeded. Record
  // where the reader actually was when the link was activated.
  async function clickAtScroll(link) {
    await link.evaluate(a => a.addEventListener('click', () => {
      window.parent.clickedAt = window.scrollY;
    }, { once: true, capture: true }));
    await link.click();
    const y = await book.evaluate(() => {
      const value = window.clickedAt;
      delete window.clickedAt;
      return value;
    });
    assert.ok(Number.isFinite(y));
    return y;
  }
  const beforeAnchor = await clickAtScroll(anchor);
  await book.waitForFunction((y) => (document.querySelector('iframe.preview')?.contentWindow.scrollY ?? 0) > y, beforeAnchor);
  const atTheRules = await scrolled();
  assert.equal(preview().url(), 'about:srcdoc');
  assert.equal(await book.locator('#sidebar').count(), 1);
  // Leaving via Next chapter without scrolling back must flush atTheRules so Back restores it.
  await book.getByRole('button', { name: 'Next chapter', exact: true }).click();
  await selected.filter({ hasText: 'The Window Type' }).waitFor({ state: 'attached' });
  await revealTitleBar(book);
  await back.click();
  await selected.filter({ hasText: 'Counting and Borrowing' }).waitFor({ state: 'attached' });
  await book.waitForFunction(([ch, y]) => document.querySelector('iframe.preview')?.dataset.chapter === ch
    && Math.abs(document.querySelector('iframe.preview').contentWindow.scrollY - y) <= 2, [countingChapter, atTheRules]);

  const link = preview().getByText('a tally owns its counts');
  const atLink = await clickAtScroll(link);
  await selected.filter({ hasText: 'What Is a Tally?' }).waitFor({ state: 'attached' });
  await book.waitForFunction((ch) => document.querySelector('iframe.preview')?.dataset.chapter !== ch
    && document.querySelector('iframe.preview').contentDocument.getElementById('a-tally-owns-its-counts')
    && document.querySelector('iframe.preview').contentWindow.scrollY > 0, countingChapter);
  assert.notEqual(book.url(), address);
  await screenshot(book, 'linked-chapter');

  await revealTitleBar(book);
  await back.click();
  await selected.filter({ hasText: 'Counting and Borrowing' }).waitFor({ state: 'attached' });
  await book.waitForFunction(([ch, y]) => document.querySelector('iframe.preview')?.dataset.chapter === ch
    && Math.abs(document.querySelector('iframe.preview').contentWindow.scrollY - y) <= 2, [countingChapter, atLink]);
  await revealTitleBar(book);
  await back.click();
  await book.waitForFunction(([ch, y]) => document.querySelector('iframe.preview')?.dataset.chapter === ch
    && Math.abs(document.querySelector('iframe.preview').contentWindow.scrollY - y) <= 2, [countingChapter, beforeAnchor]);
  assert.match(await selected.textContent(), /Counting and Borrowing$/);
  await book.goBack();
  await selected.filter({ hasNotText: 'Counting and Borrowing' }).waitFor({ state: 'attached' });
  await revealTitleBar(book);
  await forward.click();
  await selected.filter({ hasText: 'Counting and Borrowing' }).waitFor({ state: 'attached' });
  await revealTitleBar(book);
  await forward.click();
  await forward.click();
  await selected.filter({ hasText: 'What Is a Tally?' }).waitFor({ state: 'attached' });
  assert.ok(await forward.isDisabled());
  assert.ok(await back.isEnabled());
});

test('each book reopens at its own chapter and scroll, with explicit links taking priority', async () => {
  const handbook = await seedHandbook();
  const other = await seedPage(base + '/book/ch04-03-windows.html');
  const page = await openBookWithId(handbook);
  const frame = page.locator('iframe.preview[data-ready=true]');
  const orders = await chaptersOf(page).evaluateAll(rows => rows.map(row => row.dataset.order));
  await frame.waitFor();
  await openChapters(page);
  await chaptersOf(page).nth(2).click();
  await page.locator(`iframe[data-ready=true][data-chapter="${orders[2]}"]`).waitFor();
  await frame.evaluate(el => el.contentWindow.scrollTo(0, 525));
  assert.equal(await frame.evaluate(el => el.contentWindow.scrollY), 525);
  const row = id => page.locator(`.book-row[data-book="${id}"]`);
  await row(other).click();
  await page.waitForFunction(() => document.querySelectorAll('.chapter-rows > .chapter').length === 1);
  await frame.evaluate(el => el.contentWindow.scrollTo(0, 302));
  assert.equal(await frame.evaluate(el => el.contentWindow.scrollY), 302);
  await row(handbook).click();
  const at = async (page, chapter, y) => {
    const frame = page.locator(`iframe.preview[data-ready=true][data-chapter="${chapter}"]`);
    const actual = await frame.evaluate(el => el.contentWindow.scrollY, undefined, { timeout: 5000 });
    assert.ok(Math.abs(actual - y) <= 2, `Expected scroll near ${y}, got ${actual}`);
  };
  await at(page, orders[2], 525);
  await page.mouse.move(620, 410);
  const ring = row(handbook).getByRole('progressbar', { name: 'Reading position' });
  const percent = await ring.getAttribute('aria-valuenow');
  assert.ok(Number(percent) >= 40 && Number(percent) < 60);
  assert.match(await row(handbook).locator('.book-title').getAttribute('title'), new RegExp(percent + '%'));
  await row(handbook).evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)));
  await screenshot(page, 'reading-position');
  await page.close();
  const reopened = await openBookWithId(handbook);
  await at(reopened, orders[2], 525);
  assert.equal(await reopened.locator('.book-row.selected .reading-ring').getAttribute('aria-valuenow'), percent);
  await reopened.locator(`.book-row[data-book="${other}"]`).click();
  await at(reopened, orders[0], 302);
  await reopened.goto(`chrome-extension://${id}/library.html?book=${handbook}&chapter=${orders[0]}`);
  await at(reopened, orders[0], 0);
});

test('quick access captures a scroll before the frame delivers its scroll event', async () => {
  const book = await openHandbook();
  const position = await book.locator('iframe.preview[data-ready=true]').evaluate(el => {
    const view = el.contentWindow;
    view.scrollTo(0, 420);
    document.querySelector('.quick-key').click();
    const saved = JSON.parse(localStorage.getItem('recentPages'))[0].scroll;
    // Resize can run before the queued scroll event in the same frame.
    view.dispatchEvent(new Event('resize'));
    return { saved, visible: view.scrollY };
  });
  assert.deepEqual(position, { saved: 420, visible: 420 });
});

test('quick access opens in the chapter, filters library text and revisits recent pages by keyboard', async () => {
  const book = await openHandbook();
  const frame = book.locator('iframe.preview[data-ready=true]');
  await frame.evaluate(el => {
    el.contentWindow.focus();
    el.contentWindow.scrollTo(0, 420);
  });
  await book.keyboard.press('Meta+k');
  const dialog = book.getByRole('dialog', { name: 'Quick access' });
  const input = dialog.getByRole('combobox');
  const options = dialog.getByRole('option');
  await input.waitFor({ timeout: 3000 });
  assert.ok(await input.evaluate(el => el === document.activeElement));
  assert.equal(await options.count(), 1);
  const original = await options.first().locator('strong').textContent();
  await input.fill('borrow RULES');
  await options.filter({ hasText: 'Counting and Borrowing' }).first().waitFor({ timeout: 5000 });
  await screenshot(book, 'quick-search');
  await input.press('Enter');
  await book.frameLocator('iframe.preview').locator('mark.readknit-found').first().waitFor();
  await frame.evaluate(el => el.contentWindow.focus());
  await book.keyboard.press('Control+k');
  await input.waitFor();
  assert.equal(await input.inputValue(), '');
  assert.equal(await options.count(), 2);
  await screenshot(book, 'quick-recent');
  const selected = dialog.getByRole('option', { selected: true });
  await input.press('ArrowDown');
  assert.equal(await selected.locator('strong').textContent(), original);
  assert.equal(await input.getAttribute('aria-activedescendant'), await selected.getAttribute('id'));
  await input.press('ArrowUp');
  assert.match(await selected.locator('strong').textContent(), /Counting and Borrowing/);
  await input.press('ArrowDown');
  await input.press('Enter');
  await book.waitForFunction(() => document.querySelector('iframe.preview')?.contentWindow.scrollY === 420);
  await book.getByRole('button', { name: 'Quick access' }).click();
  assert.equal(await options.count(), 2);
  await input.fill('borrow');
  await input.fill('impossiblezzzz');
  await dialog.getByText('No matching books or pages.').waitFor();
  await input.press('Enter');
  assert.ok(await dialog.isVisible());
  await input.fill('');
  assert.equal(await options.count(), 2);
  await input.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await book.locator('#sidebar input.search-field').inputValue(), '');
  await book.setViewportSize({ width: 380, height: 580 });
  await book.emulateMedia({ colorScheme: 'dark' });
  await book.keyboard.press('Meta+k');
  await input.fill('handbook');
  await options.first().locator('.book-icon').waitFor();
  await dialog.getByText('Searching pages…').waitFor({ state: 'hidden' });
  assert.ok(await dialog.evaluate(el => el.scrollWidth === el.clientWidth));
  await screenshot(book, 'quick-narrow');
  await options.first().click();
  await dialog.waitFor({ state: 'hidden' });
});

test('library search finds matching chapters and highlights matches when opened', async () => {
  const book = await openHandbook();
  const search = book.locator('#sidebar input.search-field');
  const sidebar = book.locator('#sidebar');
  const first = await book.locator('nav.contents button.chapter.selected').textContent();
  await search.fill('bo');
  await sidebar.getByText('Type a word of at least three characters.').waitFor();
  await book.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.reads = [];
    chrome.runtime.sendMessage = (message) => {
      if (['state', 'search'].includes(message.command)) window.reads.push(message.command);
      return send(message);
    };
  });
  await search.fill('borrow RULES');
  await context.serviceWorkers()[0].evaluate(async () => {
    for (let n = 0; n < 4; n++) {
      await chrome.runtime.sendMessage({ type: 'changed', refetches: {} }).catch(() => {});
    }
  });
  const hit = sidebar.locator('button.search-hit', { hasText: 'Counting and Borrowing' }).first();
  await hit.waitFor();
  assert.deepEqual(await book.evaluate(() => window.reads), ['search']);
  assert.ok(await sidebar.getByRole('button', { name: /Sort by date added/ }).isHidden());
  assert.ok((await hit.locator('mark').allTextContents()).every((text) => /^(borrow|rules)$/i.test(text)));
  assert.match(await hit.locator('mark').first().textContent(), /^borrow$/i);
  await screenshot(book, 'search');
  await hit.click();
  await book.locator('nav.contents button.chapter.selected', { hasText: 'Counting and Borrowing' }).waitFor({ state: 'attached' });
  const found = book.frameLocator('iframe.preview').locator('mark.readknit-found');
  await found.first().waitFor();
  assert.ok(await found.first().isVisible());
  await screenshot(book, 'found');
  await search.fill('no such words anywhere');
  await sidebar.getByText('No chapters match “no such words anywhere”.').waitFor();
  await search.press('Escape');
  await sidebar.locator('.book-row').first().waitFor();
  await sidebar.getByRole('button', { name: /Sort by date added/ }).waitFor();
  await revealTitleBar(book);
  await book.getByRole('button', { name: 'Back', exact: true }).click();
  await book.locator('nav.contents button.chapter.selected', { hasText: first }).waitFor({ state: 'attached' });
});

test('chapter preview renders publication date, estimated reading time, and Source link on a single byline', async () => {
  const book = await bookOfPage(`${base}/book/news.html?published`);
  const byline = book.frameLocator('iframe.preview').locator('.readknit-byline');
  const published = byline.locator('.published');
  await published.waitFor();
  assert.equal(await published.textContent(), 'Published 5 March 2024');
  assert.equal(await published.locator('time').getAttribute('datetime'), '2024-03-05');
  assert.deepEqual((await byline.locator('> span').allTextContents()).slice(-3), ['Published 5 March 2024', '1 min read', 'Source']);
  assert.equal(await byline.getByRole('link', { name: 'Source' }).getAttribute('href'), `${base}/book/news.html?published`);
  await screenshot(book, 'byline');
  await book.close();
});

test('Pick in Page avoids duplicates and reports progress against the current page and image totals', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?pick`);
  let popup = await popupOver(tab);
  await thisPageAlone(popup);
  const listed = await popup.locator('label.entry').count();
  const adding = await addingBeside(popup, 'This page', 'below');
  await adding.getByRole('button', { name: 'Pick in Page' }).click();
  await tab.getByText('Click the section of the page containing the links you want to add.').waitFor();
  await tab.locator('ol.chapter').first().dispatchEvent('click');
  await tab.getByText(/pages picked\. Reopen ReadKnit to review them in the list\./).waitFor();
  await screenshot(tab, 'picking');
  if (!popup.isClosed()) {
    await popup.close();
  }

  popup = await popupOver(tab);
  await popup.locator('.outline-bar', { hasText: /^27 of / }).waitFor();
  assert.equal(await popup.locator('label.entry').count(), listed);
  assert.equal(await popup.locator('.adding').count(), 0);
  const addresses = await popup.locator('label.entry:has(input:checked)').evaluateAll((entries) => entries.map((entry) => entry.title));
  assert.deepEqual(addresses.filter((address) => address.includes('#') || !address.startsWith('http')), []);
  await keepOnly(popup, ['4.1. What Is a Tally?', '4.2. Counting and Borrowing']);
  await popup.evaluate(() => {
    window.shown = [];
    new MutationObserver(() => {
      const bar = document.querySelector('.fetch-item progress');
      const text = bar?.parentElement.querySelector('p.meta')?.textContent;
      if (text && text !== window.shown.at(-1)?.text) {
        window.shown.push({ text, fraction: bar.position });
      }
    }).observe(document.body, { subtree: true, childList: true });
  });
  pace.ms = 250;
  slower.set('/book/ch04-02-counting-and-borrowing.html', 1500);
  const fetch = await started(popup, applyTo(popup, 3));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  pace.ms = 40;
  slower.clear();
  assert.equal(await fetch.locator('p.warning').count(), 0);
  const shown = await popup.evaluate(() => window.shown);
  assert.ok(shown.filter(({ fraction }) => fraction > 0 && fraction < 1).length >= 2, JSON.stringify(shown));
  let previous = 0;
  for (const { text, fraction } of shown) {
    if (text === 'Starting…') {
      assert.equal(fraction, 0);
      continue;
    }
    if (fraction === 1 && text.startsWith('3 pages')) {
      assert.match(text, /^3 pages(?: · \d+ images?)?$/);
      continue;
    }
    const match = /^(\d+) of 3 pages(?: · (\d+) of (\d+) images)?$/.exec(text);
    assert.ok(match, text);
    const [, pages, images = 0, imageTotal = 0] = match;
    const done = Number(pages) + Number(images);
    assert.ok(done >= previous, text);
    assert.equal(fraction, done / (3 + Number(imageTotal)), text);
    previous = done;
  }
  await popup.close();
  await tab.close();
});

test('in-progress fetch shows its first-page title across tabs and updates to the saved book title when complete', async () => {
  const contents = await tabShowing(`${base}/book/toc.html?under-way`);
  let popup = await popupOver(contents);
  await scanned(popup);
  await keepOnly(popup, ['4.2. Counting and Borrowing']);
  await putFirst(popup, '4.2. Counting and Borrowing');
  pace.ms = 600;
  slower.set('/book/ch04-02-counting-and-borrowing.html', 4000);
  await started(popup, applyTo(popup, 2));
  await popup.close();

  const other = await tabShowing(`${base}/book/news.html?under-way`);
  popup = await popupOver(other);
  const item = popup.locator('.fetch-item').first();
  await item.locator('.fetch-title', { hasText: /^4\.2\. Counting and Borrowing$/ }).waitFor();
  assert.equal(await item.locator('progress').count(), 1);
  await scanned(popup);
  assert.match(await popup.locator('.page-line').textContent(), /news\.html/);
  assert.ok(await popup.getByRole('button', { name: /^Apply to \d+ Pages?$/ }).isEnabled());
  await screenshot(popup, 'fetches');
  pace.ms = 40;
  slower.clear();
  await item.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  assert.equal(await item.locator('.fetch-title').textContent(), 'Counting and Borrowing - The Tally Handbook');
  const saved = await popup.evaluate(async () => {
    const { books } = (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value;
    localStorage.setItem('libraryFolded', 'true');
    await chrome.storage.local.set({
      bookPreferences: { [books[0].id]: { collection: 'Reading' } },
      collectionPreferences: { Reading: { collapsed: true } },
    });
    return books[0].id;
  });
  const page = await openFetchedBook(item);
  const selected = page.locator(`.book-row.selected[data-book="${saved}"]`);
  await selected.waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('libraryFolded')), 'true');
  await page.getByRole('button', { name: 'Reading', exact: true }).press('Enter');
  await selected.waitFor({ state: 'detached' });
  assert.ok(await page.evaluate(async () => (await chrome.storage.local.get('collectionPreferences')).collectionPreferences.Reading.collapsed));
  await page.close();
  await contents.close();
  await other.close();
});

test('captures script-rendered content with user cookies even when the site sends frame-blocking headers', async () => {
  await context.addCookies([{ name: 'session', value: 'signed-in', url: base, sameSite: 'Strict' }]);
  const book = await bookOfPage(`${base}/private/filled.html`);
  const preview = book.frameLocator('iframe.preview');
  await preview.getByText('This paragraph is written by the page\'s script').waitFor({ timeout: 30_000 });
  await preview.getByText('The last paragraph, written after the others').waitFor();
  await book.close();
});

test('fetches authenticated pages using the browser session cookies', async () => {
  await context.addCookies([{ name: 'session', value: 'signed-in', url: base, sameSite: 'Strict' }]);
  const tab = await tabShowing(`${base}/private/ch04-03-windows.html`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  await popup.close();
  const book = await openBook('The Window Type');
  await chaptersOf(book).filter({ hasText: 'The Window Type' }).waitFor({ state: 'attached' });
  await tab.close();
});

test('popup Library button focuses an existing library tab without opening a duplicate', async () => {
  const page = await libraryPage();
  const tab = await tabShowing(`${base}/book/ch04-03-windows.html?library`);
  const popup = await popupOver(tab);
  const isActive = () => page.evaluate(async () => (await chrome.tabs.getCurrent()).active);
  const libraries = () => context.pages().filter((open) => open.url().includes('/library.html')).length;
  assert.equal(await isActive(), false);
  const open = libraries();
  await popup.getByRole('button', { name: 'Library', exact: true }).click();
  await waitUntil(isActive, 'the existing library tab to become active');
  assert.equal(libraries(), open);
  await popup.close();
  await tab.close();
});

test('temporarily unavailable image is recorded as missing and recovered via Retry Missing', async () => {
  unavailable.set('/book/img/tally04-01.svg', 503);
  const book = await bookOfPage(`${base}/book/ch04-01-what-is-a-tally.html?retry`);
  const missing = book.locator('.status-lines p.warning', { hasText: '1 image didn\'t download' });
  await missing.waitFor();
  unavailable.clear();
  slower.set('/book/img/tally04-01.svg', 1000);
  await missing.getByRole('button', { name: 'Retry Missing' }).click();
  await book.getByText('Retrying missing items: 0 of 1 images').waitFor();
  const fetched = book.locator('.status-lines p.ok', { hasText: 'Downloaded missing items.' });
  await fetched.waitFor({ timeout: 30_000 });
  await book.waitForFunction(() => [...(document.querySelector('iframe.preview')?.contentDocument?.images ?? [])]
    .some((image) => image.complete && image.naturalWidth > 0));
  slower.clear();
  assert.equal(await book.locator('.status-lines p.warning').count(), 0);
  await fetched.getByRole('button', { name: 'Dismiss' }).click();
  await fetched.waitFor({ state: 'detached' });
  await book.close();
});

async function refetchBook(book) {
  await book.locator('#sidebar .book-row.selected').click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Download Again' }).click();
}

test('Refetch re-crawls a TOC book in place while keeping excluded pages out', async () => {
  const book = await openHandbook();
  await chaptersOf(book).nth(4).waitFor({ state: 'attached' });
  const chapters = await chaptersOf(book).allTextContents();
  const books = await book.locator('#sidebar .book-row').count();
  requests.clear();
  await refetchBook(book);
  await book.getByText(`Downloading: scanning ${base}/book/toc.html?crawl for pages…`).waitFor();
  await book.getByText(/Downloading: \d of 5 pages/).waitFor({ timeout: 30_000 });
  await book.getByText('Downloaded from source.').waitFor({ timeout: 60_000 });
  assert.deepEqual(chaptersAsked(), CRAWLED_PAGES);
  assert.deepEqual(await chaptersOf(book).allTextContents(), chapters);
  assert.equal(await book.locator('#sidebar .book-row').count(), books);
});

test('Refetch updates an explicit link-list book in place', async () => {
  // Distinguish pasted links from URLs already listed in the feed or sitemap.
  const links = CRAWLED_PAGES.slice(0, 2).map(path => base + path + '?explicit');
  const book = await openBookWithId(await seedPage(base + '/book/news.html', { links }));
  const source = await book.evaluate(async () => {
    const { engine } = await import('./messages.js');
    return JSON.parse((await engine('state')).books[0].source);
  });
  assert.equal(source.toc, 'links');
  await chaptersOf(book).nth(2).waitFor({ state: 'attached' });
  const books = await book.locator('#sidebar .book-row').count();
  requests.clear();
  await refetchBook(book);
  await book.getByText('Downloaded from source.').waitFor({ timeout: 60_000 });
  assert.deepEqual(chaptersAsked(), CRAWLED_PAGES.slice(0, 2));
  assert.equal(await chaptersOf(book).count(), 3);
  assert.equal(await book.locator('#sidebar .book-row').count(), books);
});

test('failed Refetch reports the HTTP error and leaves the existing book intact', async () => {
  const book = await openHandbook();
  await chaptersOf(book).nth(4).waitFor({ state: 'attached' });
  unavailable.set('/book/toc.html', 503);
  await refetchBook(book);
  await book.getByText(/Couldn't download book: .* 503 .*toc\.html/).waitFor({ timeout: 30_000 });
  unavailable.clear();
  assert.equal(await chaptersOf(book).count(), 5);
});

async function checkReaderBackground(book) {
  const colors = await book.locator('iframe.preview').evaluate((frame) =>
    [frame.parentElement, frame, frame.contentDocument.documentElement]
      .map((el) => getComputedStyle(el).backgroundColor));
  assert.equal(new Set(colors).size, 1, colors.join(', '));
  return colors[0];
}

test('chapter preview adapts to dark color scheme with light text on a dark background', async () => {
  const book = await openHandbook();
  await book.emulateMedia({ colorScheme: 'dark' });
  const preview = book.frameLocator('iframe.preview');
  await preview.locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  const brightness = (color) => {
    const [r, g, b] = color.match(/\d+/g).map(Number);
    return (r * 299 + g * 587 + b * 114) / 1000;
  };
  const text = await preview.locator('p').first().evaluate((p) => getComputedStyle(p).color);
  const page = await checkReaderBackground(book);
  assert.ok(brightness(text) > 150 && brightness(page) < 100, `${text} on ${page}`);
  await screenshot(book, 'book-dark');
  await book.emulateMedia({ colorScheme: 'light' });
});

async function revealTitleBar(page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).waitFor({ state: 'attached' });
  if (!await page.locator('.book-toolbar').count()) return;
  await page.mouse.move(page.viewportSize().width - 80, 4);
  await page.waitForFunction(() => document.querySelector('.book-toolbar')?.getBoundingClientRect().top === 0, null, { timeout: 4000 });
}

test('title bar slides over the reader and auto-hides even when the retired setting was off', async () => {
  const crawled = await seedHandbook();
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/library.html?book=${crawled}`);
  const frame = page.locator('iframe.preview');
  await page.frameLocator('iframe.preview').locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  const toolbar = page.locator('.book-toolbar');
  const hidden = () => page.waitForFunction(() => document.querySelector('.book-toolbar').getBoundingClientRect().bottom <= 0, null, { timeout: 3500 });
  await page.mouse.move(650, 330);
  await page.waitForTimeout(1100);
  assert.equal((await toolbar.boundingBox()).y, 0);
  await page.mouse.wheel(0, 150);
  await hidden();
  const before = await frame.boundingBox();
  await revealTitleBar(page);
  assert.deepEqual(await frame.boundingBox(), before);
  await page.mouse.move(650, 330);
  await page.waitForTimeout(250);
  assert.equal((await toolbar.boundingBox()).y, 0);
  await hidden();
  await revealTitleBar(page);
  await page.getByRole('button', { name: 'Reading Tools' }).click();
  await page.mouse.move(650, 330);
  await page.waitForTimeout(1100);
  assert.equal((await toolbar.boundingBox()).y, 0);
  await page.keyboard.press('Escape');
  await page.evaluate(() => chrome.storage.local.set({ autoHideTitleBar: false }));
  await page.reload();
  await page.locator('iframe.preview[data-ready=true]').waitFor();
  assert.equal((await toolbar.boundingBox()).y, 0);
  assert.deepEqual(await frame.boundingBox(), before);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.mouse.move(650, 330);
  await page.mouse.wheel(0, 150);
  await hidden();
  await page.keyboard.press('Tab');
  await page.getByRole('button', { name: 'Reading Tools' }).focus();
  assert.equal((await toolbar.boundingBox()).y, 0);
  assert.equal(await page.locator('.book-header').evaluate((el) => getComputedStyle(el).transitionDuration), '0s');
  await page.close();
});

test('title bar responds to wheel gestures even when a single chapter fits on screen', async () => {
  const page = await libraryPage();
  await page.getByRole('button', { name: 'Download sample book' }).click();
  const frame = page.locator('iframe.preview[data-ready=true]');
  await frame.waitFor();
  assert.ok(await frame.evaluate(el => el.contentDocument.documentElement.scrollHeight <= el.contentWindow.innerHeight));
  await frame.hover();
  await page.mouse.wheel(0, 100);
  await page.waitForFunction(() => document.querySelector('.book-toolbar').getBoundingClientRect().bottom <= 0, null, { timeout: 2500 });
  await page.mouse.wheel(0, -100);
  await page.waitForFunction(() => document.querySelector('.book-toolbar').getBoundingClientRect().top === 0, null, { timeout: 2500 });
  assert.equal(await page.frameLocator('iframe.preview').locator('.rk-chapter').count(), 1);
  await page.close();
});

test('reader scroll direction reveals and hides the title bar without reacting to jitter or automatic scrolling', async () => {
  const crawled = await seedHandbook();
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/library.html?book=${crawled}`);
  const frame = page.frameLocator('iframe.preview');
  await frame.locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  const toolbar = page.locator('.book-toolbar');
  const waitForBar = (shown) => page.waitForFunction((visible) => {
    const box = document.querySelector('.book-toolbar').getBoundingClientRect();
    return visible ? box.top === 0 : box.bottom <= 0;
  }, shown, { timeout: 2500 });
  const scroll = async (dy) => {
    const before = await frame.locator('body').evaluate(() => window.scrollY);
    await page.mouse.wheel(0, dy);
    await page.waitForFunction((y) => document.querySelector('iframe.preview').contentWindow.scrollY !== y, before, { timeout: 2500 });
  };
  await page.mouse.move(650, 350);
  await page.mouse.wheel(0, -60);
  await waitForBar(true);
  assert.ok((await frame.locator('.rk-chapter[aria-current] > h1.title_head').first().boundingBox()).y >= (await toolbar.boundingBox()).height);
  await scroll(400);
  await waitForBar(false);
  await scroll(-4);
  await page.waitForTimeout(250);
  assert.ok((await toolbar.boundingBox()).y < 0);
  await scroll(-24);
  await waitForBar(true);
  await scroll(4);
  await page.waitForTimeout(250);
  assert.equal((await toolbar.boundingBox()).y, 0);
  await scroll(60);
  await waitForBar(false);
  await frame.locator('body').evaluate(() => window.scrollBy(0, -100));
  await page.waitForTimeout(300);
  assert.ok((await toolbar.boundingBox()).y < 0);
  await scroll(-1000);
  await waitForBar(true);
  await page.waitForTimeout(1100);
  assert.equal((await toolbar.boundingBox()).y, 0);
  await scroll(80);
  await waitForBar(false);
  await revealTitleBar(page);
  await page.mouse.move(650, 350);
  await page.waitForTimeout(250);
  assert.equal((await toolbar.boundingBox()).y, 0);
  await waitForBar(false);
  await openChapters(page);
  await chaptersOf(page).filter({ hasText: 'Counting and Borrowing' }).click();
  await frame.getByText('The Borrow Rules').first().waitFor();
  await page.mouse.move(650, 350);
  await page.waitForTimeout(1100);
  assert.equal((await toolbar.boundingBox()).y, 0);
  await scroll(100);
  await waitForBar(false);
  await page.close();
});

async function checkToolbarPopover(button, panel) {
  await panel.waitFor();
  const [popup, trigger] = await Promise.all([panel.boundingBox(), button.boundingBox()]);
  const gap = popup.y - trigger.y - trigger.height;
  assert.ok(gap >= 0 && gap <= 14, JSON.stringify({ popup, trigger }));
  assert.ok(Math.abs(popup.x + popup.width - trigger.x - trigger.width) < 1, JSON.stringify({ popup, trigger }));
}

test('toolbar popovers follow their buttons without implicit CSS anchors', async () => {
  const crawled = await seedHandbook();
  const page = await context.newPage();
  await page.addInitScript(fakeVoices);
  await page.goto(`chrome-extension://${id}/library.html?book=${crawled}`);
  await page.frameLocator('iframe.preview').locator('h3').first().waitFor();
  await page.addStyleTag({ content: '.book-header [popover] { position-anchor: --unavailable; }' });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tools = page.getByRole('group', { name: 'Reading tools' });
  const menu = page.getByRole('group', { name: 'Voice and speed' });
  const voice = page.getByRole('button', { name: /^Voice and speed/ });
  await revealTitleBar(page);
  await button('Speak').click();
  for (const toggle of ['Hide sidebar', 'Show sidebar']) {
    await revealTitleBar(page);
    await button('Reading Tools').click();
    await checkToolbarPopover(button('Reading Tools'), tools);
    await revealTitleBar(page);
    await voice.click();
    await checkToolbarPopover(voice, menu);
    await button(toggle).click();
    await menu.waitFor({ state: 'hidden' });
  }
  await revealTitleBar(page);
  await button('Stop speaking').click();
  await page.close();
});

test('Reading Tools float below Aa, persist settings across reloads, and dismiss without moving the preview', async () => {
  const book = await openHandbook();
  await book.evaluate(() => localStorage.setItem('readingTools', JSON.stringify({ font: 'original', theme: 'paper' })));
  await book.reload();
  const preview = book.frameLocator('iframe.preview');
  await preview.locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  const toolsButton = book.getByRole('button', { name: 'Reading Tools' });
  const frame = book.locator('iframe.preview');
  const before = await frame.boundingBox();
  await revealTitleBar(book);
  await toolsButton.click();
  const tools = book.getByRole('group', { name: 'Reading tools' });
  await tools.waitFor();
  const [toolsBox, barBox] = await Promise.all([tools.boundingBox(), book.locator('.book-toolbar').boundingBox()]);
  assert.ok(toolsBox.y >= barBox.y + barBox.height, JSON.stringify({ toolsBox, barBox }));
  assert.deepEqual(await frame.boundingBox(), before);
  const trigger = await toolsButton.boundingBox();
  assert.ok(Math.abs(toolsBox.x + toolsBox.width - trigger.x - trigger.width) < 1);
  assert.ok(toolsBox.width < 300);
  assert.deepEqual(await tools.locator('.tool-label').allTextContents(), ['Theme', 'Font', 'Width', 'Text zoom']);
  assert.deepEqual(await tools.locator('.tool-set').first().getByRole('button').evaluateAll((all) => all.map((button) => button.getAttribute('aria-label'))),
    ['Light', 'Paper', 'Sepia', 'Sage', 'Dusk', 'Dark', 'Match System']);
  assert.deepEqual(await tools.locator('.sample').allTextContents(), ['Inter', 'Serif', 'Literata']);
  assert.equal(await tools.getByRole('button', { name: 'Serif', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await checkReaderBackground(book), 'rgb(250, 245, 233)');
  for (const name of ['Inter', 'Literata']) {
    await tools.getByRole('button', { name, exact: true }).click();
    const loaded = await preview.locator('body').evaluate(async (body, family) => {
      if (!getComputedStyle(body).fontFamily.startsWith(family)) return false;
      for (const style of ['normal', 'italic', 'bold']) {
        const faces = await document.fonts.load(style + ' 18px ' + family, 'Reading');
        if (!faces.length || faces.some(face => face.status !== 'loaded')) return false;
      }
      return true;
    }, `"${name} Variable"`);
    assert.ok(loaded, name);
    await screenshot(book, name);
  }
  for (const [name, page, scheme] of [['Sage', 'rgb(223, 236, 227)', 'light'], ['Dusk', 'rgb(38, 54, 78)', 'dark']]) {
    await tools.getByRole('button', { name }).click();
    assert.equal(await checkReaderBackground(book), page);
    assert.equal(await preview.locator('html').evaluate(el => getComputedStyle(el).colorScheme), scheme);
  }
  await tools.getByRole('button', { name: 'Sepia' }).click();
  await tools.getByRole('button', { name: 'Serif', exact: true }).click();
  await tools.getByRole('button', { name: 'Narrow column' }).click();
  await tools.getByRole('button', { name: 'Zoom in' }).click();
  await tools.getByRole('button', { name: 'Zoom in' }).click();
  await tools.getByRole('button', { name: /^Text zoom 120%/ }).waitFor();
  await screenshot(book, 'reading-tools');
  await book.keyboard.press('Escape');
  await tools.waitFor({ state: 'hidden' });
  await revealTitleBar(book);
  await toolsButton.click();
  await preview.locator('h3', { hasText: 'Moving a Tally' }).click();
  await tools.waitFor({ state: 'hidden' });
  await revealTitleBar(book);
  await toolsButton.click();
  await book.locator('.book-name').click();
  await tools.waitFor({ state: 'hidden' });
  const read = () => preview.locator('body').evaluate((body) => ({
    page: getComputedStyle(body.parentElement).backgroundColor,
    font: getComputedStyle(body).fontFamily,
    width: parseFloat(getComputedStyle(body).maxWidth) / parseFloat(getComputedStyle(body).fontSize),
    zoom: getComputedStyle(body.parentElement).zoom,
  }));
  const shown = { page: 'rgb(237, 219, 188)', width: 40, zoom: '1.2' };
  const chosen = await read();
  assert.equal(await checkReaderBackground(book), shown.page);
  assert.match(chosen.font, /Georgia/);
  assert.deepEqual({ page: chosen.page, width: chosen.width, zoom: chosen.zoom }, shown);
  await book.reload();
  await openChapters(book);
  await chaptersOf(book).nth(1).click();
  await preview.locator('.rk-chapter[aria-current] > h1.title_head').waitFor();
  const kept = await read();
  assert.equal(await checkReaderBackground(book), shown.page);
  assert.deepEqual({ page: kept.page, width: kept.width, zoom: kept.zoom }, shown);
  await revealTitleBar(book);
  await toolsButton.click();
  await tools.waitFor();
  await tools.getByRole('button', { name: 'Zoom out' }).click();
  await tools.getByRole('button', { name: /^Text zoom 110%/ }).click();
  assert.equal((await read()).zoom, '1');
  await tools.getByRole('button', { name: 'Done' }).click();
  await tools.waitFor({ state: 'hidden' });
  await revealTitleBar(book);
  await toolsButton.click();
  await tools.waitFor();
  await revealTitleBar(book);
  await toolsButton.click();
  await tools.waitFor({ state: 'hidden' });
  await book.evaluate(() => localStorage.removeItem('readingTools'));
});

test('retired font choices keep their serif or sans style on reopening', async () => {
  const book = await openHandbook();
  for (const [old, current] of [['round', 'Inter'], ['sans', 'Inter'], ['mono', 'Inter'], ['lindsay', 'Literata']]) {
    await book.evaluate(font => localStorage.setItem('readingTools', JSON.stringify({ font })), old);
    await book.reload();
    await book.frameLocator('iframe.preview').locator('.rk-chapter[aria-current] > h1.title_head').waitFor();
    const selected = book.locator('.reading-tools [aria-pressed=true] .sample');
    assert.equal(await selected.textContent(), current);
    const face = await book.frameLocator('iframe.preview').locator('body').evaluate(el => getComputedStyle(el).fontFamily);
    assert.ok(face.startsWith(`"${current} Variable"`), face);
  }
});

test('library and settings stay close to the reading page in both browser color schemes', async () => {
  const book = await openHandbook();
  const other = await context.newPage();
  await other.goto(`chrome-extension://${id}/library.html?welcome`);
  await other.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = other.locator('dialog.settings-sheet');
  await settings.waitFor();
  const background = locator => locator.evaluate(el => getComputedStyle(el).backgroundColor);
  const tools = book.getByRole('group', { name: 'Reading tools' });
  await revealTitleBar(book);
  await book.getByRole('button', { name: 'Reading Tools' }).click();
  const panelColor = () => book.locator('#sidebar').evaluate(el => {
    const ctx = new OffscreenCanvas(1, 1).getContext('2d');
    ctx.fillStyle = getComputedStyle(el).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
  });
  for (const [name, scheme, page, ink] of [
    ['Light', 'light', [255, 255, 255], [35, 36, 40]],
    ['Paper', 'light', [250, 245, 233], [48, 43, 36]],
    ['Sepia', 'light', [237, 219, 188], [73, 51, 34]],
    ['Dusk', 'dark', [38, 54, 78], [224, 231, 241]],
    ['Dark', 'dark', [28, 28, 30], [229, 229, 234]],
    ['Sage', 'light', [223, 236, 227], [35, 59, 51]],
  ]) {
    await tools.getByRole('button', { name, exact: true }).click();
    await other.waitForFunction(key => document.documentElement.dataset.readingTheme === key, name.toLowerCase());
    let lightPanel;
    for (const colorScheme of ['light', 'dark']) {
      await book.emulateMedia({ colorScheme });
      await other.emulateMedia({ colorScheme });
      assert.equal(await checkReaderBackground(book), `rgb(${page.join(', ')})`);
      assert.equal(await book.locator('nav.contents').evaluate(el => getComputedStyle(el).color), `rgb(${ink.join(', ')})`);
      assert.equal(await settings.evaluate(el => getComputedStyle(el).colorScheme), scheme);
      const panel = await background(book.locator('#sidebar'));
      assert.equal(await background(book.locator('.book-header')), panel);
      assert.equal(await background(settings.locator('.settings-tabs')), panel);
      assert.equal(await background(settings), await background(book.locator('html')));
      const channels = await panelColor();
      const limit = colorScheme === scheme ? 8 : 16;
      assert.ok(channels.every((value, i) => Math.abs(value - page[i]) <= limit), `${name}: ${channels} vs ${page}`);
      if (colorScheme === 'light') lightPanel = channels;
      else assert.ok(channels.every((value, i) => value < lightPanel[i]));
      await screenshot(other, `settings-${name}-${colorScheme}`);
      await screenshot(book, `library-${name}-${colorScheme}`);
    }
  }
  const popup = await context.newPage();
  await popup.emulateMedia({ colorScheme: 'dark' });
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await popup.locator('.popup-header').waitFor();
  assert.equal(await background(popup.locator('html')), await background(settings));
  await tools.getByRole('button', { name: 'Match System' }).click();
  await other.waitForFunction(() => !document.documentElement.hasAttribute('data-reading-theme'));
  assert.equal(await background(settings.locator('.settings-tabs')), 'rgb(34, 35, 40)');
  await other.emulateMedia({ colorScheme: 'light' });
  assert.equal(await background(settings.locator('.settings-tabs')), 'rgb(245, 245, 248)');
});

function fakeVoices(delayed = false) {
  const voices = [
    { voiceName: 'Samantha', lang: 'en-US', remote: false },
    { voiceName: 'Daniel', lang: 'en-GB', remote: false },
    { voiceName: 'Google US English', lang: 'en-US', remote: true, extensionId: 'online' },
  ];
  const listeners = new Set();
  let saying = null;
  window.spoken = [];
  window.voiceRequests = 0;
  window.isSaying = () => saying !== null;
  window.finishSaying = () => {
    const said = saying;
    saying = null;
    said?.onEvent({ type: 'end' });
  };
  window.naturalVoicesOn = () => {
    voices.push({ voiceName: 'Google US English 1 (Natural)', lang: 'en-US', remote: false, extensionId: 'gjjabgpgjpampikjhjpfhneeoapjbjaf' });
    listeners.forEach((listener) => listener());
  };
  const tts = {
    async getVoices() {
      window.voiceRequests++;
      if (delayed && window.voiceRequests === 1) return [];
      return voices.map((voice) => ({ ...voice }));
    },
    async speak(text, options) {
      saying = options;
      window.spoken.push({ text, voice: options.voiceName, rate: options.rate });
    },
    stop() {
      const said = saying;
      saying = null;
      said?.onEvent({ type: 'interrupted' });
    },
    onVoicesChanged: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
  };
  Object.defineProperty(chrome, 'tts', { value: tts, configurable: true });
  Object.defineProperty(navigator, 'userAgentData', { value: { brands: [{ brand: 'Google Chrome', version: '143' }] }, configurable: true });
}

test('Speak waits for local voices on first use and respects pause and stop', { timeout: 15000 }, async (t) => {
  const crawled = await seedHandbook();
  for (const cancel of [false, true]) {
    const page = await context.newPage();
    t.after(() => page.close());
    watched(page, 'delayed voices');
    await page.addInitScript(fakeVoices, true);
    await page.goto(`chrome-extension://${id}/library.html?book=${crawled}`);
    await page.frameLocator('iframe.preview').locator('h1').first().waitFor();
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('Speak').click();
    await page.getByText('No local voices available in Chrome').waitFor();
    if (cancel) await button('Stop speaking').click();
    await page.evaluate(() => window.naturalVoicesOn());
    if (!cancel) {
      await button('Pause').click();
      await page.evaluate(() => window.naturalVoicesOn());
      await button('Read aloud').waitFor();
    }
    assert.equal(await page.evaluate(() => window.spoken.length), cancel ? 0 : 1);
    assert.equal(await page.evaluate(() => window.isSaying()), false);
  }
});

test('Speak reads chapters sentence-by-sentence with local voices, prioritizes Chrome natural voices, supports pause/paragraph playback/speed, and advances chapters', async () => {
  const crawled = await seedHandbook();
  const page = await context.newPage();
  watched(page, 'speaking page');
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.addInitScript(fakeVoices);
  await page.goto(`chrome-extension://${id}/library.html?book=${crawled}`);
  const preview = page.frameLocator('iframe.preview');
  const heading = preview.locator('h3', { hasText: 'Moving a Tally' });
  await heading.waitFor();
  await heading.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  const said = () => page.evaluate(() => window.spoken.at(-1));
  const marked = async () => (await preview.locator('.readknit-speaking').textContent()).replace(/\s+/g, ' ').trim();
  const speak = page.locator('.book-toolbar').getByRole('button', { name: 'Speak' });
  const hoverControls = preview.locator('.readknit-target, .readknit-play');
  await heading.hover();
  assert.equal(await hoverControls.count(), 0);
  assert.equal(await page.evaluate(() => window.voiceRequests), 0);
  const title = page.locator('.book-name');
  const left = (await title.boundingBox()).x;
  const frame = page.locator('iframe.preview');
  const before = await frame.boundingBox();
  await revealTitleBar(page);
  await speak.click();
  const bar = page.getByRole('group', { name: 'Speech', exact: true });
  const stop = page.getByRole('button', { name: 'Stop speaking' });
  await bar.waitFor();
  assert.equal((await title.boundingBox()).x, left);
  assert.deepEqual(await frame.boundingBox(), before);
  const voice = bar.getByRole('button', { name: /^Voice and speed/ });
  const menu = page.getByRole('group', { name: 'Voice and speed' });
  await revealTitleBar(page);
  await voice.click();
  const choices = menu.locator('.voice-list button');
  assert.equal(await choices.count(), 2);
  await choices.first().filter({ hasText: 'Samantha' }).waitFor();
  await choices.last().filter({ hasText: 'Daniel' }).waitFor();
  await menu.locator('.voice-list button:focus').waitFor();
  await page.keyboard.press('ArrowDown');
  assert.equal(await choices.last().evaluate((el) => el === document.activeElement), true);
  await menu.getByText(/Chrome natural voices: open any page/).waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.deepEqual(await said(), { text: 'Moving a Tally', voice: 'Samantha', rate: 1 });
  assert.equal(await marked(), 'Moving a Tally');
  await screenshot(page, 'speaking');
  await page.evaluate(() => window.finishSaying());
  const sentence = (await said()).text;
  assert.match(sentence, /^Assigning a tally to another variable moves it\.$/);
  assert.ok((await marked()).startsWith(sentence));
  await page.evaluate(() => window.finishSaying());
  assert.match((await said()).text, /^The first variable can no longer be used/);
  await bar.getByRole('button', { name: 'Pause' }).click();
  assert.equal(await page.evaluate(() => window.isSaying()), false);
  await bar.getByRole('button', { name: 'Read aloud' }).click();
  assert.match((await said()).text, /^The first variable can no longer be used/);
  const target = preview.locator('p').filter({ hasText: /^If you need two independent tallies/ }).first();
  await target.hover();
  await screenshot(page, 'speak-hover');
  await target.getByRole('button', { name: 'Read from here' }).click();
  assert.match(await marked(), /^If you need two independent tallies/);
  assert.match((await said()).text, /^If you need two independent tallies/);
  await revealTitleBar(page);
  await voice.click();
  await menu.getByRole('button', { name: 'Faster' }).click();
  assert.equal((await said()).rate, 1.1);
  await menu.getByRole('button', { name: /^Speed 1.1×/ }).waitFor();
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('speech'))).rate, 1.1);
  await page.evaluate(() => window.naturalVoicesOn());
  await menu.locator('.voice-list button').first().filter({ hasText: 'Google US English 1 (Natural)' }).waitFor({ state: 'attached' });
  assert.equal(await menu.getByText(/Chrome natural voices: open any page/).count(), 0);
  await screenshot(page, 'voice-menu');
  await revealTitleBar(page);
  await voice.click();
  await page.evaluate(() => window.finishSaying());
  assert.equal((await said()).voice, 'Google US English 1 (Natural)');

  await page.evaluate(() => {
    while (window.isSaying()) {
      window.finishSaying();
    }
  });
  await page.waitForFunction(() => window.isSaying());
  assert.match(await chaptersOf(page).nth(1).getAttribute('class'), /selected/);
  assert.equal((await said()).text, await marked());
  assert.equal(await marked(), (await preview.locator('h1').last().textContent()).replace(/\s+/g, ' ').trim());

  await revealTitleBar(page);
  await voice.click();
  await menu.getByRole('button', { name: /Daniel/ }).click();
  assert.equal((await said()).voice, 'Daniel');
  await menu.waitFor({ state: 'hidden' });
  await stop.click();
  await bar.waitFor({ state: 'hidden' });
  assert.equal(await speak.getAttribute('aria-pressed'), 'false');
  assert.equal(await preview.locator('.readknit-speaking').count(), 0);
  assert.equal(await page.evaluate(() => window.isSaying()), false);
  await page.setViewportSize({ width: 820, height: 500 });
  await title.evaluate((el) => { el.textContent = 'A long book title '.repeat(8); });
  const titleBox = await title.boundingBox();
  const nextHeading = preview.locator('h1').last();
  await nextHeading.hover();
  assert.equal(await hoverControls.count(), 0);
  await revealTitleBar(page);
  await speak.click();
  await bar.getByRole('button', { name: 'Pause' }).click();
  await nextHeading.hover();
  await nextHeading.getByRole('button', { name: 'Read from here' }).click();
  await stop.waitFor();
  assert.equal(await page.evaluate(() => window.isSaying()), true);
  assert.deepEqual(await title.boundingBox(), titleBox);
  assert.ok((await voice.boundingBox()).x < titleBox.x + titleBox.width);
  await screenshot(page, 'speak-overlap');
  await page.setViewportSize({ width: 680, height: 500 });
  assert.ok(await page.locator('.book-toolbar').evaluate((el) => el.scrollWidth <= el.clientWidth));
  await screenshot(page, 'speak-narrow');
  await nextHeading.hover();
  await nextHeading.getByRole('button', { name: 'Read from here' }).waitFor();
  // Stop without moving the pointer away from the hovered paragraph.
  await stop.press('Enter');
  assert.equal(await hoverControls.count(), 0);
  await page.evaluate(() => localStorage.removeItem('speech'));
  await page.close();
});

test('book toolbar groups uniform icon capsules and relocates the sidebar toggle when collapsed', async () => {
  const book = await openHandbook();
  const bar = book.locator('.book-toolbar');
  const sidebar = book.locator('#sidebar');
  const labels = (groups) => groups.evaluateAll((all) => all.map((group) => [...group.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))));
  assert.equal(await bar.locator('.book-name').textContent(), await book.locator('#sidebar .book-row.selected').getAttribute('title'));
  assert.deepEqual(await labels(bar.locator('.toolbar-start .tool-group')), [['Back', 'Forward']]);
  assert.deepEqual(await labels(bar.locator('.toolbar-end > .tool-group')), [['Continuous', 'Single page'], ['Speak', 'Reading Tools'], ['Settings']]);
  for (const name of ['Continuous', 'Single page', 'Speak', 'Reading Tools', 'Settings']) {
    const button = bar.getByRole('button', { name, exact: true });
    assert.doesNotMatch(await button.textContent(), /\S/, `${name} shows an icon alone`);
    assert.ok((await button.getAttribute('title')).startsWith(name), `${name} is named on hover`);
  }
  const buttons = book.locator('.toolbar-start .tool-group button, .toolbar-end > .tool-group button, #sidebar .brand button');
  assert.ok(await buttons.evaluateAll((all) => all.every((button) => button.parentElement.matches('.tool-group'))));
  const sizes = await buttons.evaluateAll((all) => all.map((button) => `${button.offsetWidth}×${button.offsetHeight}`));
  assert.equal(new Set(sizes).size, 1, sizes.join(', '));

  await sidebar.locator('.brand').getByRole('button', { name: 'Hide sidebar' }).click();
  await sidebar.waitFor({ state: 'hidden' });
  assert.deepEqual(await labels(bar.locator('.toolbar-start .tool-group')), [['Show sidebar'], ['Back', 'Forward']]);
  await screenshot(book, 'library-folded');
  const viewport = book.viewportSize();
  await book.setViewportSize({ width: 320, height: 600 });
  assert.ok(await bar.evaluate(el => el.scrollWidth <= el.clientWidth));
  await bar.getByRole('group', { name: 'Reading mode' }).waitFor();
  await book.setViewportSize(viewport);
  await book.reload();
  await chaptersOf(book).first().waitFor({ state: 'attached' });
  assert.ok(await sidebar.isHidden());
  await revealTitleBar(book);
  await bar.getByRole('button', { name: 'Show sidebar' }).click();
  await sidebar.locator('.book-row').first().waitFor();
  await sidebar.locator('.brand').getByRole('button', { name: 'Hide sidebar' }).waitFor();
  assert.deepEqual(await labels(bar.locator('.toolbar-start .tool-group')), [['Back', 'Forward']]);
});

test('compact and expanded chapter rails fit the same chapters as the window resizes', async () => {
  const book = await openHandbook();
  await book.emulateMedia({ colorScheme: 'dark' });
  // Initial navigation selects the chapter by row index. Prepending the
  // synthetic rows before it finishes can select the first clone instead.
  await book.locator('iframe.preview[data-ready="true"]').waitFor();
  const stack = book.locator('.chapter-rows');
  // Extend the fixture on both sides of the active chapter.
  await stack.evaluate((list) => {
    const other = list.lastElementChild;
    for (let i = 0; i < 40; i++) {
      list.prepend(other.cloneNode(true));
      list.append(other.cloneNode(true));
    }
  });
  const range = () => stack.evaluate((list) => {
    const step = list.firstElementChild.offsetHeight;
    return { first: list.scrollTop / step, count: list.clientHeight / step, step };
  });
  let previous = Infinity;
  for (const height of [800, 480]) {
    await book.setViewportSize({ width: 1080, height });
    await book.waitForFunction(() => {
      const list = document.querySelector('.chapter-rows');
      return Math.abs(list.querySelector('.selected').offsetTop - list.scrollTop - list.clientHeight / 2) <= 6;
    });
    const compact = await range();
    assert.ok(Number.isInteger(compact.count) && compact.count > 0 && compact.count < previous);
    previous = compact.count;
    await openChapters(book);
    const expanded = await range();
    assert.equal(compact.step, 12);
    assert.deepEqual(expanded, { ...compact, step: 30 });
    const stage = await book.locator('.reader-stage').boundingBox();
    const panel = await book.locator('nav.contents').boundingBox();
    const gap = panel.y - stage.y;
    assert.ok(gap >= 20);
    assert.ok(Math.abs(stage.height - panel.height - 2 * gap) < 1);
    if (height === 480 && process.env.READKNIT_SCREENSHOTS) {
      await book.locator('nav.contents').evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished)));
      await screenshot(book, 'long-chapter-list');
    }
    await book.keyboard.press('Escape');
    assert.deepEqual(await range(), compact);
  }
});

test('chapter rail holds the clicked row, scrolls independently and recenters after the pointer leaves', async () => {
  const book = await openHandbook();
  await book.locator('.rail-heading').first().waitFor();
  const viewport = book.viewportSize();
  // Keep the same short reader while leaving space below the wheel target.
  // Headless Chrome 159 drops native scrolling near the bottom of tiny windows.
  await book.setViewportSize({ width: 1080, height: 320 });
  await book.evaluate(() => { document.body.style.height = '196px'; });
  const rows = chaptersOf(book);
  const stack = book.locator('.chapter-rows');
  const top = () => stack.evaluate((list) => list.scrollTop);
  const target = rows.nth(2);
  const before = await target.boundingBox();
  await target.click();
  await book.frameLocator('iframe.preview').locator('.rk-chapter[aria-current] > h1.title_head', { hasText: await target.textContent() }).waitFor();
  assert.equal(await target.getAttribute('aria-current'), 'page');
  assert.equal((await target.boundingBox()).y, before.y);
  await book.mouse.wheel(0, 24);
  await book.waitForFunction(() => document.querySelector('.chapter-rows').scrollTop >= 24);
  assert.equal(await book.frameLocator('iframe.preview').locator('body').evaluate(() => window.scrollY), 0);
  await book.mouse.move(900, 120);
  assert.equal(await top(), 24);
  await target.hover();
  await book.waitForTimeout(600);
  assert.equal(await top(), 24);
  await book.mouse.move(900, 120);
  await book.waitForFunction(() => document.querySelector('.chapter-rows').scrollTop < 24);
  await book.mouse.move(before.x + 10, before.y + 6);
  const paused = await top();
  await book.waitForTimeout(350);
  assert.ok(paused > 12 && paused < 24);
  assert.equal(await top(), paused);
  await stack.evaluate((list) => {
    list.scrollTop = 24;
    list.positions = [];
    list.addEventListener('scroll', () => list.positions.push(list.scrollTop));
  });
  await book.mouse.move(900, 120);
  await book.waitForFunction(() => document.querySelector('.chapter-rows').scrollTop === 12);
  assert.ok(await stack.evaluate((list) => list.positions.some((y) => y > 12 && y < 24)));
  await book.emulateMedia({ reducedMotion: 'reduce' });
  await openChapters(book);
  await rows.nth(3).click();
  assert.equal(await rows.nth(3).getAttribute('aria-current'), 'page');
  assert.equal(await top(), 12);
  await stack.evaluate((list) => { list.positions = []; });
  await book.mouse.move(900, 120);
  await book.waitForFunction(() => document.querySelector('.chapter-rows').scrollTop === 24);
  assert.ok(await stack.evaluate((list) => list.positions.every((y) => y === 12 || y === 24)));
  await book.evaluate(() => { document.body.style.height = ''; });
  await book.setViewportSize(viewport);
});

async function setReadingMode(book, name) {
  await revealTitleBar(book);
  const group = book.getByRole('toolbar', { name: 'Book' }).getByRole('group', { name: 'Reading mode' });
  await group.getByRole('button', { name, exact: true }).click();
  assert.equal(await group.locator('[aria-pressed=true]').getAttribute('aria-label'), name);
}

test('single page is the default and stops at both boundaries until the reader navigates', async () => {
  const book = await openHandbook();
  const titles = await chaptersOf(book).allTextContents();
  const mode = book.getByRole('group', { name: 'Reading mode' });
  assert.equal(await mode.locator('[aria-pressed=true]').getAttribute('aria-label'), 'Single page');
  const frame = book.locator('iframe.preview[data-ready=true]');
  const roots = book.frameLocator('iframe.preview').locator('.rk-chapter');
  const title = roots.locator('> h1.title_head');
  await title.filter({ hasText: titles[0] }).waitFor();
  await book.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.chapterRequests = [];
    chrome.runtime.sendMessage = (message, ...args) => {
      if (message.command === 'chapter') window.chapterRequests.push(message.order);
      return send(message, ...args);
    };
  });
  await frame.evaluate(el => el.contentWindow.scrollTo(0, el.contentDocument.body.scrollHeight));
  await frame.hover();
  await book.mouse.wheel(0, 350);
  await book.waitForFunction(() => document.querySelector('.read-track').ariaValueNow === '20');
  await book.locator('.book-row.selected .reading-ring[aria-valuenow="20"]').waitFor({ state: 'attached' });
  assert.equal(await book.locator('.pager-percent').textContent(), '20%');
  assert.deepEqual(await book.evaluate(() => window.chapterRequests), []);
  await book.getByRole('button', { name: 'Next chapter', exact: true }).click();
  await title.filter({ hasText: titles[1] }).waitFor();
  await frame.hover();
  await book.mouse.wheel(0, -300);
  await book.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await roots.count(), 1);
  assert.equal(await title.textContent(), titles[1]);
  assert.equal(await book.evaluate(() => window.chapterRequests.length), 1);
  await frame.evaluate(el => el.contentWindow.focus());
  await book.keyboard.press('Meta+ArrowLeft');
  await title.filter({ hasText: titles[0] }).waitFor();
  assert.equal(await roots.count(), 1);
});

test('switching reading modes preserves the active chapter and position and survives reload', async () => {
  const book = await openHandbook();
  const frame = book.locator('iframe.preview[data-ready=true]');
  const roots = book.frameLocator('iframe.preview').locator('.rk-chapter');
  const mode = book.getByRole('group', { name: 'Reading mode' });
  await setReadingMode(book, 'Continuous');
  await book.reload();
  await frame.waitFor();
  assert.equal(await mode.locator('[aria-pressed=true]').getAttribute('aria-label'), 'Continuous');
  await frame.evaluate(el => el.contentWindow.scrollTo(0, el.contentDocument.body.scrollHeight));
  await roots.nth(1).evaluate(root => {
    const view = root.ownerDocument.defaultView;
    view.scrollBy(0, root.getBoundingClientRect().top + 120);
  });
  await book.locator('.pager-position strong', { hasText: '2' }).waitFor();
  const active = await roots.nth(1).elementHandle();
  const top = () => active.evaluate(root => root.getBoundingClientRect().top);
  const before = await top();
  await setReadingMode(book, 'Single page');
  assert.equal(await roots.count(), 1);
  assert.ok(await active.evaluate(root => root.isConnected));
  assert.ok(Math.abs(await top() - before) < 2);
  await setReadingMode(book, 'Continuous');
  await roots.nth(1).waitFor();
  assert.ok(Math.abs(await top() - before) < 2);
  await setReadingMode(book, 'Single page');
  await book.reload();
  await frame.waitFor();
  assert.equal(await mode.locator('[aria-pressed=true]').getAttribute('aria-label'), 'Single page');
  assert.equal(await roots.count(), 1);
});

test('reading mode is shared across books, including open tabs', async () => {
  const handbook = await openHandbook();
  await setReadingMode(handbook, 'Continuous');
  const sampleId = await handbook.evaluate(async () => (await import('./messages.js')).engine('sample'));
  const sample = await openBookWithId(sampleId);
  const selected = page => page.getByRole('group', { name: 'Reading mode' }).locator('[aria-pressed=true]');
  assert.equal(await selected(sample).getAttribute('aria-label'), 'Continuous');
  await setReadingMode(sample, 'Single page');
  await handbook.getByRole('button', { name: 'Single page', pressed: true }).waitFor({ state: 'attached' });
});

test('Command shows shortcuts in the reader and sidebar and navigates library history', async () => {
  const book = await openHandbook();
  const page = book.locator('iframe.preview');
  const labels = () => book.locator('[data-shortcut]').evaluateAll(buttons =>
    buttons.map(el => getComputedStyle(el, '::after').content).sort());
  for (const theme of ['light', 'dusk']) {
    await book.evaluate(theme => localStorage.setItem('readingTools', JSON.stringify({ theme })), theme);
    await book.reload();
    await book.locator('iframe.preview[data-ready=true]').waitFor();
    await book.waitForFunction(theme => document.documentElement.dataset.readingTheme === theme, theme);
    await page.evaluate(el => el.contentWindow.focus());
    await book.keyboard.down('Meta');
    assert.deepEqual(await labels(), ['"⌘["', '"⌘]"', '"⌘←"', '"⌘→"']);
    assert.ok((await book.locator('.book-header').boundingBox()).y >= 0);
    await screenshot(book, 'library-shortcuts-' + theme);
    assert.equal(await book.locator('.quick-key').evaluate(el => getComputedStyle(el).backgroundColor),
      await book.locator('[data-shortcut]:enabled').first().evaluate(el => getComputedStyle(el, '::after').backgroundColor));
    assert.ok(await book.locator('[data-shortcut]').evaluateAll(buttons => buttons.every(button => {
      const label = getComputedStyle(button, '::after');
      return parseFloat(label.fontSize) >= 14 && label.position === 'static' &&
        button.scrollWidth <= button.clientWidth && button.scrollHeight <= button.clientHeight &&
        !button.querySelector('svg').getClientRects().length;
    })));
    await book.keyboard.up('Meta');
    assert.deepEqual(await labels(), Array(4).fill('none'));
  }
  await book.locator('.book-row.selected').focus();
  const start = book.url();
  await book.keyboard.press('Meta+ArrowRight');
  await book.waitForURL(url => url.href !== start);
  const next = book.url();
  await book.keyboard.press('Meta+[');
  await book.waitForURL(start);
  await book.keyboard.press('Meta+]');
  await book.waitForURL(next);
});

test('floating chapter controls show title-only tooltips, fade and support keyboard navigation', async () => {
  const book = await openHandbook();
  await setReadingMode(book, 'Continuous');
  const titles = await chaptersOf(book).allTextContents();
  const pager = book.locator('.chapter-pager');
  const prev = pager.getByRole('button', { name: 'Previous chapter' });
  const next = pager.getByRole('button', { name: 'Next chapter' });
  const checkHint = async (button, text) => {
    const hint = button.locator('.pager-hint');
    await hint.waitFor();
    assert.equal(await hint.textContent(), text);
    const controls = await pager.boundingBox();
    const arrow = await button.boundingBox();
    const box = await hint.boundingBox();
    const center = rect => rect.x + rect.width / 2;
    assert.ok(Math.abs(center(box) - center(arrow)) < 1);
    assert.ok(Math.abs(controls.y - (box.y + box.height) - 12) < 1);
    const reader = await book.locator('.reader-stage').boundingBox();
    assert.ok(box.x >= reader.x && box.x + box.width <= reader.x + reader.width);
    assert.ok(box.y + box.height <= reader.y + reader.height);
    assert.ok(await hint.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await hint.locator('kbd').count(), 0);
    assert.equal(await button.getAttribute('aria-keyshortcuts'), button === prev ? 'Meta+ArrowLeft' : 'Meta+ArrowRight');
  };
  const title = book.frameLocator('iframe.preview').locator('.rk-chapter[aria-current] > h1.title_head');
  const opacity = value => book.waitForFunction(expected =>
    Number(getComputedStyle(document.querySelector('.pager-controls')).opacity) === expected, value);
  await title.filter({ hasText: titles[0] }).waitFor();
  assert.ok(await prev.isDisabled());
  await book.mouse.move(670, 350);
  await opacity(.42);
  await book.waitForFunction(() => {
    const controls = document.querySelector('.pager-controls');
    const alpha = Number(getComputedStyle(controls).opacity);
    return !controls.parentElement.classList.contains('visible') && alpha > .05 && alpha < .38;
  });
  await opacity(0);
  const frame = book.locator('iframe.preview');
  await frame.evaluate(el => el.contentWindow.scrollBy(0, 120));
  await opacity(.42);
  await next.hover();
  await opacity(1);
  await checkHint(next, titles[1]);
  await frame.evaluate(el => {
    el.original = el.contentDocument;
    el.positions = new Set();
    el.contentWindow.addEventListener('scroll', () => el.positions.add(el.contentWindow.scrollY));
  });
  await next.click();
  await title.filter({ hasText: titles[1] }).waitFor();
  assert.equal(await next.locator('.destination').textContent(), titles[2]);
  await book.waitForFunction(() => Math.abs(document.querySelector('iframe.preview').contentDocument
    .querySelector('.rk-chapter[aria-current]').getBoundingClientRect().top) < 2);
  assert.ok(await frame.evaluate(el => el.original === el.contentDocument && el.positions.size > 1));
  await book.mouse.move(670, 350);
  await prev.focus();
  await book.keyboard.press('Tab');
  await book.keyboard.press('Shift+Tab');
  await checkHint(prev, titles[0]);
  await book.setViewportSize({ width: 400, height: 700 });
  const longTitle = titles[0].repeat(12);
  await prev.locator('.destination').evaluate((el, text) => { el.textContent = text; }, longTitle);
  await checkHint(prev, longTitle);
  await book.setViewportSize({ width: 320, height: 700 });
  await checkHint(prev, longTitle);
  await book.keyboard.press('Tab');
  await checkHint(next, titles[2]);
  await book.setViewportSize({ width: 400, height: 700 });
  await book.keyboard.press('Meta+ArrowLeft');
  await title.filter({ hasText: titles[0] }).waitFor();
  await book.waitForFunction(() => document.querySelector('iframe.preview').contentWindow.scrollY === 0);
  await book.emulateMedia({ reducedMotion: 'reduce' });
  for (let i = 1; i < titles.length; i++) {
    await frame.evaluate(el => el.contentWindow.focus());
    await book.keyboard.press('Meta+ArrowRight');
    await title.filter({ hasText: titles[i] }).waitFor();
  }
  assert.ok(await next.isDisabled());
  assert.equal(await pager.locator('.pager-position').textContent(), titles.length + '/' + titles.length);
  assert.equal(await pager.locator('.pager-controls').evaluate(el => getComputedStyle(el).transitionDuration), '0s');
});

async function openSpeechChapter(book, reducedMotion) {
  await book.emulateMedia({ reducedMotion });
  await book.setViewportSize({ width: 900, height: 440 });
  await setReadingMode(book, 'Single page');
  const frame = book.locator('iframe.preview[data-ready=true]');
  await frame.evaluate(el => {
    const chapter = el.contentDocument.querySelector('.rk-chapter');
    chapter.replaceChildren(...Array.from({ length: 20 }, (_, index) => {
      const paragraph = el.contentDocument.createElement('p');
      paragraph.textContent = `Paragraph ${index}.`;
      paragraph.style.height = '130px';
      return paragraph;
    }));
  });
  await book.getByRole('button', { name: 'Speak', exact: true }).click();
  await book.frameLocator('iframe.preview').locator('.readknit-speaking').waitFor();
  await frame.hover();
  return frame;
}

test('Speak releases an in-progress auto-scroll on the first wheel input', async () => {
  const book = await openHandbook();
  await book.evaluate(fakeVoices);
  const frame = await openSpeechChapter(book, 'no-preference');
  await frame.evaluate(el => {
    const view = el.contentWindow;
    view.addEventListener('wheel', () => { el.start = view.scrollY; }, { once: true, capture: true });
  });
  await book.evaluate(() => {
    for (let i = 0; i < 4; i++) window.finishSaying();
  });
  await book.waitForFunction(() => document.querySelector('iframe.preview').contentWindow.scrollY > 0);
  for (let i = 1; i <= 6; i++) {
    await book.mouse.wheel(0, 40);
    await book.evaluate(() => window.finishSaying());
    await book.waitForFunction(n => {
      const el = document.querySelector('iframe.preview');
      return Math.abs(el.contentWindow.scrollY - el.start - 40 * n) <= 1;
    }, i, { timeout: 1500 });
  }
  await delay(500);
  assert.equal(await frame.evaluate(el => el.contentWindow.scrollY - el.start), 240);
});

test('Speak yields to manual scrolling and follows again when the reader returns', async () => {
  const book = await openHandbook();
  await book.evaluate(fakeVoices);
  const frame = await openSpeechChapter(book, 'reduce');
  const position = () => frame.evaluate(el => el.contentWindow.scrollY);
  const highlight = book.frameLocator('iframe.preview').locator('.readknit-speaking');
  await book.mouse.wheel(0, 1600);
  await waitUntil(async () => await position() > 1000, 'reader scrolled away');
  const away = await position();
  const first = await highlight.textContent();
  await delay(500);
  await book.evaluate(() => window.finishSaying());
  assert.notEqual(await highlight.textContent(), first);
  assert.equal(await position(), away);
  const count = await book.evaluate(() => window.spoken.length);
  await highlight.evaluate(el => el.scrollIntoView({ block: 'center' }));
  assert.ok(await position() < away);
  assert.equal(await book.evaluate(() => window.spoken.length), count);

  // Following resumes as playback advances past the bottom edge.
  await delay(500);
  const back = await position();
  for (let i = 0; i < 4; i++) {
    await book.evaluate(() => window.finishSaying());
  }
  assert.ok(await position() > back);
  await frame.evaluate(el => el.contentWindow.scrollTo(0, 0));
  await waitUntil(async () => await position() === 0, 'reader scrolled back to the top');
  // Finishing the chapter while away must not navigate the reader.
  await book.evaluate(() => {
    for (let i = 0; i < 20 && window.isSaying(); i++) window.finishSaying();
  });
  assert.equal(await position(), 0);
  assert.equal(await highlight.textContent(), 'Paragraph 19.');
  assert.equal(await book.evaluate(() => window.isSaying()), false);
  await revealTitleBar(book);
  await book.getByRole('button', { name: 'Stop speaking' }).click();
});

test('Continuous scrolling keeps a pending Speak request on the new chapter', async () => {
  const book = await openHandbook();
  await book.evaluate(fakeVoices, true);
  await setReadingMode(book, 'Continuous');
  await book.getByRole('button', { name: 'Speak', exact: true }).click();
  await book.getByText('No local voices available in Chrome').waitFor();
  await book.keyboard.press('Meta+ArrowRight');
  const title = book.frameLocator('iframe.preview').locator('.rk-chapter[aria-current] > .title_head');
  const next = await chaptersOf(book).nth(1).textContent();
  await title.filter({ hasText: next }).waitFor({ timeout: 3000 });
  await book.evaluate(() => window.naturalVoicesOn());
  await book.waitForFunction(() => window.isSaying(), null, { timeout: 3000 });
  assert.deepEqual(await book.evaluate(() => window.spoken.map(item => item.text)), [next]);
});

test('Continuous scrolling crosses chapters while Speak is playing or paused', async () => {
  const book = await openHandbook();
  await book.evaluate(fakeVoices);
  await setReadingMode(book, 'Continuous');
  const button = name => book.getByRole('button', { name, exact: true });
  const frame = book.locator('iframe.preview[data-ready=true]');
  const chapters = book.frameLocator('iframe.preview').locator('.rk-chapter');
  const waitForHighlight = index => chapters.nth(index).locator('.readknit-speaking').waitFor({ timeout: 3000 });
  await button('Speak').click();
  await waitForHighlight(0);
  await frame.evaluate(el => {
    el.original = el.contentDocument;
    el.contentWindow.scrollTo(0, el.contentDocument.body.scrollHeight);
  });
  const next = chapters.nth(1).locator('.title_head');
  await next.waitFor({ timeout: 3000 });
  await next.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await frame.hover();
  await book.mouse.wheel(0, 310);
  await waitForHighlight(1);
  assert.equal(await book.locator('.pager-position strong').textContent(), '2');
  assert.equal(await book.evaluate(() => window.isSaying()), true);
  await revealTitleBar(book);
  await button('Pause').click();
  const count = await book.evaluate(() => window.spoken.length);
  await frame.hover();
  await book.mouse.wheel(0, -310);
  await waitForHighlight(0);
  assert.equal(await book.locator('.pager-position strong').textContent(), '1');
  assert.equal(await book.evaluate(() => window.spoken.length), count);
  await revealTitleBar(book);
  await button('Read aloud').click();
  await book.evaluate(() => {
    while (window.isSaying() && document.querySelector('.pager-position strong').textContent === '1') {
      window.finishSaying();
    }
  });
  await waitForHighlight(1);
  assert.equal(await book.evaluate(() => window.spoken.at(-1).text), await next.textContent());
  assert.ok(await frame.evaluate(el => el.original === el.contentDocument));
  await revealTitleBar(book);
  await button('Stop speaking').click();
  assert.equal(await chapters.locator('.readknit-speaking').count(), 0);
});

test('scrolling across a chapter break keeps both chapters in the same document', async () => {
  const book = await openHandbook();
  await setReadingMode(book, 'Continuous');
  const frame = book.locator('iframe.preview[data-ready="true"]');
  const first = await frame.getAttribute('data-chapter');
  const doc = book.frameLocator('iframe.preview');
  const headings = doc.locator('.rk-chapter > .title_head');
  const titles = await chaptersOf(book).allTextContents();
  await frame.evaluate(el => {
    el.original = el.contentDocument;
    el.contentWindow.scrollTo(0, el.contentDocument.body.scrollHeight);
  });
  await headings.nth(1).waitFor();
  assert.equal(await headings.nth(1).textContent(), titles[1]);
  await headings.nth(1).evaluate(el => el.scrollIntoView({ block: 'center' }));
  const previous = doc.locator('.rk-chapter').first().locator('p').last();
  const bounds = await frame.boundingBox();
  assert.ok((await previous.boundingBox()).y >= bounds.y);
  assert.ok((await headings.nth(1).boundingBox()).y < bounds.y + bounds.height);
  assert.equal(await frame.getAttribute('data-chapter'), first);
  await frame.hover();
  await book.mouse.wheel(0, 310);
  await chaptersOf(book).nth(1).and(book.locator('[aria-current="page"]')).waitFor();
  assert.equal(await book.locator('.pager-position strong').textContent(), '2');
  assert.ok(await frame.evaluate(el => el.original === el.contentDocument));
  await book.mouse.wheel(0, -310);
  await chaptersOf(book).first().and(book.locator('[aria-current="page"]')).waitFor();
  assert.equal(await book.locator('.pager-position strong').textContent(), '1');
  assert.ok(await frame.evaluate(el => el.original === el.contentDocument));
});

test('scrolling up from a directly opened chapter reveals its predecessor without moving the text twice', async () => {
  const book = await openHandbook();
  await setReadingMode(book, 'Continuous');
  const chapters = chaptersOf(book);
  const titles = await chapters.allTextContents();
  await openChapters(book);
  await chapters.nth(2).click();
  const frame = book.locator('iframe.preview');
  const heading = book.frameLocator('iframe.preview').locator('h1.title_head', { hasText: titles[2] });
  await heading.waitFor();
  await frame.hover();
  const before = (await heading.boundingBox()).y;
  await book.mouse.wheel(0, -280);
  await chapters.nth(1).and(book.locator('[aria-current="page"]')).waitFor();
  assert.ok(Math.abs((await heading.boundingBox()).y - before - 280) < 2);
  await book.mouse.wheel(0, 280);
  await chapters.nth(2).and(book.locator('[aria-current="page"]')).waitFor();
  assert.ok(Math.abs((await heading.boundingBox()).y - before) < 2);
});

test('nested headings preview offline, collapse independently and restore the previous reading position', async () => {
  const book = await openHandbook();
  await book.emulateMedia({ colorScheme: 'dark' });
  const preview = book.frameLocator('iframe.preview');
  const body = preview.locator('body');
  const rail = book.locator('nav.contents');
  await book.setViewportSize({ width: 1080, height: 640 });
  const moving = rail.locator('.rail-heading', { hasText: 'Moving a Tally' });
  await moving.waitFor();
  assert.ok(await moving.evaluate(row => row.classList.contains('deep')));
  await moving.click();
  await moving.and(rail.locator('[aria-current="location"]')).waitFor({ timeout: 3000 });
  await openChapters(book);
  const expand = rail.getByRole('button', { name: /Expand .*Counting and Borrowing/ });
  await expand.click();
  await rail.getByRole('button', { name: /Collapse .*Counting and Borrowing/ }).click();
  await expand.waitFor();
  const adjacent = rail.locator('.rail-heading', { hasText: 'Scope and Dropping' });
  await adjacent.hover();
  const highlights = await rail.locator('.rail-heading:is([aria-current], :hover)').evaluateAll(rows =>
    rows.map(row => {
      const style = getComputedStyle(row, '::after');
      return { height: parseFloat(style.height), color: style.backgroundColor };
    }));
  assert.equal(highlights.length, 2);
  assert.ok(highlights.every(mark => mark.height === 26));
  assert.notEqual(highlights[0].color, highlights[1].color);
  await screenshot(book, 'adjacent-headings');
  await book.keyboard.press('Escape');
  await body.evaluate(() => scrollTo(0, 123));
  const position = () => body.evaluate(() => scrollY);
  const before = await position();
  assert.ok(before > 0);
  const chapter = chaptersOf(book).filter({ hasText: 'Counting and Borrowing' });
  const hint = rail.locator('.chapter-hint');
  await chapter.hover();
  await hint.waitFor({ state: 'visible' });
  await book.waitForFunction(() => document.querySelector('.chapter-hint')?.classList.contains('previewable'));
  await hint.click();
  const destination = hint.getByRole('button', { name: 'Two Writers at Once', exact: true });
  await destination.waitFor({ timeout: 3000 });
  assert.equal(await position(), before);
  assert.match(await preview.locator('.rk-chapter[aria-current] > h1.title_head').textContent(), /What Is a Tally/);
  await screenshot(book, 'headings');
  await hint.getByRole('button', { name: 'Collapse The Borrow Rules' }).click();
  assert.ok(await destination.isHidden());
  await hint.getByRole('button', { name: 'Expand The Borrow Rules' }).click();
  await destination.click();
  await preview.locator('.rk-chapter[aria-current] > h1.title_head', { hasText: 'Counting and Borrowing' }).waitFor();
  await rail.locator('.rail-heading[aria-current="location"]', { hasText: 'Two Writers at Once' }).waitFor({ timeout: 3000 });
  assert.ok(await position() > 0);
  await book.goBack();
  await preview.locator('.rk-chapter[aria-current] > h1.title_head', { hasText: 'What Is a Tally' }).waitFor();
  assert.equal(await position(), before);
  await openChapters(book);
  await rail.getByRole('button', { name: 'Collapse The Counting Rules' }).click({ timeout: 3000 });
  assert.equal(await moving.count(), 0);
  await rail.getByRole('button', { name: 'Expand The Counting Rules' }).click();
  await moving.waitFor();
  await rail.getByRole('button', { name: /Collapse .*What Is a Tally/ }).click();
  assert.equal(await moving.count(), 0);
  await book.close();
});

test('chapter rail previews and unfolds titles, navigates and closes while the reader tracks scroll progress', async () => {
  const book = await openHandbook();
  const preview = book.frameLocator('iframe.preview');
  await preview.locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  const button = book.getByRole('button', { name: 'Chapters', exact: true });
  const contents = book.getByRole('navigation', { name: 'Table of Contents', exact: true });
  const rows = chaptersOf(book);
  const titles = await rows.allTextContents();
  assert.equal(titles.length, 5);
  assert.equal(await rows.first().getAttribute('aria-current'), 'page');
  assert.equal(await book.locator('.chapter-foot').count(), 0);
  const hint = contents.locator('.chapter-hint');
  await book.mouse.move(0, 0);
  await rows.nth(2).hover();
  await hint.waitFor();
  assert.equal(await hint.textContent(), titles[2]);
  await book.waitForFunction(() => getComputedStyle(document.querySelectorAll('button.chapter')[2], '::before').width === '48px');
  const marks = await rows.evaluateAll((all) => all.map((row) => {
    const style = getComputedStyle(row, '::before');
    return { width: parseFloat(style.width), opacity: style.opacity };
  }));
  assert.equal(marks[0].opacity, '1');
  assert.ok(marks[0].width < marks[1].width && marks[1].width < marks[2].width);
  const before = await contents.locator('.chapter-rows').boundingBox();
  const compactWidth = (await rows.nth(2).boundingBox()).width;
  await button.click();
  await hint.waitFor({ state: 'hidden' });
  assert.equal(await button.getAttribute('aria-expanded'), 'true');
  await book.waitForFunction(() => getComputedStyle(document.querySelector('.chapter .rail-title')).opacity === '1');
  const after = await rows.nth(2).boundingBox();
  const panel = await contents.boundingBox();
  assert.equal(panel.y + panel.height / 2, before.y + before.height / 2);
  assert.ok(after.width > compactWidth);
  await screenshot(book, 'chapters');
  await book.keyboard.press('End');
  await book.setViewportSize({ width: 680, height: 210 });
  await book.waitForFunction(() => {
    const list = document.querySelector('.chapter-rows');
    return list.scrollTop > 0 && document.activeElement.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom;
  });
  assert.ok(await rows.last().evaluate((row) => row.matches(':focus')));
  assert.ok(await rows.evaluateAll((all) => all.every((row) => row.scrollHeight <= row.clientHeight)));
  await book.setViewportSize({ width: 1280, height: 800 });
  assert.equal(await book.getByRole('progressbar', { name: 'Book reading progress' }).getAttribute('aria-valuenow'), '0');
  await preview.locator('body').evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await book.waitForFunction(() => document.querySelector('.read-track').getAttribute('aria-valuenow') === '20');
  await preview.locator('body').evaluate(() => scrollTo(0, 0));
  await rows.nth(2).evaluate(row => {
    row.click();
    const rail = row.closest('nav');
    const exit = rail.getAnimations().find(animation => animation.effect.getKeyframes().at(-1).opacity === '0');
    if (!exit) throw new Error('Expected the chapter list to fade out');
    exit.pause();
  });
  await preview.locator('.rk-chapter[aria-current] > h1.title_head', { hasText: titles[2] }).waitFor();
  assert.equal(await button.getAttribute('aria-expanded'), 'true');
  await contents.evaluate(rail => rail.getAnimations().forEach(animation => animation.finish()));
  await contents.locator('.chapters-button[aria-expanded=false]').waitFor();
  assert.equal(await rows.nth(2).getAttribute('aria-current'), 'page');
  await button.click();
  await book.keyboard.press('ArrowDown');
  assert.ok(await contents.locator('.chapter.selected + .rail-toggle + .rail-heading').evaluate(row => row.matches(':focus')));
  await book.keyboard.press('Escape');
  assert.equal(await button.getAttribute('aria-expanded'), 'false');
  await button.click();
  await preview.locator('p').first().click();
  assert.equal(await button.getAttribute('aria-expanded'), 'false');
  await book.emulateMedia({ reducedMotion: 'reduce' });
  await rows.first().click();
  await preview.locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  assert.equal(await rows.first().getAttribute('aria-current'), 'page');
  assert.equal(await rows.first().evaluate((row) => getComputedStyle(row, '::before').transitionDuration), '0s');
  await book.emulateMedia({ reducedMotion: null });
});

// Chrome numbers repeat downloads before the final extension.
function originalName(path) {
  return basename(path).replace(/ \(\d+\)(?=\.[^.]+$)/, '');
}

async function downloadsSince(book, started, named) {
  const message = book.locator('.task-lines p.ok', { hasText: named });
  const failed = book.locator('.task-lines p.error', { hasText: /Couldn't export|Couldn't save/ });
  // A prior export with the same name may still be visible while options save.
  const items = await waitUntil(async () => {
    const found = await book.evaluate(after => chrome.downloads.search({ startedAfter: after, state: 'complete' }), started);
    if (found.length) return found;
    if (await failed.count()) assert.fail(await failed.first().textContent());
  }, `a completed download since ${started} for ${named}`);
  await message.waitFor();
  const path = (await message.locator('.task-says').textContent()).replace('Saved to Downloads: ', '');
  for (const item of items) {
    if (/\.zip$/i.test(path)) {
      assert.match(item.filename, /\.zip$/i);
      assert.equal(item.mime, 'application/zip');
    }
    assert.equal(item.filename, join(profile, 'playwright-artifacts', path));
    assert.ok(existsSync(item.filename), item.filename);
  }
  return { path, items };
}

async function exported(book, named) {
  return exportedFrom(await exportOptions(book), named);
}

async function exportOptions(book) {
  await book.locator('#sidebar .book-row.selected').hover();
  await book.locator('#sidebar .book-row.selected').click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Export Selection' }).click();
  const sheet = book.locator('dialog.export-sheet');
  await sheet.getByRole('checkbox', { name: 'Select All', exact: true }).waitFor();
  return sheet;
}

async function exportedFrom(sheet, named) {
  const started = new Date().toISOString();
  await sheet.locator('.sheet-actions button.primary').click();
  return downloadsSince(sheet.page(), started, named);
}

test('Both recovers a lost duplicate lookup reply after closing the popup', async () => {
  const url = base + '/book/toc.html?lost-lookup';
  await seedPage(url);
  const tab = await tabShowing(url);
  const page = await libraryPage();
  const popup = await popupOver(tab);
  await popup.getByRole('button', { name: 'Both', exact: true }).click();
  await popup.locator('.popup-formats').getByLabel(/^EPUB/).waitFor();
  const apply = await thisPageAlone(popup);
  const worker = context.serviceWorkers()[0];
  await worker.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async message => {
      const result = await send(message);
      if (message.command !== 'submitPages' || self.lost) return result;
      self.lost = true;
      return new Promise(() => {});
    };
  });
  await apply.click();
  await popup.close();
  const again = await popupOver(tab);
  const dialog = again.locator('dialog.duplicate');
  await dialog.waitFor({ timeout: 8000 });
  assert.equal(await worker.evaluate(() => self.lost), true);
  assert.deepEqual(await page.evaluate(() => chrome.downloads.search({})), []);
  await dialog.getByRole('button', { name: 'Create new' }).click();
  await again.getByText(/Saved to Downloads: .*\.epub/).waitFor({ timeout: 8000 });
  assert.equal(await page.evaluate(async () => (await chrome.downloads.search({})).length), 1);
  assert.equal(await page.evaluate(async () => (await (await import('./messages.js')).engine('state')).books.length), 2);
});

test('closing the popup during an export setup error keeps the reason visible and permits retry', async () => {
  const tab = await tabShowing(base + '/book/toc.html?setup-error');
  const page = await libraryPage();
  const popup = await popupOver(tab);
  await popup.getByRole('button', { name: 'Download As', exact: true }).click();
  await popup.locator('.popup-formats').getByLabel(/^EPUB/).waitFor();
  const apply = await thisPageAlone(popup);
  await page.evaluate(() => chrome.storage.local.set({ pluginsOff: ['epub'] }));
  await apply.click();
  await popup.close();
  const again = await popupOver(tab);
  await again.locator('.fetch-item p.error', { hasText: 'Export formats changed' }).waitFor({ timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => chrome.downloads.search({})), []);
  await page.evaluate(() => chrome.storage.local.remove('pluginsOff'));
  await again.getByRole('button', { name: 'Download As', exact: true }).click();
  await again.locator('.popup-formats').getByLabel(/^EPUB/).waitFor();
  const retry = await started(again, await thisPageAlone(again));
  await retry.getByText(/Saved to Downloads: .*\.epub/).waitFor({ timeout: 8000 });
  assert.equal(await page.evaluate(async () => (await chrome.downloads.search({})).length), 1);
});

test('library and popup recover missing download events and save once per export', async () => {
  const page = await openHandbook();
  const worker = context.serviceWorkers()[0];
  // Keep the actual download, suppress only its notification and return
  // the initial in-progress snapshot even on very fast filesystems.
  await worker.evaluate(() => {
    const api = chrome.downloads;
    const search = api.search.bind(api);
    const seen = new Set();
    api.onChanged.addListener = () => {};
    api.search = async query => {
      if (query.id != null && !seen.has(query.id)) {
        seen.add(query.id);
        return [{ id: query.id, state: 'in_progress', bytesReceived: 0 }];
      }
      return search(query);
    };
    self.observed = seen;
  });
  const files = () => page.evaluate(() => chrome.downloads.search({}));
  for (let count = 1; count <= 2; count++) {
    const sheet = await exportOptions(page);
    await sheet.getByRole('button', { name: 'Export EPUB' }).click();
    const saved = page.locator('.task-lines p.ok', { hasText: 'Saved to Downloads' });
    await saved.waitFor({ timeout: 8000 });
    if (count === 1) await screenshot(page, 'export-saved-1280');
    assert.equal((await files()).length, count);
    await saved.getByRole('button', { name: 'Dismiss' }).click();
  }
  const tab = await tabShowing(base + '/book/toc.html?reconcile');
  const popup = await popupOver(tab);
  await popup.getByRole('button', { name: 'Download As', exact: true }).click();
  await popup.locator('.popup-formats').getByLabel(/^EPUB/).waitFor();
  const task = await started(popup, await thisPageAlone(popup));
  await task.getByText(/Saved to Downloads: .*\.epub/).waitFor({ timeout: 8000 });
  assert.equal(await worker.evaluate(() => self.observed.size), 3);
  const items = await files();
  assert.equal(items.length, 3);
  for (const item of items) {
    assert.equal(item.state, 'complete');
    assert.ok(unzipped(readFileSync(item.filename)).has('META-INF/container.xml'));
  }
});

async function checkExportNotice(line) {
  const title = await line.locator('.task-name').boundingBox();
  const message = line.locator('.task-says');
  const box = await message.boundingBox();
  if (line.page().viewportSize().width === 400) {
    assert.ok(box.y >= title.y + title.height && Math.abs(title.x - box.x) < 1);
  } else {
    assert.ok(box.x >= title.x + title.width + 6 && Math.abs(title.y - box.y) < 1,
      'The title and the first line of the status must align on desktop');
  }
  assert.ok(await message.evaluate(el => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.left + 2, box.top + 2));
  }), 'Export message is covered');
  assert.ok(await message.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
    'Export message is clipped');
  const dismiss = await line.getByRole('button', { name: 'Dismiss' }).boundingBox();
  assert.ok(dismiss.x >= title.x + title.width && dismiss.x + dismiss.width <= line.page().viewportSize().width);
}

test('download timeouts explain a pending save in the library and lost progress in the popup', async () => {
  const page = await libraryPage();
  // Stay on the Library landing page, which has no reader toolbar dividers.
  await page.locator('body.ready').waitFor();
  await page.evaluate(async () => (await import('./messages.js')).engine('sample'));
  await page.reload();
  await page.locator('section.settings > h1').waitFor({ timeout: 5000 });
  const worker = context.serviceWorkers()[0];
  await worker.evaluate(() => {
    // Accelerate only the download deadlines in the background worker.
    const schedule = self.setTimeout.bind(self);
    self.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 120_000 ? 100 : ms, ...args);
    let first = true;
    chrome.downloads.download = async () => {
      if (!first) return 42;
      first = false;
      return new Promise(() => {});
    };
    chrome.downloads.search = async () => [{ state: 'in_progress', bytesReceived: 0 }];
    chrome.downloads.cancel = async id => { self.canceled = id; };
  });
  await page.locator('#sidebar .book-row').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Export Selection' }).click();
  await page.locator('dialog.export-sheet').getByRole('button', { name: 'Export EPUB' }).click();
  const error = page.locator('.task-lines p.error', { hasText: /Download timed out after 2 minutes.*Save As/ });
  await error.waitFor({ timeout: 5000 });
  for (const width of [1280, 400]) {
    await page.setViewportSize({ width, height: 700 });
    if (width === 400) {
      const hide = page.getByRole('button', { name: 'Hide sidebar', exact: true });
      if (await hide.isVisible()) await hide.click();
      await page.locator('#sidebar').waitFor({ state: 'hidden' });
    }
    assert.ok(await page.locator('section.settings > .task-lines').evaluate(el => {
      const style = getComputedStyle(el);
      return parseFloat(style.borderTopWidth) > 0 && parseFloat(style.borderBottomWidth) > 0;
    }), 'The Library status row needs top and bottom dividers');
    await checkExportNotice(error);
    assert.doesNotMatch(await error.innerText(), /Couldn't export: Couldn't save/);
    await screenshot(page, 'download-timeout-' + width);
  }
  const tab = await tabShowing(base + '/book/toc.html?timeout');
  const popup = await popupOver(tab);
  await popup.getByRole('button', { name: 'Download As', exact: true }).click();
  await popup.locator('.popup-formats').getByLabel(/^EPUB/).waitFor();
  await (await thisPageAlone(popup)).click();
  await popup.locator('.fetch-item p.error', { hasText: /Download timed out after 2 minutes without progress/ })
    .waitFor({ timeout: 5000 });
  assert.equal(await worker.evaluate(() => self.canceled), 42);
  assert.deepEqual(await page.evaluate(() => chrome.downloads.search({})), []);
});

test('a lost library export reply does not block reading or duplicate the next download', async () => {
  const page = await openHandbook();
  await page.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async message => {
      const result = await send(message);
      if (message.command !== 'exportBooks' || window.dropped) return result;
      window.dropped = true;
      return new Promise(() => {});
    };
  });
  await (await exportOptions(page)).getByRole('button', { name: 'Export EPUB' }).click();
  await page.waitForFunction(() => window.dropped, null, { timeout: 8000 });
  await page.evaluate(async () => {
    const { engine } = await import('./messages.js');
    engine('state').then(({ books }) => { window.readCount = books.length; });
  });
  await page.waitForFunction(() => window.readCount === 1, null, { timeout: 5000 });
  const saved = page.locator('.task-lines p.ok', { hasText: 'Saved to Downloads' });
  await saved.waitFor({ timeout: 8000 });
  await saved.getByRole('button', { name: 'Dismiss' }).click();
  await (await exportOptions(page)).getByRole('button', { name: 'Export EPUB' }).click();
  await saved.waitFor({ timeout: 8000 });
  assert.equal(await page.evaluate(async () => (await chrome.downloads.search({ state: 'complete' })).length), 2);
});

test('canceling a stalled renderer in the library and Both allows a new export and keeps saved chapters', async () => {
  const page = await openHandbook();
  await page.evaluate(async () => {
    const metadata = { id: 'waiting', name: 'Waiting', version: '1.0.0', description: 'Never completes' };
    const source = 'module.exports = { metadata: ' + JSON.stringify(metadata) + ', render: () => new Promise(() => {}) };';
    const { addPlugin } = await import('./plugins.js');
    await addPlugin(source, metadata);
  });
  const sheet = await exportOptions(page);
  await chooseOnly(sheet, 'Waiting');
  await sheet.locator('.sheet-actions button.primary').click();
  const cancel = page.getByRole('button', { name: 'Cancel export', exact: true });
  await cancel.waitFor({ timeout: 5000 });
  await page.waitForTimeout(500);
  await cancel.click();
  await page.locator('.task-lines p.error', { hasText: 'Export canceled' }).waitFor({ timeout: 5000 });
  const tab = await tabShowing(base + '/book/toc.html?cancel-render');
  const popup = await popupOver(tab);
  await popup.getByRole('button', { name: 'Both', exact: true }).click();
  await popup.locator('.popup-formats').getByRole('checkbox', { name: 'Waiting', exact: true }).check();
  const task = await started(popup, await thisPageAlone(popup));
  await task.getByText('Exporting…', { exact: true }).waitFor({ timeout: 8000 });
  await task.getByRole('button', { name: 'Cancel', exact: true }).click();
  await task.getByRole('button', { name: 'Confirm cancellation' }).click();
  await task.getByText('Saved to library.').waitFor({ timeout: 5000 });
  await task.getByText(/Export canceled/).waitFor();
  await popup.close();
  assert.deepEqual(await page.evaluate(() => chrome.downloads.search({})), []);
  await page.locator('#sidebar .book-row').nth(1).waitFor();
  const chapters = await page.evaluate(async () => {
    const { engine } = await import('./messages.js');
    const { books } = await engine('state');
    return Promise.all(books.map(async ({ id }) => (await engine('outline', { id })).sections.length));
  });
  assert.deepEqual(chapters.sort(), [1, 5]);
  const retry = await exportOptions(page);
  await chooseOnly(retry, 'EPUB (.epub)');
  await exportedFrom(retry, /Saved to Downloads: .*\.epub/);
  assert.equal(await page.evaluate(async () => (await chrome.downloads.search({})).length), 1);
});

test('exports wait for a restarted library and tolerate invisible characters in titles', async () => {
  const page = await libraryPage();
  const files = await page.evaluate(async () => {
    const { engine, askBackground } = await import('./messages.js');
    const { enabledPlugins } = await import('./plugins.js');
    const id = await engine('sample');
    const plugins = (await enabledPlugins()).filter(plugin => plugin.metadata.id === 'epub');
    const book = (await engine('state')).books.find(book => book.id === id);
    const files = [];
    for (const title of ['Coast', 'Co\u00adast', 'Co\u200east', 'Co\u200bast']) {
      await engine('update', { id, details: { ...book, title } });
      await askBackground('stopEngine');
      const saved = await engine('exportBooks', { ids: [id], css: {}, plugins });
      const [item] = await chrome.downloads.search({ id: saved.download });
      files.push(item.filename);
    }
    return files;
  });
  assert.equal(new Set(files).size, 4);
  for (const file of files) {
    assert.doesNotMatch(basename(file), /\p{Cf}/u);
    assert.ok(unzipped(readFileSync(file)).has('META-INF/container.xml'));
  }
});

test('a format disabled while the export dialog is open cannot silently shrink a bundle', async () => {
  const book = await openHandbook();
  const sheet = await exportOptions(book);
  await sheet.getByRole('checkbox', { name: EXPORTER_PLUGINS.markdown, exact: true }).check();
  const other = await tabShowing(`chrome-extension://${id}/library.html`);
  await other.evaluate(() => chrome.storage.local.set({ pluginsOff: ['markdown'] }));
  await sheet.locator('.sheet-actions button.primary').click();
  await book.locator('.task-lines p.error', { hasText: 'Export formats changed' }).waitFor();
  assert.deepEqual(await book.evaluate(() => chrome.downloads.search({})), []);
});

test('Export modal centers over the library, closes on backdrop click, exports a valid EPUB, and bundles all formats into one .zip', async () => {
  const book = await openHandbook();
  const selected = book.locator('#sidebar .book-row.selected');
  assert.equal(await book.locator('.book-toolbar').getByRole('button', { name: /^Export/ }).count(), 0);

  await book.setViewportSize({ width: 1280, height: 560 });
  const startedEpub = new Date().toISOString();
  await book.locator('#sidebar .book-row.selected').hover();
  await selected.click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Export Selection' }).click();
  const sheet = book.locator('dialog.export-sheet');
  await sheet.waitFor();
  const box = await sheet.boundingBox();
  assert.ok(Math.abs(box.x + box.width / 2 - 640) <= 1 && Math.abs(box.y + box.height / 2 - 280) <= 1, JSON.stringify(box));
  assert.deepEqual(await sheet.locator('.export-group-title').allTextContents(), ['Reading', 'Embedding / LLM-Friendly', 'PKB', 'Supported Cloud Docs']);
  assert.equal(new Set(await sheet.locator('section.export-group').evaluateAll((groups) => groups.map((group) => group.getBoundingClientRect().left))).size, 1);
  const last = sheet.getByRole('checkbox', { name: 'Google Docs & Confluence (.html)' });
  await last.scrollIntoViewIfNeeded();
  assert.ok(await last.isVisible());
  assert.ok(await sheet.locator('section.export-group').evaluateAll((groups) => groups.every((group) => group.scrollHeight <= group.clientHeight + 1)));
  await screenshot(book, 'export-dialog');
  await book.setViewportSize({ width: 1280, height: 800 });
  await book.mouse.click(10, 400);
  await sheet.waitFor({ state: 'detached' });
  await book.locator('#sidebar .book-row.selected').hover();
  await selected.click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Export Selection' }).click();
  await sheet.getByRole('button', { name: 'Export EPUB' }).click();
  const epub = await downloadsSince(book, startedEpub, /Saved to Downloads: .*\.epub/);
  assert.equal(epub.items.length, 1);

  const file = join(mkdtempSync(join(tmpdir(), 'readknit-epub-')), 'book.epub');
  copyFileSync(epub.items[0].filename, file);
  execFileSync('epubcheck', [file], { stdio: 'pipe' });

  await book.evaluate(() => {
    window.workingLines = [];
    const lines = document.querySelector('.task-lines');
    new MutationObserver(() => lines.querySelectorAll('p.working .task-says').forEach((line) => window.workingLines.push(line.textContent.trim())))
      .observe(lines, { childList: true, subtree: true });
  });
  await book.locator('#sidebar .book-row.selected').hover();
  await selected.click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Export Selection' }).click();
  assert.ok(await sheet.getByRole('checkbox', { name: 'EPUB (.epub)', exact: true }).isChecked());
  await sheet.getByRole('checkbox', { name: 'Select All', exact: true }).check();
  await screenshot(book, 'export-all-formats');
  const allZip = await exportedFrom(sheet, /Saved to Downloads: .*-all-formats\.zip/);
  assert.equal(allZip.items.length, 1);
  const said = await book.evaluate(() => window.workingLines);
  assert.ok(said.length && said.every((text) => /^Exporting .+…$/.test(text)), said.join(' | '));
  const saved = book.locator('.task-lines p.ok', { hasText: '-all-formats.zip' });
  await saved.getByRole('button', { name: 'Dismiss' }).click();
  await saved.waitFor({ state: 'detached' });
  const zipBytes = readFileSync(allZip.items[0].filename);
  assert.equal(zipBytes[0], 0x50);
  assert.equal(zipBytes[1], 0x4b);
});

test('Embedding Chunks downloads a custom tokenizer to OPFS once and reuses the cache on subsequent exports', async () => {
  const book = await openHandbook();
  const tokUrl = `${base}/tokenizers/tally-wp.json`;

  const settings = await exportOptions(book);
  await chooseOnly(settings, EXPORTER_PLUGINS.chunks);
  await settings.locator('select.candidates').selectOption('__custom__');
  await settings.getByLabel('Custom Hugging Face repository or URL').fill(tokUrl);
  await settings.getByLabel('Max tokens').fill('96');
  await settings.getByLabel('Overlap tokens').fill('12');
  await screenshot(book, 'chunks-settings');
  const first = await exportedFrom(settings, /Saved to Downloads: .*\.chunks(?: \(\d+\))?\.jsonl/);
  assert.equal(timesAsked('/tokenizers/tally-wp.json'), 1);
  assert.equal(first.items.length, 1);
  const records = readFileSync(first.items[0].filename, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.ok(records.length >= 4);
  assert.ok(records.every((c) => c.token_count <= 96 && c.tokenizer === 'tally-wp'));
  assert.ok(records.some((c) => Array.isArray(c.images) && c.images.length > 0 && c.text.includes(c.images[0].alt)));

  const second = await exported(book, /Saved to Downloads: .*\.chunks(?: \(\d+\))?\.jsonl/);
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.notEqual(second.path, first.path);
  assert.ok(existsSync(first.items[0].filename));
  assert.equal(timesAsked('/tokenizers/tally-wp.json'), 1);

  await exportOptions(book);
  await settings.locator('.tokenizer-details').getByText(/Cached in browser storage/).waitFor();
  await settings.getByRole('button', { name: 'Cancel' }).click();
});

test('rejects invalid downloaded or imported tokenizers with parser errors without caching them', async () => {
  const book = await openHandbook();
  const settings = await exportOptions(book);
  await chooseOnly(settings, EXPORTER_PLUGINS.chunks);
  const candidates = settings.locator('select.candidates');
  const offered = await candidates.locator('option').allTextContents();
  await candidates.selectOption('__custom__');
  await settings.getByLabel('Custom Hugging Face repository or URL').fill(`${base}/tokenizers/no-model.json`);
  await settings.getByRole('button', { name: 'Download & Verify' }).click();
  await settings.locator('.export-status.error').getByText('tokenizer.json is missing a `model` object').waitFor();
  assert.equal(timesAsked('/tokenizers/no-model.json'), 1);

  await settings.locator('input[type=file][accept=".json,.tiktoken"]')
    .setInputFiles({ name: 'broken.tiktoken', mimeType: 'text/plain', buffer: Buffer.from('dGFsbHk=\n') });
  await settings.locator('.export-status.error').getByText('Malformed .tiktoken entry on line 1').waitFor();

  assert.deepEqual(await candidates.locator('option').allTextContents(), offered);
  await settings.getByRole('button', { name: 'Cancel' }).click();
});

test('offers offline Approximate fallback when a tokenizer download fails in Export dialog or during export', async () => {
  const book = await openHandbook();
  const gone = `${base}/tokenizers/gone.json`;
  const settings = book.locator('dialog.export-sheet');
  const countingWith = async (address) => {
    await exportOptions(book);
    await chooseOnly(settings, EXPORTER_PLUGINS.chunks);
    await settings.locator('select.candidates').selectOption('__custom__');
    await settings.getByLabel('Custom Hugging Face repository or URL').fill(address);
  };
  await countingWith(gone);
  await settings.getByRole('button', { name: 'Download & Verify' }).click();
  await settings.locator('.export-status.error').getByText('Could not download tokenizer').waitFor();
  await settings.getByRole('button', { name: 'Use Approximate Instead' }).click();
  assert.equal(await settings.locator('select.candidates').inputValue(), 'heuristic');
  await settings.getByRole('button', { name: 'Cancel' }).click();
  await settings.waitFor({ state: 'detached' });

  await countingWith(gone);
  await settings.locator('.sheet-actions button.primary').click();
  const failed = book.locator('.task-lines p.error', { hasText: 'Couldn\'t export: Could not download tokenizer' });
  await failed.waitFor({ timeout: 30_000 });
  const started = new Date().toISOString();
  await failed.getByRole('button', { name: 'Export with Approximate' }).click();
  const approximate = await downloadsSince(book, started, /Saved to Downloads: .*\.chunks(?: \(\d+\))?\.jsonl/);
  const records = readFileSync(approximate.items[0].filename, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(records.length > 0 && records.every((record) => record.tokenizer === 'heuristic'));

  await countingWith(`${base}/tokenizers/tally-wp.json`);
  await exportedFrom(settings, /Saved to Downloads: .*\.chunks(?: \(\d+\))?\.jsonl/);
});

test('clicking outside Settings or per-book dialogs discards unsaved edits while dragging a text selection outside keeps dialogs open', async () => {
  const book = await openHandbook();
  const settingsButton = book.getByRole('button', { name: 'Settings', exact: true });
  const settings = book.locator('dialog.settings-sheet');
  const watching = settings.getByRole('checkbox', { name: 'Check sources for new pages' });
  const sources = async () => {
    await revealTitleBar(book);
    await settingsButton.click();
    await settings.getByRole('tab', { name: 'Content Updates', exact: true }).click();
    return watching.isChecked();
  };
  const watched = await sources();
  const box = await settings.boundingBox();
  for (const [x, y] of [[box.x / 2, 400], [640, box.y / 2], [box.x + box.width + 40, 400]]) {
    await watching.setChecked(!watched);
    await book.mouse.click(x, y);
    await settings.waitFor({ state: 'detached' });
    assert.equal(await sources(), watched);
  }
  const text = await settings.locator('.settings-pane p.meta').first().boundingBox();
  await book.mouse.move(text.x + 4, text.y + 4);
  await book.mouse.down();
  await book.mouse.move(box.x / 2, 400, { steps: 5 });
  await book.mouse.up();
  assert.ok(await settings.isVisible());
  await settings.getByRole('button', { name: 'Cancel' }).click();
  await settings.waitFor({ state: 'detached' });

  const row = book.locator('#sidebar .book-row.selected');
  const sheet = book.locator('dialog.sheet');
  const typed = (field) => [(locator) => locator.fill(field), (locator) => locator.inputValue()];
  const dialogs = [
    ['Details…', sheet.getByLabel('Title', { exact: true }), ...typed('Not Kept')],
    ['Custom CSS…', sheet.getByRole('textbox', { name: 'Custom CSS' }), ...typed('h1 { color: red; }')],
    ['Watch for New Pages…', sheet.getByRole('radio', { name: 'Never', exact: true }), (locator) => locator.check(), (locator) => locator.isChecked()],
  ];
  for (const [item, field, change, read] of dialogs) {
    const open = async () => {
      await row.click({ button: 'right' });
      await book.getByRole('menuitem', { name: item }).click();
      return read(field);
    };
    const was = await open();
    await change(field);
    assert.notEqual(await read(field), was);
    await book.mouse.click(10, 400);
    await sheet.waitFor({ state: 'detached' });
    assert.equal(await open(), was, item);
    await sheet.getByRole('button', { name: 'Cancel' }).click();
    await sheet.waitFor({ state: 'detached' });
  }
});

test('renaming and deleting a book updates the library persistently across reloads', async () => {
  await seedPage(base + '/book/news.html');
  await seedPage(base + '/book/ch04-03-windows.html');
  const book = await openBook('The Window Type');
  const books = await book.locator('#sidebar .book-row').count();
  await book.locator('#sidebar .book-row.selected').click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Details…' }).click();
  await book.getByLabel('Title', { exact: true }).fill('Windows over a Tally');
  await screenshot(book, 'details');
  await book.getByRole('button', { name: 'Save', exact: true }).click();
  await book.locator('#sidebar .book-row.selected', { hasText: 'Windows over a Tally' }).waitFor();
  await book.locator('.book-toolbar .book-name', { hasText: 'Windows over a Tally' }).waitFor();
  book.once('dialog', (dialog) => dialog.accept());
  await book.frameLocator('iframe.preview').locator('p').first().click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Custom CSS…' }).waitFor();
  await screenshot(book, 'preview-menu');
  await book.getByRole('menuitem', { name: 'Delete Selection' }).click();
  await book.waitForFunction((count) => document.querySelectorAll('#sidebar .book-row').length === count, books - 1);
  const titles = await book.locator('#sidebar .book-row').allTextContents();
  await book.reload();
  await book.locator('#sidebar .book-row').nth(books - 2).waitFor();
  assert.deepEqual(await book.locator('#sidebar .book-row').allTextContents(), titles);
});

const iconColor = (row) => row.locator('.book-icon').evaluate((icon) => getComputedStyle(icon).color);

test('compact library rows reveal long titles on hover without resizing', async () => {
  const book = await openHandbook();
  const row = book.locator('#sidebar .book-row.selected');
  const title = row.locator('.book-title');
  const text = title.locator('span');
  assert.equal(await row.locator('input, .book-actions, .book-more').count(), 0);
  await book.mouse.move(0, 0);
  await title.waitFor();
  await text.evaluate((label) => { label.textContent = 'A very long title '.repeat(5); });
  const bounds = await title.boundingBox();
  assert.ok((await row.boundingBox()).height <= 32);
  const icon = await row.locator('.book-icon svg').boundingBox();
  assert.equal(icon.width, 16);
  assert.equal(icon.height, 16);
  assert.ok((await text.boundingBox()).width > bounds.width);
  const settled = () => row.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished)));
  await settled();
  await row.hover();
  const delay = await text.evaluate((el) => el.getAnimations()[0].effect.getTiming().delay);
  assert.ok(delay >= 1000 && delay <= 2000);
  await settled();
  assert.deepEqual(await title.boundingBox(), bounds);
  await screenshot(book, 'library-row-hover');
  const end = await text.boundingBox();
  const ring = await row.locator('.reading-ring').boundingBox();
  assert.ok(end.x + end.width <= ring.x && end.x + end.width > ring.x - 24);
  await book.mouse.move(0, 0);
  assert.equal((await text.boundingBox()).x, bounds.x);
  await text.evaluate((label) => { label.textContent = 'Short'; });
  await row.hover();
  await settled();
  assert.equal((await text.boundingBox()).x, bounds.x);
  await book.close();
});

test('library sorts books across sites and persists footer sort order', async () => {
  const crawled = await seedHandbook();
  const tab = await tabShowing(`http://other.test:${server.address().port}/book/ch05-03-method-syntax.html`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  await popup.close();
  await tab.close();
  const book = await openBookWithId(crawled);
  const sidebar = book.locator('#sidebar');
  assert.match(await sidebar.locator('.brand').textContent(), /^ReadKnit\s*- Library$/);
  const rows = sidebar.locator('.book-list > .book-row');
  const other = rows.first();
  await other.waitFor();
  const methodBookId = await other.getAttribute('data-book');
  assert.equal(await rows.count(), await sidebar.locator('.book-row').count());
  const fallback = sidebar.locator('.book-row.selected');
  const favicon = sidebar.locator(`.book-row[data-book="${methodBookId}"] .book-icon img`);
  await favicon.waitFor({ timeout: 5000 });
  const pixel = await favicon.evaluate((image) => {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, 32, 32);
    return [...context.getImageData(16, 5, 1, 1).data];
  });
  // The fixture has a blue top edge, unlike Chrome's generic globe.
  const [red, green, blue, alpha] = pixel;
  assert.ok(blue > red && blue > green && alpha === 255, pixel.join(', '));
  assert.equal((await favicon.boundingBox()).width, 16);
  assert.ok(await fallback.locator('.book-icon svg rect').isVisible());
  assert.notEqual(await iconColor(other), await iconColor(fallback));
  assert.match(await other.locator('.book-title').textContent(), /Method Syntax/);
  assert.equal(await other.getAttribute('aria-description'), '1 page');
  assert.equal(await sidebar.locator('.book-row.selected').getAttribute('aria-description'), '5 pages');
  await screenshot(book, 'library-sites');
  await book.mouse.move(0, 0);
  const previewIcons = async (colorScheme) => {
    await book.emulateMedia({ colorScheme });
    if (process.env.READKNIT_SCREENSHOTS) {
      const clip = await sidebar.locator('.book-list').boundingBox();
      clip.height = (await rows.nth(1).boundingBox()).y - clip.y + 34;
      await book.screenshot({ clip, animations: 'disabled',
        path: join(process.env.READKNIT_SCREENSHOTS, `library-icons-${colorScheme}.png`) });
    }
    return iconColor(fallback);
  };
  assert.notEqual(await previewIcons('light'), await previewIcons('dark'));
  await book.emulateMedia({ colorScheme: null });

  const byTitle = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
  const date = sidebar.getByRole('button', { name: /Sort by date added/ });
  const title = sidebar.getByRole('button', { name: /Sort by title/ });
  const rearrange = sidebar.getByRole('button', { name: 'Rearrange', exact: true });
  assert.ok((await date.boundingBox()).x < (await title.boundingBox()).x);
  assert.ok((await title.boundingBox()).x < (await rearrange.boundingBox()).x);
  for (const button of [date, title]) {
    assert.equal(await button.textContent(), '');
    assert.ok(await button.locator('svg').first().isVisible());
  }
  const titles = () => rows.locator('.book-title').allTextContents();
  const newest = await titles();
  const background = (button) => button.evaluate((el) => getComputedStyle(el).backgroundColor);
  await book.mouse.move(0, 0);
  const inactive = await background(title);
  const active = await background(date);
  assert.notEqual(active, inactive);
  await title.click();
  await book.mouse.move(0, 0);
  for (const button of [date, title]) {
    assert.equal(await background(button), active);
  }
  assert.deepEqual(await titles(), [...newest].sort(byTitle));
  await title.click();
  const descending = [...newest].sort(byTitle).reverse();
  assert.deepEqual(await titles(), descending);
  const saved = await book.evaluate(async (id) => {
    const { value } = await chrome.runtime.sendMessage({ to: 'engine', command: 'state' });
    return JSON.parse(value.books.find((entry) => entry.id === id).source).favicon;
  }, Number(methodBookId));
  assert.match(saved, /^data:image\/png;base64,/);
  assert.equal(await favicon.getAttribute('src'), saved);
  const iconRequests = timesAsked('/site-icon.png');
  unavailable.set('/site-icon.png', 404);
  const network = await context.newCDPSession(book);
  await network.send('Network.clearBrowserCache');
  await network.detach();
  await book.reload();
  await favicon.waitFor();
  assert.equal(await favicon.getAttribute('src'), saved);
  assert.equal(timesAsked('/site-icon.png'), iconRequests);
  assert.ok(await fallback.locator('.book-icon svg rect').isVisible());
  assert.equal(await date.getAttribute('aria-pressed'), 'true');
  assert.equal(await title.getAttribute('aria-label'), 'Sort by title, Z–A');
  assert.deepEqual(await titles(), descending);
  await date.click();
  await book.mouse.move(0, 0);
  assert.equal(await background(date), inactive);
  assert.deepEqual(await titles(), descending);
  await date.click();
  assert.match(await date.getAttribute('title'), /Primary sort/);
  const books = await book.evaluate(async () => (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books);
  books.sort((a, b) => a.created_at - b.created_at || byTitle(b.title, a.title) || a.id - b.id);
  assert.deepEqual(await titles(), books.map((entry) => entry.title));
  await title.click();
  assert.deepEqual(await titles(), [...newest].reverse());
  await date.click();
  assert.deepEqual(await titles(), newest);
});

test('opening and selecting books keeps existing rows and favicon images in place', async () => {
  const crawled = await seedHandbook();
  const methodBookId = await seedPage(`http://other.test:${server.address().port}/book/ch05-03-method-syntax.html`);
  const book = await openBookWithId(crawled);
  const other = book.locator(`#sidebar .book-row[data-book="${methodBookId}"]`);
  await other.locator('.book-icon img').waitFor();
  const nodes = await book.evaluateHandle(() => [...document.querySelectorAll('#sidebar .book-row, #sidebar .book-icon > *')]);
  await other.click();
  assert.equal(await other.getAttribute('aria-current'), 'page');
  await other.click({ modifiers: ['ControlOrMeta'] });
  assert.equal(await other.getAttribute('aria-selected'), 'true');
  await book.keyboard.press('Escape');
  assert.equal(await other.getAttribute('aria-selected'), null);
  assert.ok(await nodes.evaluate((items) => items.every((item) => item.isConnected)));
  await nodes.dispose();
});

test('dragging and sorting books keep sidebar rows and their icons mounted', async () => {
  const saved = await seedPage(`http://other.test:${server.address().port}/book/ch05-03-method-syntax.html`);
  await seedPage(base + '/book/reader.html');
  await seedPage(base + '/book/news.html');
  const page = await openBookWithId(saved);
  const rows = page.locator('#sidebar .book-row');
  await rows.locator('.book-icon img').waitFor();
  await page.getByRole('button', { name: 'Rearrange' }).click();
  const order = () => rows.evaluateAll(items => items.map(row => row.dataset.book));
  const [first, second, third] = await order();
  const nodes = await page.evaluateHandle(() =>
    [...document.querySelectorAll('#sidebar .book-row, #sidebar .book-icon > *, #sidebar .reading-ring')]);
  const wiggle = await rows.last().locator('.book-icon').evaluateHandle(icon => icon.getAnimations()[0]);
  await rows.nth(1).dragTo(rows.first(), { targetPosition: { x: 100, y: 4 } });
  const date = page.getByRole('button', { name: 'Sort by date added, off' });
  await date.waitFor();
  assert.deepEqual(await order(), [second, first, third]);
  assert.ok(await nodes.evaluate(items => items.every(item => item.isConnected)));
  assert.ok(await rows.last().locator('.book-icon').evaluate((icon, animation) =>
    icon.getAnimations().includes(animation), wiggle), 'the stationary icon keeps animating without restarting');
  await date.click();
  assert.deepEqual(await order(), [third, second, first]);
  assert.ok(await nodes.evaluate(items => items.every(item => item.isConnected)));
  await wiggle.dispose();
  await nodes.dispose();
});

test('double-clicking a book title in the sidebar or toolbar renames inline (Enter saves, Escape cancels)', async () => {
  const crawled = await seedHandbook();
  const methodBookId = await seedPage(`http://other.test:${server.address().port}/book/ch05-03-method-syntax.html`);
  const book = await openBookWithId(crawled);
  const row = book.locator(`#sidebar [data-book="${methodBookId}"]`);
  const originalColor = await iconColor(row);
  const title = await row.locator('.book-title').textContent();
  await row.locator('.book-title').dblclick();
  const field = row.getByRole('textbox', { name: 'Title' });
  await field.fill('Method Syntax, Renamed');
  await field.press('Escape');
  await row.locator('.book-title', { hasText: title }).waitFor();
  await row.locator('.book-title').dblclick();
  await field.fill('Method Syntax, Renamed');
  await screenshot(book, 'rename');
  await field.press('Enter');
  await row.locator('.book-title', { hasText: 'Method Syntax, Renamed' }).waitFor();
  const name = book.locator('.book-toolbar .book-name');
  await name.filter({ hasText: 'Method Syntax, Renamed' }).waitFor();
  await revealTitleBar(book);
  await name.dblclick();
  const barField = book.locator('.book-toolbar').getByRole('textbox', { name: 'Title' });
  await barField.fill('Method Syntax, Renamed Twice');
  await barField.press('Enter');
  await row.locator('.book-title', { hasText: 'Method Syntax, Renamed Twice' }).waitFor();
  assert.equal(await name.textContent(), 'Method Syntax, Renamed Twice');
  assert.equal(await iconColor(row), originalColor);
});

test('rearranging shows grips, respects reduced motion and selects without opening books', async () => {
  const book = await openHandbook();
  const row = book.locator('#sidebar .book-row').first();
  const button = book.getByRole('button', { name: 'Rearrange' });
  const iconMotion = () => row.locator('.book-icon').evaluate(el => getComputedStyle(el).animationName);
  const grip = () => row.evaluate(el => getComputedStyle(el, '::after').content);
  const create = book.locator('.library-foot [aria-label^="New Collection"]');
  assert.ok(await create.isHidden());
  assert.equal(await button.textContent(), '');
  assert.ok(await button.locator('svg').isVisible());
  assert.equal(await grip(), 'none');
  await button.click();
  assert.ok(await create.isVisible());
  assert.equal(await button.getAttribute('aria-pressed'), 'true');
  assert.notEqual(await grip(), 'none');
  assert.equal(await iconMotion(), 'wiggle');
  const url = book.url();
  await row.click();
  assert.equal(book.url(), url);
  assert.equal(await row.getAttribute('aria-selected'), 'true');
  await screenshot(book.locator('#sidebar'), 'rearrange');
  await book.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await iconMotion(), 'none');
  await button.click();
  assert.ok(await create.isHidden());
  assert.equal(await grip(), 'none');
  assert.equal(await row.getAttribute('aria-selected'), null);
});

test('batch-selecting books via Cmd/Shift-click, arrows or Select All exports them together into one .zip', async () => {
  const crawled = await seedHandbook();
  await seedPage(base + '/book/reader.html');
  await seedPage(base + '/book/news.html');
  const book = await openBookWithId(crawled);
  const sidebar = book.locator('#sidebar');
  const rows = sidebar.locator('.book-row');
  const several = await rows.count();
  assert.ok(several >= 2, 'the library has books to select');
  const foot = sidebar.locator('.library-foot');
  assert.equal(await foot.getByRole('group', { name: 'Sort books' }).getByRole('button').count(), 2);
  const selection = foot.locator('.selected-count');
  const exportBooks = book.getByRole('menuitem', { name: 'Export Selection' });
  const picked = sidebar.locator('.book-row.picked');
  const list = sidebar.locator('.book-list');
  const before = await list.boundingBox();
  await book.emulateMedia({ colorScheme: 'dark' });
  assert.ok(await selection.isHidden());
  await screenshot(foot, 'footer-empty');
  await rows.first().click({ modifiers: ['ControlOrMeta'] });
  assert.equal(await picked.count(), 1);
  assert.equal(await selection.textContent(), '1 selected');
  await screenshot(foot, 'footer-partial');
  assert.deepEqual(await list.boundingBox(), before);
  await book.keyboard.press('Shift+ArrowDown');
  assert.equal(await picked.count(), 2);
  await book.keyboard.press('Shift+ArrowUp');
  assert.equal(await picked.count(), 1);
  await book.keyboard.press('ArrowDown');
  assert.equal(await rows.nth(1).getAttribute('aria-selected'), 'true');
  await book.keyboard.press('ArrowUp');
  await rows.nth(1).click({ modifiers: ['ControlOrMeta'] });
  assert.equal(await picked.count(), 2);
  await rows.nth(1).click({ button: 'right' });
  await exportBooks.click();
  const selectionSheet = book.locator('dialog.export-sheet');
  await selectionSheet.getByRole('heading', { name: 'Export 2 Books' }).waitFor();
  await selectionSheet.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await picked.count(), 2);
  await rows.nth(1).click({ modifiers: ['ControlOrMeta'] });
  assert.equal(await picked.count(), 1);
  await book.keyboard.press('ControlOrMeta+a');
  assert.equal(await picked.count(), several);
  assert.equal(await selection.textContent(), `${several} selected`);
  await screenshot(foot, 'footer-all');
  await book.emulateMedia({ colorScheme: null });
  await screenshot(book, 'selection');
  await book.keyboard.press('Escape');
  assert.equal(await picked.count(), 0);
  await rows.first().click();
  await rows.nth(1).click({ modifiers: ['ControlOrMeta'] });
  assert.equal(await picked.count(), 2);
  await book.keyboard.press('Escape');
  const shown = await rows.evaluateAll((all) => all.findIndex((row) => row.matches('.selected')));
  const other = shown === 0 ? 1 : shown - 1;
  await rows.nth(other).click({ modifiers: ['Shift'] });
  assert.equal(await picked.count(), 2);
  const titles = await sidebar.locator('.book-row.picked').evaluateAll((all) => all.map((row) => row.title));

  await selection.click();
  await exportBooks.click();
  const sheet = book.locator('dialog.export-sheet');
  await sheet.getByText('Export 2 Books').waitFor();
  await chooseOnly(sheet, 'EPUB (.epub)');
  const named = 'Saved to Downloads: ReadKnit 2 books.zip';
  const { items } = await exportedFrom(sheet, named);
  const told = book.locator('.task-lines p.ok', { hasText: named });
  assert.equal(await told.locator('.task-name').textContent(), '2 books');
  assert.equal(items.length, 1, 'one download for the selection');
  const files = unzipped(readFileSync(items[0].filename));
  assert.equal(files.size, titles.length);
  assert.ok([...files.keys()].every((name) => name.endsWith('.epub')), [...files.keys()].join(', '));
  assert.equal(await sidebar.locator('.book-row.picked').count(), 0);
  assert.ok(await selection.isHidden());
  await told.getByRole('button', { name: 'Dismiss' }).click();
  await told.waitFor({ state: 'detached' });

  await rows.nth(shown).hover();
  await rows.nth(shown).click({ modifiers: ['ControlOrMeta'] });
  await selection.click();
  await exportBooks.click();
  await sheet.getByRole('button', { name: 'Export EPUB' }).waitFor();
  const single = await exportedFrom(sheet, /Saved to Downloads: .*\.epub/);
  assert.equal(single.items.length, 1);
  assert.match(single.items[0].filename, /\.epub$/);
  await book.keyboard.press('Escape');
});

test('row and keyboard deletion confirm the target and preserve unselected books', async () => {
  await seedPage(base + '/book/reader.html');
  const book = await libraryPage();
  await book.reload();
  await book.locator('#sidebar .book-row').first().waitFor();
  const rows = book.locator('#sidebar .book-row');
  const ids = () => rows.evaluateAll((all) => all.map((row) => row.dataset.book).sort());
  const original = await ids();
  const added = [];
  for (const path of ['reader.html', 'news.html', 'ch04-03-windows.html']) {
    const page = await bookOfPage(`${base}/book/${path}?delete-test`);
    const id = await page.locator('#sidebar .book-row.selected').getAttribute('data-book');
    await page.close();
    const row = book.locator(`#sidebar .book-row[data-book="${id}"]`);
    await row.waitFor();
    added.push(row);
  }
  const confirmDelete = async (button, accept) => {
    let question;
    book.once('dialog', (dialog) => {
      question = dialog.message();
      return accept ? dialog.accept() : dialog.dismiss();
    });
    if (typeof button === 'string') await book.keyboard.press(button);
    else await button.click();
    return question;
  };
  const [first, second, third] = added;
  const colors = await Promise.all(added.map(iconColor));
  assert.equal(new Set(colors).size, 1);
  await second.click({ modifiers: ['ControlOrMeta'] });
  await third.click({ modifiers: ['ControlOrMeta'] });
  const remove = book.getByRole('menuitem', { name: 'Delete Selection' });
  await second.click({ button: 'right' });
  assert.match(await confirmDelete(remove, false), /Delete 2 selected books/);
  // A context click outside the selection targets only that row.
  await first.click({ button: 'right' });
  const title = await first.getAttribute('title');
  assert.ok((await confirmDelete(remove, false)).includes(title));
  assert.equal(await rows.count(), original.length + 3);
  await first.click({ button: 'right' });
  await confirmDelete(remove, true);
  await first.waitFor({ state: 'detached' });
  await second.click({ modifiers: ['ControlOrMeta'] });
  await third.click({ modifiers: ['ControlOrMeta'] });
  assert.match(await confirmDelete('Meta+Backspace', false), /Delete 2 selected books/);
  assert.equal(await book.locator('#sidebar .book-row.picked').count(), 2);
  await confirmDelete('Meta+Delete', true);
  await second.waitFor({ state: 'detached' });
  await third.waitFor({ state: 'detached' });
  assert.ok(await book.locator('.selected-count').isHidden());
  await book.reload();
  await rows.nth(original.length - 1).waitFor();
  assert.deepEqual(await ids(), original);
});

test('book context menu matches on sidebar rows and previews, opens source, exports in background, and deletes books', async () => {
  const crawled = await seedHandbook();
  const methodBookId = await seedPage(`http://other.test:${server.address().port}/book/ch05-03-method-syntax.html`);
  const book = await openBookWithId(crawled);
  const row = book.locator(`#sidebar [data-book="${methodBookId}"]`);
  const methodTitle = await row.getAttribute('title');
  const menu = book.getByRole('menu', { name: 'Book' });
  const items = ['Export Selection', 'New Collection with Selection', 'Go to Source', 'Download Again', 'Details…', 'Watch for New Pages…', 'Custom CSS…', 'Delete Selection'];
  await book.frameLocator('iframe.preview').locator('p').first().click({ button: 'right' });
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), items);
  await book.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await row.click({ button: 'right' });
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), items);
  assert.equal(await menu.locator('[role="menuitem"] svg[aria-hidden="true"]').count(), items.length);
  await screenshot(menu, 'book-actions');
  await screenshot(book, 'book-menu');
  const opened = context.waitForEvent('page');
  await menu.getByRole('menuitem', { name: 'Go to Source' }).click();
  const source = await opened;
  await source.waitForURL(`http://other.test:${server.address().port}/book/ch05-03-method-syntax.html`);
  await source.close();

  const shown = await book.locator('.book-toolbar .book-name').textContent();
  const startedAt = new Date().toISOString();
  await row.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Export Selection' }).click();
  await book.locator('dialog.export-sheet').locator('.sheet-actions button.primary').click();
  const saved = await downloadsSince(book, startedAt, /Saved to Downloads: .*\.epub/);
  assert.equal(saved.items.length, 1);
  assert.equal(await book.locator('.task-lines p.ok .task-name').textContent(), methodTitle);
  assert.notEqual(shown, methodTitle);
  assert.equal(await book.locator('.book-toolbar .book-name').textContent(), shown);
  assert.equal(await book.locator('#sidebar .book-row.selected').getAttribute('title'), shown);

  const books = await book.locator('#sidebar .book-row').count();
  book.once('dialog', (dialog) => dialog.accept());
  await row.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Delete Selection' }).click();
  await book.waitForFunction((count) => document.querySelectorAll('#sidebar .book-row').length === count, books - 1);
  assert.equal(await row.count(), 0);
});

const titleColored = (page, color) => page.waitForFunction((color) => {
  const title = document.querySelector('iframe.preview')?.contentDocument?.querySelector('h1.title_head');
  return title && getComputedStyle(title).color === color;
}, color);

test('site CSS styles all books from that site and per-book Custom CSS overrides it persistently', async () => {
  const crawled = await seedHandbook();
  const second = await seedPage(base + '/book/news.html');
  const book = await openBookWithId(crawled);
  await revealTitleBar(book);
  await book.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = book.locator('dialog.settings-sheet');
  await settings.getByRole('tab', { name: 'Content Updates', exact: true }).click();
  await settings.getByRole('button', { name: 'Add Site' }).click();
  await settings.getByLabel('Site', { exact: true }).fill('http://127.0.0.1/book/');
  await settings.getByRole('textbox', { name: 'CSS for the site' }).fill('h1.title_head { color: rgb(1, 2, 3); }');
  await screenshot(book, 'settings-sources');
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await titleColored(book, 'rgb(1, 2, 3)');

  await book.locator('#sidebar .book-row.selected').click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Custom CSS…' }).click();
  const sheet = book.locator('dialog.sheet', { hasText: 'Custom CSS' });
  assert.match(await sheet.getByRole('textbox', { name: 'Custom CSS' }).getAttribute('placeholder'), /site CSS configured for 127\.0\.0\.1 in Settings/);
  await sheet.getByRole('textbox', { name: 'Custom CSS' }).fill('h1.title_head { color: rgb(4, 5, 6); }');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await titleColored(book, 'rgb(4, 5, 6)');
  await book.reload();
  await titleColored(book, 'rgb(4, 5, 6)');
  await openBookWithId(second);
  await titleColored(book, 'rgb(1, 2, 3)');
});

test('source watching respects muted sites, custom intervals, manual Check Now, and robots.txt rules', async () => {
  const tab = await tabShowing(`${base}/book/news.html?watched`);
  const popup = await popupOver(tab);
  await scanned(popup);
  const fetch = await started(popup, applyTo(popup, 9));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const book = await openFetchedBook(fetch);
  await popup.close();
  await tab.close();
  const row = book.locator('#sidebar .book-row.selected');
  await book.locator('#sidebar .book-row.selected[aria-description="9 pages"]').waitFor();

  await revealTitleBar(book);
  await book.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = book.locator('dialog.settings-sheet');
  await settings.getByRole('tab', { name: 'Content Updates', exact: true }).click();
  await settings.getByRole('checkbox', { name: 'Check sources for new pages' }).check();
  await settings.getByLabel('Mute', { exact: true }).fill('127.0.0.1');
  await settings.getByRole('button', { name: 'Mute', exact: true }).click();
  await settings.getByRole('button', { name: 'Unmute 127.0.0.1' }).waitFor();
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await row.click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Watch for New Pages…' }).click();
  const sheet = book.locator('dialog.sheet', { hasText: 'Watch for New Pages' });
  assert.ok(await sheet.getByRole('radio', { name: 'Use default: never (127.0.0.1 is muted)' }).isChecked());
  await sheet.getByText('No check is scheduled.').waitFor();

  await sheet.getByRole('radio', { name: 'Custom interval' }).check();
  await sheet.getByLabel('Interval: how many').fill('1');
  await sheet.getByLabel('Interval: hours or days').selectOption('hours');
  await screenshot(book, 'watch-settings');
  await sheet.getByRole('button', { name: 'Save' }).click();
  const due = await book.evaluate(async () => {
    const { value: { books } } = await chrome.runtime.sendMessage({ to: 'engine', command: 'state' });
    const { watched = {} } = await chrome.storage.local.get('watched');
    const [latest] = books;
    return (Math.max(latest.created_at, watched[latest.id]?.checkedAt ?? 0) + 3600) * 1000;
  });
  const alarm = () => book.evaluate(async () => (await chrome.alarms.get('watch'))?.scheduledTime);
  await waitUntil(async () => await alarm() === due, 'the next source check to be scheduled');

  feedEntries.push({ title: 'Reader', path: '/book/reader.html' });
  await row.click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Watch for New Pages…' }).click();
  const checkNow = sheet.getByRole('button', { name: 'Check Now' });
  await book.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (message) => {
      if (message.command !== 'checkSource') return send(message);
      chrome.runtime.sendMessage = send;
      return Promise.resolve(undefined);
    };
  });
  await checkNow.click();
  await sheet.getByText(/background worker disconnected/).waitFor();
  assert.equal(await checkNow.isEnabled(), true);
  await checkNow.click();
  await sheet.getByText(/^Last checked .*: 1 new page\.$/).waitFor({ timeout: 30_000 });
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  const fresh = row.getByRole('button', { name: 'Download 1 new page' });
  await fresh.waitFor();
  await screenshot(book, 'new-pages');
  await revealTitleBar(book);
  const gear = book.locator('button.tool.marked[aria-label="Settings"]');
  await gear.click();
  const notices = settings.locator('.content-notices');
  await notices.getByText('1 new page in 1 book').waitFor();
  await gear.waitFor({ state: 'detached' });
  await settings.getByRole('tab', { name: 'Content Updates' }).locator('.notice-count').waitFor({ state: 'hidden' });
  await notices.getByRole('button', { name: /^Preview 1 new page/ }).click();
  const page = notices.locator('.page-list li');
  assert.equal(await page.getAttribute('title'), `${base}/book/reader.html`);
  assert.equal(await page.textContent(), 'Reader');
  await screenshot(book, 'content-notices');
  await settings.getByRole('tab', { name: 'Debugging' }).click();
  await settings.getByRole('button', { name: 'Simulate update' }).click();
  const plugins = settings.getByRole('tab', { name: 'Plugins' });
  await plugins.getByText('1', { exact: true }).waitFor();
  await plugins.click();
  await plugins.locator('.notice-count').waitFor({ state: 'hidden' });
  await gear.waitFor({ state: 'detached' });
  const repeated = await book.evaluate(async () => {
    const { value: { books: [latest] } } = await chrome.runtime.sendMessage({ to: 'engine', command: 'state' });
    return chrome.runtime.sendMessage({ to: 'background', command: 'checkSource', id: latest.id });
  });
  assert.deepEqual(repeated.record.seen, [`${base}/book/reader.html`]);
  assert.deepEqual(repeated.record.newPages, repeated.record.seen);
  await settings.getByRole('button', { name: 'End simulation' }).click();
  await settings.getByRole('tab', { name: 'Content Updates' }).click();
  await fresh.waitFor();
  await page.waitFor();
  await notices.getByRole('button', { name: /^Download / }).click();
  await notices.getByText('Downloaded').waitFor();
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await book.locator('#sidebar .book-row.selected[aria-description="10 pages"]').waitFor({ timeout: 60_000 });
  await fresh.waitFor({ state: 'detached' });

  robots.text = 'User-agent: *\nDisallow: /book/\n';
  const checkedOnItsInterval = () => book.evaluate(async () => {
    const { value: { books: [latest] } } = await chrome.runtime.sendMessage({ to: 'engine', command: 'state' });
    const { bookPreferences, watched } = await chrome.storage.local.get(['bookPreferences', 'watched']);
    const before = watched[latest.id].checkedAt;
    await chrome.storage.local.set({ bookPreferences: { ...bookPreferences, [latest.id]: { ...bookPreferences[latest.id], watchHours: 1 / 3600 } } });
    await new Promise((passed) => setTimeout(passed, 2100));
    await chrome.alarms.create('watch', { when: Date.now() });
    for (;;) {
      const record = (await chrome.storage.local.get('watched')).watched[latest.id];
      if (record.checkedAt > before) {
        return record;
      }
      await new Promise((passed) => setTimeout(passed, 200));
    }
  });
  const listed = timesAsked('/book/feed.xml');
  const left = await checkedOnItsInterval();
  assert.equal(left.error, `The site's robots.txt asks programs not to fetch ${base}/book/news.html?watched: it is checked only when you ask`);
  assert.equal(timesAsked('/book/feed.xml'), listed);
  await row.click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Watch for New Pages…' }).click();
  await sheet.getByText(/^Last checked .*: check failed \(The site's robots\.txt asks programs not to fetch .*: it is checked only when you ask\)\.$/).waitFor();
  await sheet.getByRole('button', { name: 'Check Now' }).click();
  await sheet.getByText(/^Last checked .*: no new pages\.$/).waitFor({ timeout: 30_000 });
  assert.ok(timesAsked('/book/feed.xml') > listed);
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await keepTo(book, 'Respect robots.txt rules', false);
  try {
    assert.equal((await checkedOnItsInterval()).error, undefined);
  } finally {
    await keepTo(book, 'Respect robots.txt rules', true);
  }
  feedEntries.length = 0;
  await book.evaluate(() => chrome.storage.local.remove(['sourcePreferences', 'bookPreferences']));
});

const OUTLINE_ICON = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#2a6"/></svg>').toString('base64')}`;

const outlinePlugin = () => `
module.exports = {
  metadata: {
    id: 'outline',
    name: 'Outline',
    description: 'The titles of the chapters, a file each',
    icon: '${OUTLINE_ICON}',
    version: '1.0.0',
  },
  render(document, capabilities, output) {
    let web = 'reached';
    try {
      const request = new XMLHttpRequest();
      request.open('GET', '${base}/plugin-was-here', false);
      request.send();
    } catch {
      web = 'blocked';
    }
    const extension = typeof globalThis.chrome?.runtime?.sendMessage === 'function' ? 'reached' : 'blocked';
    const inOrder = (sections) => sections.flatMap((section) => [section, ...inOrder(section.sections)]);
    inOrder(document.sections).forEach((section, at) => output.write((at + 1) + '.txt', section.title));
    for (const asset of document.assets) {
      output.write(asset.path, asset.data);
    }
    output.write('reached.txt', 'web ' + web + ', extension ' + extension);
  },
};
`;

async function addedPlugins(settings, count, shipped = 10) {
  await settings.locator('ul.plugin-list .plugin-shipped').nth(shipped - 1).waitFor();
  const added = settings.locator('ul.plugin-list li.plugin:not(:has(.plugin-shipped))');
  if (count) {
    await added.nth(count - 1).waitFor({ state: 'attached', timeout: 10_000 });
  }
  await added.nth(count).waitFor({ state: 'detached', timeout: 10_000 });
  return added;
}

async function pluginSettings(book) {
  await revealTitleBar(book);
  await book.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = book.locator('dialog.settings-sheet');
  await settings.getByRole('tab', { name: 'Plugins', exact: true }).click();
  return settings;
}

async function chooseOnly(settings, format) {
  const all = settings.getByRole('checkbox', { name: 'Select All', exact: true });
  await all.check();
  await all.uncheck();
  await settings.getByRole('checkbox', { name: format, exact: true }).check();
}

const addPluginFile = (settings, name, source) => settings.getByLabel('Plugin scripts')
  .setInputFiles({ name, mimeType: 'text/javascript', buffer: Buffer.from(source) });

test('user-added plugin runs isolated in the sandbox, exports its files, hides when disabled, and cleans up on removal', async () => {
  const book = await openHandbook();
  let settings = await pluginSettings(book);
  const plugins = settings.locator('ul.plugin-list');
  await addedPlugins(settings, 0);
  await addPluginFile(settings, 'outline.js', outlinePlugin());
  await settings.getByText('Added Outline 1.0.0.').waitFor({ timeout: 30_000 });
  const listed = await addedPlugins(settings, 1);
  assert.equal(await listed.locator('img.plugin-icon').getAttribute('src'), OUTLINE_ICON);
  assert.equal(await listed.locator('.plugin-name').textContent(), 'Outline 1.0.0');
  assert.equal(await listed.locator('.plugin-desc').textContent(), 'The titles of the chapters, a file each');
  assert.ok(await listed.getByRole('checkbox', { name: 'Enable Outline' }).isChecked());
  await screenshot(book, 'settings-plugins');

  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  const sheet = await exportOptions(book);
  const group = sheet.locator('section.export-group:has(.export-group-title:text-is("Plugins"))');
  await group.waitFor();
  assert.equal(await group.locator('img.export-format-icon').getAttribute('src'), OUTLINE_ICON);
  await chooseOnly(sheet, 'Outline');
  const outline = await exportedFrom(sheet, /Saved to Downloads: .*\.zip/);
  assert.equal(outline.items.length, 1);

  const files = unzipped(readFileSync(outline.items[0].filename));
  const folder = [...files.keys()].find((name) => name.endsWith('/reached.txt')).replace('reached.txt', '');
  const titles = await chaptersOf(book).allTextContents();
  assert.equal(titles.length, 5);
  assert.deepEqual(titles.map((_, at) => files.get(`${folder}${at + 1}.txt`)?.toString()), titles);
  assert.ok([...files.keys()].some((name) => name.startsWith(folder) && name.endsWith('.svg')), [...files.keys()].join(', '));
  assert.equal(files.get(`${folder}reached.txt`).toString(), 'web blocked, extension blocked');
  assert.equal(timesAsked('/plugin-was-here'), 0);

  settings = await pluginSettings(book);
  await setEnabled(settings, 'Outline', false);
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  await exportOptions(book);
  assert.equal(await group.count(), 0);
  assert.ok(await sheet.locator('.sheet-actions button.primary').isDisabled());
  await book.mouse.click(10, 400);
  await sheet.waitFor({ state: 'detached' });

  settings = await pluginSettings(book);
  await setEnabled(settings, 'Outline', true);
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  await exportOptions(book);
  assert.ok(await group.getByRole('checkbox', { name: 'Outline', exact: true }).isChecked());
  await book.mouse.click(10, 400);
  await sheet.waitFor({ state: 'detached' });
  settings = await pluginSettings(book);
  await settings.getByRole('button', { name: 'Remove Outline' }).click();
  await settings.getByText('Removed Outline.').waitFor();
  await addedPlugins(settings, 0);
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  await exportOptions(book);
  assert.equal(await group.count(), 0);
  await chooseOnly(sheet, 'EPUB (.epub)');
  await exportedFrom(sheet, /Saved to Downloads: .*\.epub/);
  assert.deepEqual(await book.evaluate(() => chrome.storage.local.get('plugins')), { plugins: [] });
});

const wordsPlugin = () => `
module.exports = {
  metadata: {
    id: 'words',
    name: 'Words',
    description: 'The words of three lists',
    version: '1.0.0',
    approved_deps: [
      { id: 'common', dependency: { asset_download: { asset_type: 'text', source: { url: '${base}/assets/common.txt' } } } },
      { id: 'mine', dependency: { asset_download: { asset_type: 'text', source: { user_selected_url: 'A list of your own words' } } } },
      { id: 'language', dependency: { asset_download: { asset_type: 'json', source: { options_from_website: '${base}/assets/languages.html' } } } },
    ],
  },
  render(document, capabilities, output) {
    const text = (id) => new TextDecoder().decode(capabilities.downloader(id).download());
    output.write('words.txt', [text('common'), text('mine'), JSON.parse(text('language')).words].join('\\n'));
  },
};
`;

test('plugin asset dependencies require user approval, cache once in OPFS, and delete when the plugin is removed', async () => {
  const book = await openHandbook();
  await book.evaluate(() => chrome.storage.local.remove('plugins'));
  const settings = await pluginSettings(book);
  const approval = settings.locator('.plugin-approval');

  await addPluginFile(settings, 'words.js', wordsPlugin());
  await approval.getByText('Words 1.0.0 requests permission to download the following data assets:').waitFor({ timeout: 30_000 });
  await approval.getByText(`Text from ${base}/assets/common.txt`).waitFor();
  await approval.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.getByText('Canceled adding Words.').waitFor();
  await addedPlugins(settings, 0);
  assert.equal(timesAsked('/assets/common.txt'), 0);

  await addPluginFile(settings, 'words.js', wordsPlugin());
  const pick = approval.getByLabel(`language: option from ${base}/assets/languages.html`);
  await pick.locator('option', { hasText: `${base}/assets/french.json` }).waitFor({ state: 'attached' });
  assert.deepEqual(await pick.locator('option').allTextContents(), [`${base}/assets/english.json`, `${base}/assets/french.json`]);
  await approval.getByRole('button', { name: 'Approve and Add', exact: true }).click();
  await approval.getByText('Enter an https:// URL for mine.').waitFor();
  await approval.getByLabel('mine: A list of your own words').fill(`${base}/assets/mine.txt`);
  await pick.selectOption(`${base}/assets/french.json`);
  await screenshot(book, 'settings-plugin-approval');
  await approval.getByRole('button', { name: 'Approve and Add', exact: true }).click();
  await settings.getByText('Added Words 1.0.0.').waitFor({ timeout: 30_000 });
  assert.equal(await (await addedPlugins(settings, 1)).locator('.plugin-desc').nth(1).textContent(),
    `Downloaded: ${base}/assets/common.txt, ${base}/assets/mine.txt, ${base}/assets/french.json`);

  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  const options = await exportOptions(book);
  await chooseOnly(options, 'Words');
  for (let time = 0; time < 2; time += 1) {
    const { items } = time
      ? await exported(book, /Saved to Downloads: words(?: \(\d+\))?\.txt/)
      : await exportedFrom(options, /Saved to Downloads: words(?: \(\d+\))?\.txt/);
    assert.equal(readFileSync(items.at(-1).filename, 'utf8'), 'tally count\nborrow window\nfenêtre');
    const line = book.locator('.task-lines p.ok', { hasText: /words(?: \(\d+\))?\.txt/ });
    await line.getByRole('button', { name: 'Dismiss' }).click();
    await line.waitFor({ state: 'detached' });
  }
  assert.deepEqual(['/assets/common.txt', '/assets/mine.txt', '/assets/french.json', '/assets/english.json'].map(timesAsked), [1, 1, 1, 0]);

  const kept = () => book.evaluate(async () => {
    const assets = await (await navigator.storage.getDirectory()).getDirectoryHandle('plugin-assets', { create: true });
    const names = [];
    for await (const name of assets.keys()) names.push(name);
    return names;
  });
  assert.equal((await kept()).length, 1);
  const pane = await pluginSettings(book);
  await pane.getByRole('button', { name: 'Remove Words' }).click();
  await pane.getByText('Removed Words.').waitFor();
  await pane.getByRole('button', { name: 'Cancel', exact: true }).click();
  await pane.waitFor({ state: 'detached' });
  assert.deepEqual(await kept(), []);
  await chooseOnly(await exportOptions(book), 'EPUB (.epub)');
  await exportedFrom(options, /Saved to Downloads: .*\.epub/);
});

test('rejects invalid plugins, terminates timed-out plugin scripts, and surfaces render exceptions on export', async () => {
  const book = await openHandbook();
  await book.evaluate(() => chrome.storage.local.remove('plugins'));
  const settings = await pluginSettings(book);
  const plugin = (metadata, render) => `module.exports = { metadata: ${JSON.stringify({ version: '1.0.0', ...metadata })}, render: ${render} };`;

  await addPluginFile(settings, 'plain.js', plugin({
    id: 'plain', name: 'Plain', description: 'Downloads over http',
    approved_deps: [{ id: 'words', dependency: { asset_download: { asset_type: 'text', source: { url: 'http://example.com/words.txt' } } } }],
  }, '() => {}'));
  await settings.getByText('Couldn\'t add plain.js: The plugin\'s metadata downloads "http://example.com/words.txt" for "words", which is no https address').waitFor({ timeout: 30_000 });
  await addPluginFile(settings, 'nothing.js', 'module.exports = 42;');
  await settings.getByText('Couldn\'t add nothing.js: Script does not export a valid plugin (expected module.exports = { metadata, render })').waitFor();
  await addPluginFile(settings, 'endless.js', 'while (true) {}');
  await settings.getByText('Couldn\'t add endless.js: Plugin script timed out after 5 s').waitFor({ timeout: 30_000 });
  await addedPlugins(settings, 0);

  await addPluginFile(settings, 'broken.js', plugin(
    { id: 'broken', name: 'Broken', description: 'Throws as it renders' },
    '() => { throw new Error("no file for you"); }',
  ));
  await settings.getByText('Added Broken 1.0.0.').waitFor({ timeout: 30_000 });
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  const options = await exportOptions(book);
  await chooseOnly(options, 'Broken');
  await options.locator('.sheet-actions button.primary').click();
  await book.locator('.task-lines p.error', { hasText: 'Couldn\'t export: Broken: no file for you' }).waitFor({ timeout: 30_000 });
  await book.evaluate(() => chrome.storage.local.remove('plugins'));
});

const EXPORTER_PLUGINS = {
  epub: 'EPUB (.epub)',
  markdown: 'GitHub Markdown',
  jsonl: 'Sections JSONL (.jsonl)',
  chunks: 'Embedding Chunks (.chunks.jsonl)',
  obsidian: 'Obsidian / Foam Vault',
  textpack: 'TextPack (.textpack — Bear, Ulysses, Craft)',
  logseq: 'Logseq Outliner',
  roam: 'Roam Research (.roam.json)',
  notion: 'Notion Import (.notion.zip)',
  html: 'Google Docs & Confluence (.html)',
};

function filesSaved(filename) {
  const bytes = readFileSync(filename);
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    return new Map([['', bytes]]);
  }
  const files = unzipped(bytes);
  const folders = new Set([...files.keys()].map((name) => name.split('/')[0]));
  const inOne = folders.size === 1 && [...files.keys()].every((name) => name.includes('/'));
  return new Map([...files].map(([name, data]) => [inOne ? name.slice(name.indexOf('/') + 1) : name, data]));
}

async function exportedOf(book, ...formats) {
  const sheet = await exportOptions(book);
  const all = sheet.getByRole('checkbox', { name: 'Select All', exact: true });
  await all.check();
  if (formats.length) {
    await all.uncheck();
    for (const format of formats) {
      await sheet.getByRole('checkbox', { name: format, exact: true }).check();
    }
  }
  const { items } = await exportedFrom(sheet, /Saved to Downloads: /);
  const line = book.locator('.task-lines p.ok', { hasText: 'Saved to Downloads: ' });
  await line.getByRole('button', { name: 'Dismiss' }).click();
  await line.waitFor({ state: 'detached' });
  assert.equal(items.length, 1);
  return { name: originalName(items[0].filename), files: filesSaved(items[0].filename) };
}

async function iconsOf(settings, name) {
  const format = settings.locator('label.export-format-row', { has: settings.page().getByRole('checkbox', { name, exact: true }) });
  assert.equal(await format.count(), 1, name);
  return format.locator('img.export-format-icon').count();
}

const shippedPluginsVersion = () => JSON.parse(readFileSync(resolve(extension, 'plugins/index.json'), 'utf8')).version;

const shippedPluginVersion = (pluginId) => readFileSync(resolve(extension, 'plugins', `${pluginId}.js`), 'utf8')
  .match(/version:\s*["']([^"']+)["']/)?.[1];

const bumpPatch = (version, delta) => {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major}.${minor}.${patch + delta}`;
};

test('built-in plugins export all ten formats with CSS/cover/chunk options, bundle into group folders, and allow custom ID overrides', async () => {
  const book = await openHandbook();
  await book.evaluate(() => chrome.storage.local.remove('plugins'));
  await book.locator('#sidebar .book-row.selected').click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Custom CSS…' }).click();
  const sheet = book.locator('dialog.sheet', { hasText: 'Custom CSS' });
  await sheet.getByRole('textbox', { name: 'Custom CSS' }).fill('p { line-height: 1.7; }');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await sheet.waitFor({ state: 'detached' });
  const chunking = await exportOptions(book);
  await chooseOnly(chunking, EXPORTER_PLUGINS.chunks);
  await chunking.locator('select.candidates').selectOption('__custom__');
  await chunking.getByLabel('Custom Hugging Face repository or URL').fill(`${base}/assets/tokenizer.json`);
  await chunking.getByLabel('Max tokens').fill('96');
  await chunking.getByLabel('Overlap tokens').fill('12');
  await exportedFrom(chunking, /Saved to Downloads: .*\.chunks(?: \(\d+\))?\.jsonl/);

  let settings = await pluginSettings(book);
  await addedPlugins(settings, 0);
  const names = Object.values(EXPORTER_PLUGINS);
  assert.deepEqual(
    await settings.locator('li.plugin .plugin-name').allTextContents(),
    Object.entries(EXPORTER_PLUGINS).map(([pluginId, name]) => `${name} ${shippedPluginVersion(pluginId)}`),
  );
  assert.equal(await settings.locator('li.plugin .plugin-shipped').count(), 10);
  assert.equal(await settings.getByRole('checkbox', { name: /^Enable /, checked: true }).count(), 10);
  assert.equal(await settings.getByRole('button', { name: /^Remove / }).count(), 0);
  await screenshot(book, 'settings-plugins-built-in');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  let options = await exportOptions(book);
  for (const name of names) {
    assert.equal(await iconsOf(options, name), 1, name);
  }
  assert.equal(await options.locator('section.export-group:has(.export-group-title:text-is("Plugins"))').count(), 0);
  await options.getByRole('button', { name: 'Cancel', exact: true }).click();
  await options.waitFor({ state: 'detached' });

  const ENDINGS = {
    epub: '.epub', markdown: '.markdown.zip', jsonl: '.jsonl', chunks: '.chunks.jsonl', obsidian: '.obsidian.zip',
    textpack: '.textpack', logseq: '.logseq.zip', roam: '.roam.json', notion: '.notion.zip', html: '.html',
  };
  const written = {};
  for (const [id, name] of Object.entries(EXPORTER_PLUGINS)) {
    written[id] = await exportedOf(book, name);
    assert.equal(written[id].name, `What Is a Tally- - The Tally Handbook${ENDINGS[id]}`, name);
    assert.ok(written[id].files.size > 0, name);
  }
  assert.equal(written.epub.files.get('Styles/book_stylesheet.css').toString(), 'p { line-height: 1.7; }');
  assert.ok(written.epub.files.get('cover.png').subarray(1, 4).equals(Buffer.from('PNG')));
  assert.match(written.epub.files.get('content.opf').toString(), /<meta name="cover" content="cover-image" \/>/);
  const chunks = written.chunks.files.get('').toString().trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(chunks.length > 4);
  assert.deepEqual([...new Set(chunks.map((chunk) => chunk.tokenizer))].length, 1);
  assert.notEqual(chunks[0].tokenizer, 'heuristic');
  assert.ok(chunks.every((chunk) => chunk.token_count <= 96));

  const FOLDERS = {
    epub: 'reading', markdown: 'reading', jsonl: 'embedding', chunks: 'embedding', obsidian: 'pkb',
    textpack: 'pkb', logseq: 'pkb', roam: 'pkb', notion: 'cloud-docs', html: 'cloud-docs',
  };
  const stem = 'What Is a Tally- - The Tally Handbook';
  const isFile = (path) => path !== '' && !path.endsWith('/');
  const inBundle = (ids) => ids.flatMap((id) => (['markdown', 'obsidian', 'logseq'].includes(id)
    ? [...written[id].files.keys()].filter(isFile).map((path) => `${FOLDERS[id]}/${id}/${path}`)
    : [`${FOLDERS[id]}/${stem}${ENDINGS[id]}`])).sort();
  const two = await exportedOf(book, EXPORTER_PLUGINS.epub, EXPORTER_PLUGINS.obsidian);
  assert.ok(two.name.includes(`${stem}-export.zip`), two.name);
  const filesIn = (bundle) => [...bundle.files.keys()].filter(isFile).sort();
  assert.deepEqual(filesIn(two), inBundle(['epub', 'obsidian']));
  const all = await exportedOf(book);
  assert.ok(all.name.includes(`${stem}-all-formats.zip`), all.name);
  assert.deepEqual(filesIn(all), inBundle(Object.keys(EXPORTER_PLUGINS)));
  assert.ok(all.files.get(`embedding/${stem}.chunks.jsonl`).equals(written.chunks.files.get('')));
  for (const path of [...written.obsidian.files.keys()].filter(isFile)) {
    assert.ok(all.files.get(`pkb/obsidian/${path}`).equals(written.obsidian.files.get(path)), path);
  }

  settings = await pluginSettings(book);
  await addPluginFile(settings, 'lines.js', `module.exports = {
    metadata: { id: 'jsonl', name: 'Lines', description: 'The titles, a line each', version: '2.0.0' },
    render(document, capabilities, output) { output.write('lines.txt', document.sections.map((section) => section.title).join('\\n')); },
  };`);
  await settings.getByText('Added Lines 2.0.0.').waitFor({ timeout: 30_000 });
  await addedPlugins(settings, 1, 9);
  assert.equal(await settings.locator('li.plugin .plugin-shipped').count(), 9);
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  options = await exportOptions(book);
  await options.getByRole('checkbox', { name: 'Lines', exact: true }).waitFor();
  assert.equal(await options.getByRole('checkbox', { name: EXPORTER_PLUGINS.jsonl, exact: true }).count(), 0);
  assert.equal(await options.locator('section.export-group:has(.export-group-title:text-is("Plugins"))').count(), 0);
  await options.getByRole('button', { name: 'Cancel', exact: true }).click();
  await options.waitFor({ state: 'detached' });
  const lines = await exportedOf(book, 'Lines');
  assert.ok(lines.name.includes('lines.txt'), lines.name);
  settings = await pluginSettings(book);
  await settings.getByRole('checkbox', { name: 'Enable Lines', exact: true }).uncheck();
  await settings.locator('li.plugin .plugin-shipped').nth(9).waitFor();
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  options = await exportOptions(book);
  await options.getByRole('checkbox', { name: EXPORTER_PLUGINS.jsonl, exact: true }).waitFor();
  assert.equal(await options.getByRole('checkbox', { name: 'Lines', exact: true }).count(), 0);
  await options.getByRole('button', { name: 'Cancel', exact: true }).click();
  await options.waitFor({ state: 'detached' });
  settings = await pluginSettings(book);
  await settings.getByRole('button', { name: 'Remove Lines' }).click();
  await settings.getByText('Removed Lines.').waitFor();
  await addedPlugins(settings, 0);
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
});

const stampPlugin = () => `
module.exports = {
  metadata: { id: 'stamp', name: 'Stamp', description: 'A mark, as many times as asked', version: '1.0.0' },
  chrome: {
    group: 'reading',
    action: 'Stamp It',
    options: [{ group: 'The stamp', fields: [
      { name: 'mark', desc: 'Mark', required: true, type: { string: { maxLength: 12, default: 'seen' } } },
      { name: 'times', desc: 'Times', required: true, type: { number: { min: 1, max: 5, default: 2 } } },
      { name: 'loud', desc: 'In capitals', type: { bool: {} } },
    ] }],
  },
  render(document, capabilities, output) {
    const { mark, times, loud } = require('readknit-chrome').options;
    output.write('stamp.txt', Array(times).fill(loud ? mark.toUpperCase() : mark).join(' '));
  },
};
`;

test('plugin chrome manifest configures Export group, action label, validated option inputs, and cleanup on removal', async () => {
  const book = await openHandbook();
  await book.evaluate(() => chrome.storage.local.remove(['plugins', 'pluginOptions']));
  let settings = await pluginSettings(book);
  await addPluginFile(settings, 'stamp.js', stampPlugin());
  await settings.getByText('Added Stamp 1.0.0.').waitFor({ timeout: 30_000 });
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });

  let sheet = await exportOptions(book);
  await chooseOnly(sheet, 'Stamp');
  const reading = sheet.locator('section.export-group:has(.export-group-title:text-is("Reading"))');
  const options = reading.locator('.plugin-options:visible');
  await options.locator('legend', { hasText: 'The stamp' }).waitFor();
  assert.equal(await sheet.locator('section.export-group:has(.export-group-title:text-is("Plugins"))').count(), 0);
  assert.equal(await sheet.locator('.plugin-options:visible').count(), 1);
  assert.equal(await sheet.locator('.sheet-actions button.primary').textContent(), 'Stamp It');
  assert.equal(await options.getByLabel('Mark').inputValue(), 'seen');
  assert.equal(await options.getByLabel('Times').inputValue(), '2');
  assert.equal(await options.getByLabel('In capitals').isChecked(), false);
  await screenshot(book, 'export-plugin-options');

  await options.getByLabel('Times').fill('9');
  await sheet.locator('.sheet-actions button.primary').click();
  await sheet.locator('.export-status.error').getByText('Times must be at most 5').waitFor();
  await options.getByLabel('Times').fill('3');
  await options.getByLabel('Mark').fill('read');
  await options.getByLabel('In capitals').check();
  const { items } = await exportedFrom(sheet, /Saved to Downloads: stamp\.txt/);
  assert.equal(readFileSync(items.at(-1).filename, 'utf8'), 'READ READ READ');

  assert.deepEqual((await book.evaluate(() => chrome.storage.local.get('pluginOptions'))).pluginOptions, { stamp: { mark: 'read', times: 3, loud: true } });
  sheet = await exportOptions(book);
  assert.equal(await sheet.locator('.plugin-options:visible').getByLabel('Times').inputValue(), '3');
  await book.mouse.click(10, 400);
  await sheet.waitFor({ state: 'detached' });

  settings = await pluginSettings(book);
  await settings.getByRole('button', { name: 'Remove Stamp' }).click();
  await settings.getByText('Removed Stamp.').waitFor();
  assert.deepEqual((await book.evaluate(() => chrome.storage.local.get('pluginOptions'))).pluginOptions, {});
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  await chooseOnly(await exportOptions(book), 'EPUB (.epub)');
  await exportedFrom(book.locator('dialog.export-sheet'), /Saved to Downloads: .*\.epub/);
});

async function loadedImages(book, count) {
  await book.waitForFunction(expected => {
    const images = [...(document.querySelector('iframe.preview')?.contentDocument?.images ?? [])];
    return images.length === expected && images.every(image => image.complete && image.naturalWidth > 0);
  }, count);
}

async function bookOfPage(address) {
  const tab = await tabShowing(address);
  try {
    return await bookOfTab(tab);
  } finally {
    await tab.close();
  }
}

async function bookOfTab(tab) {
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const book = await openFetchedBook(fetch);
  watched(book, 'the new book');
  await popup.close();
  return book;
}

test('persists AI/TDM reservation signals from robots.txt and displays them under Embedding formats without extra requests', async () => {
  const crawled = await seedHandbook();
  robots.text = 'User-agent: *\nContent-Signal: search=yes, ai-train=no\nAllow: /\n';
  const book = await bookOfPage(`${base}/book/news.html?reserved`);
  robots.text = null;
  const asked = timesAsked('/robots.txt');
  let sheet = await exportOptions(book);
  const embedding = sheet.locator('section.export-group:has(.export-group-title:text-is("Embedding / LLM-Friendly"))');
  await embedding.getByText(`${new URL(base).hostname} declared a reservation against AI training or data mining (in robots.txt) when these pages were downloaded.`).waitFor();
  assert.equal(await sheet.locator('.reservation').count(), 1);
  assert.equal(timesAsked('/robots.txt'), asked);
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await book.close();

  const open = await openBookWithId(crawled);
  sheet = await exportOptions(open);
  assert.equal(await sheet.locator('.reservation').count(), 0);
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await sheet.waitFor({ state: 'detached' });
});

async function keepTo(page, name, kept) {
  await revealTitleBar(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.locator('dialog.settings-sheet');
  await settings.getByRole('tab', { name: 'Debugging', exact: true }).click();
  await settings.getByRole('checkbox', { name }).setChecked(kept);
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
}

test('redirected chapters resolve relative links against the response URL', async () => {
  const page = await libraryPage();
  const document = await page.evaluate(async (base) => {
    const { Engine } = await import('./engine/bridge.js');
    const { loaderFor } = await import('./loading.js');
    const engine = new Engine();
    try {
      const urls = [{ url: base + '/old-chapter' }];
      return await engine.call('readPages', [{ urls }], { loader: loaderFor() });
    } finally {
      engine.stop('done');
    }
  }, base);
  assert.equal(document.sections[0].attribution.source, base + '/old-chapter');
  assert.ok(JSON.stringify(document.sections[0].blocks).includes(base + '/moved/next.html'));
  assert.deepEqual(document.missing, []);
});

test('prefetch pauses immediately on Retry-After and skips queued and future requests beyond the limit', async () => {
  const page = await libraryPage();
  for (const seconds of [1, 120]) {
    refusing(/^\/limited$/, { status: 429, retryAfter: seconds });
    requests.clear();
    const result = await page.evaluate(async ({ base, seconds }) => {
      const { loaderFor, downloadsAtATime, setDownloadsAtATime } = await import('./loading.js');
      const limit = downloadsAtATime();
      const loader = loaderFor();
      try {
        setDownloadsAtATime(1);
        const urls = ['/limited', '/assets/common.txt'].map((path) => base + path);
        loader.willDownload(urls);
        await loader.file(urls[0]).catch(() => {});
        const start = performance.now();
        const other = await loader.file(base.replace('127.0.0.1', 'other.test') + '/assets/mine.txt');
        const otherTime = performance.now() - start;
        const queued = await loader.file(urls[1]).then(() => true, () => false);
        const elapsed = performance.now() - start;
        if (seconds > 60) {
          loader.willDownload([base + '/assets/english.json']);
          await loader.file(base + '/assets/english.json').catch(() => {});
        }
        return { queued, elapsed, otherTime, other: other.length };
      } finally {
        loader.abort();
        setDownloadsAtATime(limit);
      }
    }, { base, seconds });
    assert.ok(result.other > 0);
    assert.equal(result.queued, seconds === 1);
    if (seconds === 1) {
      assert.ok(result.elapsed >= 950);
      assert.ok(result.otherTime < result.elapsed);
    }
    assert.equal(timesAsked('/assets/common.txt'), seconds === 1 ? 1 : 0);
    assert.equal(timesAsked('/assets/english.json'), 0);
  }
});

test('honors Retry-After delays on HTTP 429 unless disabled in Debugging settings', async () => {
  const again = async (address) => {
    const tab = await tabShowing(address);
    const popup = await popupOver(tab);
    await scanned(popup);
    refusing(/^\/book\/news\.html$/, { status: 429, retryAfter: 3, left: 1 });
    const fetch = await started(popup, await thisPageAlone(popup));
    await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
    await popup.close();
    await tab.close();
    return refusal.then - refusal.at[0];
  };
  const waited = await again(`${base}/book/news.html?wait`);
  assert.ok(waited >= 3000, `asked again after ${waited} ms`);

  const page = await libraryPage();
  await keepTo(page, 'Honor Retry-After delays and stop after repeated refusals', false);
  try {
    const hurried = await again(`${base}/book/news.html?hurry`);
    assert.ok(hurried < 2500, `asked again after ${hurried} ms`);
  } finally {
    await keepTo(page, 'Honor Retry-After delays and stop after repeated refusals', true);
  }
});

test('stops requesting pages from a site after repeated consecutive refusals', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?refused`);
  const popup = await popupOver(tab);
  await scanned(popup);
  const pages = Number((await popup.getByRole('button', { name: /^Apply to \d+ Pages$/ }).textContent()).match(/\d+/)[0]);
  assert.ok(pages > 8, `${pages} pages`);
  await popup.getByRole('button', { name: 'Settings', exact: true }).click();
  await popup.getByLabel('Concurrent downloads').fill('1');
  await popup.getByRole('button', { name: 'Done' }).click();
  refusing(/^\/book\/ch\d/);
  try {
    const fetch = await started(popup, applyTo(popup, pages));
    await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
    await fetch.getByText(`${pages - 1} items couldn't be downloaded`).waitFor();
    assert.ok(refusal.at.length >= 5 && refusal.at.length <= 6, `${refusal.at.length} of ${pages} pages asked for`);
  } finally {
    await popup.getByRole('button', { name: 'Settings', exact: true }).click();
    await popup.getByLabel('Concurrent downloads').fill('6');
    await popup.getByRole('button', { name: 'Done' }).click();
    await popup.close();
    await tab.close();
  }
});

test('upgrades replace stale exporter snapshots and retain newer individual updates', async () => {
  const page = await libraryPage();
  const result = await page.evaluate(async () => {
    const { providedPlugins, UPDATE } = await import('./plugin-repository.js');
    const bundled = await providedPlugins();
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(UPDATE, { create: true });
    async function write(dir, path, text) {
      const file = await (await dir.getFileHandle(path, { create: true })).createWritable();
      await file.write(text);
      await file.close();
    }
    const snapshot = await folder.getDirectoryHandle('snapshot-test', { create: true });
    const newer = { id: 'markdown', source: 'new', release: '99.0.0', library: { helper: 'new' } };
    await write(snapshot, 'plugins.json', JSON.stringify({
      version: '0.0.0', library: {}, plugins: [{ id: 'epub', source: 'old' }, newer],
    }));
    await write(folder, 'current', 'snapshot-test');
    const active = await providedPlugins();
    return {
      version: active.version === bundled.version,
      scripts: JSON.stringify(active.library) === JSON.stringify(bundled.library),
      plugins: JSON.stringify(active.plugins) === JSON.stringify(bundled.plugins.map(p => p.id === newer.id ? newer : p)),
    };
  });
  assert.deepEqual(result, { version: true, scripts: true, plugins: true });
});

test('Debugging simulates plugin updates in one Library tab without changing installed plugins', async () => {
  const page = await tabShowing(`chrome-extension://${id}/library.html`);
  watched(page, 'plugin simulation');
  try {
    const gear = page.getByRole('button', { name: 'Settings', exact: true });
    await gear.click();
    const settings = page.locator('dialog.settings-sheet');
    const debug = settings.getByRole('tab', { name: 'Debugging' });
    const plugins = settings.getByRole('tab', { name: 'Plugins' });
    const pick = settings.getByRole('group', { name: 'Plugins to simulate' });
    const all = pick.getByLabel('All built-in plugins');
    const simulate = settings.getByRole('button', { name: 'Simulate update' });
    const current = shippedPluginVersion('jsonl');
    const next = bumpPatch(current, 1);
    await debug.click();
    await all.check();
    await all.uncheck();
    assert.ok(await simulate.isDisabled());
    await pick.getByLabel(/Sections JSONL/).check();
    const before = await page.evaluate(() => chrome.storage.local.get('pluginsUpdate'));
    await simulate.click();
    await plugins.getByText('1', { exact: true }).waitFor();
    await settings.getByRole('button', { name: 'Cancel' }).click();
    await page.locator('button.marked[aria-label="Settings"]').click();
    const row = settings.locator('li.plugin', { hasText: 'Sections JSONL' });
    const download = row.getByRole('button', { name: /^Update Sections JSONL/ });
    await download.waitFor();
    await plugins.locator('.notice-count').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('button.marked[aria-label="Settings"]').count(), 0);
    assert.equal(await download.textContent(), next);
    await download.focus();
    await row.getByText(`Simulated update · Version ${next}`).waitFor();
    await download.press('Escape');
    await row.locator('.plugin-notes').waitFor({ state: 'hidden' });
    await download.click();
    await row.locator('.plugin-version', { hasText: next }).waitFor();
    await debug.click();
    assert.ok(await pick.getByLabel(/Sections JSONL/).isChecked());
    await pick.getByLabel(/EPUB/).check();
    await pick.getByLabel(/GitHub Markdown/).check();
    await pick.getByText('3 of 10 selected').waitFor();
    assert.ok(await all.evaluate((input) => input.indeterminate));
    await simulate.click();
    await plugins.getByText('3', { exact: true }).waitFor();
    await screenshot(page, 'debug-plugin-selection');
    await plugins.click();
    await settings.getByText('Simulation · 3 updates available').waitFor();
    assert.deepEqual(await settings.locator('.plugin-update').evaluateAll((buttons) =>
      buttons.map((button) => button.ariaLabel)), ['Update EPUB (.epub)', 'Update GitHub Markdown', 'Update Sections JSONL (.jsonl)']);
    await download.click();
    await settings.getByText('Simulation · 2 updates available').waitFor();
    await settings.getByRole('button', { name: 'Update all' }).click();
    await settings.getByText('Simulation · Up to date').waitFor();
    await debug.click();
    await all.check();
    await pick.getByText('10 of 10 selected').waitFor();
    await simulate.click();
    await screenshot(page, 'debug-plugin-updates');
    await plugins.click();
    await plugins.locator('.notice-count').waitFor({ state: 'hidden' });
    await settings.locator('.plugin-update').nth(9).waitFor();
    const edges = await settings.locator('.plugin-update').evaluateAll((buttons) =>
      buttons.map((button) => button.getBoundingClientRect().right));
    assert.equal(new Set(edges).size, 1, 'Update buttons line up across short and long plugin titles');
    assert.ok(await settings.locator('.plugin-update').evaluateAll((buttons) => {
      const center = ({ y, height }) => y + height / 2;
      return buttons.every((button) => Math.abs(center(button.getBoundingClientRect())
        - center(button.closest('li').querySelector('.switch').getBoundingClientRect())) < 1);
    }));
    await screenshot(page, 'aligned-plugin-updates');
    await settings.getByRole('button', { name: 'Update all' }).click();
    await settings.getByText('Simulation · Up to date').waitFor();
    await settings.getByRole('button', { name: 'End simulation' }).click();
    await row.locator('.plugin-version', { hasText: current }).waitFor();
    await settings.getByRole('button', { name: 'Check for Updates' }).waitFor();
    assert.deepEqual(await page.evaluate(() => chrome.storage.local.get('pluginsUpdate')), before);
    assert.equal(await page.evaluate(async () => (await import('./plugin-repository.js')).revisionInUse()), null);
  } finally {
    await page.close();
  }
});

test('checks for built-in plugin updates, badges Settings, applies opt-in updates, and rejects invalid update commits', async () => {
  const book = await openHandbook();
  await book.evaluate((source) => chrome.storage.local.set({ pluginsRepository: source }),
    { head: `${base}/js-plugins/head`, trees: `${base}/js-plugins/trees`, files: `${base}/js-plugins/files` });
  const versioned = (version, changes, jsonl) => (path, text) => {
    if (path === 'index.json') {
      const index = JSON.parse(text);
      return JSON.stringify({ ...index, version, changes: [...changes, ...index.changes] });
    }
    return path === 'jsonl.js' ? jsonl(text) : text;
  };
  const baseVersion = shippedPluginsVersion();
  const nextVersion = bumpPatch(baseVersion, 1);
  const brokenVersion = bumpPatch(baseVersion, 3);
  const jsonlVersion = shippedPluginVersion('jsonl');
  const settingsButton = book.getByRole('button', { name: 'Settings', exact: true });
  try {
    pluginsRepository.revision = 'a1'.repeat(20);
    pluginsRepository.changed = versioned(nextVersion, [{ version: nextVersion, changes: ['Sections JSONL numbers its records'] }],
      (text) => text.replace(`version: "${jsonlVersion}"`, 'version: "9.9.9"'));
    let settings = await pluginSettings(book);
    await settings.locator('.plugin-name', { hasText: `Sections JSONL (.jsonl) ${jsonlVersion}` }).waitFor();
    const tab = settings.getByRole('tab', { name: 'Plugins', exact: true });
    const jsonl = settings.locator('li.plugin', { hasText: 'Sections JSONL' });
    const update = jsonl.getByRole('button', { name: /^Update Sections JSONL/ });
    const height = (await jsonl.boundingBox()).height;
    await settings.getByRole('tab', { name: 'Content Updates' }).click();
    await book.evaluate(() => chrome.runtime.sendMessage({ to: 'background', command: 'checkPlugins' }));
    await tab.getByText('1', { exact: true }).waitFor();
    assert.match(await settingsButton.getAttribute('title'), /1 plugin update/);
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
    await settings.waitFor({ state: 'detached' });
    await revealTitleBar(book);
    await settingsButton.click();
    await update.waitFor();
    await tab.locator('.notice-count').waitFor({ state: 'hidden' });
    assert.equal(await book.locator('button.tool.marked').count(), 0);
    assert.equal(await settings.locator('.plugin-update').count(), 1);
    assert.equal(await update.textContent(), `Release ${nextVersion}`);
    assert.equal(await jsonl.getByRole('img', { name: 'Built into ReadKnit' }).count(), 1);
    assert.equal(await jsonl.getByText('Enabled', { exact: true }).count(), 0);
    assert.ok((await jsonl.boundingBox()).height <= height + 1);
    await update.hover();
    await jsonl.getByText('Sections JSONL numbers its records').waitFor();
    const link = jsonl.getByRole('link', { name: 'Full release notes' });
    await link.hover({ timeout: 3000 });
    assert.equal(await link.getAttribute('href'), `https://github.com/ReadKnit/js-plugins/blob/${pluginsRepository.revision}/index.json`);
    await screenshot(book, 'plugin-notes');
    await settings.getByRole('tab', { name: 'Content Updates' }).click();
    await book.evaluate(() => chrome.runtime.sendMessage({ to: 'background', command: 'checkPlugins' }));
    assert.ok(await tab.locator('.notice-count').isHidden());
    await tab.click();
    await update.click();
    await settings.getByText('Up to date', { exact: true }).waitFor({ timeout: 30_000 });
    await settings.locator('.plugin-name', { hasText: 'Sections JSONL (.jsonl) 9.9.9' }).waitFor();
    assert.equal(await settings.locator('.plugin-update').count(), 0);
    assert.equal(await book.locator('button.tool.marked').count(), 0);
    await addedPlugins(settings, 0);

    pluginsRepository.revision = 'a2'.repeat(20);
    const multiVersion = bumpPatch(baseVersion, 2);
    const previous = pluginsRepository.changed;
    pluginsRepository.changed = (file, text) => {
      if (file === 'index.json') return JSON.stringify({ ...JSON.parse(text), version: multiVersion });
      if (file === 'library/html.js') return text + '\n// Shared HTML update';
      if (['epub.js', 'html.js', 'markdown.js', 'chunks.js'].includes(file)) {
        return text.replace(`version: "${shippedPluginVersion(file.slice(0, -3))}"`, 'version: "8.8.8"');
      }
      return previous(file, text);
    };
    const check = settings.getByRole('button', { name: 'Check for Updates' });
    await check.click();
    // The unchanged JSONL script also depends on the updated HTML helper.
    await settings.getByText('5 updates available').waitFor();
    assert.equal(timesAsked(`/js-plugins/files/${pluginsRepository.revision}/epub.js`), 0);
    const epub = settings.locator('li.plugin', { hasText: 'EPUB (.epub)' });
    await epub.getByRole('button', { name: /^Update EPUB/ }).waitFor();
    await screenshot(book, 'inline-updates');
    await epub.getByRole('button', { name: /^Update EPUB/ }).click();
    await epub.getByText('8.8.8').waitFor();
    const formats = await book.evaluate(async () => {
      const { providedPlugins } = await import('./plugin-repository.js');
      const { plugins, library } = await providedPlugins();
      return plugins.filter((plugin) => (plugin.library ?? library)['readknit/html'].includes('Shared HTML update'))
        .map((plugin) => plugin.id);
    });
    assert.deepEqual(formats, ['epub']);
    assert.equal(timesAsked(`/js-plugins/files/${pluginsRepository.revision}/html.js`), 0);
    const chunks = settings.locator('li.plugin', { hasText: 'Embedding Chunks' });
    await tab.locator('.notice-count').waitFor({ state: 'hidden' });
    pluginsRepository.revision = 'a3'.repeat(20);
    await check.click();
    await settings.getByText('4 updates available').waitFor();
    assert.equal(await settings.locator('.plugin-version', { hasText: '8.8.8' }).count(), 1);
    await settings.getByRole('button', { name: 'Update all' }).click();
    await settings.getByText('Up to date', { exact: true }).waitFor();
    await chunks.getByText('8.8.8').waitFor();

    pluginsRepository.revision = 'b2'.repeat(20);
    const multiple = pluginsRepository.changed;
    const broken = versioned(brokenVersion, [{ version: brokenVersion, changes: ['Broken'] }, { version: nextVersion, changes: ['Sections JSONL numbers its records'] }],
      () => 'module.exports = {};');
    pluginsRepository.changed = (file, text) => broken(file, multiple(file, text));
    await settings.getByRole('tab', { name: 'Content Updates' }).click();
    await book.evaluate(() => chrome.runtime.sendMessage({ to: 'background', command: 'checkPlugins' }));
    await tab.getByText('1', { exact: true }).waitFor();
    await tab.click();
    await update.waitFor();
    assert.equal(await update.textContent(), `Release ${brokenVersion}`);
    assert.equal(await jsonl.getByText('Sections JSONL numbers its records').count(), 0);
    await update.click();
    await settings.getByText('jsonl.js is not a valid plugin: Script does not export a valid plugin').waitFor({ timeout: 30_000 });
    await update.waitFor();
    await settings.locator('.plugin-name', { hasText: 'Sections JSONL (.jsonl) 9.9.9' }).waitFor();
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
    await settings.waitFor({ state: 'detached' });

    await chooseOnly(await exportOptions(book), 'Sections JSONL (.jsonl)');
    await exportedFrom(book.locator('dialog.export-sheet'), /Saved to Downloads: .*\.jsonl/);
  } finally {
    await book.evaluate(async () => {
      await chrome.storage.local.remove(['pluginsRepository', 'pluginsUpdate']);
      await (await navigator.storage.getDirectory()).removeEntry('plugins-update', { recursive: true }).catch(() => {});
    });
    await chooseOnly(await exportOptions(book), 'EPUB (.epub)');
    await exportedFrom(book.locator('dialog.export-sheet'), /Saved to Downloads: .*\.epub/);
  }
});

async function setEnabled(settings, name, enabled) {
  const toggle = await settings.getByRole('checkbox', { name: `Enable ${name}`, exact: true }).elementHandle();
  assert.equal(await toggle.isChecked(), !enabled);
  await toggle.click();
  await settings.page().waitForFunction((listed) => !listed.isConnected, toggle);
  assert.equal(await settings.getByRole('checkbox', { name: `Enable ${name}`, exact: true }).isChecked(), enabled);
}

test('disabling built-in plugins hides them from Export while keeping the reader working, and shows an empty-state prompt when all are off', async () => {
  const crawled = await seedHandbook();
  let book = await openBookWithId(crawled);
  const names = Object.values(EXPORTER_PLUGINS);
  const dismissSaved = async () => {
    const saved = book.locator('.task-lines p.ok', { hasText: 'Saved to Downloads: ' });
    await saved.getByRole('button', { name: 'Dismiss' }).click();
    await saved.waitFor({ state: 'detached' });
  };
  let options = await exportOptions(book);
  await chooseOnly(options, EXPORTER_PLUGINS.epub);
  await options.getByRole('checkbox', { name: EXPORTER_PLUGINS.markdown, exact: true }).check();
  await exportedFrom(options, /Saved to Downloads: /);
  await dismissSaved();

  let settings = await pluginSettings(book);
  await setEnabled(settings, EXPORTER_PLUGINS.epub, false);
  assert.equal(await settings.locator('li.plugin .plugin-shipped').count(), 10);
  await screenshot(book, 'settings-plugins-built-in-off');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  options = await exportOptions(book);
  await options.getByRole('checkbox', { name: EXPORTER_PLUGINS.markdown, exact: true }).waitFor();
  assert.equal(await options.getByRole('checkbox', { name: EXPORTER_PLUGINS.epub, exact: true }).count(), 0);
  const { path } = await exportedFrom(options, /Saved to Downloads: /);
  assert.ok(originalName(path).includes('.markdown.zip'), path);
  await dismissSaved();

  book = await openBookWithId(crawled);
  await book.frameLocator('iframe.preview').locator('h3', { hasText: 'Moving a Tally' }).waitFor();

  settings = await pluginSettings(book);
  for (const name of names.filter((name) => name !== EXPORTER_PLUGINS.epub)) {
    await setEnabled(settings, name, false);
  }
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  await book.locator('#sidebar .book-row.selected').hover();
  await book.locator('#sidebar .book-row.selected').click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Export Selection' }).click();
  const none = book.locator('.task-lines p.error', { hasText: 'No export plugins are enabled.' });
  await none.getByRole('button', { name: 'Open Plugins' }).click();
  await none.waitFor({ state: 'detached' });
  settings = book.locator('dialog.settings-sheet');
  await settings.getByRole('checkbox', { name: `Enable ${EXPORTER_PLUGINS.epub}`, exact: true }).waitFor();

  for (const name of names) {
    await setEnabled(settings, name, true);
  }
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  options = await exportOptions(book);
  for (const name of names) {
    const chosen = [EXPORTER_PLUGINS.epub, EXPORTER_PLUGINS.markdown].includes(name);
    assert.equal(await options.getByRole('checkbox', { name, exact: true }).isChecked(), chosen, name);
  }
  await options.getByRole('button', { name: 'Cancel', exact: true }).click();
  await options.waitFor({ state: 'detached' });
});

test('chapter preview follows the saved order even with a custom exporter that reverses it', async () => {
  const crawled = await seedHandbook();
  let book = await openBookWithId(crawled);
  let settings = await pluginSettings(book);
  await addPluginFile(settings, 'my-epub.js', `module.exports = {
    metadata: { id: 'epub', name: 'My EPUB', description: 'The chapters last first', version: '1.0.0' },
    render(document, capabilities, output) {
      const titles = [];
      const walk = (sections) => sections.forEach((section) => { titles.push(section.title); walk(section.sections); });
      walk(document.sections);
      const page = (title) => '<html><body><h2 class="mine">' + title + '</h2></body></html>';
      output.write('META-INF/container.xml', '<container><rootfiles><rootfile full-path="Book/book.opf"/></rootfiles></container>');
      output.write('Book/book.opf', '<package><manifest>' + titles.map((t, at) => '<item id="c' + at + '" href="Pages/' + at + '.xhtml.html"/>').join('')
        + '</manifest><spine>' + titles.map((t, at) => '<itemref idref="c' + at + '"/>').reverse().join('') + '</spine></package>');
      titles.forEach((title, at) => output.write('Book/Pages/' + at + '.xhtml.html', page(title)));
    },
  };`);
  await settings.getByText('Added My EPUB 1.0.0.').waitFor({ timeout: 30_000 });
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();

  book = await openBookWithId(crawled);
  const titles = (await chaptersOf(book).allTextContents()).map((title) => title.trim());
  const preview = book.frameLocator('iframe.preview');
  await preview.locator('.rk-chapter[aria-current] > h1.title_head', { hasText: titles[0] }).waitFor();
  assert.equal(await preview.locator('h2.mine').count(), 0);
  await openChapters(book);
  await chaptersOf(book).last().click();
  await preview.locator('.rk-chapter[aria-current] > h1.title_head', { hasText: titles.at(-1) }).waitFor();

  settings = await pluginSettings(book);
  await settings.getByRole('button', { name: 'Remove My EPUB' }).click();
  await settings.getByText('Removed My EPUB.').waitFor();
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  book = await openBookWithId(crawled);
  await preview.locator('.rk-chapter[aria-current] > h1.title_head', { hasText: titles.at(-1) }).waitFor();
  await openChapters(book);
  await chaptersOf(book).first().click();
  await book.frameLocator('iframe.preview').locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  assert.equal(await book.frameLocator('iframe.preview').locator('h2.mine').count(), 0);
});

test('keeps original WebP images in Markdown while transcoding opaque/transparent WebP to JPEG/PNG in EPUB', async () => {
  const book = await bookOfPage(`${base}/pictures.html`);
  await loadedImages(book, 2);

  const epub = await exportedOf(book, EXPORTER_PLUGINS.epub);
  const names = [...epub.files.keys()].filter((name) => name.startsWith('Images/') && !name.endsWith('/'));
  assert.deepEqual(names.map((name) => name.split('.').pop()).sort(), ['jpg', 'png']);
  const [jpg, png] = ['jpg', 'png'].map((extension) => names.find((name) => name.endsWith(`.${extension}`)));
  const opf = epub.files.get('content.opf').toString();
  assert.match(opf, new RegExp(`href="${jpg}" media-type="image/jpeg"`));
  assert.match(opf, new RegExp(`href="${png}" media-type="image/png"`));
  const chapter = epub.files.get('Texts/file-1.html').toString();
  assert.ok(chapter.includes(`src="../${jpg}"`) && chapter.includes(`src="../${png}"`), chapter);
  const drawn = await book.evaluate(async ([jpeg, png]) => {
    const bitmap = (bytes, type) => createImageBitmap(new Blob([new Uint8Array(bytes)], { type }));
    const [pie, mark] = await Promise.all([bitmap(jpeg, 'image/jpeg'), bitmap(png, 'image/png')]);
    const canvas = new OffscreenCanvas(mark.width, mark.height);
    const context = canvas.getContext('2d');
    context.drawImage(mark, 0, 0);
    return { pie: [pie.width, pie.height], mark: [mark.width, mark.height], alpha: [0, 63].map((x) => context.getImageData(x, 10, 1, 1).data[3]) };
  }, [[...epub.files.get(jpg)], [...epub.files.get(png)]]);
  assert.deepEqual(drawn, { pie: [640, 400], mark: [64, 48], alpha: [255, 0] });

  const markdown = await exportedOf(book, EXPORTER_PLUGINS.markdown);
  assert.equal([...markdown.files.keys()].filter((name) => name.endsWith('.webp')).length, 2);
  assert.deepEqual([...markdown.files.keys()].filter((name) => /\.(jpg|png)$/.test(name)), []);
});

function rknitBuilt() {
  const rustCore = resolve(here, '../../rknit');
  execFileSync('cargo', ['build', '--quiet', '-p', 'rknit'], { cwd: rustCore });
  return resolve(rustCore, process.env.CARGO_TARGET_DIR || 'target', 'debug/rknit');
}

async function assistant(binary = rknitBuilt(), args = []) {
  const server = spawn(binary, ['mcp', '--chrome', ...args], { env: { ...process.env, HOME: profile }, stdio: ['pipe', 'pipe', 'ignore'] });
  const answers = new Map();
  function stopped(error) {
    for (const { reject } of answers.values()) reject(error);
    answers.clear();
  }
  server.on('error', stopped);
  server.on('exit', () => stopped(new Error('MCP server stopped')));
  createInterface({ input: server.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    answers.get(message.id)?.resolve(message);
    answers.delete(message.id);
  });
  const send = (message) => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  let asked = 0;
  const ask = (method, params) => new Promise((resolve, reject) => {
    if (server.exitCode !== null) return reject(new Error('MCP server stopped'));
    asked += 1;
    answers.set(asked, { resolve, reject });
    send({ id: asked, method, params });
  });
  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'extension.test', version: '0' } });
  send({ method: 'notifications/initialized' });
  return {
    async tools() {
      return (await ask('tools/list', {})).result.tools;
    },
    async call(name, args = {}) {
      const { result, error } = await ask('tools/call', { name, arguments: args });
      assert.ok(!error && !result.isError, JSON.stringify(error ?? result));
      return result.content[0].text;
    },
    close: () => server.kill(),
  };
}

async function mcpSettings(page) {
  await revealTitleBar(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.locator('dialog.settings-sheet');
  await settings.getByRole('tab').first().waitFor();
  assert.deepEqual(await settings.getByRole('tab').allTextContents(), ['Content Updates', 'MCP', 'Plugins', 'Debugging']);
  await settings.getByRole('tab', { name: 'MCP', exact: true }).click();
  await settings.locator('.settings-pane').waitFor();
  return {
    settings,
    share: settings.getByRole('checkbox', { name: 'Share the library with ReadKnit on this computer' }),
  };
}

test('MCP only reads on demand, keeps browser books and preferences, and disconnects immediately', async (t) => {
  await seedPage(base + '/book/reader.html');
  const seed = await bookOfPage(base + '/book/news.html?mcp');
  await seed.close();
  const page = await libraryPage();
  await page.goto(`chrome-extension://${id}/library.html`);
  const titles = () => page.locator('#sidebar .book-row .book-title').allTextContents();
  await page.locator('#sidebar .book-row').first().waitFor();
  const own = await page.evaluate(async () => (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books);
  const styled = own.at(-1);
  await page.evaluate((bookId) => chrome.storage.local.set({ bookPreferences: { [bookId]: { css: 'p { color: teal; }' } } }), styled.id);

  let { settings, share } = await mcpSettings(page);
  const commands = settings.locator('code.command');
  const picker = settings.locator('.mcp-picker');
  const master = settings.getByLabel('Select all books', { exact: true });
  assert.equal(await settings.getByRole('radio').count(), 0);
  assert.equal(await picker.count(), 0);
  assert.equal(await share.count(), 0);
  assert.deepEqual(await commands.allTextContents(), ['cargo install rknit', `rknit share --extension ${id}`]);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (text) => { window.copiedCommand = text; };
  });
  const checkCopy = async (i) => {
    const button = settings.locator('.command-row button').nth(i);
    const icon = await button.innerHTML();
    await button.click();
    assert.equal(await page.evaluate(() => window.copiedCommand), await commands.nth(i).textContent());
    assert.equal(await button.innerHTML(), icon);
    assert.equal(await page.evaluate(() => window.getSelection().toString()), '');
  };
  await screenshot(page, 'settings-mcp-setup');
  await checkCopy(0);
  await checkCopy(1);
  const retry = settings.getByRole('button', { name: 'Check again' });
  await retry.click();
  await settings.getByRole('alert').waitFor();
  assert.equal(await share.count(), 0);
  execFileSync(rknitBuilt(), ['share', '--extension', id, '--into', join(profile, 'NativeMessagingHosts')]);
  await retry.click();
  await settings.getByText('Disabled', { exact: true }).waitFor();
  assert.equal(await commands.count(), 0);
  assert.equal(await picker.count(), 0);
  assert.deepEqual(await page.evaluate(() => chrome.storage.local.get(['mcpEnabled', 'mcpProfile'])), {});
  await settings.getByRole('tab', { name: 'Content Updates' }).click();
  await settings.getByRole('tab', { name: 'MCP' }).click();
  await settings.getByText('Disabled', { exact: true }).waitFor();
  assert.equal(await commands.count(), 0);
  await share.check();
  await settings.getByText('Enabled', { exact: true }).waitFor();
  await picker.waitFor();
  assert.equal(await master.isChecked(), true);
  assert.equal(await picker.locator('.book-row input:checked').count(), own.length);
  assert.deepEqual(await settings.locator('.mcp-steps h3').allTextContents(),
    ['Select books', 'Connect your assistant', 'Try asking Claude']);
  // Some source builds support collections but predate the capability handshake.
  const confirmed = await settings.getByText(/may ignore collection filters/).count() === 0;
  const examples = ['list_documents', 'get_document', 'read_section', 'search'];
  if (confirmed) examples.unshift('list_collections');
  assert.deepEqual(await settings.locator('.mcp-examples code').allTextContents(), examples);
  const agents = settings.getByRole('group', { name: 'Assistant', exact: true });
  const agent = (name) => agents.getByRole('button', { name, exact: true });
  const app = settings.getByRole('combobox', { name: 'App', exact: true });
  assert.deepEqual(await agents.locator('button').allTextContents(), ['Claude', 'Codex', 'Gemini', 'Grok', 'Cursor', 'Other']);
  assert.equal(await app.inputValue(), 'claude-code');
  assert.equal(await commands.first().textContent(), 'claude mcp add --scope user --transport stdio readknit -- rknit mcp --chrome');
  await checkCopy(0);
  await settings.getByText('Check the connection', { exact: true }).click();
  await checkCopy(1);
  assert.equal(await commands.last().textContent(), 'claude mcp list');
  await app.selectOption('claude-desktop');
  const config = { mcpServers: { readknit: { command: 'rknit', args: ['mcp', '--chrome'] } } };
  assert.deepEqual(JSON.parse(await commands.textContent()), config);
  for (const name of ['Gemini', 'Cursor', 'Grok', 'Other']) {
    await agent(name).click();
    assert.equal(await agent(name).getAttribute('aria-pressed'), 'true');
    assert.equal(await app.count(), 0);
    const text = await commands.first().textContent();
    if (name === 'Grok') assert.equal(text, 'grok mcp add readknit -- rknit mcp --chrome');
    else if (name === 'Other') assert.equal(text, 'rknit mcp --chrome');
    else assert.deepEqual(JSON.parse(text), config);
  }
  await agent('Codex').click();
  assert.equal(await commands.first().textContent(), 'codex mcp add readknit -- rknit mcp --chrome');
  await app.selectOption('codex-config');
  await checkCopy(0);
  assert.match(await commands.textContent(), /^\[mcp_servers\.readknit\]/);
  await settings.getByText('Try asking Codex').waitFor();
  await settings.locator('.mcp-connect').evaluate(el => el.scrollIntoView({ block: 'center' }));
  await screenshot(page, 'settings-mcp-assistant');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.reload();
  ({ settings, share } = await mcpSettings(page));
  assert.equal(await agent('Codex').getAttribute('aria-pressed'), 'true');
  assert.equal(await app.inputValue(), 'codex-config');
  assert.equal(await master.isChecked(), true);
  const mcp = await assistant();
  t.after(() => mcp.close());
  await screenshot(page, 'settings-mcp');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  const listed = JSON.parse(await mcp.call('list_documents'));
  assert.deepEqual(listed, own.map(({ id, title, section_count, author }) => ({ id, title, section_count, ...(author && { author }) })));
  await assert.rejects(mcp.call('delete_document', { id: styled.id }));
  await assert.rejects(mcp.call('export', { id: styled.id, format: 'html', path: 'out.html' }));
  const kept = await page.evaluate(() => chrome.storage.local.get('bookPreferences'));
  assert.deepEqual(kept.bookPreferences, { [styled.id]: { css: 'p { color: teal; }' } });

  const book = await bookOfPage(`${base}/drawing.html`);
  await loadedImages(book, 1);
  const epub = await exportedOf(book, EXPORTER_PLUGINS.epub);
  const drawing = [...epub.files.keys()].find((name) => name.startsWith('Images/') && name.endsWith('.svg'));
  assert.ok(epub.files.get(drawing).equals(DRAWING), `${drawing} is not the drawing as the site served it`);
  await book.close();

  const visible = JSON.parse(await mcp.call('list_documents'));
  assert.equal(visible.length, own.length + 1);
  const [drawn] = visible;
  assert.equal(drawn.title, 'A large drawing');
  assert.match(await mcp.call('read_section', { id: drawn.id, section: 1 }), /A drawing of many lines, which a site serves as it was drawn\./);
  const [hit] = JSON.parse(await mcp.call('search', { query: 'drawing lines' }));
  assert.equal(hit.document_id, drawn.id);
  const outline = JSON.parse(await mcp.call('get_document', { id: drawn.id }));
  assert.equal(outline.sections[0].display_order, 1);
  await context.serviceWorkers()[0].evaluate(() => chrome.offscreen.closeDocument());
  assert.deepEqual(JSON.parse(await mcp.call('list_documents')), visible);
  const groupIds = [styled.id, drawn.id];
  await page.evaluate(async (ids) => {
    const { saveBookOrder } = await import('./preferences.js');
    await saveBookOrder(ids, ids, 'Research');
  }, groupIds);
  ({ settings, share } = await mcpSettings(page));
  await master.uncheck();
  assert.deepEqual(JSON.parse(await mcp.call('list_documents')), []);
  assert.equal(await settings.locator('.mcp-examples').count(), 0);
  const group = settings.getByLabel('Select all Research');
  await group.check();
  const selectedIds = async (collection) => JSON.parse(await mcp.call('list_documents', { collection })).map(({ id }) => id);
  assert.deepEqual(await selectedIds(), [drawn.id, styled.id]);
  assert.deepEqual(await selectedIds('Research'), [drawn.id, styled.id]);
  assert.deepEqual(await selectedIds('research'), []);
  const scoped = (collection) => mcp.call('search', { query: 'drawing lines', collection, limit: 1 }).then(JSON.parse);
  assert.equal((await scoped('Research'))[0].document_id, drawn.id);
  assert.deepEqual(await scoped('Unknown'), []);
  const drawingBox = settings.getByLabel('Select A large drawing', { exact: true });
  await drawingBox.uncheck();
  assert.equal(await group.evaluate((box) => box.indeterminate), true);
  assert.deepEqual(JSON.parse(await mcp.call('list_collections')), [{ name: 'Research', document_ids: [styled.id] }]);
  const tool = confirmed ? 'list_collections' : 'list_documents';
  const allowed = settings.getByLabel(tool, { exact: true });
  await allowed.uncheck();
  await assert.rejects(mcp.call(tool));
  await allowed.check();
  assert.deepEqual(await selectedIds(), [styled.id]);
  assert.deepEqual(await selectedIds('Research'), [styled.id]);
  assert.deepEqual(await scoped('Research'), []);
  assert.ok((await settings.locator('.mcp-examples').textContent()).includes(styled.title));
  assert.deepEqual(JSON.parse(await mcp.call('search', { query: 'drawing lines' })), []);
  await assert.rejects(mcp.call('get_document', { id: drawn.id }));
  await assert.rejects(mcp.call('read_section', { id: drawn.id, section: 1 }));
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  ({ settings, share } = await mcpSettings(page));
  assert.equal(await drawingBox.isChecked(), false);
  await share.uncheck();
  await settings.getByText('Disabled', { exact: true }).waitFor();
  assert.equal(await picker.count(), 0);
  await assert.rejects(mcp.call('list_documents'));
  await share.check();
  await picker.waitFor();
  assert.equal(await drawingBox.isChecked(), false);
  assert.deepEqual(await selectedIds(), [styled.id]);
  await drawingBox.check();
  assert.equal(await group.isChecked(), true);
  await master.uncheck();
  await master.check();
  assert.deepEqual(await selectedIds(), visible.map(({ id }) => id));
  await share.uncheck();
  await settings.getByText('Disabled', { exact: true }).waitFor();
  await assert.rejects(mcp.call('list_documents'));
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.evaluate(async (ids) => {
    const { removeCollection } = await import('./preferences.js');
    await removeCollection('Research', ids);
    await chrome.storage.local.remove('mcpSharing');
  }, groupIds);
  await page.reload();
  await page.locator('#sidebar .book-row').nth(own.length).waitFor();
  assert.deepEqual((await titles()).sort(), visible.map((book) => book.title).sort());
});

test('reordering chapters via drag/keyboard and inserting links persists custom order across refetches', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?arranged`);
  const popup = await popupOver(tab);
  await scanned(popup);
  await popup.getByText('Scanning for pages…').waitFor({ state: 'detached', timeout: 30_000 });
  await keepOnly(popup, ['4.1. What Is a Tally?', '4.2. Counting and Borrowing']);
  assert.ok(await rowOf(popup, 'This page').locator('input').isEnabled());
  assert.ok(await rowOf(popup, 'This page').locator('input').isChecked());

  const added = `${base}/book/news.html?arranged`;
  const adding = await addingBeside(popup, '4.2. Counting and Borrowing', 'below');
  await adding.getByLabel('Page URLs to add').fill(`${added} ${base}/book/ch04-03-windows.html`);
  await adding.getByRole('button', { name: 'Add', exact: true }).click();
  await popup.locator('.outline-bar', { hasText: /^5 of / }).waitFor();
  const checked = () => popup.locator('label.entry:has(input:checked) .entry-title').allTextContents();
  assert.deepEqual((await checked()).slice(1), ['4.1. What Is a Tally?', '4.2. Counting and Borrowing', added, '4.3. The Window Type']);

  await dragAbove(popup, '4.2. Counting and Borrowing', '4.1. What Is a Tally?');
  await popup.waitForFunction(() => {
    const titles = [...document.querySelectorAll('label.entry:has(input:checked) .entry-title')].map((title) => title.textContent);
    return titles.indexOf('4.2. Counting and Borrowing') < titles.indexOf('4.1. What Is a Tally?');
  });
  await rowOf(popup, added).locator('input').focus();
  await popup.keyboard.press('Alt+ArrowUp');
  const order = ['4.2. Counting and Borrowing', added, '4.1. What Is a Tally?', '4.3. The Window Type'];
  await popup.waitForFunction((order) => {
    const titles = [...document.querySelectorAll('label.entry:has(input:checked) .entry-title')].map((title) => title.textContent);
    return titles.slice(1).join() === order.join();
  }, order);
  await screenshot(popup, 'popup-arranged');

  const fetch = await started(popup, applyTo(popup, 5));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const book = await openFetchedBook(fetch);
  watched(book, 'the arranged book');
  await popup.close();
  await tab.close();

  const pages = [`${base}/book/toc.html?arranged`, `${base}/book/ch04-02-counting-and-borrowing.html`, added, `${base}/book/ch04-01-what-is-a-tally.html`, `${base}/book/ch04-03-windows.html`];
  const kept = await book.evaluate(async () => {
    const id = Number(new URLSearchParams(location.search).get('book'));
    const ask = async (command, details) => (await chrome.runtime.sendMessage({ to: 'engine', command, ...details })).value;
    const outline = await ask('outline', { id });
    const source = JSON.parse((await ask('state')).books.find((each) => each.id === id).source);
    return { chapters: outline.sections.map((section) => section.source_url), source, fresh: await ask('newPages', { id }) };
  });
  assert.deepEqual(kept.chapters, pages);
  assert.deepEqual([kept.source.toc, kept.source.includes_address, kept.source.arranged.map((page) => page.url)], ['merged', true, pages]);
  assert.deepEqual(kept.fresh, []);

  await refetchBook(book);
  await book.getByText('Downloaded from source.').waitFor({ timeout: 60_000 });
  const again = await book.evaluate(async () => {
    const id = Number(new URLSearchParams(location.search).get('book'));
    return (await chrome.runtime.sendMessage({ to: 'engine', command: 'outline', id })).value.sections.map((section) => section.source_url);
  });
  assert.deepEqual(again, pages);
  await book.close();
});

test('Settings → Advanced confirms each destructive action before resetting settings (keeping CSS and books), deleting all books, or resetting everything to its installed state', async () => {
  const book = await bookOfPage(`${base}/drawing.html?reset`);
  const kept = () => book.evaluate(async () => ({
    stored: await chrome.storage.local.get(null),
    atOnce: localStorage.getItem('downloadsAtATime'),
    books: (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books.map((each) => each.id),
  }));
  const before = (await kept()).books;
  const [bookId] = before;
  await book.evaluate(async (id) => {
    await chrome.storage.local.set({
      bookPreferences: { [id]: { css: 'p { color: teal; }', watchHours: 3 } },
      sourcePreferences: { watchHours: 24, muted: ['example.com'], css: { 'example.com': 'p { color: red; }' } },
      pluginOptions: { chunks: { size: 1 } },
    });
    localStorage.setItem('downloadsAtATime', '2');
  }, bookId);
  const advanced = async (name, accept, asks) => {
    await revealTitleBar(book);
    await book.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = book.locator('dialog.settings-sheet');
    await settings.getByRole('heading', { name: 'Advanced' }).waitFor();
    let asked = '';
    book.once('dialog', (dialog) => {
      asked = dialog.message();
      return accept ? dialog.accept() : dialog.dismiss();
    });
    const read = accept ? book.waitForEvent('load') : null;
    await settings.getByRole('button', { name, exact: true }).click();
    await read;
    assert.match(asked, asks);
    if (!accept) {
      await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
  };

  await revealTitleBar(book);
  await book.getByRole('button', { name: 'Settings', exact: true }).click();
  await book.locator('dialog.settings-sheet .danger-zone').scrollIntoViewIfNeeded();
  await screenshot(book, 'settings-advanced');
  await book.locator('dialog.settings-sheet').getByRole('button', { name: 'Cancel', exact: true }).click();
  await advanced('Reset All Settings', true, /^Reset all settings to their defaults\?/);
  let now = await kept();
  assert.deepEqual(now.stored.bookPreferences, { [bookId]: { css: 'p { color: teal; }' } });
  assert.deepEqual(now.stored.sourcePreferences, { watchHours: 0, muted: [], css: { 'example.com': 'p { color: red; }' } });
  assert.deepEqual([now.stored.pluginOptions, now.atOnce, now.books], [undefined, null, before]);

  await advanced('Delete All Content…', false, /^Delete every book in the library\?\n\nThis cannot be undone\./);
  assert.deepEqual((await kept()).books, before);
  await advanced('Delete All Content…', true, /cannot be undone/);
  await book.getByRole('heading', { name: 'Welcome to ReadKnit' }).waitFor();
  now = await kept();
  assert.deepEqual([now.books, now.stored.bookPreferences], [[], undefined]);
  assert.deepEqual(now.stored.sourcePreferences.css, { 'example.com': 'p { color: red; }' });
  await book.close();

  const other = await bookOfPage(`${base}/drawing.html?everything`);
  await revealTitleBar(other);
  await other.getByRole('button', { name: 'Settings', exact: true }).click();
  let asked = '';
  other.once('dialog', (dialog) => {
    asked = dialog.message();
    return dialog.accept();
  });
  const read = other.waitForEvent('load');
  await other.locator('dialog.settings-sheet').getByRole('button', { name: 'Reset Everything…', exact: true }).click();
  await read;
  assert.match(asked, /^Reset everything\? This deletes every book in the library, your settings, custom CSS/);
  await other.getByRole('heading', { name: 'Welcome to ReadKnit' }).waitFor();
  const left = await other.evaluate(async () => ({
    stored: Object.keys(await chrome.storage.local.get(['bookPreferences', 'sourcePreferences', 'pluginOptions', 'plugins', 'mcpEnabled', 'mcpProfile'])),
    books: (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books.length,
  }));
  assert.deepEqual(left, { stored: [], books: 0 });
  await other.close();

  const tab = await tabShowing(`${base}/drawing.html?afresh`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  await popup.close();
  await tab.close();
});

test('toolbar popup sizes to the page picker and keeps Apply visible without scrolling', async () => {
  const library = await libraryPage();
  await tabShowing(`${base}/book/toc.html?toolbar`);
  await library.evaluate(() => chrome.action.openPopup());
  // A tab loading popup.html has a fixed viewport and cannot catch Chrome autosizing regressions.
  await library.waitForFunction(() => {
    const popup = chrome.extension.getViews({ type: 'popup' })[0];
    const list = popup?.document.querySelector('.popup-outline');
    const controls = popup?.document.querySelector('.fetch-row')?.getBoundingClientRect();
    return list?.scrollHeight > list?.clientHeight && popup.innerWidth === 540 && popup.scrollY === 0 &&
      controls?.bottom <= popup.innerHeight && controls.right <= popup.innerWidth;
  }, null, { timeout: 10000 });
  await library.evaluate(() => chrome.extension.getViews({ type: 'popup' })[0].document.querySelector('.destinations button:last-child').click());
  await library.waitForFunction(() => {
    const popup = chrome.extension.getViews({ type: 'popup' })[0];
    const grid = popup.document.querySelector('.format-grid');
    const controls = popup.document.querySelector('.fetch-row').getBoundingClientRect();
    return grid?.childElementCount === 10 && grid.clientHeight >= 30 &&
      controls.bottom <= popup.innerHeight && controls.right <= popup.innerWidth && popup.scrollY === 0;
  }, null, { timeout: 10000 });
});

test('popup exports survive engine loss and closing immediately after Apply', async () => {
  const tab = await tabShowing(base + '/book/toc.html?handoff');
  const library = await libraryPage();
  for (const [index, mode] of ['Download As', 'Both'].entries()) {
    const popup = await popupOver(tab);
    await scanned(popup);
    await popup.getByRole('button', { name: mode, exact: true }).click();
    await popup.locator('.popup-formats').getByLabel(/^EPUB/).waitFor();
    const apply = await thisPageAlone(popup);
    await apply.waitFor();
    await library.evaluate(() => chrome.runtime.sendMessage({ to: 'background', command: 'stopEngine' }));
    await apply.click();
    await popup.close();
    const items = await waitUntil(async () => {
      const saved = await library.evaluate(() => chrome.downloads.search({ state: 'complete' }));
      return saved.length > index && saved;
    }, mode + ' after closing the popup');
    assert.equal(items.length, index + 1);
    for (const item of items) assert.ok(unzipped(readFileSync(item.filename)).has('META-INF/container.xml'));
    const latest = await waitUntil(async () => {
      const [job] = await library.evaluate(async () => (await import('./messages.js')).engine('fetches'));
      return job?.state === 'done' && job;
    }, 'completed popup job');
    const links = await library.evaluate(async id => (await import('./messages.js')).engine('fetchLinks', { id }), latest.id);
    assert.deepEqual(links.processed.map(page => page.url), [tab.url()]);
    assert.equal(latest.exportOnly, mode === 'Download As');
    assert.equal(await library.evaluate(async () => (await (await import('./messages.js')).engine('state')).books.length), index);
  }
});

test('popup keeps destination controls visible, exports multiple formats without storing and can do both', async () => {
  const tab = await tabShowing(base + '/book/toc.html?destinations');
  const popup = await popupOver(tab);
  await scanned(popup);
  const mode = name => popup.getByRole('button', { name, exact: true }).click();
  await mode('Download As');
  const formats = popup.locator('.popup-formats');
  await formats.getByLabel(/^EPUB/).waitFor();
  await formats.getByText('Select all').click();
  assert.equal(await formats.locator('input:checked').count(), 10);
  for (const [width, height] of [[540, 600], [540, 498], [400, 380], [360, 350]]) {
    await popup.setViewportSize({ width, height });
    await screenshot(popup, 'export-popup-' + height);
    assert.ok(await popup.locator('.destinations').evaluate(row => row.scrollWidth <= row.clientWidth));
    const bounds = await popup.locator('.fetch-row').boundingBox();
    assert.ok(bounds.y + bounds.height <= height && bounds.x + bounds.width <= width, JSON.stringify(bounds));
    assert.ok(await formats.locator('.format-grid').evaluate(grid => grid.clientHeight >= 30 &&
      (innerHeight < 498 || grid.scrollHeight <= grid.clientHeight + 1)));
    assert.ok(await popup.locator('.popup-outline').evaluate(list => list.clientHeight >= 30));
  }
  await popup.setViewportSize({ width: 540, height: 600 });
  await mode('Embedding Chunks settings');
  await popup.locator('dialog select.candidates').waitFor();
  await mode('Done');
  await formats.getByText('Clear').click();
  assert.ok(await popup.locator('.fetch-row .primary').isDisabled());
  await formats.getByLabel(/^EPUB/).check();
  await formats.getByLabel(/^Sections JSONL/).check();
  await mode('Add to Library');
  assert.ok(await formats.isHidden());
  await mode('Download As');
  await popup.getByText('2 formats · 1 ZIP').waitFor();
  const button = await thisPageAlone(popup);
  const job = await started(popup, button);
  await job.getByText(/Saved to Downloads|Couldn't export/).waitFor({ timeout: 15000 });
  assert.match(await job.innerText(), /Saved to Downloads: .*\.zip/);
  assert.equal(await job.getByRole('button', { name: 'Show in library' }).count(), 0);
  const books = page => page.evaluate(async () => (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books);
  assert.equal((await books(popup)).length, 0);
  const [zip] = await popup.evaluate(() => chrome.downloads.search({ state: 'complete' }));
  const files = [...unzipped(readFileSync(zip.filename)).keys()];
  assert.ok(files.some(name => name.endsWith('.epub')) && files.some(name => name.endsWith('.jsonl')), files.join(', '));
  await mode('Both');
  await formats.getByLabel(/^Sections JSONL/).uncheck();
  await started(popup, button);
  await popup.close();
  const reopened = await popupOver(tab);
  const latest = reopened.locator('.fetch-item').first();
  await latest.getByText(/Saved to Downloads|Couldn't export/).waitFor({ timeout: 15000 });
  assert.match(await latest.innerText(), /Saved to Downloads: .*\.epub/);
  await latest.getByText('Saved to library.').waitFor();
  const [stored] = await books(reopened);
  assert.ok(stored);
  // Exporting an existing selection skips the duplicate prompt and preserves the stored copy.
  await reopened.getByRole('button', { name: 'Download As', exact: true }).click();
  await reopened.getByText('1 format', { exact: true }).waitFor();
  const again = await started(reopened, reopened.locator('.fetch-row .primary'));
  await again.getByText(/Saved to Downloads: .*\.epub/).waitFor({ timeout: 15000 });
  assert.deepEqual((await books(reopened)).map(book => book.id), [stored.id]);
});

test('starting a fetch scrolls its progress card into view in a short popup window', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?view`);
  const popup = await popupOver(tab);
  await scanned(popup);
  await keepOnly(popup, ['4.2. Counting and Borrowing']);

  await popup.setViewportSize({ width: 400, height: 380 });
  const controls = await popup.locator('.fetch-row').boundingBox();
  assert.ok(controls.y + controls.height <= popup.viewportSize().height);
  assert.ok(controls.x + controls.width <= popup.viewportSize().width);
  assert.ok(await popup.locator('.popup-outline').evaluate(list => list.scrollHeight > list.clientHeight));
  await screenshot(popup, 'short-picker');
  const fetch = await started(popup, applyTo(popup, 2));
  await popup.waitForFunction((item) => {
    const at = document.querySelector(`.fetch-item[data-fetch="${item}"]`).getBoundingClientRect();
    return at.top >= 0 && at.bottom <= window.innerHeight && at.left >= 0 && at.right <= window.innerWidth;
  }, await fetch.getAttribute('data-fetch'));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const card = await fetch.boundingBox();
  assert.ok(card.y + card.height <= popup.viewportSize().height);
  const surface = await popup.locator('.popup-surface').boundingBox();
  assert.equal(surface.x, 0);
  assert.equal(surface.width, popup.viewportSize().width);
  await screenshot(popup, 'short-popup');
  await popup.close();
  await tab.close();
});

test('the library and popup track discovered links while only the first page is saved', async () => {
  const book = await libraryPage();
  // The fetch discovers three links that were absent from the original tab.
  const tab = await context.newPage();
  await tab.route('**/references.html', route => route.fulfill({
    contentType: 'text/html',
    body: `<title>Plain Links</title><div><ul>
      <li><a href="/excluded">Excluded page</a></li>
      <li><a href="/other">Other page</a></li>
      <li><a href="/last">Last page</a></li>
    </ul></div>`,
  }));
  await tab.goto(`${base}/references.html`);
  const popup = await popupOver(tab);
  await scanned(popup);
  await rowOf(popup, 'Excluded page').waitFor();
  const button = await thisPageAlone(popup, { includeReferenced: true });
  const referenced = popup.getByLabel('Include referenced pages');
  assert.equal(await referenced.isChecked(), true);
  slower.set('/extra/three', 10_000);
  const fetch = await started(popup, button);
  const row = book.locator('#sidebar .book-row', { hasText: 'Plain Links' });
  const task = book.locator('.task-lines p.working', { hasText: 'Plain Links' });
  for (const area of [fetch, task]) {
    await area.getByText(/3 of 4 pages/).waitFor();
    assert.equal(await area.locator('progress').evaluate((bar) => bar.position), 3 / 4);
  }
  assert.equal(timesAsked('/excluded'), 0);
  await fetch.locator('summary').click();
  await fetch.locator('.processing a[href$="/extra/three"]').waitFor();
  const processed = await fetch.locator('.processed a').evaluateAll(links => links.map(link => link.pathname));
  assert.deepEqual(processed, ['/references.html', '/extra/one', '/extra/two']);
  assert.match(await row.getAttribute('aria-description'), /3 of 4 pages/);
  const outline = await popup.locator('.popup-outline').elementHandle();
  const cancel = await task.getByRole('button', { name: 'Cancel' }).elementHandle();
  await context.serviceWorkers()[0].evaluate(async () => {
    const { refetches } = (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value;
    const active = Object.values(refetches).find(task => task.first && task.isWorking);
    active.fetch.progressText = 'Test progress';
    await chrome.runtime.sendMessage({ type: 'changed', refetches }).catch(() => {});
  });
  await task.getByText(/Test progress/).waitFor();
  await fetch.getByText(/Test progress/).waitFor();
  assert.ok(await outline.evaluate(node => node.isConnected));
  assert.ok(await cancel.evaluate(node => node.isConnected));
  assert.match(await row.getAttribute('aria-description'), /Test progress/);
  assert.equal(await row.locator('progress').evaluate((bar) => bar.position), 3 / 4);
  const stop = task.getByRole('button', { name: 'Cancel', exact: true });
  const keep = task.getByRole('button', { name: 'Keep downloading' });
  const confirm = task.getByRole('button', { name: 'Confirm cancellation' });
  await stop.dblclick();
  await waitUntil(() => confirm.isEnabled(), 'cancel confirmation');
  assert.ok(await keep.evaluate(button => document.activeElement === button));
  await keep.press('Escape');
  await stop.click();
  await keep.click();
  await stop.click();
  // A full refresh after a chapter save must preserve the pending confirmation.
  await context.serviceWorkers()[0].evaluate(() => chrome.runtime.sendMessage({ type: 'changed' }).catch(() => {}));
  await task.getByText(/Downloading: 3 of 4 pages/).waitFor({ timeout: 3000 });
  assert.ok(await keep.evaluate(button => document.activeElement === button));
  if (process.env.READKNIT_SCREENSHOTS) {
    await task.screenshot({ animations: 'disabled', path: join(process.env.READKNIT_SCREENSHOTS, 'library-cancel.png') });
  }
  await confirm.click();
  await book.locator('#sidebar .book-row[aria-description="1 page"]', { hasText: 'Plain Links' }).waitFor();
  assert.equal(await row.locator('progress').count(), 0);
  await popup.close();
  await tab.close();
});

test('chapter preview opens without reading export plugins', async () => {
  const book = await bookOfPage(base + '/book/reader.html');
  try {
    await book.addInitScript(() => {
      const fetch = window.fetch;
      window.pluginRequests = [];
      window.fetch = (url, ...args) => {
        if (String(url).includes('/plugins/')) {
          window.pluginRequests.push(String(url));
          throw new Error('Export plugins unavailable');
        }
        return fetch(url, ...args);
      };
    });
    await book.reload();
    await book.frameLocator('iframe.preview').locator('pre .hljs-keyword').first().waitFor();
    assert.deepEqual(await book.evaluate(() => window.pluginRequests), []);
  } finally {
    await book.close();
  }
});

test('chapter preview delays syntax highlighting until code approaches the viewport', async () => {
  const page = await tabShowing(`chrome-extension://${id}/library.html`);
  try {
    const initial = await page.evaluate(async () => {
      const { enhanceChapter } = await import('./reader.js');
      const frame = document.createElement('iframe');
      frame.id = 'chapter';
      frame.style.cssText = 'position:fixed;inset:0;width:500px;height:300px';
      document.body.append(frame);
      const doc = frame.contentDocument;
      const listing = '<pre><code class="language-javascript">const count = 42;</code></pre>';
      doc.body.innerHTML = listing + '<div style="height:5000px"></div>' + listing + listing;
      enhanceChapter(doc);
      // Search marks are added after enhancement, before the observer runs.
      doc.querySelectorAll('pre code')[2].innerHTML = 'const <mark>count</mark> = 42;';
      return [doc.querySelectorAll('.rk-code-bar').length, doc.querySelectorAll('.hljs-keyword').length];
    });
    assert.deepEqual(initial, [3, 0]);
    const blocks = page.frameLocator('#chapter').locator('pre');
    await blocks.first().locator('.hljs-keyword').waitFor();
    assert.equal(await blocks.nth(1).locator('.hljs-keyword').count(), 0);
    await blocks.nth(1).scrollIntoViewIfNeeded();
    await blocks.nth(1).locator('.hljs-keyword').waitFor();
    assert.equal(await blocks.last().locator('mark').textContent(), 'count');
  } finally {
    await page.close();
  }
});

test('rich chapter preview typesets math, highlights code and reversibly sorts data', async () => {
  const tab = await tabShowing(base + '/book/reader.html');
  const book = await bookOfTab(tab);
  const preview = book.frameLocator('iframe.preview');
  await preview.locator('blockquote').waitFor();
  await revealTitleBar(book);
  await book.getByRole('button', { name: 'Reading Tools' }).click();
  const tools = book.getByRole('group', { name: 'Reading tools' });
  for (const name of ['Inter', 'Literata', 'Serif']) {
    await tools.getByRole('button', { name, exact: true }).click();
    const fixed = await preview.locator('pre').first().evaluate(async pre => {
      const loaded = await document.fonts.load('16px "Source Code Pro Variable"', 'Wi');
      return loaded.length > 0 && [pre, pre.querySelector('code')].every(el =>
        getComputedStyle(el).fontFamily.startsWith('"Source Code Pro Variable"'));
    });
    assert.ok(fixed, name);
  }
  await tools.getByRole('button', { name: 'Done' }).click();
  await book.setViewportSize({ width: 1280, height: 1100 });
  await screenshot(book, 'rich-chapter');
  const selectedRowContrast = () => book.locator('#sidebar .book-row.selected').evaluate((row) => {
    const channel = (css) => {
      const ctx = new OffscreenCanvas(1, 1).getContext('2d');
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const lum = ([r, g, b]) => [r, g, b].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }).reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0);
    const style = getComputedStyle(row);
    const fg = lum(channel(style.color));
    const bg = lum(channel(style.backgroundColor));
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  });
  await book.emulateMedia({ colorScheme: 'dark' });
  assert.ok(await selectedRowContrast() >= 4.5, 'selected row contrast dropped immediately on dark mode switch');
  const fading = await book.locator('#sidebar .book-row.selected').evaluate(row =>
    row.getAnimations().some(animation => ['color', 'background-color'].includes(animation.transitionProperty)));
  assert.equal(fading, false, 'selected row colors must switch together without fading through low contrast');
  await book.locator('#sidebar .book-row.selected').evaluate((row) => Promise.all(row.getAnimations().map((a) => a.finished.catch(() => {}))));
  assert.ok(await selectedRowContrast() >= 4.5, 'selected row contrast dropped after transition on dark mode switch');
  await screenshot(book, 'rich-dark');
  await book.evaluate(() => {
    navigator.clipboard.writeText = async (value) => { window.copied = value; };
  });
  await preview.getByRole('button', { name: 'Copy code' }).click();
  assert.equal(await book.evaluate(() => window.copied), await tab.locator('pre').textContent());
  await book.setViewportSize({ width: 630, height: 720 });
  assert.ok(await preview.locator('html').evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.equal(await preview.locator('.rk-equation mfrac').count(), 1);
  assert.equal(await preview.locator('math msup').count(), 1);
  assert.equal(await preview.locator('math').count(), 3);
  assert.match(await preview.locator('body').textContent(), /between \$5 and \$10\. Keep \$x\$/);
  await preview.locator('pre .hljs-keyword').first().waitFor();
  await preview.getByRole('button', { name: 'Wrap lines' }).click();
  assert.equal(await preview.locator('pre').evaluate((el) => getComputedStyle(el).whiteSpace), 'pre-wrap');
  const sort = preview.getByRole('button', { name: 'Mean (°C)' });
  for (const first of ['North ridge', 'Greenhouse', 'Orchard']) {
    await sort.click();
    assert.equal(await preview.locator('td').first().textContent(), first);
  }
  await book.close();
  await tab.close();
});

async function createCollection(row, name) {
  const page = row.page();
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New Collection with Selection' }).click();
  const field = page.getByRole('textbox', { name: 'Collection name' });
  await field.waitFor();
  const box = await field.boundingBox();
  assert.ok((await page.locator('.collection:has(.rename-field) + .book-row').boundingBox()).y > box.y + box.height);
  await screenshot(page.locator('#sidebar'), 'collection-name');
  assert.ok(await field.evaluate(el => document.activeElement === el &&
    el.value === 'Untitled' && el.selectionStart === 0 && el.selectionEnd === el.value.length));
  await page.keyboard.type(name);
  await field.press('Enter');
  await page.locator(`.collection[title="${name.trim()}"]`).waitFor();
}

async function moveTo(row, name) {
  const page = row.page();
  await row.click({ button: 'right' });
  const move = page.getByRole('menuitem', { name: 'Move To', exact: true });
  assert.equal(await move.getAttribute('aria-expanded'), 'false');
  await move.click();
  assert.equal(await move.getAttribute('aria-expanded'), 'true');
  const choice = page.locator('.menu-choices').getByRole('menuitem', { name, exact: true });
  await screenshot(page, 'library-move');
  await screenshot(page.locator('.context-menu[role="menu"]:visible'), 'move-choices');
  await choice.press('ArrowLeft');
  assert.equal(await move.getAttribute('aria-expanded'), 'false');
  await move.press('ArrowRight');
  assert.ok(await page.locator('.menu-choices button:focus').count());
  await choice.click();
}

test('the footer creates empty collections with unique editable names', async () => {
  const page = await openHandbook();
  await page.getByRole('button', { name: 'Rearrange' }).click();
  const create = page.getByRole('button', { name: 'New Collection', exact: true });
  const field = page.getByRole('textbox', { name: 'Collection name' });
  await create.click();
  assert.equal(await field.inputValue(), 'Untitled');
  await field.press('Escape');
  await page.locator('.collection[title="Untitled"] .collection-count', { hasText: '0' }).waitFor();
  await create.click();
  assert.equal(await field.inputValue(), 'Untitled 2');
  await field.press('Enter');
  await page.reload();
  await page.locator('.collection[title="Untitled 2"]').waitFor();
  assert.equal(await page.locator('.collection').count(), 2);
});

test('custom book order and collections survive changes to sort and reloads', async () => {
  for (const path of ['/book/reader.html', '/book/news.html']) {
    const book = await bookOfPage(base + path);
    await book.close();
  }
  const page = await libraryPage();
  await page.reload();
  const rows = page.locator('#sidebar .book-row');
  await rows.nth(1).waitFor();
  const first = await rows.first().getAttribute('data-book');
  const second = await rows.nth(1).getAttribute('data-book');
  const row = (key) => page.locator('[data-book="' + key + '"]');
  const originalRow = await row(second).elementHandle();
  await row(second).dragTo(page.locator('.brand'));
  assert.ok(await originalRow.evaluate(el => el.isConnected && !el.classList.contains('dragging')));
  assert.equal(await page.locator('[data-drop]').count(), 0);
  await row(second).dragTo(row(first), { targetPosition: { x: 100, y: 4 } });
  const date = page.getByRole('button', { name: /Sort by date added/ });
  await page.getByRole('button', { name: 'Sort by date added, off' }).waitFor();
  assert.equal(await rows.first().getAttribute('data-book'), second);
  await date.click();
  await date.click();
  assert.equal(await rows.first().getAttribute('data-book'), first);
  await date.click();
  assert.equal(await rows.first().getAttribute('data-book'), second);
  await page.reload();
  await rows.first().waitFor();
  assert.equal(await rows.first().getAttribute('data-book'), second);

  const heading = page.locator('.collection', { hasText: 'Reading' });
  const topLevel = page.locator('.top-level-drop');
  const toggle = heading.getByRole('button', { name: 'Reading', exact: true });
  await createCollection(row(first), '  Reading  ');
  await moveTo(row(second), 'Reading');
  await page.locator('.collection + .book-row + .book-row[data-book="' + second + '"]').waitFor();
  assert.equal(await page.locator('.collection').count(), 1);
  // A pointer click updates the disclosure synchronously, without a double-click timer.
  assert.equal(await toggle.evaluate(el => {
    el.dispatchEvent(new MouseEvent('click', { detail: 1 }));
    return el.ariaExpanded;
  }), 'false');
  await row(first).waitFor({ state: 'detached' });
  await page.reload();
  await heading.locator('[aria-expanded=false]').waitFor();
  assert.equal(await row(second).count(), 0);
  await toggle.press('Enter');
  await row(first).waitFor();
  // Start dragging before looking for the temporary top-level target.
  await row(first).hover();
  const start = await row(first).boundingBox();
  await page.mouse.down();
  await page.mouse.move(start.x + 24, start.y + 10, { steps: 5 });
  await topLevel.waitFor();
  const opacity = await row(first).evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished));
    return Number(getComputedStyle(el).opacity);
  });
  assert.ok(opacity > 0 && opacity < 1);
  const target = await topLevel.boundingBox();
  await page.mouse.move(target.x + 40, target.y + 12, { steps: 8 });
  await page.mouse.up();
  await page.locator('.collection + .book-row[data-book="' + second + '"]').waitFor();
  await toggle.click();
  await heading.locator('[aria-expanded=false]').waitFor();
  await row(first).evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
  await row(first).dragTo(heading);
  await heading.locator('.collection-count', { hasText: '2' }).waitFor();
  await toggle.click();
  await page.locator('.collection + .book-row + .book-row[data-book="' + first + '"]').waitFor();
  await row(first).dragTo(row(second), { targetPosition: { x: 100, y: 4 } });
  await page.locator('.collection + .book-row[data-book="' + first + '"]').waitFor();
  await date.click();
  await date.click();
  await date.click();
  await page.reload();
  await heading.waitFor();
  assert.deepEqual(await rows.evaluateAll((all) => all.slice(0, 2).map((el) => el.dataset.book)), [first, second]);
  assert.equal(await topLevel.isVisible(), false);

  await createCollection(row(second), 'Reference');
  const reference = page.locator('.collection', { hasText: 'Reference' });
  await reference.waitFor();
  const names = page.locator('.collection-name');
  const grouped = await page.evaluateHandle(() => [...document.querySelectorAll('#sidebar .collection, #sidebar .book-row')]);
  await reference.dragTo(heading, { targetPosition: { x: 50, y: 4 } });
  await page.locator('.collection:first-child[title="Reference"]').waitFor();
  assert.ok(await grouped.evaluate(items => items.every(item => item.isConnected)));
  await grouped.dispose();
  await reference.locator('.collection-name').dblclick();
  const field = page.getByRole('textbox', { name: 'Collection name' });
  await field.fill('Canceled');
  await field.press('Escape');
  await reference.dblclick();
  await field.fill('  Study  ');
  await field.press('Enter');
  const study = page.locator('.collection[title="Study"]');
  await study.waitFor();
  await page.reload();
  await study.waitFor();
  assert.deepEqual(await names.allTextContents(), ['Study', 'Reading']);
  assert.equal(await rows.first().getAttribute('data-book'), second);
  await row(second).dragTo(row(first), { targetPosition: { x: 100, y: 4 } });
  const emptyStudy = study.locator('.collection-count', { hasText: '0' });
  await emptyStudy.waitFor();
  await page.reload();
  await emptyStudy.waitFor();
  assert.deepEqual(await names.allTextContents(), ['Study', 'Reading']);
  await row(second).dragTo(study);
  await study.locator('.collection-count', { hasText: '1' }).waitFor();
  await row(second).dragTo(row(first), { targetPosition: { x: 100, y: 4 } });
  await emptyStudy.waitFor();
  assert.deepEqual(await rows.evaluateAll((all) => all.slice(0, 2).map((el) => el.dataset.book)), [second, first]);

  const action = async (header, label) => {
    await header.hover();
    await header.click({ button: 'right' });
    await page.getByRole('menuitem', { name: label }).click();
  };
  await action(study, 'Remove Collection');
  await study.waitFor({ state: 'detached' });
  await toggle.click();
  await heading.locator('[aria-expanded=false]').waitFor();
  await heading.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Export Books…' }).click();
  const sheet = page.locator('dialog.export-sheet');
  await sheet.getByRole('heading', { name: 'Export 2 Books' }).waitFor();
  await chooseOnly(sheet, 'EPUB (.epub)');
  const { items } = await exportedFrom(sheet, /Saved to Downloads: .*\.zip/);
  assert.equal(unzipped(readFileSync(items[0].filename)).size, 2);
  await action(heading, 'Ungroup Books');
  await heading.waitFor({ state: 'detached' });
  await row(first).waitFor();
  await row(second).waitFor();
  assert.equal(await page.locator('.in-collection').count(), 0);

  await createCollection(row(second), 'Temporary');
  const temporary = page.locator('.collection[title="Temporary"]');
  for (const accept of [false, true]) {
    let prompt;
    page.once('dialog', (dialog) => {
      prompt = dialog.message();
      return accept ? dialog.accept() : dialog.dismiss();
    });
    await action(temporary, 'Delete Books…');
    assert.match(prompt, /Temporary.*1 book/);
  }
  await temporary.waitFor({ state: 'detached' });
  await row(second).waitFor({ state: 'detached' });
  assert.ok(await row(first).isVisible());
});

test('move selected books together and refetch the selection from the sidebar menu', async () => {
  const ids = [];
  for (const path of ['reader.html', 'news.html', 'ch04-03-windows.html']) {
    const book = await bookOfPage(`${base}/book/${path}?move-test`);
    ids.push(await book.locator('.book-row.selected').getAttribute('data-book'));
    await book.close();
  }
  const page = await libraryPage();
  await page.reload();
  const rows = page.locator('.book-row');
  const row = (id) => page.locator(`.book-row[data-book="${id}"]`);
  await row(ids[2]).waitFor();
  for (const sort of ['date added', 'title']) {
    const button = page.getByRole('button', { name: new RegExp('Sort by ' + sort) });
    if (await button.getAttribute('aria-pressed') === 'true') await button.click();
    if (await button.getAttribute('aria-pressed') === 'true') await button.click();
  }
  const [first, middle, last] = await rows.evaluateAll((all, keys) =>
    all.map((el) => el.dataset.book).filter((id) => keys.includes(id)), ids);
  const collection = page.locator('.collection[title="Together"]');
  const members = page.locator('.book-row.in-collection');
  const order = () => members.evaluateAll((all) => all.map((el) => el.dataset.book));
  for (const id of [last, first]) await row(id).click({ modifiers: ['ControlOrMeta'] });
  await page.getByRole('button', { name: 'Rearrange' }).click();
  await page.getByRole('button', { name: 'New Collection with Selection' }).click();
  const field = page.getByLabel('Collection name');
  await field.fill('Together');
  await field.press('Enter');
  await collection.waitFor();
  assert.deepEqual(await order(), [first, last]);
  assert.equal(await page.locator('.book-row.picked').count(), 2);

  await page.evaluate(() => {
    const original = DataTransfer.prototype.setDragImage;
    window.dragPreviews = [];
    DataTransfer.prototype.setDragImage = function (image, x, y) {
      const rows = [...image.querySelectorAll('.book-row')];
      window.dragPreviews.push({
        ids: rows.map((row) => row.dataset.book),
        grabbed: rows.find((row) => y >= row.offsetTop && y < row.offsetTop + row.offsetHeight)?.dataset.book,
      });
      original.call(this, image, x, y);
    };
  });
  // An unselected book moves alone even with an active selection.
  const topLevel = await row(middle).boundingBox();
  await row(middle).dragTo(collection);
  assert.deepEqual(await page.evaluate(() => window.dragPreviews), []);
  await collection.locator('.collection-count', { hasText: '3' }).waitFor();
  assert.deepEqual(await order(), [first, last, middle]);
  // Hover and selection follow the collection indent while the handles stay aligned.
  await row(middle).hover();
  const hovered = await row(middle).boundingBox();
  const picked = await row(first).boundingBox();
  assert.ok(hovered.x > topLevel.x);
  assert.equal(hovered.x + hovered.width, topLevel.x + topLevel.width);
  assert.equal(picked.x, hovered.x);
  assert.equal(picked.width, hovered.width);
  await row(last).dragTo(row(middle), { targetPosition: { x: 40, y: 24 } });
  await page.locator(`.collection + .book-row[data-book="${middle}"]`).waitFor();
  assert.deepEqual(await page.evaluate(() => window.dragPreviews), [{ ids: [first, last], grabbed: last }]);
  await page.locator('.book-drag-preview').waitFor({ state: 'detached' });
  assert.deepEqual(await order(), [middle, first, last]);
  await moveTo(row(first), 'Top level');
  await collection.locator('.collection-count', { hasText: '1' }).waitFor();
  await row(last).dragTo(collection);
  await collection.locator('.collection-count', { hasText: '3' }).waitFor();
  assert.deepEqual(await order(), [middle, first, last]);
  await page.getByRole('button', { name: 'Rearrange' }).click();
  await createCollection(row(last), 'Zines');
  await page.keyboard.press('Escape');
  const zines = page.locator('.collection[title="Zines"]');
  await zines.waitFor();
  await collection.locator('.collection-count', { hasText: '2' }).waitFor();
  for (const id of [first, last]) await row(id).click({ modifiers: ['ControlOrMeta'] });
  await page.getByRole('button', { name: 'Rearrange' }).click();
  await screenshot(page.locator('#sidebar'), 'bulk-rearrange');
  await row(first).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: '2 selected books' });
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Export Selection', 'Move to New Collection', 'Move To', 'Sync with Source', 'Delete Selection']);
  await menu.getByRole('menuitem', { name: 'Sync with Source' }).click();
  const refetches = await waitUntil(async () => {
    const tasks = await page.evaluate(async () => (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.refetches);
    return [first, last].every(id => tasks[id]?.first === undefined && tasks[id]?.fetch.state === 'done') && tasks;
  }, 'both selected books to finish refetching', 15_000);
  assert.ok(!refetches[middle] || refetches[middle].first);
  await moveTo(row(first), 'Together');
  await zines.locator('.collection-count', { hasText: '0' }).waitFor();
  await page.reload();
  await zines.locator('.collection-count', { hasText: '0' }).waitFor();
  await collection.waitFor();
  assert.deepEqual(await order(), [middle, first, last]);
  await collection.hover();
  await collection.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Ungroup Books' }).click();
  await collection.waitFor({ state: 'detached' });
  await zines.hover();
  await zines.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove Collection' }).click();
  await zines.waitFor({ state: 'detached' });
});

test('deleting the last book leaves an empty collection until explicitly removed', async () => {
  const page = await bookOfPage(base + '/book/reader.html?empty-collection');
  const row = page.locator('.book-row.selected');
  await createCollection(row, 'Keep');
  const heading = page.locator('.collection[title="Keep"]');
  await heading.waitFor();
  await row.hover();
  await row.click({ button: 'right' });
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('menuitem', { name: 'Delete Selection' }).click();
  await heading.locator('.collection-count', { hasText: '0' }).waitFor();
  await page.reload();
  await heading.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Collection' });
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Rename', 'Remove Collection']);
  await menu.getByRole('menuitem', { name: 'Rename' }).click();
  const field = page.getByRole('textbox', { name: 'Collection name' });
  await field.fill('Later');
  await field.press('Enter');
  const renamed = page.locator('.collection[title="Later"]');
  await renamed.hover();
  await renamed.click({ button: 'right' });
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Rename', 'Remove Collection']);
  await page.getByRole('menuitem', { name: 'Remove Collection' }).click();
  await renamed.waitFor({ state: 'detached' });
  await page.close();
});

test('a single page can be unchecked and offers link insertion without bulk or reorder controls', async () => {
  unavailable.set('/sitemap.xml', 404);
  const tab = await tabShowing(base + '/pictures.html?only');
  const popup = await popupOver(tab);
  await popup.setViewportSize({ width: 480, height: 600 });
  await scanned(popup);
  assert.equal(await popup.locator('.guide, .page-help').count(), 0);
  assert.equal(await popup.locator('.entry-row .grip, .outline-bar button.small').count(), 0);
  const row = popup.locator('.entry-row');
  await row.getByRole('checkbox').uncheck();
  await popup.getByText('0 of 1 page selected').waitFor();
  assert.ok(await popup.locator('.fetch-row .primary').isDisabled());
  await row.getByRole('checkbox').check();
  await row.focus();
  await row.locator('.insert.below').waitFor();
  await row.locator('.insert.below').click();
  await popup.getByLabel('Page URLs to add').waitFor();
  await popup.close();
  await tab.close();
});

test('capture and reading controls work without first-run tips or toolbar labels', async () => {
  const page = await libraryPage();
  await page.evaluate(() => localStorage.removeItem('libraryFolded'));
  const tab = await tabShowing(base + '/book/toc.html?controls');
  const popup = await popupOver(tab);
  await popup.setViewportSize({ width: 480, height: 600 });
  await popup.emulateMedia({ colorScheme: 'dark' });
  await scanned(popup);
  assert.equal(await popup.locator('select.candidates, .guide, .page-help').count(), 0);
  const outline = popup.locator('.popup-outline');
  const entry = outline.locator('.entry-row').filter({ has: popup.locator('input:enabled') }).first();
  await entry.hover();
  await entry.locator('.insert.above').waitFor();
  await entry.locator('.insert.below').waitFor();
  const fetchButton = await popup.locator('.fetch-row .primary').boundingBox();
  assert.ok(fetchButton.y + fetchButton.height <= 600);
  await entry.locator('input').uncheck();
  await popup.locator('.outline-bar', { hasText: '26 of 27' }).waitFor();
  await keepOnly(popup, ['4.1. What Is a Tally?', '4.2. Counting and Borrowing']);
  await putFirst(popup, '4.1. What Is a Tally?');
  const fetch = await started(popup, applyTo(popup, 3));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const book = await openFetchedBook(fetch);
  await book.frameLocator('iframe.preview').locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  const tools = book.getByRole('button', { name: 'Reading Tools' });
  await revealTitleBar(book);
  await tools.waitFor();
  assert.equal(await book.locator('.guide, .guide-label').count(), 0);
  const searchButtons = book.locator('.library-search button');
  assert.equal(await searchButtons.count(), 1);
  assert.equal(await searchButtons.getAttribute('aria-label'), 'Quick access');
  assert.equal(await tools.innerText(), '');
  await book.setViewportSize({ width: 680, height: 650 });
  assert.ok(await book.locator('.book-toolbar').evaluate((bar) => bar.scrollWidth <= bar.clientWidth));
  await book.setViewportSize({ width: 1280, height: 800 });
  await tools.click();
  await book.getByRole('group', { name: 'Reading tools' }).waitFor();
  await tools.click();
  await book.close();
  await popup.close();
  await tab.close();
});

test('library remains usable when the offscreen engine restarts during startup', async () => {
  const page = await libraryPage();
  for (let i = 0; i < 3; i++) {
    await page.getByRole('button', { name: 'Settings', exact: true }).waitFor();
    await context.serviceWorkers()[0].evaluate(() => chrome.offscreen.closeDocument());
    await page.reload();
    await page.getByRole('button', { name: 'Settings', exact: true }).waitFor();
    assert.equal(await page.locator('.sidebar-notice').textContent(), '');
  }
});

async function tourBrowser(t) {
  const folder = mkdtempSync(join(tmpdir(), 'readknit-tour-'));
  const browser = await launch(folder);
  t.after(async () => {
    await browser.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  });
  return browser;
}

const readerSteps = ['[aria-label="Settings"]', '[aria-label="Reading Tools"]', '[aria-label="Speak"]',
  '[aria-label="Reading mode"]', '.chapter-pager', '.chapters-button', '.quick-key', '.book-row', '.rearrange', '.sort-buttons'];

async function checkTourPlacement(page) {
  const blocked = await page.locator('.tour, .tour button, .tour-target').evaluateAll(elements => elements.flatMap(el => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    if (box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight ||
        !el.contains(hit) || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
      return [{ control: el.className, hit: hit?.className, box: box.toJSON() }];
    }
    return [];
  }));
  assert.deepEqual(blocked, []);
}

test('guided tour follows the popup, reader and collections without changing book choices', { timeout: 45000 }, async (t) => {
  const browser = await tourBrowser(t);
  const welcome = await installed(browser);
  await welcome.getByText('Welcome to ReadKnit').waitFor();
  const tab = await browser.newPage();
  await tab.goto(base + '/book/toc.html?tour');
  await screenshot(tab, 'page');
  const popup = await popupOver(tab);
  await popup.setViewportSize({ width: 480, height: 600 });
  await popup.emulateMedia({ colorScheme: 'dark' });
  await scanned(popup);
  assert.equal(await popup.locator('.tour').count(), 0);
  await screenshot(popup, 'popup-1');
  await keepOnly(popup, ['4.1. What Is a Tally?']);
  await screenshot(popup, 'popup-2');
  const fetch = await started(popup, applyTo(popup, 2));
  await fetch.getByText('Saved to library.').waitFor();
  await showInLibrary(fetch).waitFor({ timeout: 4000 });
  await screenshot(popup, 'popup-3');
  await browser.addInitScript(fakeVoices);
  const page = await openFetchedBook(fetch);
  watched(page, 'guided reader');
  page.setDefaultTimeout(4000);
  const next = page.locator('.tour-next');
  await page.locator('.tour-target[aria-label="Settings"]').click();
  await page.locator('dialog.settings-sheet').waitFor();
  await page.locator('.tour').waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await page.locator('.tour-target[aria-label="Reading Tools"]').click();
  await page.locator('.reading-tools:popover-open').waitFor();
  await page.locator('.tour').waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await page.locator('.tour-target[aria-label="Speak"]').waitFor();
  await next.click();
  await page.locator('.tour-target [aria-label="Continuous"]').click();
  await page.locator('[aria-label="Continuous"][aria-pressed=true]').waitFor();
  const jump = page.locator('.chapter-pager.tour-target [aria-label="Next chapter"]');
  await jump.hover();
  await jump.locator('.pager-hint').waitFor();
  const tip = await page.locator('.tour').boundingBox();
  assert.ok(tip.y + tip.height <= (await jump.locator('.pager-hint').boundingBox()).y);
  await jump.click();
  await page.locator('.pager-position strong', { hasText: '2' }).waitFor();
  await page.locator('.chapters-button.tour-target').click();
  await page.locator('.contents.expanded .chapter.selected').waitFor();
  await page.locator('.tour').waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await page.locator('.quick-key.tour-target').click();
  await page.locator('dialog.quick-access').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog.quick-access').waitFor({ state: 'detached' });
  await page.locator('.book-row.tour-target:focus').waitFor();
  assert.equal(await page.locator('.book-row').count(), 1);
  await next.click();
  await page.locator('.rearrange.tour-target').waitFor();
  await next.click();
  await page.locator('.sort-buttons.tour-target').waitFor();
  await next.click();
  await page.locator('.tour-toast button').click();
  await page.evaluate(() => chrome.runtime.sendMessage({ to: 'engine', command: 'sample' }));
  await page.locator('.book-row').nth(1).waitFor();
  assert.equal(await page.locator('.tour').count(), 0);

  const picker = await popupOver(tab);
  await scanned(picker);
  await keepOnly(picker, ['4.1. What Is a Tally?']);
  await rowOf(picker, 'This page').locator('input').uncheck();
  await applyTo(picker, 1).click();
  const another = await started(picker, picker.getByRole('dialog').getByRole('button', { name: 'Create new' }));
  await another.getByText('Saved to library.').waitFor();
  await page.locator('.book-row').nth(2).waitFor();
  const row = page.locator('.book-row').first();
  await createCollection(row, 'Field guides');
  await page.locator('.tour-film').waitFor();
  const heading = page.locator('.collection');
  await page.locator('.tour-cue', { hasText: 'Drag to collection' }).waitFor();
  await tourScreenshot(page, 'library-drop');
  await page.locator('.tour-cue', { hasText: 'Added' }).waitFor();
  await tourScreenshot(page, 'library-added');
  assert.equal(await heading.locator('.collection-count').textContent(), '1');
  await page.locator('.book-row:not(.in-collection)').first().dragTo(heading);
  await page.locator('.collection-count', { hasText: '2' }).waitFor();
  await page.locator('.tour-toast').waitFor();
  assert.equal(await page.locator('.tour-layer').count(), 0);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.tour-toast')).opacity === '1');
  await tourScreenshot(page, 'library-result');
  await page.locator('.tour-toast').waitFor({ state: 'detached', timeout: 7500 });
  await page.reload();
  await page.locator('.book-row').first().waitFor();
  assert.equal(await page.locator('.tour').count(), 0);

  const reading = await page.evaluate(() => localStorage.getItem('readingTools'));
  await revealTitleBar(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Debugging' }).click();
  const reopened = openingLibrary(browser, 'welcome');
  await page.getByRole('button', { name: 'Reset new user experience' }).click();
  await (await reopened).getByText('Welcome to ReadKnit').waitFor();
  const again = await popupOver(tab);
  await scanned(again);
  assert.equal(await again.locator('.tour').count(), 0);
  await again.close();
  await page.reload();
  await page.locator('.tour-target[aria-label="Settings"]').waitFor();
  // Freeze the desktop placement to check the layout before resize handlers run.
  const desktop = await page.locator('.tour').evaluateHandle(card => card.cloneNode(true));
  assert.ok(await page.locator('.tour').evaluate(card => card.getBoundingClientRect().left > 400));
  await page.setViewportSize({ width: 400, height: 700 });
  const right = await desktop.evaluate(card => {
    document.querySelector('.tour-layer').append(card);
    const edge = card.getBoundingClientRect().right;
    card.remove();
    return edge;
  });
  assert.ok(right <= 400, `Tour extends to ${right}px after resizing to 400px`);
  for (const [i, control] of readerSteps.entries()) {
    await page.locator(control + '.tour-target').waitFor();
    await checkTourPlacement(page);
    assert.equal(await page.locator('.tour .meta').textContent(), (i + 1) + '/' + readerSteps.length);
    await next.click();
  }
  await page.locator('.tour-toast button').click();
  assert.equal(await page.locator('.tour-layer, .tour-toast, .tour-example, dialog[open]').count(), 0);
  await page.locator('#sidebar').waitFor({ state: 'hidden' });
  assert.deepEqual(await page.locator('.collection-count').allTextContents(), ['2']);
  assert.equal(await page.evaluate(() => localStorage.getItem('readingTools')), reading);
});

async function tourScreenshot(page, name) {
  if (!process.env.READKNIT_SCREENSHOTS) return;
  await page.mouse.move(0, 0);
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter(a => a.effect.getTiming().iterations === 1 && a.effect.getTiming().duration < 600)
    .map(a => a.finished.catch(() => {}))));
  await screenshot(page, name);
}

test('reader tour arrows expose the real controls beside the tip without starting speech', { timeout: 35000 }, async t => {
  const browser = await tourBrowser(t);
  const page = await installed(browser);
  watched(page, 'reader tour');
  page.setDefaultTimeout(5000);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1024, height: 720 });
  await page.getByRole('button', { name: 'Download sample book' }).waitFor();
  await screenshot(page, 'install');
  assert.equal(await page.locator('.tour-layer').count(), 0);
  await page.locator('.welcome .primary').click();
  await page.frameLocator('iframe.preview').getByText('Reading the tide', { exact: true }).first().waitFor();
  const next = page.locator('.tour-next');
  const previous = page.locator('.tour-prev');
  async function check(index) {
    const target = page.locator(readerSteps[index] + '.tour-target');
    await target.waitFor();
    await checkTourPlacement(page);
    assert.equal(await page.locator('.tour .meta').textContent(), (index + 1) + '/' + readerSteps.length);
    const [rect, tip] = await target.evaluate(el => [
      el.getBoundingClientRect().toJSON(), document.querySelector('.tour').getBoundingClientRect().toJSON(),
    ]);
    assert.equal((await next.boundingBox()).height, 24);
    assert.equal(await next.getAttribute('aria-label'), index === readerSteps.length - 1 ? 'Finish tour' : 'Next');
    assert.equal(await previous.count(), index ? 1 : 0);
    assert.ok(tip.x + tip.width <= rect.x || tip.x >= rect.x + rect.width ||
      tip.y + tip.height <= rect.y || tip.y >= rect.y + rect.height, JSON.stringify({ index, rect, tip }));
    if (index < 4) {
      assert.ok(tip.y > rect.y + rect.height && tip.y < rect.y + rect.height + 30);
      assert.ok(tip.x < rect.x + rect.width / 2 && tip.x + tip.width > rect.x + rect.width / 2);
    }
  }
  for (let i = 0; i < readerSteps.length; i++) {
    await page.mouse.move(0, 0);
    await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {}))));
    await check(i);
    if (readerSteps[i] === '.chapter-pager') {
      await page.locator('.chapter-pager.visible').waitFor({ state: 'detached' });
      assert.equal(await page.locator('.pager-controls').evaluate(el => getComputedStyle(el).opacity), '1');
    }
    await tourScreenshot(page, 'reader-' + (i + 1));
    if (i < readerSteps.length - 1) await next.click();
  }
  for (let i = readerSteps.length - 2; i >= 0; i--) {
    await previous.click();
    await check(i);
  }
  await page.locator('.tour-skip').click();
  await page.locator('.tour-layer').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => localStorage.getItem('readknit.tour')), 'off');
  await openChapters(page);
  assert.equal(await page.locator('.chapter').count(), 3);
  assert.equal(await page.locator('.rail-toggle').count(), 0);
  await page.getByRole('button', { name: 'Speak', exact: true }).waitFor();
});

test('single-chapter tour skips the pager and follows keyboard selection through Rearrange', async () => {
  const first = await seedPage(base + '/book/news.html');
  await seedPage(base + '/book/reader.html');
  const page = await libraryPage();
  await page.evaluate(() => localStorage.setItem('readknit.tour', 'on'));
  await openBookWithId(first);
  page.setDefaultTimeout(5000);
  const next = page.locator('.tour-next');
  const steps = readerSteps.filter(control => control !== '.chapter-pager');
  for (const control of steps.slice(0, steps.indexOf('.quick-key'))) {
    await page.locator(control + '.tour-target').waitFor();
    await next.click();
  }
  await page.locator('.quick-key.tour-target').waitFor();
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('dialog.quick-access').waitFor();
  await page.keyboard.press('Escape');
  const row = page.locator('.book-row.tour-target:focus');
  await row.waitFor();
  assert.equal(await row.getAttribute('data-book'), String(first));
  const direction = await row.evaluate(el => el.previousElementSibling ? 'ArrowUp' : 'ArrowDown');
  await page.keyboard.press('Shift+' + direction);
  assert.notEqual(await row.getAttribute('data-book'), String(first));
  assert.equal(await page.locator('.book-row.picked').count(), 2);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.book-row.picked').count(), 0);
  await page.keyboard.press('ControlOrMeta+a');
  assert.equal(await page.locator('.book-row.picked').count(), 2);
  await page.keyboard.press('ArrowRight');
  await page.locator('.tour-next:focus').waitFor();
  await page.locator('.rearrange.tour-target').click();
  await page.locator('.selected-count.tour-target').waitFor();
  assert.equal(await page.locator('.tour .meta').textContent(), steps.length + '/' + steps.length);
  await page.keyboard.press('Escape');
  await page.locator('.sort-buttons.tour-target').waitFor();
  assert.equal(await page.locator('.book-row.picked').count(), 0);
  await page.getByRole('button', { name: 'New Collection', exact: true }).waitFor();
  await next.click();
  await page.locator('.tour-toast').waitFor();
});

test('narrow 400x700 library, export, and settings fit the viewport and settings tabs navigate by keyboard', async (t) => {
  const book = await bookOfPage(base + '/book/news.html?narrow');
  t.after(() => book.close());
  await book.setViewportSize({ width: 400, height: 700 });
  await book.evaluate(() => document.body.classList.remove('library-folded'));
  await book.locator('#sidebar .book-row.selected').waitFor();
  const toolbarEnd = await book.locator('.book-toolbar .toolbar-end').boundingBox();
  assert.ok(toolbarEnd.x >= 0 && toolbarEnd.x + toolbarEnd.width <= 400, JSON.stringify(toolbarEnd));
  await screenshot(book, 'narrow-400-sidebar');

  await book.locator('#sidebar .book-row.selected').hover();
  await book.locator('#sidebar .book-row.selected').click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Export Selection' }).click();
  const exportSheet = book.locator('dialog.export-sheet');
  await exportSheet.waitFor();
  const exportRects = await exportSheet.evaluate((sheet) => ({
    sheet: sheet.getBoundingClientRect().toJSON(),
    head: sheet.querySelector('.export-form-head').getBoundingClientRect().toJSON(),
    overflow: sheet.scrollWidth > sheet.clientWidth,
  }));
  assert.ok(exportRects.sheet.left >= 0 && exportRects.sheet.right <= 400, JSON.stringify(exportRects));
  assert.ok(exportRects.head.left >= 0 && exportRects.head.right <= 400, JSON.stringify(exportRects));
  assert.equal(exportRects.overflow, false);
  await screenshot(book, 'narrow-400-export');
  await book.keyboard.press('Escape');
  await exportSheet.waitFor({ state: 'detached' });

  await revealTitleBar(book);
  await book.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = book.locator('dialog.settings-sheet');
  await settings.waitFor();
  const settingsBox = await settings.boundingBox();
  assert.ok(settingsBox.x >= 0 && settingsBox.x + settingsBox.width <= 400, JSON.stringify(settingsBox));
  for (const label of ['Cancel', 'Save']) {
    const btnBox = await settings.getByRole('button', { name: label, exact: true }).boundingBox();
    assert.ok(btnBox.x >= 0 && btnBox.x + btnBox.width <= 400 && btnBox.y >= 0 && btnBox.y + btnBox.height <= 700, `${label}: ${JSON.stringify(btnBox)}`);
  }
  await screenshot(book, 'narrow-400-settings');

  const tabs = settings.locator('.settings-tabs [role="tab"]');
  const paneHeading = () => settings.locator('.settings-pane h2').textContent();
  await tabs.first().focus();
  await book.keyboard.press('ArrowRight');
  assert.equal(await tabs.nth(1).getAttribute('aria-selected'), 'true');
  assert.equal(await settings.getByRole('tabpanel').getAttribute('aria-label'), 'MCP');
  await book.keyboard.press('ArrowLeft');
  assert.equal(await tabs.first().getAttribute('aria-selected'), 'true');
  assert.equal(await paneHeading(), 'Content Updates');
  await book.keyboard.press('End');
  assert.equal(await tabs.last().getAttribute('aria-selected'), 'true');
  assert.equal(await paneHeading(), 'Debugging');
  await book.keyboard.press('Home');
  assert.equal(await tabs.first().getAttribute('aria-selected'), 'true');
  assert.equal(await paneHeading(), 'Content Updates');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('popup highlights and scrolls This page into view and checks Include referenced pages by default', async () => {
  const tab = await tabShowing(`${base}/book/ch08-02-labels.html`);
  const popup = await popupOver(tab);
  await scanned(popup);
  assert.equal(await popup.getByLabel('Include referenced pages').isChecked(), true);
  await popup.waitForFunction(() => {
    const box = document.querySelector('.popup-outline');
    const own = document.querySelector('.entry-row.current-page');
    if (!box || !own) return false;
    const b = box.getBoundingClientRect();
    const o = own.getBoundingClientRect();
    return o.top >= b.top - 1 && o.bottom <= b.bottom + 1;
  });
  await popup.close();
  await tab.close();
});

test('reading a downloaded chapter stays steady while remaining chapters finish downloading', async () => {
  const tab = await tabShowing(`${base}/book/ch04-02-counting-and-borrowing.html?live`);
  const popup = await popupOver(tab);
  await scanned(popup);
  await keepOnly(popup, ['4.3. The Window Type', '8.2. Storing Labels as UTF-8 Text']);
  slower.set('/book/ch04-03-windows.html', 900);
  slower.set('/book/ch08-02-labels.html', 1800);
  const fetch = await started(popup, applyTo(popup, 3));
  await showInLibrary(fetch).waitFor({ timeout: 20_000 });
  const book = await openFetchedBook(fetch);
  watched(book, 'live download reader');
  const preview = book.locator('iframe.preview[data-chapter="1"][data-ready="true"]');
  await preview.evaluate(frame => {
    window.__firstFrame = frame;
    frame.contentWindow.scrollTo(0, 320);
  }, null, { timeout: 15_000 });
  const trace = [];
  while (await book.locator('.task-lines p.working').count()) {
    await book.waitForTimeout(100);
    const snap = await book.evaluate(() => {
      const frame = document.querySelector('iframe.preview');
      return {
        same: frame === window.__firstFrame,
        y: frame?.contentWindow?.scrollY ?? -1,
        task: document.querySelector('.task-lines p.working')?.textContent ?? '',
      };
    });
    trace.push(snap);
    if (snap.task && !snap.task.includes('3 of 3 pages')) {
      assert.ok(snap.same && Math.abs(snap.y - 320) <= 2, JSON.stringify(trace));
    }
  }
  slower.clear();
  // An image refresh can replace the partial preview after the task disappears.
  const complete = preview.and(book.locator('[data-pending-images="false"]'));
  const finalScroll = await complete.evaluate(frame => frame.contentWindow.scrollY, null, { timeout: 15_000 });
  assert.ok(Math.abs(finalScroll - 320) <= 2, `Expected scroll preserved at ~320 after completion, got ${finalScroll}`);
  await book.close();
  await popup.close();
  await tab.close();
});

test('compact ToC rail lines share one left edge and grow longer for nested chapters and headings', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?rail-nested`);
  const popup = await popupOver(tab);
  await scanned(popup);
  await keepOnly(popup, ['4. Understanding Tallies']);
  const fetch = await started(popup, popup.getByRole('button', { name: /^Apply to \d+ Pages$/ }));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const book = await openFetchedBook(fetch);
  watched(book, 'nested rail');
  await book.setViewportSize({ width: 1280, height: 800 });
  const nestedChapter = book.locator('.chapter-rows > button.chapter', { hasText: '4.1. What Is a Tally?' });
  await nestedChapter.waitFor();
  await nestedChapter.click();
  await book.locator('.chapter-rows > button.rail-heading').first().waitFor();
  await book.mouse.move(0, 0);
  await book.evaluate(async () => {
    document.activeElement?.blur();
    await Promise.all(document.querySelector('.chapter-rows').getAnimations({ subtree: true }).map((a) => a.finished));
  });
  await book.waitForFunction(() => getComputedStyle(document.querySelector('.chapter-rows > button.chapter'), '::before').width === '10px');
  const metrics = await book.evaluate(() => [...document.querySelectorAll('.chapter-rows > button.chapter, .chapter-rows > button.rail-heading')]
    .map((el) => ({
      kind: el.classList.contains('chapter') ? 'chapter' : 'heading',
      text: el.textContent.trim(),
      depth: Number(el.style.getPropertyValue('--depth') || 0),
      left: Math.round(el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft)),
      width: parseFloat(getComputedStyle(el, '::before').width),
    })));
  assert.equal(new Set(metrics.map((m) => m.left)).size, 1, JSON.stringify(metrics));
  const topChapter = metrics.find((m) => m.kind === 'chapter' && m.depth === 0);
  const subChapter = metrics.find((m) => m.kind === 'chapter' && m.depth === 1);
  const h2 = metrics.find((m) => m.kind === 'heading' && m.depth === 2);
  const h3 = metrics.find((m) => m.kind === 'heading' && m.depth === 3);
  assert.ok(topChapter && subChapter && h2 && h3, JSON.stringify(metrics));
  assert.ok(topChapter.width < subChapter.width, JSON.stringify([topChapter, subChapter]));
  assert.ok(subChapter.width < h2.width && h2.width < h3.width, JSON.stringify([subChapter, h2, h3]));

  // Expanded ToC also indents headings further than their nested parent chapter.
  await book.locator('button.chapters-button').click();
  await book.locator('nav.contents.expanded .rail-heading').first().waitFor();
  const expandedLefts = await book.evaluate(() => {
    const ch = document.querySelector('.chapter-rows > button.chapter.selected .rail-title');
    const hd = document.querySelector('.chapter-rows > button.rail-heading .rail-title');
    return { chapterLeft: ch.getBoundingClientRect().left, headingLeft: hd.getBoundingClientRect().left };
  });
  assert.ok(expandedLefts.headingLeft > expandedLefts.chapterLeft + 8, JSON.stringify(expandedLefts));
  await book.close();
  await popup.close();
  await tab.close();
});

test('Shadow DOM code examples and slotted links are captured in popup and rendered chapter previews', async () => {
  const tab = await tabShowing(`${base}/shadow.html`);
  const popup = await popupOver(tab);
  await scanned(popup);
  await popup.locator('label.entry', { hasText: 'Shadow Chapter One' }).waitFor();
  await keepOnly(popup, []);
  const fetch = await started(popup, applyTo(popup, 1));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const book = await openFetchedBook(fetch);
  watched(book, 'shadow dom book');
  await book.locator('iframe.preview[data-chapter]').waitFor({ timeout: 15_000 });
  const preview = book.frameLocator('iframe.preview');
  const code = await preview.locator('pre').first().textContent();
  assert.ok(code.includes('const result = await doSomething();'), code);
  assert.ok(code.includes('return result * 2;'), code);
  const bodyText = await preview.locator('body').textContent();
  assert.ok(!bodyText.includes('shadow-only-style-leak'), bodyText);
  assert.ok(!bodyText.includes('hidden-css-token'), bodyText);
  await book.close();
  await popup.close();
  await tab.close();
});

test('compact ToC rail keeps a single bright indicator across navigation and never expands headings without clicking', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?rail-transitions`);
  const popup = await popupOver(tab);
  await scanned(popup);
  await keepOnly(popup, ['4.1. What Is a Tally?', '4.2. Counting and Borrowing']);
  const fetch = await started(popup, applyTo(popup, 3));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const book = await openFetchedBook(fetch);
  watched(book, 'rail transitions');
  await book.setViewportSize({ width: 1280, height: 800 });

  const brightBars = () => book.evaluate(async () => {
    await Promise.all(document.querySelector('.chapter-rows').getAnimations({ subtree: true }).map((a) => a.finished));
    return [...document.querySelectorAll('.chapter-rows > button.chapter, .chapter-rows > button.rail-heading')]
      .filter((el) => Number(getComputedStyle(el, '::before').opacity) >= 0.99)
      .map((el) => ({ kind: el.classList.contains('chapter') ? 'chapter' : 'heading', text: el.textContent.trim() }));
  });

  // Open 4.1 (has multiple headings) at top -> only chapter bar is bright.
  const tally = book.locator('.chapter-rows > button.chapter', { hasText: '4.1. What Is a Tally?' });
  await tally.waitFor();
  await tally.click();
  await book.locator('.chapter-rows > button.rail-heading').first().waitFor();
  await book.mouse.move(700, 400);
  assert.deepEqual(await brightBars(), [{ kind: 'chapter', text: '4.1. What Is a Tally?' }]);

  // Scroll down into a nested heading -> only that heading bar is bright (chapter bar dims).
  const heading = book.locator('.chapter-rows > button.rail-heading', { hasText: 'Moving a Tally' });
  await heading.click();
  await heading.and(book.locator('[aria-current="location"]')).waitFor({ timeout: 3000 });
  assert.deepEqual(await brightBars(), [{ kind: 'heading', text: 'Moving a Tally' }]);

  // Switch to 4.2, then press Back -> restores single bright indicator on Moving a Tally.
  const borrowing = book.locator('.chapter-rows > button.chapter', { hasText: '4.2. Counting and Borrowing' });
  await borrowing.click();
  await book.frameLocator('iframe.preview').locator('.rk-chapter[aria-current] > h1.title_head', { hasText: 'Counting and Borrowing' }).waitFor();
  await book.mouse.move(700, 400);
  assert.deepEqual(await brightBars(), [{ kind: 'chapter', text: '4.2. Counting and Borrowing' }]);
  await book.getByRole('button', { name: 'Back' }).click();
  await book.frameLocator('iframe.preview').locator('.rk-chapter[aria-current] > h1.title_head', { hasText: 'What Is a Tally?' }).waitFor();
  await book.locator('.chapter-rows > button.rail-heading[aria-current="location"]', { hasText: 'Moving a Tally' }).waitFor();
  assert.deepEqual(await brightBars(), [{ kind: 'heading', text: 'Moving a Tally' }]);

  // Scroll back to top -> single bright indicator returns to chapter bar.
  await book.evaluate(() => document.querySelector('iframe.preview').contentWindow.scrollTo(0, 0));
  await book.waitForFunction(() => !document.querySelector('.rail-heading[aria-current]'));
  assert.deepEqual(await brightBars(), [{ kind: 'chapter', text: '4.1. What Is a Tally?' }]);

  // Pointer from <-> to trajectories on the compact rail.
  const hint = book.locator('nav.contents .chapter-hint');
  const box = await borrowing.boundingBox();
  const midY = box.y + box.height / 2;

  // 1. Passing across the rail from sidebar into the article must not pop up the hint.
  await book.mouse.move(box.x - 40, midY);
  // Queue both events together so a slow driver round trip cannot turn
  // a crossing into a deliberate hover over the rail.
  await Promise.all([
    book.mouse.move(box.x + box.width / 2, midY),
    book.mouse.move(box.x + 120, midY),
  ]);
  await book.waitForTimeout(250);
  assert.equal(await hint.isVisible(), false);

  // 2. Hovering rail until pill shows, then moving right 120px and stopping, must NOT expand headings.
  await borrowing.hover();
  await hint.waitFor({ state: 'visible' });
  await book.waitForFunction(() => document.querySelector('.chapter-hint')?.classList.contains('previewable'));
  await book.mouse.move(box.x + 120, midY, { steps: 5 });
  await book.waitForTimeout(250);
  assert.equal(await book.locator('.chapter-hint.show-headings').count(), 0);

  // 3. Sweeping right into the article or left to sidebar dismisses the pill cleanly.
  await book.mouse.move(box.x + 420, midY, { steps: 4 });
  await book.waitForTimeout(150);
  assert.equal(await hint.isVisible(), false);
  await borrowing.hover();
  await hint.waitFor({ state: 'visible' });
  await book.mouse.move(box.x - 40, midY, { steps: 4 });
  await book.waitForTimeout(150);
  assert.equal(await hint.isVisible(), false);

  // 4. Explicit click on the previewable pill DOES expand headings.
  await borrowing.hover();
  await hint.waitFor({ state: 'visible' });
  await book.waitForFunction(() => document.querySelector('.chapter-hint')?.classList.contains('previewable'));
  await hint.click();
  await book.locator('.chapter-hint.show-headings').waitFor({ state: 'visible' });

  // 5. Reader iframe right-click menu clamps inside viewport and closes on iframe wheel or Escape.
  const frameBox = await book.locator('iframe.preview').boundingBox();
  await book.mouse.click(Math.floor(frameBox.x + frameBox.width - 24), Math.floor(frameBox.y + frameBox.height - 24), { button: 'right' });
  const ctxMenu = book.locator('.context-menu[role="menu"]:not([hidden])');
  await ctxMenu.waitFor({ state: 'visible' });
  const menuBox = await ctxMenu.boundingBox();
  assert.ok(menuBox.x >= 4 && menuBox.x + menuBox.width <= 1280 - 3, JSON.stringify(menuBox));
  assert.ok(menuBox.y >= 4 && menuBox.y + menuBox.height <= 800 - 3, JSON.stringify(menuBox));
  await book.mouse.move(Math.floor(frameBox.x + 200), Math.floor(frameBox.y + 200));
  await book.mouse.wheel(0, 120);
  await book.waitForFunction(() => document.querySelector('.context-menu[role="menu"]')?.hidden === true);

  await book.mouse.click(Math.floor(frameBox.x + frameBox.width - 24), Math.floor(frameBox.y + frameBox.height - 24), { button: 'right' });
  await ctxMenu.waitFor({ state: 'visible' });
  await book.evaluate(() => document.querySelector('iframe.preview')?.contentWindow?.focus());
  await book.keyboard.press('Escape');
  await book.waitForFunction(() => document.querySelector('.context-menu[role="menu"]')?.hidden === true);

  await book.close();
  await popup.close();
  await tab.close();
});

// Run in its own browser profile via npm run test:released-cli.
if (process.env.READKNIT_TEST_RELEASE_CLI) test('installed CLI offers the tools shown in Settings and respects the sharing selection', { timeout: 60_000 }, async (t) => {
  const binary = process.env.READKNIT_RELEASE_CLI || 'rknit';
  const version = execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim();
  t.diagnostic('Installed CLI ' + version);
  execFileSync(binary, ['share', '--extension', id, '--into', join(profile, 'NativeMessagingHosts')]);
  const page = await bookOfPage(base + '/book/news.html?installed');
  t.after(() => page.close());
  const { settings, share } = await mcpSettings(page);
  await share.check();
  await settings.locator('.mcp-picker').waitFor();
  const { mcpProfile } = await page.evaluate(() => chrome.storage.local.get('mcpProfile'));
  const command = await settings.locator('code.command').first().textContent();
  assert.ok(command.endsWith('--chrome') || command.endsWith('--chrome ' + mcpProfile));
  const client = await assistant(binary, command.endsWith('--chrome') ? [] : [mcpProfile]);
  t.after(() => client.close());
  const tools = await client.tools();
  const names = tools.map(({ name }) => name).sort();
  assert.deepEqual((await settings.locator('.mcp-examples code').allTextContents()).sort(), names);
  assert.deepEqual((await settings.locator('.mcp-tools code').allTextContents()).sort(), names);
  const collections = names.includes('list_collections');
  assert.equal(await settings.getByText(/may ignore collection filters/).count(), collections ? 0 : 1);
  for (const name of ['list_documents', 'search']) {
    const tool = tools.find((t) => t.name === name);
    assert.equal(Object.hasOwn(tool.inputSchema.properties ?? {}, 'collection'), collections);
  }
  const books = async (args) => JSON.parse(await client.call('list_documents', args));
  assert.equal((await books()).length, 1);
  if (collections) {
    assert.deepEqual(await books({ collection: 'Missing' }), []);
    assert.deepEqual(JSON.parse(await client.call('list_collections')), []);
  }
  await screenshot(page, 'installed-cli');
  await settings.getByLabel('Select all books', { exact: true }).uncheck();
  await settings.locator('.mcp-examples').waitFor({ state: 'detached' });
  assert.deepEqual(await books(), []);
  await share.uncheck();
  await settings.getByText('Disabled', { exact: true }).waitFor();
  await assert.rejects(client.call('list_documents'));
});

test('Download As saves exactly once per Apply when the popup closes immediately with a running engine', async () => {
  const tab = await tabShowing(base + '/book/toc.html?quick');
  const library = await libraryPage();
  const engineId = () => library.evaluate(async () =>
    (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] }))[0]?.documentId);
  const downloads = () => library.evaluate(() => chrome.downloads.search({}));
  const first = await popupOver(tab);
  const running = await engineId();
  assert.ok(running);
  for (let count = 1; count <= 5; count++) {
    const popup = count === 1 ? first : await popupOver(tab);
    await scanned(popup);
    await popup.getByRole('button', { name: 'Download As', exact: true }).click();
    await popup.locator('.popup-formats').getByLabel(/^EPUB/).waitFor();
    await (await thisPageAlone(popup)).click();
    await popup.close();
    await waitUntil(async () => (await downloads()).filter(item => item.state === 'complete').length >= count,
      'completed EPUB ' + count);
    assert.equal(await engineId(), running);
    assert.equal((await downloads()).length, count);
  }
  const files = await downloads();
  assert.equal(new Set(files.map(item => item.filename)).size, 5);
  for (const item of files) assert.ok(unzipped(readFileSync(item.filename)).has('META-INF/container.xml'));
  assert.equal(await library.locator('.book-row').count(), 0);
});

test('Both restores a pending duplicate decision after popup closure without silently exporting or replacing', async () => {
  const url = base + '/book/toc.html?pending';
  const original = await seedPage(url, { links: [base + CRAWLED_PAGES[0]] });
  const tab = await tabShowing(url);
  const library = await libraryPage();
  const books = () => library.evaluate(async () => (await (await import('./messages.js')).engine('state')).books);
  const chapters = id => library.evaluate(async id =>
    (await (await import('./messages.js')).engine('outline', { id })).sections.map(section => section.source_url), id);
  const downloads = () => library.evaluate(() => chrome.downloads.search({}));
  const originalPages = await chapters(original);
  const pending = popup => popup.locator('dialog.duplicate');
  const submit = async popup => {
    await scanned(popup);
    await popup.getByRole('button', { name: 'Both', exact: true }).click();
    await popup.locator('.popup-formats').getByLabel(/^EPUB/).waitFor();
    await (await thisPageAlone(popup)).click();
    await popup.close();
  };
  await submit(await popupOver(tab));
  const reopened = await popupOver(tab);
  await pending(reopened).waitFor({ timeout: 8000 });
  const badge = () => library.evaluate(async url => {
    const [tab] = await chrome.tabs.query({ url });
    return chrome.action.getBadgeText({ tabId: tab.id });
  }, url);
  assert.equal(await badge(), '?');
  assert.deepEqual(await downloads(), []);
  assert.deepEqual(await chapters(original), originalPages);
  await pending(reopened).getByRole('button', { name: 'Cancel' }).click();
  await reopened.close();

  const fresh = await popupOver(tab);
  await scanned(fresh);
  await applyTo(fresh, 1).waitFor();
  assert.equal(await pending(fresh).count(), 0);
  assert.notEqual(await badge(), '?');
  assert.equal((await books()).length, 1);
  assert.deepEqual(await downloads(), []);
  await submit(fresh);
  const again = await popupOver(tab);
  await pending(again).waitFor({ timeout: 8000 });
  await again.close();
  await library.evaluate(() => chrome.runtime.sendMessage({ to: 'background', command: 'stopEngine' }));
  const decide = await popupOver(tab);
  await pending(decide).getByRole('button', { name: 'Create new' }).click();
  await decide.close();
  await waitUntil(async () => (await downloads()).some(item => item.state === 'complete'), 'one completed download');
  await waitUntil(async () => (await books()).length === 2, 'a second copy in the library');
  const last = await popupOver(tab);
  await last.getByText(/Saved to Downloads: .*\.epub/).first().waitFor();
  assert.equal(await pending(last).count(), 0);
  const files = await downloads();
  assert.equal(files.length, 1);
  assert.ok(unzipped(readFileSync(files[0].filename)).has('META-INF/container.xml'));
  assert.deepEqual(await chapters(original), originalPages);
  const copy = (await books()).find(book => book.id !== original);
  assert.deepEqual(await chapters(copy.id), [url]);
});

test('duplicate URLs let the reader cancel, merge, replace or save another copy', async () => {
  const url = base + '/book/toc.html?duplicate';
  const original = await seedPage(url, { links: [base + CRAWLED_PAGES[0]] });
  const popup = await popupOver(await tabShowing(url));
  await scanned(popup);
  await keepOnly(popup, ['4.2. Counting and Borrowing']);
  const fetch = popup.locator('.fetch-row .primary');
  const dialog = popup.getByRole('dialog');
  const action = (name) => dialog.getByRole('button', { name, exact: true });
  const ask = (command) => popup.evaluate(async ({ command, id }) =>
    (await chrome.runtime.sendMessage({ to: 'engine', command, id })).value, { command, id: original });
  await fetch.click();
  await action('Cancel').click();
  assert.equal((await ask('outline')).sections.length, 2);
  for (const [choice, pages] of [['Merge', 3], ['Replace', 2], ['Create new', 2]]) {
    await fetch.click();
    const job = await started(popup, action(choice));
    await job.getByText('Saved to library.').waitFor();
    assert.equal((await ask('outline')).sections.length, pages);
    assert.equal((await ask('state')).books.length, choice === 'Create new' ? 2 : 1);
  }
});

test('Show in library opens the saved book while a replacement is downloading', async () => {
  const url = base + '/book/toc.html?replace';
  const original = await seedPage(url);
  const popup = await popupOver(await tabShowing(url));
  await scanned(popup);
  await keepOnly(popup, ['4.2. Counting and Borrowing']);
  slower.set('/book/ch04-02-counting-and-borrowing.html', 5000);
  await applyTo(popup, 2).click();
  const job = await started(popup, popup.getByRole('button', { name: 'Replace', exact: true }));
  await job.getByText('1 of 2 pages').waitFor({ timeout: 10000 });
  assert.ok(await showInLibrary(job).isVisible());
  const book = await openFetchedBook(job);
  await book.locator(`.book-row.selected[data-book="${original}"] progress`).waitFor({ timeout: 4000 });
  await chaptersOf(book).first().waitFor({ state: 'attached' });
  assert.equal(await chaptersOf(book).count(), 1);
  await chaptersOf(book).nth(1).waitFor({ state: 'attached', timeout: 15000 });
});


test('popup keeps active downloads first and each group newest first as jobs end', async () => {
  const path = '/book/ch04-03-windows.html';
  const popup = await popupOver(await tabShowing(base + path));
  const button = await thisPageAlone(popup);
  slower.set(path, 30_000);
  const first = await started(popup, button);
  await first.locator('summary').click();
  const second = await started(popup, button);
  const older = await first.getAttribute('data-fetch');
  const newer = await second.getAttribute('data-fetch');
  const order = () => popup.locator('.fetch-item').evaluateAll(items => items.map(item => item.dataset.fetch));
  assert.deepEqual(await order(), [newer, older]);
  for (const job of [second, first]) {
    await job.getByRole('button', { name: 'Cancel', exact: true }).click();
    await job.getByRole('button', { name: 'Confirm cancellation' }).click();
    await job.getByRole('button', { name: 'Dismiss' }).waitFor();
    assert.deepEqual(await order(), job === second ? [older, newer] : [newer, older]);
    assert.equal(await job.locator('details').count(), 0);
    if (job === second) assert.equal(await first.locator('details').evaluate(el => el.open), true);
  }
});

test('Progress details falls back to the outline when a running engine predates link tracking', async () => {
  const url = base + '/book/toc.html';
  const popup = await popupOver(await tabShowing(url));
  await scanned(popup);
  await keepOnly(popup, ['4.2. Counting and Borrowing']);
  slower.set('/book/ch04-02-counting-and-borrowing.html', 15_000);
  const job = await started(popup, applyTo(popup, 2));
  await showInLibrary(job).waitFor();
  await popup.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.linkRequests = 0;
    chrome.runtime.sendMessage = async message => {
      if (message.command === 'fetchLinks') {
        window.linkRequests++;
        return undefined;
      }
      return send(message);
    };
  });
  await job.locator('summary').click();
  await job.locator('.page-link a', { hasText: url }).waitFor({ timeout: 5000 });
  assert.equal(await job.locator('.error').count(), 0);
  await job.locator('summary').click();
  await job.locator('summary').click();
  await job.locator('.page-link a[href$="ch04-02-counting-and-borrowing.html"]').waitFor();
  assert.equal(await popup.evaluate(() => window.linkRequests), 1);
  assert.equal(await job.locator('.page-link a').count(), 2);
});

test('downloads article text and linked notes without saving embedded recordings', async (t) => {
  t.after(episodeNotes.resolve);
  await context.addCookies([{ name: 'session', value: 'signed-in', url: base, sameSite: 'Strict' }]);
  const tab = await tabShowing(base + '/private/episode.html');
  const popup = await popupOver(tab);
  const button = await thisPageAlone(popup, { includeReferenced: true });
  assert.equal(await popup.getByLabel('Save video and audio offline').count(), 0);
  const job = await started(popup, button);
  await showInLibrary(job).waitFor({ timeout: 10000 });
  const book = () => popup.evaluate(async () =>
    (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books[0]);
  const { id } = await book();
  const page = await openBookWithId(id);
  const preview = page.frameLocator('iframe.preview');
  const notes = preview.getByRole('link', { name: 'study notes' });
  await notes.waitFor({ timeout: 5000 });
  episodeNotes.resolve();
  await job.getByText('Saved to library.').waitFor({ timeout: 10000 });
  await chaptersOf(page).filter({ hasText: 'Study notes' }).waitFor({ state: 'attached', timeout: 5000 });
  await preview.locator('a[href="3"]', { hasText: 'study notes' }).click({ timeout: 5000 });
  await preview.getByText(/The measurements and study results/).waitFor({ timeout: 5000 });
  assert.equal(await job.locator('.warning').count(), 0);
  assert.doesNotMatch((await book()).source, /temporary|saveMedia|"media"/);
  assert.equal(timesAsked('/private/episode.webm'), 0);
  assert.equal(timesAsked('/private/episode.mp3'), 0);
  const files = await popup.evaluate(async () => Array.fromAsync((await navigator.storage.getDirectory()).keys()));
  assert.ok(!files.includes('media'));
});

test('recordings saved by earlier versions still open locally and can be removed', async () => {
  const page = await libraryPage();
  const result = await page.evaluate(async (bytes) => {
    const { attachMedia, removeMedia } = await import('./media.js');
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('media', { create: true });
    const entry = { file: 'old-recording', page: 'https://example.org/episode', type: 'video/webm' };
    const output = await (await directory.getFileHandle(entry.file, { create: true })).createWritable();
    await output.write(new Uint8Array(bytes));
    await output.close();
    const chapter = await attachMedia({ source: entry.page, imageUrls: [] }, [entry]);
    const video = document.createElement('video');
    video.muted = true;
    video.src = chapter.media[0].url;
    await video.play();
    video.pause();
    URL.revokeObjectURL(video.src);
    await removeMedia([entry]);
    return [video.videoWidth, await Array.fromAsync(directory.keys())];
  }, [...readFileSync(join(site, 'silent.webm'))]);
  assert.deepEqual(result, [64, []]);
});
