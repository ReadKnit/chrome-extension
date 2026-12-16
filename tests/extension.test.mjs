// End-to-end Chromium tests driving the unpacked extension like a real user.
// A local HTTP server serves the engine's handbook fixtures (`rknit/fixtures/handbook`)
// at `/book/` (and again behind cookie auth at `/private/`), along with
// extension-specific pages from `tests/fixtures/` (RSS feed, sitemap, dynamic
// script-rendered page with framing headers, and an unreadable app shell). The
// same server also responds as `other.test` for multi-site tests and supports
// dynamic feed additions, simulated HTTP errors, and artificial latency.
//
// The shared-library test exercises native messaging against `rknit` built via
// Cargo, using an isolated SQLite library and NativeMessagingHosts directory
// inside Chromium's temporary profile.
//
// The popup is loaded directly via `popup.html?tab=ID` (mirroring clicking the
// toolbar icon on that tab).
//
// Run `npm test` after `scripts/fetch_engine.sh`. Requires Playwright Chromium
// (`npx playwright install chromium`) and EPUBCheck. Set `READKNIT_SCREENSHOTS`
// to a directory path to save screenshots of every screen during the run.

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = fileURLToPath(new URL('.', import.meta.url));
const extension = resolve(here, '../extension');
const handbook = resolve(here, '../../rknit/fixtures/handbook');
const site = resolve(here, 'fixtures');

/** Converts a URL to its fixture filename (matching the engine's test fixtures). */
const savedName = (url) => url.replace('://', '_').replace(/[.\-/]/g, '_');

const MEDIA_TYPES = {
  html: 'text/html; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', xml: 'application/xml', js: 'text/javascript', json: 'application/json',
};

/** Test page with two WebP images: an opaque pie chart and a half-transparent
 * 64×48 lossless mark. */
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

/** Test page containing an SVG larger than Chrome's 1 MB native-messaging
 * message limit, exercising multi-frame native host transfers. */
const DRAWING = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48" viewBox="0 0 64 48"><!-- ${'a line of the drawing left out; '.repeat(40_000)} --><rect width="64" height="48" fill="#2266aa"/></svg>`);
const DRAWING_PAGE = `<!doctype html><html lang="en"><head><title>A large drawing</title></head><body><article><h1>A large drawing</h1>
<p>${'A drawing of many lines, which a site serves as it was drawn. '.repeat(6)}</p>
<p><img src="/pictures/drawing.svg" alt="The drawing" width="64" height="48"></p>
<p>${'A book that shows it keeps every one of its lines. '.repeat(6)}</p>
</article></body></html>`;

/** Extra response headers by path; `/book/filled.html` forbids cross-origin framing. */
const HEADERS = { '/book/filled.html': { 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'" } };

/** Dynamic RSS feed entries appended during source-watch tests (`{ title, path }`). */
const feedEntries = [];
/** URL paths currently forced to return HTTP 503. */
const unavailable = new Set();
/** Active and peak concurrent HTTP request counts on the test server. */
const load = { now: 0, most: 0 };
/** Request hit counts keyed by pathname. */
const requests = new Map();
const timesAsked = (path) => requests.get(path) ?? 0;
/** Returns sorted chapter pathnames requested from the test server. */
const chaptersAsked = () => [...requests.keys()].filter((path) => /\/ch\d/.test(path)).sort();
/** Default simulated network latency (ms) and per-path extra delays. */
const PACE = 40;
const pace = { ms: PACE };
const slower = new Map();
/** Uncaught `pageerror` messages collected from extension pages (`"page: error"`). */
const thrown = [];
/** Attaches a `pageerror` listener to `page`; any error fails `afterEach`. */
const watched = (page, name) => page.on('pageerror', (error) => thrown.push(`${name}: ${error.message}`));

/** Mock built-in plugin repository commit hash and per-file transform callback. */
const pluginsRepository = { revision: '', changed: (path, text) => text };
/** Active `/robots.txt` response body, or null for 404. */
const robots = { text: null };
/** Simulated rate-limit / refusal state for non-iframe requests matching
 * `pattern` (tracks refusal timestamps in `at` and first post-refusal request in `then`). */
const refusal = { pattern: null, status: 403, retryAfter: null, left: Infinity, at: [], then: null };
const refusing = (pattern, details = {}) => Object.assign(refusal, { status: 403, retryAfter: null, left: Infinity, at: [], then: null, ...details, pattern });

const PLUGIN_ASSETS = {
  '/assets/common.txt': 'tally count',
  '/assets/mine.txt': 'borrow window',
  '/assets/languages.html': '<ul><li><a href="english.json">English</a><li><a href="{origin}/assets/french.json">French</a><li><a href="ftp://example.com/x">Old</a></ul>',
  '/assets/english.json': '{"words": "window"}',
  '/assets/french.json': '{"words": "fenêtre"}',
  // A WordPiece tokenizer.json, for Embedding Chunks.
  '/assets/tokenizer.json': JSON.stringify({
    normalizer: { type: 'BertNormalizer', lowercase: true },
    pre_tokenizer: { type: 'BertPreTokenizer' },
    model: { type: 'WordPiece', vocab: { '[UNK]': 0, tally: 1, tallies: 2, borrow: 3, window: 4 } },
  }),
};

/** Resolves the local fixture file backing `path`, or null if none. */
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
      answer(503, 'text/plain', 'Try again later');
      return;
    }
    if (path.startsWith('/private/')) {
      if (!/(^|; )session=signed-in(;|$)/.test(request.headers.cookie ?? '')) {
        answer(403, 'text/plain', 'Sign in first');
        return;
      }
      path = path.replace('/private/', '/book/');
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
    if (path.startsWith(`/js-plugins/files/${pluginsRepository.revision}/`)) {
      const file = path.slice(`/js-plugins/files/${pluginsRepository.revision}/`.length);
      answer(200, 'text/plain', pluginsRepository.changed(file, readFileSync(resolve(here, '../extension/plugins', file), 'utf8')));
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
    answer(200, MEDIA_TYPES[path.split('.').pop()] ?? 'application/octet-stream', body);
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

/** Computes the deterministic Chromium extension ID for unpacked `path`. */
function extensionId(path) {
  const hash = createHash('sha256').update(path).digest('hex').slice(0, 32);
  return [...hash].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');
}

let server;
let base;
let context;
/** Temporary Chromium user-data directory for this test run. */
let profile;
let library;
/** Book ID created by the TOC crawl test, and its selected chapter paths. */
let crawled;
const CRAWLED_PAGES = [
  '/book/ch04-01-what-is-a-tally.html', '/book/ch04-02-counting-and-borrowing.html', '/book/ch04-03-windows.html', '/book/ch08-02-labels.html',
];
/** Book ID created by the Pick in Page test. */
let picked;
const id = extensionId(extension);

/** Saves a PNG screenshot of `page` as `name` when `READKNIT_SCREENSHOTS` is set. */
async function screenshot(page, name) {
  if (process.env.READKNIT_SCREENSHOTS) {
    await page.screenshot({ path: join(process.env.READKNIT_SCREENSHOTS, `${name}.png`) });
  }
}

before(async () => {
  server = await serve();
  base = `http://127.0.0.1:${server.address().port}`;
  profile = mkdtempSync(join(tmpdir(), 'readknit-profile-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--host-resolver-rules=MAP other.test 127.0.0.1, MAP api.github.com ~NOTFOUND'],
  });
  // Let Chrome choose the download suffix. Playwright normally strips it with allowAndName.
  const cdp = await context.newCDPSession(context.pages()[0]);
  await cdp.send('Browser.setDownloadBehavior', {
    behavior: 'allow', downloadPath: join(profile, 'playwright-artifacts'),
  });
});

after(async () => {
  await context?.close();
  server?.close();
});

// Reset test server state between tests and assert no extension page threw uncaught errors.
afterEach(() => {
  slower.clear();
  unavailable.clear();
  feedEntries.length = 0;
  refusal.pattern = null;
  robots.text = null;
  pace.ms = PACE;
  assert.deepEqual(thrown.splice(0), []);
});

/** Opens a browser tab at `address` and waits for it to load. */
async function tabShowing(address) {
  const tab = await context.newPage();
  await tab.goto(address);
  return tab;
}

/** Opens the New Book popup targeting `tab` and waits for its page card to render. */
async function popupOver(tab) {
  const popup = await context.newPage();
  watched(popup, 'popup');
  await popup.goto(`chrome-extension://${id}/popup.html?tab=0`);
  const tabId = await popup.evaluate(async (address) => (await chrome.tabs.query({ url: address }))[0].id, tab.url());
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  await popup.locator('.popup-body .page-line').waitFor();
  return popup;
}

/** Keeps only the current page (always checked) and entries matching `titles`. */
async function keepOnly(popup, titles) {
  if (!titles.length && !await popup.locator('label.entry input:enabled').count()) return;
  await popup.getByRole('button', { name: 'Deselect All' }).click();
  await popup.locator('.outline-bar', { hasText: /^1 of / }).waitFor();
  for (const title of titles) {
    const box = popup.locator('label.entry', { hasText: title }).first().locator('input');
    await box.check();
  }
}

/** Locates the first outline row matching `title`. */
const rowOf = (popup, title) => popup.locator('.entry-row', { hasText: title }).first();

/** Opens the inline add-pages row above or below `title` and returns its locator. */
async function addingBeside(popup, title, where) {
  const row = rowOf(popup, title);
  await row.hover();
  await row.getByRole('button', { name: new RegExp(`^Add pages ${where} `) }).click();
  const adding = popup.locator('.adding');
  await adding.waitFor();
  return adding;
}

/** Drags the row titled `title` above the row titled `onto`, scrolling as needed. */
async function dragAbove(popup, title, onto) {
  const row = rowOf(popup, title);
  await row.hover();
  const from = await row.boundingBox();
  await popup.mouse.down();
  await popup.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 6, { steps: 2 });
  await rowOf(popup, onto).evaluate((target) => target.scrollIntoView({ block: 'nearest' }));
  const to = await rowOf(popup, onto).boundingBox();
  await popup.mouse.move(to.x + 120, to.y + 3, { steps: 3 });
  await popup.mouse.up();
}

/** Drags `title` above "This page" so it becomes the first chapter in the book. */
async function putFirst(popup, title) {
  await dragAbove(popup, title, 'This page');
  await popup.waitForFunction((title) => document.querySelector('.entry-row .entry-title')?.textContent.startsWith(title), title);
}

/** Waits for TOC discovery to finish, unchecks all discovered entries, and
 * returns the "Fetch 1 Page" button. */
async function thisPageAlone(popup) {
  await popup.getByText('Scanning for pages…').waitFor({ state: 'detached', timeout: 30_000 });
  await keepOnly(popup, []);
  return popup.getByRole('button', { name: 'Fetch 1 Page', exact: true });
}

/** Clicks `button` to start a fetch and returns the new `.fetch-item` locator. */
async function started(popup, button) {
  const before = await popup.locator('.fetch-item').evaluateAll((items) => Math.max(0, ...items.map((item) => Number(item.dataset.fetch))));
  await button.click();
  const latest = await popup.waitForFunction(
    (before) => Number(document.querySelector('.fetch-item')?.dataset.fetch) > before && document.querySelector('.fetch-item').dataset.fetch,
    before,
  );
  return popup.locator(`.fetch-item[data-fetch="${await latest.jsonValue()}"]`);
}

/** Returns the shared library tab, opening it first if needed. */
async function libraryPage() {
  if (!library || library.isClosed()) {
    library = await context.newPage();
    watched(library, 'library page');
    await library.goto(`chrome-extension://${id}/library.html`);
  }
  return library;
}

/** Locates all chapter buttons in the open book's chapter popover. */
const chaptersOf = (page) => page.locator('nav.contents button.chapter');

/** Opens the Chapters popover if it is currently hidden. */
async function openChapters(page) {
  const button = page.getByRole('button', { name: 'Chapters', exact: true });
  if (await button.getAttribute('aria-expanded') !== 'true') {
    await button.click();
  }
  await page.locator('nav.contents').waitFor();
}

/** Opens book `bookId` directly in the library page. */
async function openBookWithId(bookId) {
  const page = await libraryPage();
  await page.goto(`chrome-extension://${id}/library.html?book=${bookId}`);
  await chaptersOf(page).first().waitFor({ state: 'attached' });
  return page;
}

/** Reloads the library and opens the first book matching `title`. */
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
  await page.getByText('Open a web page you want to turn into a book, then click the ReadKnit icon in Chrome\'s toolbar.').waitFor();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.locator('dialog.settings-sheet');
  await settings.getByRole('checkbox', { name: 'Check sources for new pages' }).waitFor();
  await settings.getByRole('tab', { name: 'Plugins', exact: true }).click();
  await addedPlugins(settings, 0);
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  // The tests that follow open the library themselves.
  await page.close();
});

test('MCP setup follows the host platform and keeps browser-only users out of native setup', async () => {
  const page = await libraryPage();
  for (const [os, platform] of [['linux', 'Linux'], ['mac', 'macOS'], ['win', null]]) {
    await page.evaluate((os) => { chrome.runtime.getPlatformInfo = async () => ({ os }); }, os);
    const { settings, share } = await mcpSettings(page);
    if (platform) {
      await settings.getByRole('heading', { name: `Share Library on ${platform}` }).waitFor();
      assert.equal(await share.isEnabled(), true);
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
  const atATime = popup.getByLabel('Concurrent downloads');
  assert.equal(await atATime.inputValue(), '6');
  await atATime.fill('2');
  await atATime.blur();
  await popup.close();

  // The concurrency limit is kept as the user left it across openings.
  popup = await popupOver(tab);
  assert.equal(await popup.getByLabel('Concurrent downloads').inputValue(), '2');
  await popup.getByLabel('Concurrent downloads').fill('6');
  await popup.getByLabel('Concurrent downloads').blur();
  await popup.close();
  await tab.close();
});

test('discovers RSS feeds and site sitemaps as candidate tables of contents', async () => {
  const tab = await tabShowing(`${base}/book/news.html`);
  const popup = await popupOver(tab);
  const options = popup.locator('select.candidates option');
  await options.filter({ hasText: 'Sitemap' }).waitFor({ state: 'attached', timeout: 30_000 });
  await options.filter({ hasText: 'Feed' }).waitFor({ state: 'attached' });
  // The sitemap is narrowed to the pages under the page's folder. The feed's entries are unchanged.
  const sitemapText = await options.filter({ hasText: 'Sitemap' }).textContent();
  const feedText = await options.filter({ hasText: 'Feed' }).textContent();
  assert.match(sitemapText, /^\/book\/ · Sitemap · 8 links$/);
  assert.match(feedText, /^.+ · Feed · 3 links$/);
  assert.doesNotMatch(feedText, /Feed · Feed:/);
  await popup.close();
  await tab.close();
});

test('renders unlabeled in-page link lists without duplicating the source label', async () => {
  const tab = await tabShowing(`${base}/unlabeled.html`);
  const popup = await popupOver(tab);
  const option = popup.locator('select.candidates option').first();
  await option.waitFor({ state: 'attached', timeout: 30_000 });
  const text = await option.textContent();
  assert.equal(text, 'Chapter One · 3 links');
  await popup.close();
  await tab.close();
});

test('crawls a discovered table of contents in parallel without opening tabs or windows and titles the book after its first chapter', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?crawl`);
  const popup = await popupOver(tab);
  await popup.locator('select.candidates option[data-source="navigation"]').first().waitFor({ state: 'attached', timeout: 30_000 });
  await keepOnly(popup, ['4.1. What Is a Tally?', '4.2. Counting and Borrowing', '4.3. The Window Type', '8.2. Storing Labels as UTF-8 Text']);
  // The book starts with its first chapter, dragged above the page that lists the chapters.
  await putFirst(popup, '4.1. What Is a Tally?');
  await popup.getByRole('button', { name: 'Fetch 5 Pages' }).waitFor();
  await screenshot(popup, 'popup');
  const pages = context.pages().length;
  const windows = await popup.evaluate(async () => (await chrome.windows.getAll()).length);
  load.most = 0;
  requests.clear();
  await started(popup, popup.getByRole('button', { name: 'Fetch 5 Pages' }));
  await popup.close();

  const book = await openBook('What Is a Tally?');
  await chaptersOf(book).nth(4).waitFor({ state: 'attached' });
  // The four selected chapters plus the TOC page itself.
  assert.equal(await chaptersOf(book).count(), 5);
  crawled = await book.evaluate(async () => (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books[0].id);
  // Verify no extra browser tabs or windows were opened during fetching.
  assert.equal(context.pages().length, pages);
  assert.equal(await book.evaluate(async () => (await chrome.windows.getAll()).length), windows);
  assert.ok(load.most > 1, `${load.most} request at a time`);
  // The book title comes from the first chapter without fetching it twice.
  assert.equal(await book.locator('.book-row.selected').first().getAttribute('title'), 'What Is a Tally? - The Tally Handbook');
  const asked = CRAWLED_PAGES.map(timesAsked);
  assert.ok(asked[0] > 0 && asked.every((times) => times === asked[0]), `asked for ${asked} times`);

  // The whole chapter is shown, to its last section, with its images.
  const preview = book.frameLocator('iframe.preview');
  await preview.locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  const images = await preview.locator('img').evaluateAll((all) => all.map((image) => image.naturalWidth > 0));
  assert.ok(images.length > 0 && images.every(Boolean));
  await screenshot(book, 'book');
  await tab.close();
});

test('library stays readable while fetching, and canceling a fetch stops immediately without creating a book', async () => {
  // A page that takes a long time to arrive, as on a slow network.
  const slow = '/book/ch04-03-windows.html';
  const tab = await tabShowing(`${base}${slow}?cancel`);
  const popup = await popupOver(tab);
  // Delay the page only during the fetch (after TOC discovery finishes).
  await popup.getByText('Scanning for pages…').waitFor({ state: 'detached', timeout: 30_000 });
  slower.set(slow, 20_000);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.locator('progress').waitFor();

  // Meanwhile, open an existing library book and verify its chapters and preview load.
  const book = await openBookWithId(crawled);
  await book.frameLocator('iframe.preview').locator('h3', { hasText: 'Moving a Tally' }).waitFor({ timeout: 5_000 });
  await book.locator('#sidebar .book-row').first().waitFor({ timeout: 5_000 });
  const books = await book.locator('#sidebar .book-row').count();
  assert.equal(await fetch.locator('progress').count(), 1, 'the fetch is still under way');

  // The fetch is canceled without waiting for the page, which takes four times as long as this timeout.
  await fetch.getByRole('button', { name: 'Cancel' }).click();
  await fetch.getByText('Canceled — no book was created.').waitFor({ timeout: 5_000 });
  slower.clear();
  await book.reload();
  await book.locator('#sidebar .book-row').first().waitFor();
  assert.equal(await book.locator('#sidebar .book-row').count(), books);

  // The next fetch runs normally.
  const next = await started(popup, await thisPageAlone(popup));
  await next.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  await popup.close();
  await tab.close();
});

test('new book appears progressively in the library with unread chapters marked pending until complete', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?so-far`);
  const popup = await popupOver(tab);
  await popup.locator('select.candidates option[data-source="navigation"]').first().waitFor({ state: 'attached', timeout: 30_000 });
  await keepOnly(popup, ['4.2. Counting and Borrowing', '4.3. The Window Type', '8.2. Storing Labels as UTF-8 Text']);
  // The last page takes a long time to arrive.
  slower.set('/book/ch08-02-labels.html', 15_000);
  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 4 Pages' }));
  await fetch.getByText('You can start reading stored chapters while the rest download.').waitFor({ timeout: 30_000 });
  const bookId = await popup.evaluate(async () => {
    const { refetches } = (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value;
    return Number(Object.entries(refetches).find(([, fetch]) => fetch.first && fetch.isWorking)[0]);
  });

  const book = await openBookWithId(bookId);
  // Progressive snapshot: downloaded chapters are present, unread pages are marked pending, and progress shows in the sidebar.
  await book.locator('nav.contents button.chapter.pending', { hasText: 'Storing Labels' }).waitFor({ state: 'attached', timeout: 30_000 });
  assert.equal(await chaptersOf(book).count(), 4);
  assert.equal(await book.locator('nav.contents button.chapter.failed').count(), 0);
  await book.locator('#sidebar .book-row.selected progress.book-progress').waitFor();
  assert.match(await book.locator('#sidebar .book-row.selected .book-title').textContent(), /The Tally Handbook/);
  await book.frameLocator('iframe.preview').getByText('Borrowing').first().waitFor({ timeout: 30_000 });
  assert.equal(await fetch.locator('progress').count(), 1, 'the fetch is still under way');

  // When the fetch is done, the book has every page, and its row no longer shows the fetch.
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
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
  await popup.locator('select.candidates option[data-source="navigation"]').first().waitFor({ state: 'attached', timeout: 30_000 });
  // The server has no page 1.1.
  await keepOnly(popup, ['4.1. What Is a Tally?', '1.1. Installation']);
  await putFirst(popup, '1.1. Installation');
  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 3 Pages' }));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  await fetch.getByText('1 item couldn\'t be downloaded').waitFor();
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open Book' }).click();
  const book = await opened;
  const failed = book.locator('nav.contents button.chapter.failed');
  await failed.waitFor({ state: 'attached' });
  assert.equal(await chaptersOf(book).count(), 3);
  assert.match(await failed.textContent(), /Installation/);
  // The title comes from the first page that was read, although the page that failed comes first.
  assert.equal(await book.locator('.book-row.selected').first().getAttribute('title'), 'The Tally Handbook');
  assert.match(await failed.getAttribute('title'), /^Failed to download: HTTP error with code 404 for .*ch01-01-installation\.html/);
  const warning = book.locator('.status-lines p.warning', { hasText: '1 page couldn\'t be read' });
  await warning.waitFor();
  await openChapters(book);
  await failed.click();
  await book.frameLocator('iframe.preview').getByText('This page couldn\'t be read.').waitFor();
  await screenshot(book, 'failed-chapter');
  // The warning is dismissed, and stays dismissed.
  await warning.getByRole('button', { name: 'Dismiss' }).click();
  await warning.waitFor({ state: 'detached' });
  await book.close();
  await popup.close();
  await tab.close();
});

test('page with no readable content appears as a failed chapter explaining why', async () => {
  const tab = await tabShowing(`${base}/book/ch04-03-windows.html?shell`);
  const popup = await popupOver(tab);
  // Add the page with nothing readable above the page itself.
  await thisPageAlone(popup);
  const adding = await addingBeside(popup, 'This page', 'above');
  await adding.getByLabel('Page URLs to add').fill(`${base}/book/shell.html`);
  await adding.getByLabel('Page URLs to add').press('Enter');
  await rowOf(popup, `${base}/book/shell.html`).locator('input:checked').waitFor();
  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 2 Pages' }));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open Book' }).click();
  const book = await opened;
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
  const book = await openBookWithId(crawled);
  const preview = () => book.frames().find((frame) => frame.url() === 'about:srcdoc');
  const scrolled = () => preview().evaluate(() => window.scrollY);
  const selected = book.locator('nav.contents button.chapter.selected');
  const back = book.getByRole('button', { name: 'Back', exact: true });
  const forward = book.getByRole('button', { name: 'Forward', exact: true });
  const address = book.url();

  await openChapters(book);
  await chaptersOf(book).filter({ hasText: 'Counting and Borrowing' }).click();
  await book.frameLocator('iframe.preview').getByText('The Borrow Rules').first().waitFor();
  // Clicking an internal anchor scrolls to it inside the preview.
  await preview().locator('a[href="#the-borrow-rules"]').first().click();
  await book.waitForFunction(() => document.querySelector('iframe.preview').contentWindow.scrollY > 0);
  const atTheRules = await scrolled();
  assert.equal(preview().url(), 'about:srcdoc');
  assert.equal(await book.locator('#sidebar').count(), 1);
  // Clicking a cross-chapter link opens the target chapter at its anchor.
  await preview().getByText('a tally owns its counts').click();
  await selected.filter({ hasText: 'What Is a Tally?' }).waitFor({ state: 'attached' });
  await book.waitForFunction(() => document.querySelector('iframe.preview').contentDocument.getElementById('a-tally-owns-its-counts'));
  await book.waitForFunction(() => document.querySelector('iframe.preview').contentWindow.scrollY > 0);
  assert.notEqual(book.url(), address);
  await screenshot(book, 'linked-chapter');

  // Back returns to where the link was, then to the top of the chapter.
  await back.click();
  await selected.filter({ hasText: 'Counting and Borrowing' }).waitFor({ state: 'attached' });
  await book.waitForFunction((y) => document.querySelector('iframe.preview')?.contentWindow.scrollY === y, atTheRules);
  await back.click();
  await book.waitForFunction(() => document.querySelector('iframe.preview')?.contentWindow.scrollY === 0);
  assert.match(await selected.textContent(), /Counting and Borrowing$/);
  // The browser's own Back does the same.
  await book.goBack();
  await selected.filter({ hasNotText: 'Counting and Borrowing' }).waitFor({ state: 'attached' });
  await forward.click();
  await selected.filter({ hasText: 'Counting and Borrowing' }).waitFor({ state: 'attached' });
  await forward.click();
  await forward.click();
  await selected.filter({ hasText: 'What Is a Tally?' }).waitFor({ state: 'attached' });
  assert.ok(await forward.isDisabled());
  assert.ok(await back.isEnabled());
});

test('library search finds matching chapters and highlights matches when opened', async () => {
  const book = await openBookWithId(crawled);
  const search = book.locator('#sidebar input.search-field');
  const sidebar = book.locator('#sidebar');
  const first = await book.locator('nav.contents button.chapter.selected').textContent();
  await search.fill('bo');
  await sidebar.getByText('Type a word of at least three characters.').waitFor();
  await search.fill('borrow RULES');
  const hit = sidebar.locator('button.search-hit', { hasText: 'Counting and Borrowing' }).first();
  await hit.waitFor();
  assert.ok(await sidebar.getByRole('combobox', { name: 'Sort books' }).isHidden());
  // The result shows the words around the first match, with the matched words marked.
  assert.ok((await hit.locator('mark').allTextContents()).every((text) => /^(borrow|rules)$/i.test(text)));
  assert.match(await hit.locator('mark').first().textContent(), /^borrow$/i);
  await screenshot(book, 'search');
  await hit.click();
  await book.locator('nav.contents button.chapter.selected', { hasText: 'Counting and Borrowing' }).waitFor({ state: 'attached' });
  const found = book.frameLocator('iframe.preview').locator('mark.readknit-found');
  await found.first().waitFor();
  assert.ok(await found.first().isVisible());
  await screenshot(book, 'found');
  // A query with no match, then the list of books again.
  await search.fill('no such words anywhere');
  await sidebar.getByText('No chapters match “no such words anywhere”.').waitFor();
  await search.press('Escape');
  await sidebar.locator('.book-row').first().waitFor();
  await sidebar.getByRole('combobox', { name: 'Sort books' }).waitFor();
  // Go back from the chapter the search opened.
  await book.getByRole('button', { name: 'Back', exact: true }).click();
  await book.locator('nav.contents button.chapter.selected', { hasText: first }).waitFor({ state: 'attached' });
});

test('chapter preview renders publication date, estimated reading time, and Source link on a single byline', async () => {
  const tab = await tabShowing(`${base}/book/news.html?published`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open Book' }).click();
  const book = await opened;
  const byline = book.frameLocator('iframe.preview').locator('.readknit-byline');
  const published = byline.locator('.published');
  await published.waitFor();
  assert.equal(await published.textContent(), 'Published 5 March 2024');
  assert.equal(await published.locator('time').getAttribute('datetime'), '2024-03-05');
  assert.deepEqual((await byline.locator('> span').allTextContents()).slice(-3), ['Published 5 March 2024', '1 min read', 'Source']);
  assert.equal(await byline.getByRole('link', { name: 'Source' }).getAttribute('href'), `${base}/book/news.html?published`);
  await screenshot(book, 'byline');
  await book.close();
  await popup.close();
  await tab.close();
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
  // Every TOC entry was already listed: no duplicates added, all checked in place, and the add row closes.
  await popup.locator('.outline-bar', { hasText: /^27 of / }).waitFor();
  assert.equal(await popup.locator('label.entry').count(), listed);
  assert.equal(await popup.locator('.adding').count(), 0);
  const addresses = await popup.locator('label.entry:has(input:checked)').evaluateAll((entries) => entries.map((entry) => entry.title));
  assert.deepEqual(addresses.filter((address) => address.includes('#') || !address.startsWith('http')), []);
  await keepOnly(popup, ['4.1. What Is a Tally?', '4.2. Counting and Borrowing']);
  // Record the fetch's progress and its status text each time the popup shows them.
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
  // Simulate slow responses so progressive fetch states can be observed.
  pace.ms = 250;
  slower.set('/book/ch04-02-counting-and-borrowing.html', 1500);
  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 3 Pages' }));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  pace.ms = 40;
  slower.clear();
  assert.equal(await fetch.locator('p.warning').count(), 0);
  // The completed count never decreases. Announcing images increases the denominator.
  const shown = await popup.evaluate(() => window.shown);
  assert.ok(shown.filter(({ fraction }) => fraction > 0 && fraction < 1).length >= 2, JSON.stringify(shown));
  let previous = 0;
  for (const { text, fraction } of shown) {
    if (text === 'Starting…') {
      assert.equal(fraction, 0);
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
  picked = await popup.evaluate(async () => (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books[0].id);
  await popup.close();
  await tab.close();
});

test('in-progress fetch shows its first-page title across tabs and updates to the saved book title when complete', async () => {
  const contents = await tabShowing(`${base}/book/toc.html?under-way`);
  let popup = await popupOver(contents);
  await popup.locator('select.candidates option[data-source="navigation"]').first().waitFor({ state: 'attached', timeout: 30_000 });
  await keepOnly(popup, ['4.2. Counting and Borrowing']);
  await putFirst(popup, '4.2. Counting and Borrowing');
  pace.ms = 600;
  // Make its page even slower. The book is in the library once its page has been read.
  slower.set('/book/ch04-02-counting-and-borrowing.html', 4000);
  await started(popup, popup.getByRole('button', { name: 'Fetch 2 Pages' }));
  await popup.close();

  // From another tab, the popup still tracks the active fetch independently of that tab's own TOC discovery.
  const other = await tabShowing(`${base}/book/news.html?under-way`);
  popup = await popupOver(other);
  const item = popup.locator('.fetch-item').first();
  await item.locator('.fetch-title', { hasText: /^4\.2\. Counting and Borrowing$/ }).waitFor();
  assert.equal(await item.locator('progress').count(), 1);
  await popup.locator('select.candidates option', { hasText: 'Feed' }).waitFor({ state: 'attached', timeout: 30_000 });
  assert.match(await popup.locator('.page-line').textContent(), /news\.html/);
  assert.ok(await popup.getByRole('button', { name: /^Fetch \d+ Pages?$/ }).isEnabled());
  await screenshot(popup, 'fetches');
  pace.ms = 40;
  slower.clear();
  await item.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  assert.equal(await item.locator('.fetch-title').textContent(), 'Counting and Borrowing - The Tally Handbook');
  await popup.close();
  await contents.close();
  await other.close();
});

test('captures script-rendered content with user cookies even when the site sends frame-blocking headers', async () => {
  await context.addCookies([{ name: 'session', value: 'signed-in', url: base, sameSite: 'Strict' }]);
  const tab = await tabShowing(`${base}/private/filled.html`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open Book' }).click();
  const book = await opened;
  const preview = book.frameLocator('iframe.preview');
  await preview.getByText('This paragraph is written by the page\'s script').waitFor({ timeout: 30_000 });
  await preview.getByText('The last paragraph, written after the others').waitFor();
  await book.close();
  await popup.close();
  await tab.close();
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
  await page.waitForFunction(async () => (await chrome.tabs.getCurrent()).active);
  assert.equal(libraries(), open);
  await popup.close();
  await tab.close();
});

test('temporarily unavailable image is recorded as missing and recovered via Retry Missing', async () => {
  unavailable.add('/book/img/tally04-01.svg');
  const tab = await tabShowing(`${base}/book/ch04-01-what-is-a-tally.html?retry`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open Book' }).click();
  const book = await opened;
  const missing = book.locator('.status-lines p.warning', { hasText: '1 image didn\'t download' });
  await missing.waitFor();
  unavailable.clear();
  slower.set('/book/img/tally04-01.svg', 1000);
  await missing.getByRole('button', { name: 'Retry Missing' }).click();
  // Only the image is requested, and counted.
  await book.getByText('Retrying missing items: 0 of 1 images').waitFor();
  const fetched = book.locator('.status-lines p.ok', { hasText: 'Downloaded missing items.' });
  await fetched.waitFor({ timeout: 30_000 });
  slower.clear();
  assert.equal(await book.locator('.status-lines p.warning').count(), 0);
  // The result message is dismissed.
  await fetched.getByRole('button', { name: 'Dismiss' }).click();
  await fetched.waitFor({ state: 'detached' });
  await book.close();
  await popup.close();
  await tab.close();
});

test('Refetch re-crawls a TOC book in place while keeping excluded pages out', async () => {
  const book = await openBookWithId(crawled);
  await chaptersOf(book).nth(4).waitFor({ state: 'attached' });
  const chapters = await chaptersOf(book).allTextContents();
  const books = await book.locator('#sidebar .book-row').count();
  requests.clear();
  await book.getByRole('button', { name: 'Refetch', exact: true }).click();
  // Rediscovers the TOC from the source page, then fetches the selected pages.
  await book.getByText(`Refetching: scanning ${base}/book/toc.html?crawl for pages…`).waitFor();
  await book.getByText(/Refetching: \d of 5 pages/).waitFor({ timeout: 30_000 });
  await book.getByText('Refetched from source.').waitFor({ timeout: 60_000 });
  // Only the kept pages are requested. The excluded ones stay excluded.
  assert.deepEqual(chaptersAsked(), CRAWLED_PAGES);
  assert.deepEqual(await chaptersOf(book).allTextContents(), chapters);
  assert.equal(await book.locator('#sidebar .book-row').count(), books);
});

test('Refetch updates an explicit link-list book in place', async () => {
  const book = await openBookWithId(picked);
  await chaptersOf(book).nth(2).waitFor({ state: 'attached' });
  const books = await book.locator('#sidebar .book-row').count();
  requests.clear();
  await book.getByRole('button', { name: 'Refetch', exact: true }).click();
  await book.getByText('Refetched from source.').waitFor({ timeout: 60_000 });
  // Only the two pages kept from the list are requested.
  assert.deepEqual(chaptersAsked(), CRAWLED_PAGES.slice(0, 2));
  assert.equal(await chaptersOf(book).count(), 3);
  assert.equal(await book.locator('#sidebar .book-row').count(), books);
});

test('failed Refetch reports the HTTP error and leaves the existing book intact', async () => {
  const book = await openBookWithId(picked);
  await chaptersOf(book).nth(1).waitFor({ state: 'attached' });
  unavailable.add('/book/toc.html');
  await book.getByRole('button', { name: 'Refetch', exact: true }).click();
  await book.getByText(/Couldn't refetch book: .* 503 .*toc\.html/).waitFor({ timeout: 30_000 });
  unavailable.clear();
  assert.equal(await chaptersOf(book).count(), 3);
});

test('chapter preview adapts to dark color scheme with light text on a dark background', async () => {
  const book = await openBookWithId(crawled);
  await book.emulateMedia({ colorScheme: 'dark' });
  const preview = book.frameLocator('iframe.preview');
  await preview.locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  const brightness = (color) => {
    const [r, g, b] = color.match(/\d+/g).map(Number);
    return (r * 299 + g * 587 + b * 114) / 1000;
  };
  const text = await preview.locator('p').first().evaluate((p) => getComputedStyle(p).color);
  const page = await book.locator('iframe.preview').evaluate((frame) => getComputedStyle(frame).backgroundColor);
  assert.ok(brightness(text) > 150 && brightness(page) < 100, `${text} on ${page}`);
  await screenshot(book, 'book-dark');
  await book.emulateMedia({ colorScheme: 'light' });
});

test('Reading Tools open below the toolbar, persist theme/font/width/size across reloads, and toggle closed', async () => {
  const book = await openBookWithId(crawled);
  const preview = book.frameLocator('iframe.preview');
  await preview.locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  const toolsButton = book.getByRole('button', { name: 'Reading Tools' });
  await toolsButton.click();
  const tools = book.getByRole('group', { name: 'Reading tools' });
  await tools.waitFor();
  // The tools are in a separate bar under the book's toolbar, and each setting is named.
  const [toolsBox, barBox] = await Promise.all([tools.boundingBox(), book.locator('.book-toolbar').boundingBox()]);
  assert.ok(toolsBox.y >= barBox.y + barBox.height, JSON.stringify({ toolsBox, barBox }));
  assert.deepEqual(await tools.locator('.tool-label').allTextContents(), ['Theme', 'Font', 'Width', 'Size']);
  assert.deepEqual(await tools.locator('.tool-set').first().getByRole('button').evaluateAll((all) => all.map((button) => button.getAttribute('aria-label'))),
    ['Light', 'Paper', 'Sepia', 'Dusk', 'Dark', 'Match System']);
  await tools.getByRole('button', { name: 'Sepia' }).click();
  await tools.getByRole('button', { name: 'Serif', exact: true }).click();
  await tools.getByRole('button', { name: 'Narrow column' }).click();
  await tools.getByRole('button', { name: 'Larger text' }).click();
  await tools.getByRole('button', { name: 'Larger text' }).click();
  await tools.getByRole('button', { name: /^Text size 120%/ }).waitFor();
  await screenshot(book, 'reading-tools');
  // Every button is in a capsule, like the book's toolbar. All have the same size, except the text size buttons.
  const buttons = tools.locator('button');
  assert.ok(await buttons.evaluateAll((all) => all.every((button) => button.parentElement.matches('.tool-group'))));
  const sizes = await tools.locator('button:not(.size-value)').evaluateAll((all) => all.map((button) => `${button.offsetWidth}×${button.offsetHeight}`));
  assert.equal(new Set(sizes).size, 1, sizes.join(', '));
  const read = () => preview.locator('body').evaluate((body) => ({
    page: getComputedStyle(body.parentElement).backgroundColor,
    font: getComputedStyle(body).fontFamily,
    // The column width, in ems of the text.
    width: parseFloat(getComputedStyle(body).maxWidth) / parseFloat(getComputedStyle(body).fontSize),
    zoom: getComputedStyle(body.parentElement).zoom,
  }));
  const shown = { page: 'rgb(244, 236, 216)', width: 40, zoom: '1.2' };
  const chosen = await read();
  assert.match(chosen.font, /Georgia/);
  assert.deepEqual({ page: chosen.page, width: chosen.width, zoom: chosen.zoom }, shown);
  // The settings are kept for the next chapter and the next visit.
  await book.reload();
  await openChapters(book);
  await chaptersOf(book).nth(1).click();
  await preview.locator('h1.title_head').waitFor();
  const kept = await read();
  assert.deepEqual({ page: kept.page, width: kept.width, zoom: kept.zoom }, shown);
  // The tools' button closes them again.
  await toolsButton.click();
  await tools.waitFor();
  assert.equal(await toolsButton.getAttribute('aria-pressed'), 'true');
  await toolsButton.click();
  await tools.waitFor({ state: 'hidden' });
  assert.equal(await toolsButton.getAttribute('aria-pressed'), 'false');
  await book.evaluate(() => localStorage.removeItem('readingTools'));
});

/** Installs a mock `chrome.tts` API with local and remote voices, plus
 * `naturalVoicesOn()` to simulate Chrome unlocking local natural voices, and
 * `spoken`/`finishSaying()` helpers to drive utterance progression. */
function fakeVoices() {
  const voices = [
    { voiceName: 'Samantha', lang: 'en-US', remote: false },
    { voiceName: 'Daniel', lang: 'en-GB', remote: false },
    { voiceName: 'Google US English', lang: 'en-US', remote: true, extensionId: 'online' },
  ];
  const listeners = new Set();
  let saying = null;
  window.spoken = [];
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
    getVoices: async () => voices.map((voice) => ({ ...voice })),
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

test('Speak reads chapters sentence-by-sentence with local voices, prioritizes Chrome natural voices, supports pause/skip/speed, and advances chapters', async () => {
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
  await speak.click();
  const bar = page.getByRole('toolbar', { name: 'Speech' });
  await bar.waitFor();
  assert.equal(await speak.getAttribute('aria-pressed'), 'true');
  // Only the computer's local voices are offered, in Chrome's order, with a note on where Chrome's natural voices come from.
  const voice = bar.getByRole('combobox', { name: 'Voice' });
  assert.deepEqual(await voice.locator('option').allTextContents(), ['Samantha (en-US)', 'Daniel (en-GB)']);
  assert.equal(await voice.locator('optgroup').getAttribute('label'), 'Chrome natural voices: open any page in Reading mode once to enable');
  // Reading starts from the first paragraph in view, which is marked.
  assert.deepEqual(await said(), { text: 'Moving a Tally', voice: 'Samantha', rate: 1 });
  assert.equal(await marked(), 'Moving a Tally');
  await screenshot(page, 'speaking');
  // Then the next paragraph is read, a sentence at a time. The code is not read.
  await page.evaluate(() => window.finishSaying());
  const sentence = (await said()).text;
  assert.match(sentence, /^Assigning a tally to another variable moves it\.$/);
  assert.ok((await marked()).startsWith(sentence));
  await page.evaluate(() => window.finishSaying());
  assert.match((await said()).text, /^The first variable can no longer be used/);
  // After a pause, resuming says the same sentence again.
  await bar.getByRole('button', { name: 'Pause' }).click();
  assert.equal(await page.evaluate(() => window.isSaying()), false);
  await bar.getByRole('button', { name: 'Read aloud' }).click();
  assert.match((await said()).text, /^The first variable can no longer be used/);
  // One paragraph forward, past the code.
  await bar.getByRole('button', { name: 'Next paragraph' }).click();
  assert.match(await marked(), /^If you need two independent tallies/);
  assert.match((await said()).text, /^If you need two independent tallies/);
  // Faster. The speed is kept for every book.
  await bar.getByRole('button', { name: 'Faster' }).click();
  assert.equal((await said()).rate, 1.1);
  await bar.getByRole('button', { name: /^Speed 1.1×/ }).waitFor();
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('speech'))).rate, 1.1);
  // Chrome's natural voices come first once Reading mode enables them, and reading continues.
  await page.evaluate(() => window.naturalVoicesOn());
  await voice.locator('option').first().filter({ hasText: 'Google US English 1 (Natural)' }).waitFor({ state: 'attached' });
  assert.equal(await voice.locator('optgroup').count(), 0);
  await page.evaluate(() => window.finishSaying());
  assert.equal((await said()).voice, 'Google US English 1 (Natural)');

  // When the chapter has been read to its end, the next chapter opens and is read from its top.
  await page.evaluate(() => {
    while (window.isSaying()) {
      window.finishSaying();
    }
  });
  await page.waitForFunction(() => window.isSaying());
  assert.match(await chaptersOf(page).nth(1).getAttribute('class'), /selected/);
  assert.equal((await said()).text, await marked());
  assert.equal(await marked(), (await preview.locator('h1').last().textContent()).replace(/\s+/g, ' ').trim());

  // When Speak is stopped, its bar closes and nothing is marked.
  await bar.getByRole('button', { name: 'Stop speaking' }).click();
  await bar.waitFor({ state: 'hidden' });
  assert.equal(await speak.getAttribute('aria-pressed'), 'false');
  assert.equal(await preview.locator('.readknit-speaking').count(), 0);
  assert.equal(await page.evaluate(() => window.isSaying()), false);
  await page.evaluate(() => localStorage.removeItem('speech'));
  await page.close();
});

test('book toolbar groups uniform icon capsules and relocates the sidebar toggle when collapsed', async () => {
  const book = await openBookWithId(crawled);
  const bar = book.locator('.book-toolbar');
  const sidebar = book.locator('#sidebar');
  const labels = (groups) => groups.evaluateAll((all) => all.map((group) => [...group.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))));
  assert.equal(await bar.locator('.book-name').textContent(), await book.locator('#sidebar .book-row.selected').getAttribute('title'));
  assert.deepEqual(await labels(bar.locator('.toolbar-start .tool-group')), [['Back', 'Forward'], ['Refetch']]);
  assert.deepEqual(await labels(bar.locator('.toolbar-end > .tool-group')), [['Speak', 'Reading Tools'], ['Settings']]);
  for (const name of ['Speak', 'Reading Tools', 'Refetch', 'Settings']) {
    const button = bar.getByRole('button', { name, exact: true });
    assert.doesNotMatch(await button.textContent(), /\S/, `${name} shows an icon alone`);
    assert.ok((await button.getAttribute('title')).startsWith(name), `${name} is named on hover`);
  }
  // All toolbar icons and the sidebar toggle use uniform-size capsules.
  const buttons = book.locator('.toolbar-start .tool-group button, .toolbar-end > .tool-group button, #sidebar .brand button');
  assert.ok(await buttons.evaluateAll((all) => all.every((button) => button.parentElement.matches('.tool-group'))));
  const sizes = await buttons.evaluateAll((all) => all.map((button) => `${button.offsetWidth}×${button.offsetHeight}`));
  assert.equal(new Set(sizes).size, 1, sizes.join(', '));

  // When the library is collapsed, the toggle is at the start of the toolbar, and the library stays collapsed until it is shown again.
  await sidebar.locator('.brand').getByRole('button', { name: 'Hide sidebar' }).click();
  await sidebar.waitFor({ state: 'hidden' });
  assert.deepEqual(await labels(bar.locator('.toolbar-start .tool-group')), [['Show sidebar'], ['Back', 'Forward'], ['Refetch']]);
  await screenshot(book, 'library-folded');
  await book.reload();
  await chaptersOf(book).first().waitFor({ state: 'attached' });
  assert.ok(await sidebar.isHidden());
  await bar.getByRole('button', { name: 'Show sidebar' }).click();
  await sidebar.locator('.book-row').first().waitFor();
  await sidebar.locator('.brand').getByRole('button', { name: 'Hide sidebar' }).waitFor();
  assert.deepEqual(await labels(bar.locator('.toolbar-start .tool-group')), [['Back', 'Forward'], ['Refetch']]);
});

test('chapter footer displays active chapter, position, and scroll progress; chapter popover scrolls, navigates, and closes on Escape or outside click', async () => {
  const book = await openBookWithId(crawled);
  const preview = book.frameLocator('iframe.preview');
  await preview.locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  const button = book.getByRole('button', { name: 'Chapters', exact: true });
  const contents = book.getByRole('navigation', { name: 'Chapters', exact: true });
  assert.ok(await contents.isHidden());
  await button.click();
  await contents.waitFor();
  assert.equal(await button.getAttribute('aria-expanded'), 'true');
  // The chapters can be read while the list is closed too.
  const rows = chaptersOf(book);
  const titles = await rows.allTextContents();
  assert.equal(titles.length, 5);
  assert.equal(await contents.locator('button.chapter[aria-current="page"]').textContent(), titles[0]);
  // In the footer, the button shows the current chapter, with its position beside it.
  const foot = book.locator('.chapter-foot');
  assert.equal((await foot.getByRole('button', { name: 'Chapters', exact: true }).textContent()).trim(), titles[0]);
  assert.equal(await foot.locator('.book-place').textContent(), '1 of 5');
  await screenshot(book, 'chapters');
  // In a window too short for all the rows, no row is shrunk below the height of its text. The list scrolls.
  await book.setViewportSize({ width: 1280, height: 190 });
  assert.ok(await rows.evaluateAll((all) => all.every((row) => row.scrollHeight <= row.clientHeight)));
  await book.setViewportSize({ width: 1280, height: 800 });
  // The progress line matches how far the chapter is scrolled: empty at the top, full at the end.
  assert.equal(await foot.getByRole('progressbar').getAttribute('aria-valuenow'), '0');
  await preview.locator('body').evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await book.waitForFunction(() => document.querySelector('.read-track').getAttribute('aria-valuenow') === '100');
  await preview.locator('body').evaluate(() => scrollTo(0, 0));
  await rows.nth(2).click();
  await preview.locator('h1.title_head', { hasText: titles[2] }).waitFor();
  await contents.waitFor({ state: 'hidden' });
  assert.equal(await rows.nth(2).getAttribute('aria-current'), 'page');
  assert.equal(await button.getAttribute('aria-expanded'), 'false');
  await button.click();
  await contents.waitFor();
  await book.keyboard.press('Escape');
  await contents.waitFor({ state: 'hidden' });
  await button.click();
  await contents.waitFor();
  await preview.locator('p').first().click();
  await contents.waitFor({ state: 'hidden' });
});

/** Waits for an export status banner matching `named` after `started` and
 * verifies the completed Chrome download inside Playwright's isolated artifact
 * folder (never writing to the user's real Downloads folder). */
async function downloadsSince(book, started, named) {
  const message = book.locator('.task-lines p.ok', { hasText: named });
  const failed = book.locator('.task-lines p.error', { hasText: 'Couldn\'t export' });
  await message.or(failed).waitFor({ timeout: 30_000 });
  if (await failed.count()) {
    assert.fail(await failed.textContent());
  }
  const path = (await message.locator('.task-says').textContent()).replace('Saved to Downloads: ', '');
  // The download that the line reports, once Chrome has completed it.
  const complete = await book.waitForFunction(async (after) => {
    const found = await chrome.downloads.search({ startedAfter: after, state: 'complete' });
    return found.length ? found : null;
  }, started, { timeout: 10_000 });
  const items = await complete.jsonValue();
  for (const item of items) {
    if (/\.zip$/i.test(path)) {
      assert.match(item.filename, /\.zip$/i);
      assert.equal(item.mime, 'application/zip');
    }
    assert.match(item.filename, /playwright-artifacts/, `saved outside the test: ${item.filename}`);
  }
  return { path, items };
}

/** Exports the active book using the last saved format selection. */
async function exported(book, named) {
  return exportedFrom(await exportOptions(book), named);
}

/** Opens the Export dialog from the active book's cover hover button. */
async function exportOptions(book) {
  await book.locator('#sidebar .book-row.selected button.thumb-export').click();
  const sheet = book.locator('dialog.export-sheet');
  await sheet.getByRole('checkbox', { name: 'Select All', exact: true }).waitFor();
  return sheet;
}

/** Triggers export from open dialog `sheet` and awaits the saved download. */
async function exportedFrom(sheet, named) {
  const started = new Date().toISOString();
  await sheet.locator('.sheet-actions button.primary').click();
  return downloadsSince(sheet.page(), started, named);
}

test('Export modal centers over the library, closes on backdrop click, exports a valid EPUB, and bundles all formats into one .zip', async () => {
  const book = await openBookWithId(crawled);
  const exportButton = book.locator('#sidebar .book-row.selected button.thumb-export');
  assert.equal(await exportButton.getAttribute('aria-label'), `Export ${await book.locator('#sidebar .book-row.selected').getAttribute('title')}`);
  assert.equal(await book.locator('.book-toolbar').getByRole('button', { name: /^Export/ }).count(), 0);

  // In a window too short for every format, the dialog scrolls to the last format, and no group is cut off.
  await book.setViewportSize({ width: 1280, height: 560 });
  const startedEpub = new Date().toISOString();
  await exportButton.click();
  const sheet = book.locator('dialog.export-sheet');
  await sheet.waitFor();
  // The dialog is in the middle of the window. Its groups are stacked vertically, and their names have no letter prefix.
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
  // A click outside the dialog, over the library, closes it without exporting. Export opens it again.
  await book.mouse.click(10, 400);
  await sheet.waitFor({ state: 'detached' });
  await exportButton.click();
  await sheet.getByRole('button', { name: 'Export EPUB' }).click();
  const epub = await downloadsSince(book, startedEpub, /Saved to Downloads: .*\.epub/);
  assert.equal(epub.items.length, 1);

  // EPUBCheck requires a file named as an EPUB, and exits with an error on any finding.
  const file = join(mkdtempSync(join(tmpdir(), 'readknit-epub-')), 'book.epub');
  copyFileSync(epub.items[0].filename, file);
  execFileSync('epubcheck', [file], { stdio: 'pipe' });

  // Every status line of a running task describes the task.
  await book.evaluate(() => {
    window.workingLines = [];
    const lines = document.querySelector('.task-lines');
    new MutationObserver(() => lines.querySelectorAll('p.working .task-says').forEach((line) => window.workingLines.push(line.textContent.trim())))
      .observe(lines, { childList: true, subtree: true });
  });
  // Export shows the stored selection. With every format selected, it bundles them into one .zip.
  await exportButton.click();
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
  const book = await openBookWithId(crawled);
  const tokUrl = `${base}/tokenizers/tally-wp.json`;

  const settings = await exportOptions(book);
  await settings.getByRole('checkbox', { name: 'Select All', exact: true }).uncheck();
  await settings.getByRole('checkbox', { name: 'Embedding Chunks (.chunks.jsonl)' }).check();
  await settings.locator('select.candidates').selectOption('__custom__');
  await settings.getByLabel('Custom Hugging Face repository or URL').fill(tokUrl);
  await settings.getByLabel('Max tokens').fill('96');
  await settings.getByLabel('Overlap tokens').fill('12');
  await screenshot(book, 'chunks-settings');
  const first = await exportedFrom(settings, /Saved to Downloads: .*\.chunks\.jsonl/);
  assert.equal(timesAsked('/tokenizers/tally-wp.json'), 1);
  assert.equal(first.items.length, 1);
  const records = readFileSync(first.items[0].filename, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.ok(records.length >= 4);
  assert.ok(records.every((c) => c.token_count <= 96 && c.tokenizer === 'tally-wp'));
  assert.ok(records.some((c) => Array.isArray(c.images) && c.images.length > 0 && c.text.includes(c.images[0].alt)));

  // Export again: the tokenizer comes from the OPFS cache, and nothing is downloaded.
  const second = await exported(book, /Saved to Downloads: .*\.chunks\.jsonl/);
  assert.equal(second.items.length, 1);
  assert.equal(timesAsked('/tokenizers/tally-wp.json'), 1);

  // Export shows the tokenizer as cached.
  await exportOptions(book);
  await settings.locator('.tokenizer-details').getByText(/Cached in browser storage/).waitFor();
  await settings.getByRole('button', { name: 'Cancel' }).click();
});

test('rejects invalid downloaded or imported tokenizers with parser errors without caching them', async () => {
  const book = await openBookWithId(crawled);
  const settings = await exportOptions(book);
  await settings.getByRole('checkbox', { name: 'Select All', exact: true }).uncheck();
  await settings.getByRole('checkbox', { name: 'Embedding Chunks (.chunks.jsonl)' }).check();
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

  // Neither is offered for counting.
  assert.deepEqual(await candidates.locator('option').allTextContents(), offered);
  await settings.getByRole('button', { name: 'Cancel' }).click();
});

test('offers offline Approximate fallback when a tokenizer download fails in Export dialog or during export', async () => {
  const book = await openBookWithId(crawled);
  const gone = `${base}/tokenizers/gone.json`;
  const settings = book.locator('dialog.export-sheet');
  /** Opens Export's dialog and sets it to count with the tokenizer at `address`. */
  const countingWith = async (address) => {
    await exportOptions(book);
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

  // The tokenizer is saved without being downloaded. The export then fails, and offers to continue without it.
  await countingWith(gone);
  await settings.locator('.sheet-actions button.primary').click();
  const failed = book.locator('.task-lines p.error', { hasText: 'Couldn\'t export: Could not download tokenizer' });
  await failed.waitFor({ timeout: 30_000 });
  const started = new Date().toISOString();
  await failed.getByRole('button', { name: 'Export with Approximate' }).click();
  const approximate = await downloadsSince(book, started, /Saved to Downloads: .*\.chunks\.jsonl/);
  const records = readFileSync(approximate.items[0].filename, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(records.length > 0 && records.every((record) => record.tokenizer === 'heuristic'));

  // Export counts again with the tokenizer that is available.
  await countingWith(`${base}/tokenizers/tally-wp.json`);
  await exportedFrom(settings, /Saved to Downloads: .*\.chunks\.jsonl/);
});

test('clicking outside Settings or per-book dialogs discards unsaved edits while dragging a text selection outside keeps dialogs open', async () => {
  const book = await openBookWithId(crawled);
  const settingsButton = book.getByRole('button', { name: 'Settings', exact: true });
  const settings = book.locator('dialog.settings-sheet');
  const watching = settings.getByRole('checkbox', { name: 'Check sources for new pages' });
  const sources = async () => {
    await settingsButton.click();
    await settings.getByRole('tab', { name: 'Content Updates', exact: true }).click();
    return watching.isChecked();
  };
  const watched = await sources();
  const box = await settings.boundingBox();
  // Click over the library, the toolbar, then the preview. Each point is outside the dialog.
  for (const [x, y] of [[box.x / 2, 400], [640, box.y / 2], [box.x + box.width + 40, 400]]) {
    await watching.setChecked(!watched);
    await book.mouse.click(x, y);
    await settings.waitFor({ state: 'detached' });
    assert.equal(await sources(), watched);
  }
  // A text selection that starts inside the dialog and ends outside it leaves the dialog open.
  const text = await settings.locator('.settings-pane p.meta').first().boundingBox();
  await book.mouse.move(text.x + 4, text.y + 4);
  await book.mouse.down();
  await book.mouse.move(box.x / 2, 400, { steps: 5 });
  await book.mouse.up();
  assert.ok(await settings.isVisible());
  await settings.getByRole('button', { name: 'Cancel' }).click();
  await settings.waitFor({ state: 'detached' });

  // Per-book dialogs opened from the context menu also discard unsaved edits on backdrop click.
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
  const book = await openBook('The Window Type');
  const books = await book.locator('#sidebar .book-row').count();
  // Its title and author are edited in Details, from its menu.
  await book.locator('#sidebar .book-row.selected').click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Details…' }).click();
  await book.getByLabel('Title', { exact: true }).fill('Windows over a Tally');
  await screenshot(book, 'details');
  await book.getByRole('button', { name: 'Save', exact: true }).click();
  await book.locator('#sidebar .book-row.selected', { hasText: 'Windows over a Tally' }).waitFor();
  await book.locator('.book-toolbar .book-name', { hasText: 'Windows over a Tally' }).waitFor();
  book.once('dialog', (dialog) => dialog.accept());
  // The book is deleted from its menu, opened by a right-click on its preview.
  await book.frameLocator('iframe.preview').locator('p').first().click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Custom CSS…' }).waitFor();
  await screenshot(book, 'preview-menu');
  await book.getByRole('menuitem', { name: 'Delete…' }).click();
  await book.waitForFunction((count) => document.querySelectorAll('#sidebar .book-row').length === count, books - 1);
  const titles = await book.locator('#sidebar .book-row').allTextContents();
  await book.reload();
  await book.locator('#sidebar .book-row').nth(books - 2).waitFor();
  assert.deepEqual(await book.locator('#sidebar .book-row').allTextContents(), titles);
});

/** Locates the sidebar site group section for `site`. */
const siteGroup = (page, site) => page.locator(`#sidebar section.site-group[aria-label="${site}"]`);

test('library groups books by site with covers and metadata and persists footer sort order', async () => {
  const tab = await tabShowing(`http://other.test:${server.address().port}/book/ch05-03-method-syntax.html`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  await popup.close();
  await tab.close();
  const book = await openBookWithId(crawled);
  const sidebar = book.locator('#sidebar');
  assert.match(await sidebar.locator('.brand').textContent(), /^ReadKnit\s*- Library$/);
  // The sites are in the order of their latest book.
  await siteGroup(book, 'other.test').waitFor();
  assert.deepEqual(await sidebar.locator('h2.site-name').allTextContents(), ['other.test', '127.0.0.1']);
  const other = siteGroup(book, 'other.test').locator('.book-row');
  assert.equal(await other.count(), 1);
  assert.ok(await other.locator('img.thumb').evaluate((image) => image.complete && image.naturalWidth > 0));
  assert.match(await other.locator('.book-title').textContent(), /Method Syntax/);
  assert.equal(await other.locator('.meta').textContent(), '1 page');
  assert.equal(await sidebar.locator('.book-row.selected .meta').textContent(), '5 pages');
  await screenshot(book, 'library-sites');

  const local = siteGroup(book, '127.0.0.1');
  const byTitle = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
  const sort = sidebar.getByRole('combobox', { name: 'Sort books' });
  await sort.selectOption({ label: 'Title A–Z' });
  const ascending = await local.locator('.book-title').allTextContents();
  assert.deepEqual(ascending, [...ascending].sort(byTitle));
  await sort.selectOption({ label: 'Title Z–A' });
  assert.deepEqual(await local.locator('.book-title').allTextContents(), [...ascending].sort(byTitle).reverse());
  await sort.selectOption({ label: 'Most pages first' });
  const pages = (await local.locator('.book-row .meta').allTextContents()).map((text) => parseInt(text, 10));
  assert.deepEqual(pages, [...pages].sort((a, b) => b - a));
  // The order is kept across visits, until the books are sorted by date again.
  await book.reload();
  assert.equal(await sort.locator('option:checked').textContent(), 'Most pages first');
  await local.locator('.book-row').first().waitFor();
  assert.deepEqual(await local.locator('.book-row .meta').evaluateAll((nodes) => nodes.map((n) => parseInt(n.textContent, 10))), pages);
  await sort.selectOption({ label: 'Newest first' });
  assert.deepEqual(await sidebar.locator('h2.site-name').allTextContents(), ['other.test', '127.0.0.1']);
});

test('double-clicking a book title in the sidebar or toolbar renames inline (Enter saves, Escape cancels)', async () => {
  const book = await openBookWithId(crawled);
  const row = siteGroup(book, 'other.test').locator('.book-row');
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
  // The book is open, and its toolbar shows its new name.
  const name = book.locator('.book-toolbar .book-name');
  await name.filter({ hasText: 'Method Syntax, Renamed' }).waitFor();
  // The book can also be renamed in its toolbar, in the middle of it.
  await name.dblclick();
  const barField = book.locator('.book-toolbar').getByRole('textbox', { name: 'Title' });
  await barField.fill('Method Syntax, Renamed Twice');
  await barField.press('Enter');
  await row.locator('.book-title', { hasText: 'Method Syntax, Renamed Twice' }).waitFor();
  assert.equal(await name.textContent(), 'Method Syntax, Renamed Twice');
});

test('batch-selecting books via cover click, Cmd/Shift-click, or Select All exports them together into one .zip', async () => {
  const book = await openBookWithId(crawled);
  const sidebar = book.locator('#sidebar');
  const rows = sidebar.locator('.book-row');
  const several = await rows.count();
  assert.ok(several >= 2, 'the library has books to select');
  // A click on a cover selects its book, and the bar above the footer shows the count. Command-click selects another book, then deselects it.
  await rows.nth(0).locator('.thumb-box').click({ position: { x: 3, y: 3 } });
  await sidebar.getByText('1 book selected').waitFor();
  await rows.nth(1).click({ modifiers: ['ControlOrMeta'] });
  await sidebar.getByText('2 books selected').waitFor();
  await rows.nth(1).click({ modifiers: ['ControlOrMeta'] });
  await sidebar.getByText('1 book selected').waitFor();
  // While books are selected, no cover shows its own Export.
  assert.ok(await rows.nth(1).locator('button.thumb-export').isHidden());
  // Select All, in the bar, selects every book, and Clear deselects all. Command-A then selects every book, and Escape deselects all. Then Select All Books, in the footer.
  await sidebar.getByRole('button', { name: 'Select All', exact: true }).click();
  await sidebar.getByText(`${several} books selected`).waitFor();
  await sidebar.getByRole('button', { name: 'Clear' }).click();
  await sidebar.locator('.selection-bar').waitFor({ state: 'hidden' });
  await book.keyboard.press('ControlOrMeta+a');
  await sidebar.getByText(`${several} books selected`).waitFor();
  await book.keyboard.press('Escape');
  await sidebar.locator('.selection-bar').waitFor({ state: 'hidden' });
  await sidebar.getByRole('button', { name: 'Select All Books' }).click();
  await sidebar.getByText(`${several} books selected`).waitFor();
  assert.equal(await sidebar.locator('.book-row.picked').count(), several);
  await screenshot(book, 'selection');
  await sidebar.getByRole('button', { name: 'Clear' }).click();
  await sidebar.locator('.selection-bar').waitFor({ state: 'hidden' });
  // Shift-click selects from the book shown to the book clicked.
  const shown = await rows.evaluateAll((all) => all.findIndex((row) => row.matches('.selected')));
  const other = shown === 0 ? 1 : shown - 1;
  await rows.nth(other).click({ modifiers: ['Shift'] });
  await sidebar.getByText('2 books selected').waitFor();
  const titles = await sidebar.locator('.book-row.picked').evaluateAll((all) => all.map((row) => row.title));

  // The books are exported together: one zip that contains each book's EPUB.
  const started = new Date().toISOString();
  await sidebar.getByRole('button', { name: 'Export Selection…' }).click();
  const sheet = book.locator('dialog.export-sheet');
  await sheet.getByText('Export 2 Books').waitFor();
  await chooseOnly(sheet, 'EPUB (.epub)');
  await sheet.locator('.sheet-actions button.primary').click();
  // The status area reports the export, with the number of books.
  const told = book.locator('.task-lines p.ok', { hasText: 'Saved to Downloads: ReadKnit 2 books.zip' });
  await told.waitFor({ timeout: 60_000 });
  assert.equal(await told.locator('.task-name').textContent(), '2 books');
  const complete = await book.waitForFunction(async (after) => {
    const found = await chrome.downloads.search({ startedAfter: after, state: 'complete' });
    return found.length ? found : null;
  }, started, { timeout: 10_000 });
  const items = await complete.jsonValue();
  assert.equal(items.length, 1, 'one download for the selection');
  // Chrome names the file as a zip, from the type it is saved with, as the browser's downloads report it.
  assert.match(items[0].filename, /\.zip$/);
  assert.equal(items[0].mime, 'application/zip');
  const files = unzipped(readFileSync(items[0].filename));
  assert.equal(files.size, titles.length);
  assert.ok([...files.keys()].every((name) => name.endsWith('.epub')), [...files.keys()].join(', '));
  // The selection is cleared after the export.
  assert.equal(await sidebar.locator('.book-row.picked').count(), 0);
  assert.ok(await sidebar.locator('.selection-bar').isHidden());
  await told.getByRole('button', { name: 'Dismiss' }).click();
  await told.waitFor({ state: 'detached' });
});

test('book context menu matches on sidebar rows and previews, opens source, exports in background, and deletes books', async () => {
  const book = await openBookWithId(crawled);
  const row = siteGroup(book, 'other.test').locator('.book-row');
  const menu = book.getByRole('menu', { name: 'Book' });
  const items = ['Go to Source', 'Refetch', 'Export…', 'Organize…', 'Details…', 'Watch for New Pages…', 'Custom CSS…', 'Delete…'];
  await book.frameLocator('iframe.preview').locator('p').first().click({ button: 'right' });
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), items);
  await book.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await row.click({ button: 'right' });
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), items);
  await screenshot(book, 'book-menu');
  const opened = context.waitForEvent('page');
  await menu.getByRole('menuitem', { name: 'Go to Source' }).click();
  const source = await opened;
  assert.equal(source.url(), `http://other.test:${server.address().port}/book/ch05-03-method-syntax.html`);
  await source.close();

  // Export uses the saved selection (EPUB) in the background without switching the open book.
  const shown = await book.locator('.book-toolbar .book-name').textContent();
  const startedAt = new Date().toISOString();
  await row.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Export…' }).click();
  await book.locator('dialog.export-sheet').locator('.sheet-actions button.primary').click();
  const saved = await downloadsSince(book, startedAt, /Saved to Downloads: .*\.epub/);
  assert.equal(saved.items.length, 1);
  assert.equal(await book.locator('.task-lines p.ok .task-name').textContent(), 'Method Syntax, Renamed Twice');
  assert.notEqual(shown, 'Method Syntax, Renamed Twice');
  assert.equal(await book.locator('.book-toolbar .book-name').textContent(), shown);
  assert.equal(await book.locator('#sidebar .book-row.selected').getAttribute('title'), shown);

  const books = await book.locator('#sidebar .book-row').count();
  book.once('dialog', (dialog) => dialog.accept());
  await row.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Delete…' }).click();
  await book.waitForFunction((count) => document.querySelectorAll('#sidebar .book-row').length === count, books - 1);
  assert.equal(await siteGroup(book, 'other.test').count(), 0);
});

/** Waits until the preview chapter title renders with computed `color`. */
const titleColored = (page, color) => page.waitForFunction((color) => {
  const title = document.querySelector('iframe.preview')?.contentDocument?.querySelector('h1.title_head');
  return title && getComputedStyle(title).color === color;
}, color);

test('site CSS styles all books from that site and per-book Custom CSS overrides it persistently', async () => {
  const book = await openBookWithId(crawled);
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
  // Another book of the same site has the site's CSS.
  await openBookWithId(picked);
  await titleColored(book, 'rgb(1, 2, 3)');
});

test('source watching respects muted sites, custom intervals, manual Check Now, and robots.txt rules', async () => {
  const tab = await tabShowing(`${base}/book/news.html?watched`);
  const popup = await popupOver(tab);
  const feed = popup.locator('select.candidates option', { hasText: 'Feed' });
  await feed.waitFor({ state: 'attached', timeout: 30_000 });
  await popup.locator('select.candidates').selectOption(await feed.getAttribute('value'));
  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 4 Pages' }));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open Book' }).click();
  const book = await opened;
  await popup.close();
  await tab.close();
  const row = book.locator('#sidebar .book-row.selected');
  await row.locator('.meta', { hasText: '4 pages' }).waitFor();

  // Every day by default, except for a muted site.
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

  // Custom interval: one hour after the last fetch.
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
  await book.waitForFunction(async (due) => (await chrome.alarms.get('watch'))?.scheduledTime === due, due);

  // The feed lists a new page. Check Now finds it, and the book shows it.
  feedEntries.push({ title: 'Method Syntax', path: '/book/ch05-03-method-syntax.html' });
  await row.click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Watch for New Pages…' }).click();
  await sheet.getByRole('button', { name: 'Check Now' }).click();
  await sheet.getByText(/^Last checked .*: 1 new page\.$/).waitFor({ timeout: 30_000 });
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  const fresh = row.getByRole('button', { name: 'Fetch 1 new page' });
  await fresh.waitFor();
  await screenshot(book, 'new-pages');
  await fresh.click();
  // "1 of 5 pages" is still downloading. Wait for the final row before
  // checking that the service worker has cleared the new-pages badge.
  await row.locator('.meta', { hasText: /^5 pages$/ }).waitFor({ timeout: 60_000 });
  await fresh.waitFor({ state: 'detached' });

  // Scheduled background checks respect robots.txt disallow rules and record the reason.
  robots.text = 'User-agent: *\nDisallow: /book/\n';
  /** Forces the book's scheduled watch check to become due and returns its recorded result. */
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
  // Check Now is a request by the user, so the page is requested.
  await sheet.getByRole('button', { name: 'Check Now' }).click();
  await sheet.getByText(/^Last checked .*: no new pages\.$/).waitFor({ timeout: 30_000 });
  assert.ok(timesAsked('/book/feed.xml') > listed);
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  // Unpacked development builds configured to ignore robots.txt still check on schedule.
  await keepTo(book, 'Respect robots.txt rules', false);
  try {
    assert.equal((await checkedOnItsInterval()).error, undefined);
  } finally {
    await keepTo(book, 'Respect robots.txt rules', true);
  }
  feedEntries.length = 0;
  await book.evaluate(() => chrome.storage.local.remove(['sourcePreferences', 'bookPreferences']));
});

/** Extracts all file entries from a ZIP buffer (inflating deflated entries). */
function unzipped(bytes) {
  const files = new Map();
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
    files.set(name, method === 8 ? inflateRawSync(data) : data);
    at += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

const OUTLINE_ICON = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#2a6"/></svg>').toString('base64')}`;

/** Test plugin source exporting chapter titles, assets, and sandbox isolation checks. */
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

/** Waits for `shipped` built-in rows and `count` user-added plugin rows in Settings. */
async function addedPlugins(settings, count, shipped = 10) {
  await settings.locator('ul.plugin-list .plugin-shipped').nth(shipped - 1).waitFor();
  const added = settings.locator('ul.plugin-list li.plugin:not(:has(.plugin-shipped))');
  if (count) {
    await added.nth(count - 1).waitFor({ state: 'attached', timeout: 10_000 });
  }
  await added.nth(count).waitFor({ state: 'detached', timeout: 10_000 });
  return added;
}

/** Opens Settings directly to the Plugins tab and returns the dialog locator. */
async function pluginSettings(book) {
  await book.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = book.locator('dialog.settings-sheet');
  await settings.getByRole('tab', { name: 'Plugins', exact: true }).click();
  return settings;
}

/** Checks only `format` in the Export dialog, unchecking all other formats. */
async function chooseOnly(settings, format) {
  const all = settings.getByRole('checkbox', { name: 'Select All', exact: true });
  await all.check();
  await all.uncheck();
  await settings.getByRole('checkbox', { name: format, exact: true }).check();
}

/** Uploads plugin script `source` as file `name` in Settings → Plugins. */
const addPluginFile = (settings, name, source) => settings.getByLabel('Plugin scripts')
  .setInputFiles({ name, mimeType: 'text/javascript', buffer: Buffer.from(source) });

test('user-added plugin runs isolated in the sandbox, exports its files, hides when disabled, and cleans up on removal', async () => {
  const book = await openBookWithId(crawled);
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

  // Its format is selected in Export, under Plugins, with its icon, and exported.
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  const sheet = await exportOptions(book);
  const group = sheet.locator('section.export-group:has(.export-group-title:text-is("Plugins"))');
  await group.waitFor();
  assert.equal(await group.locator('img.export-format-icon').getAttribute('src'), OUTLINE_ICON);
  await chooseOnly(sheet, 'Outline');
  const outline = await exportedFrom(sheet, /Saved to Downloads: .*\.zip/);
  assert.equal(outline.items.length, 1);

  // The export has a file per chapter, in the book's order, and the images,
  // next to the file that records what the plugin could access. They are in
  // a folder named after the book.
  const files = unzipped(readFileSync(outline.items[0].filename));
  const folder = [...files.keys()].find((name) => name.endsWith('/reached.txt')).replace('reached.txt', '');
  const titles = await chaptersOf(book).allTextContents();
  assert.equal(titles.length, 5);
  assert.deepEqual(titles.map((_, at) => files.get(`${folder}${at + 1}.txt`)?.toString()), titles);
  assert.ok([...files.keys()].some((name) => name.startsWith(folder) && name.endsWith('.svg')), [...files.keys()].join(', '));
  assert.equal(files.get(`${folder}reached.txt`).toString(), 'web blocked, extension blocked');
  assert.equal(timesAsked('/plugin-was-here'), 0);

  // When the plugin is disabled, its format is removed from Export, which has nothing left to export.
  settings = await pluginSettings(book);
  await setEnabled(settings, 'Outline', false);
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  await exportOptions(book);
  assert.equal(await group.count(), 0);
  assert.ok(await sheet.locator('.sheet-actions button.primary').isDisabled());
  await book.mouse.click(10, 400);
  await sheet.waitFor({ state: 'detached' });

  // When it is enabled again, its format is back and still selected. When it is removed, it is gone from Settings and Export.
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

/** Test plugin declaring fixed-URL, user-entered-URL, and website-option asset dependencies. */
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
  const book = await openBookWithId(crawled);
  await book.evaluate(() => chrome.storage.local.remove('plugins'));
  const settings = await pluginSettings(book);
  const approval = settings.locator('.plugin-approval');

  // When the approval is canceled, the plugin is not added and nothing is downloaded.
  await addPluginFile(settings, 'words.js', wordsPlugin());
  await approval.getByText('Words 1.0.0 requests permission to download the following data assets:').waitFor({ timeout: 30_000 });
  await approval.getByText(`Text from ${base}/assets/common.txt`).waitFor();
  await approval.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.getByText('Canceled adding Words.').waitFor();
  await addedPlugins(settings, 0);
  assert.equal(timesAsked('/assets/common.txt'), 0);

  // Approve it, with a URL entered and one of the page's links picked.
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

  // Exported twice, the plugin writes what it received, which was downloaded once.
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  const options = await exportOptions(book);
  await chooseOnly(options, 'Words');
  for (let time = 0; time < 2; time += 1) {
    const { items } = time
      ? await exported(book, /Saved to Downloads: words\.txt/)
      : await exportedFrom(options, /Saved to Downloads: words\.txt/);
    assert.equal(readFileSync(items.at(-1).filename, 'utf8'), 'tally count\nborrow window\nfenêtre');
    const line = book.locator('.task-lines p.ok', { hasText: 'words.txt' });
    await line.getByRole('button', { name: 'Dismiss' }).click();
    await line.waitFor({ state: 'detached' });
  }
  assert.deepEqual(['/assets/common.txt', '/assets/mine.txt', '/assets/french.json', '/assets/english.json'].map(timesAsked), [1, 1, 1, 0]);

  // When the plugin is removed, its assets are removed with it.
  const kept = () => book.evaluate(async () => {
    const assets = await (await navigator.storage.getDirectory()).getDirectoryHandle('plugin-assets', { create: true });
    const names = [];
    for await (const name of assets.keys()) names.push(name);
    return names;
  });
  assert.deepEqual(await kept(), ['words']);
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
  const book = await openBookWithId(crawled);
  await book.evaluate(() => chrome.storage.local.remove('plugins'));
  const settings = await pluginSettings(book);
  const plugin = (metadata, render) => `module.exports = { metadata: ${JSON.stringify({ version: '1.0.0', ...metadata })}, render: ${render} };`;

  // Test HTTP-only dependency rejection, invalid module exports, and 5 s script timeout.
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

  // The sandbox keeps working: a plugin that throws while it renders is added, and its export fails with the error it threw.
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

// Built-in export plugins (`extension/plugins/<id>.js`) mapped to their Export labels.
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

/** Reads exported file bytes from `filename` (unpacking single-folder zips). */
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

/** Exports `book` in `formats` (or all formats when omitted) and returns
 * `{ name, files }`. */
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
  const { path, items } = await exportedFrom(sheet, /Saved to Downloads: /);
  const line = book.locator('.task-lines p.ok', { hasText: 'Saved to Downloads: ' });
  await line.getByRole('button', { name: 'Dismiss' }).click();
  await line.waitFor({ state: 'detached' });
  assert.equal(items.length, 1);
  return { name: path, files: filesSaved(items[0].filename) };
}

/** Returns the icon count rendered next to format `name` in the Export dialog. */
async function iconsOf(settings, name) {
  const format = settings.locator('label.export-format-row', { has: settings.page().getByRole('checkbox', { name, exact: true }) });
  assert.equal(await format.count(), 1, name);
  return format.locator('img.export-format-icon').count();
}

/** Returns the version of ReadKnit's shipped plugins from `extension/plugins/index.json`. */
const shippedPluginsVersion = () => JSON.parse(readFileSync(resolve(extension, 'plugins/index.json'), 'utf8')).version;

/** Returns the version declared by the shipped plugin `<id>.js`. */
const shippedPluginVersion = (pluginId) => readFileSync(resolve(extension, 'plugins', `${pluginId}.js`), 'utf8')
  .match(/version:\s*["']([^"']+)["']/)?.[1];

/** Returns `version` (`major.minor.patch`) with its patch number raised by `delta`. */
const bumpPatch = (version, delta) => {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major}.${minor}.${patch + delta}`;
};

test('built-in plugins export all ten formats with CSS/cover/chunk options, bundle into group folders, and allow custom ID overrides', async () => {
  const book = await openBookWithId(crawled);
  await book.evaluate(() => chrome.storage.local.remove('plugins'));
  // Configure custom book CSS and Embedding Chunks options to verify extension context passing.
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
  await exportedFrom(chunking, /Saved to Downloads: .*\.chunks\.jsonl/);

  // All ten built-in plugins appear in Settings (non-removable) and in Export with icons.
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

  // Each format exported alone is saved under its format's name.
  const ENDINGS = {
    epub: '.epub', markdown: '.markdown.zip', jsonl: '.jsonl', chunks: '.chunks.jsonl', obsidian: '.obsidian.zip',
    textpack: '.textpack', logseq: '.logseq.zip', roam: '.roam.json', notion: '.notion.zip', html: '.html',
  };
  const written = {};
  for (const [id, name] of Object.entries(EXPORTER_PLUGINS)) {
    written[id] = await exportedOf(book, name);
    assert.ok(written[id].name.includes(`What Is a Tally- - The Tally Handbook${ENDINGS[id]}`), `${name} is saved as ${written[id].name}`);
    assert.ok(written[id].files.size > 0, name);
  }
  // The EPUB has the book's CSS and the cover the extension draws. The
  // chunks have the size set in Export, counted with the tokenizer it downloaded.
  assert.equal(written.epub.files.get('Styles/book_stylesheet.css').toString(), 'p { line-height: 1.7; }');
  assert.ok(written.epub.files.get('cover.png').subarray(1, 4).equals(Buffer.from('PNG')));
  assert.match(written.epub.files.get('content.opf').toString(), /<meta name="cover" content="cover-image" \/>/);
  const chunks = written.chunks.files.get('').toString().trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(chunks.length > 4);
  assert.deepEqual([...new Set(chunks.map((chunk) => chunk.tokenizer))].length, 1);
  assert.notEqual(chunks[0].tokenizer, 'heuristic');
  assert.ok(chunks.every((chunk) => chunk.token_count <= 96));

  // Multi-format exports bundle into group folders (multi-file formats get a nested `<id>/` folder).
  const FOLDERS = {
    epub: 'reading', markdown: 'reading', jsonl: 'embedding', chunks: 'embedding', obsidian: 'pkb',
    textpack: 'pkb', logseq: 'pkb', roam: 'pkb', notion: 'cloud-docs', html: 'cloud-docs',
  };
  const stem = 'What Is a Tally- - The Tally Handbook';
  // A zip also lists its folders.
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

  // A user-added plugin sharing a built-in format ID overrides that format while enabled.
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
  // When it is disabled, the plugin the extension ships writes the format again.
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

/** Test plugin declaring a `chrome` manifest with group, action label, and validated options. */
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
  const book = await openBookWithId(crawled);
  await book.evaluate(() => chrome.storage.local.remove(['plugins', 'pluginOptions']));
  let settings = await pluginSettings(book);
  await addPluginFile(settings, 'stamp.js', stampPlugin());
  await settings.getByText('Added Stamp 1.0.0.').waitFor({ timeout: 30_000 });
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });

  // The format is in the group the plugin names, with the options it declares shown under it.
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

  // A value that a field does not accept is not used for an export.
  await options.getByLabel('Times').fill('9');
  await sheet.locator('.sheet-actions button.primary').click();
  await sheet.locator('.export-status.error').getByText('Times must be at most 5').waitFor();
  await options.getByLabel('Times').fill('3');
  await options.getByLabel('Mark').fill('read');
  await options.getByLabel('In capitals').check();
  const { items } = await exportedFrom(sheet, /Saved to Downloads: stamp\.txt/);
  assert.equal(readFileSync(items.at(-1).filename, 'utf8'), 'READ READ READ');

  // The values are stored for the plugin: they are shown the next time, and used for the export.
  assert.deepEqual((await book.evaluate(() => chrome.storage.local.get('pluginOptions'))).pluginOptions, { stamp: { mark: 'read', times: 3, loud: true } });
  sheet = await exportOptions(book);
  assert.equal(await sheet.locator('.plugin-options:visible').getByLabel('Times').inputValue(), '3');
  await book.mouse.click(10, 400);
  await sheet.waitFor({ state: 'detached' });

  // When the plugin is removed, its stored option values are removed with it.
  settings = await pluginSettings(book);
  await settings.getByRole('button', { name: 'Remove Stamp' }).click();
  await settings.getByText('Removed Stamp.').waitFor();
  assert.deepEqual((await book.evaluate(() => chrome.storage.local.get('pluginOptions'))).pluginOptions, {});
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  await chooseOnly(await exportOptions(book), 'EPUB (.epub)');
  await exportedFrom(book.locator('dialog.export-sheet'), /Saved to Downloads: .*\.epub/);
});

/** Fetches a single page via New Book and returns its opened library tab. */
async function bookOfPage(address) {
  const tab = await tabShowing(address);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open Book' }).click();
  const book = await opened;
  watched(book, 'the new book');
  await popup.close();
  await tab.close();
  return book;
}

test('persists AI/TDM reservation signals from robots.txt and displays them under Embedding formats without extra requests', async () => {
  robots.text = 'User-agent: *\nContent-Signal: search=yes, ai-train=no\nAllow: /\n';
  const book = await bookOfPage(`${base}/book/news.html?reserved`);
  robots.text = null;
  const asked = timesAsked('/robots.txt');
  let sheet = await exportOptions(book);
  const embedding = sheet.locator('section.export-group:has(.export-group-title:text-is("Embedding / LLM-Friendly"))');
  await embedding.getByText(`${new URL(base).hostname} declared a reservation against AI training or data mining (in robots.txt) when these pages were fetched.`).waitFor();
  assert.equal(await sheet.locator('.reservation').count(), 1);
  assert.equal(timesAsked('/robots.txt'), asked);
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await book.close();

  // A book from a site that declared nothing has no such line.
  const open = await openBookWithId(crawled);
  sheet = await exportOptions(open);
  assert.equal(await sheet.locator('.reservation').count(), 0);
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await sheet.waitFor({ state: 'detached' });
});

/** Sets debugging switch `name` to `kept` in Settings → Debugging. */
async function keepTo(page, name, kept) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.locator('dialog.settings-sheet');
  await settings.getByRole('tab', { name: 'Debugging', exact: true }).click();
  await settings.getByRole('checkbox', { name }).setChecked(kept);
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
}

test('honors Retry-After delays on HTTP 429 unless disabled in Debugging settings', async () => {
  const again = async (address) => {
    const tab = await tabShowing(address);
    const popup = await popupOver(tab);
    // Wait until the page's tables of contents are found. After that, only the fetch requests the page.
    await popup.locator('select.candidates option', { hasText: 'Feed' }).waitFor({ state: 'attached', timeout: 30_000 });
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
  await popup.locator('select.candidates option[data-source="navigation"]').first().waitFor({ state: 'attached', timeout: 30_000 });
  const pages = Number((await popup.getByRole('button', { name: /^Fetch \d+ Pages$/ }).textContent()).match(/\d+/)[0]);
  assert.ok(pages > 8, `${pages} pages`);
  // One download at a time, so the pages are requested in the order the fetch reads them.
  await popup.getByLabel('Concurrent downloads').fill('1');
  await popup.getByLabel('Concurrent downloads').blur();
  refusing(/^\/book\/ch\d/);
  try {
    const fetch = await started(popup, popup.getByRole('button', { name: `Fetch ${pages} Pages` }));
    // The page itself, which the site allowed, is the book. The pages the site refused are missing.
    await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
    await fetch.getByText(`${pages - 1} items couldn't be downloaded`).waitFor();
    // Five refusals in a row, plus the request that was already in progress.
    assert.ok(refusal.at.length >= 5 && refusal.at.length <= 6, `${refusal.at.length} of ${pages} pages asked for`);
  } finally {
    await popup.getByLabel('Concurrent downloads').fill('6');
    await popup.getByLabel('Concurrent downloads').blur();
    await popup.close();
    await tab.close();
  }
});

test('checks for built-in plugin updates, badges Settings, applies opt-in updates, and rejects invalid update commits', async () => {
  const book = await openBookWithId(crawled);
  await book.evaluate((source) => chrome.storage.local.set({ pluginsRepository: source }),
    { head: `${base}/js-plugins/head`, files: `${base}/js-plugins/files` });
  const versioned = (version, changes, jsonl) => (path, text) => {
    if (path === 'index.json') {
      const index = JSON.parse(text);
      return JSON.stringify({ ...index, version, changes: [...changes, ...index.changes] });
    }
    return path === 'jsonl.js' ? jsonl(text) : text;
  };
  const baseVersion = shippedPluginsVersion();
  const nextVersion = bumpPatch(baseVersion, 1);
  const brokenVersion = bumpPatch(baseVersion, 2);
  const jsonlVersion = shippedPluginVersion('jsonl');
  const settingsButton = book.getByRole('button', { name: 'Settings', exact: true });
  try {
    pluginsRepository.revision = 'a1'.repeat(20);
    pluginsRepository.changed = versioned(nextVersion, [{ version: nextVersion, changes: ['Sections JSONL numbers its records'] }],
      (text) => text.replace(`version: "${jsonlVersion}"`, 'version: "9.9.9"'));
    let settings = await pluginSettings(book);
    await settings.getByText(`ReadKnit's built-in plugins are at version ${baseVersion}.`).waitFor();
    await settings.locator('.plugin-name', { hasText: `Sections JSONL (.jsonl) ${jsonlVersion}` }).waitFor();
    await settings.getByRole('button', { name: 'Check for Updates' }).click();
    const update = settings.locator('.plugin-update');
    await update.getByText(`Version ${nextVersion} is available`).waitFor({ timeout: 30_000 });
    await update.getByText('Sections JSONL numbers its records').waitFor();
    // The check installs nothing.
    await settings.getByText(`ReadKnit's built-in plugins are at version ${baseVersion}.`).waitFor();
    await settings.locator('.plugin-name', { hasText: `Sections JSONL (.jsonl) ${jsonlVersion}` }).waitFor();
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
    await settings.waitFor({ state: 'detached' });

    // The button shows that an update is available, and opens Settings at it.
    await book.locator('button.tool.marked[aria-label="Settings"]').waitFor();
    assert.match(await settingsButton.getAttribute('title'), new RegExp(`Version ${nextVersion.replaceAll('.', '\\.')} of ReadKnit's plugins is available`));
    await settingsButton.click();
    settings = book.locator('dialog.settings-sheet');
    await settings.locator('.plugin-update').getByRole('button', { name: 'Update', exact: true }).click();
    await settings.getByText(`ReadKnit's built-in plugins are at version ${nextVersion}.`).waitFor({ timeout: 30_000 });
    await settings.locator('.plugin-name', { hasText: 'Sections JSONL (.jsonl) 9.9.9' }).waitFor();
    assert.equal(await settings.locator('.plugin-update').count(), 0);
    assert.equal(await book.locator('button.tool.marked').count(), 0);
    await addedPlugins(settings, 0);

    pluginsRepository.revision = 'b2'.repeat(20);
    pluginsRepository.changed = versioned(brokenVersion, [{ version: brokenVersion, changes: ['Broken'] }, { version: nextVersion, changes: ['Sections JSONL numbers its records'] }],
      () => 'module.exports = {};');
    await settings.getByRole('button', { name: 'Check for Updates' }).click();
    await settings.locator('.plugin-update').getByText(`Version ${brokenVersion} is available`).waitFor({ timeout: 30_000 });
    // Changes that the version in use already has are not listed again.
    assert.equal(await settings.locator('.plugin-update').getByText('Sections JSONL numbers its records').count(), 0);
    await settings.locator('.plugin-update').getByRole('button', { name: 'Update', exact: true }).click();
    await settings.getByText('jsonl.js is not a valid plugin: Script does not export a valid plugin').waitFor({ timeout: 30_000 });
    await settings.getByText(`ReadKnit's built-in plugins are at version ${nextVersion}.`).waitFor();
    await settings.locator('.plugin-name', { hasText: 'Sections JSONL (.jsonl) 9.9.9' }).waitFor();
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
    await settings.waitFor({ state: 'detached' });

    // The version in use is the one that exports.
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

/** Toggles plugin `name` in Settings → Plugins and waits for the list to re-render. */
async function setEnabled(settings, name, enabled) {
  const toggle = await settings.getByRole('checkbox', { name: `Enable ${name}`, exact: true }).elementHandle();
  assert.equal(await toggle.isChecked(), !enabled);
  // Wait for the plugin list to redraw with the updated state.
  await toggle.click();
  await settings.page().waitForFunction((listed) => !listed.isConnected, toggle);
  assert.equal(await settings.getByRole('checkbox', { name: `Enable ${name}`, exact: true }).isChecked(), enabled);
}

test('disabling built-in plugins hides them from Export while keeping EPUB previews working, and shows an empty-state prompt when all are off', async () => {
  let book = await openBookWithId(crawled);
  const names = Object.values(EXPORTER_PLUGINS);
  /** Dismisses the saved-export status banner under the toolbar. */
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

  // When EPUB is disabled, it stays listed in Settings and is removed from
  // Export, which exports only the Markdown, as its plugin saves it.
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
  assert.ok(path.includes('.markdown.zip'), path);
  await dismissSaved();

  // The preview shows the book as laid out by the plugin the extension ships.
  book = await openBookWithId(crawled);
  await book.frameLocator('iframe.preview').locator('h3', { hasText: 'Moving a Tally' }).waitFor();

  // With every plugin disabled, Export has no format to list, and says so.
  settings = await pluginSettings(book);
  for (const name of names.filter((name) => name !== EXPORTER_PLUGINS.epub)) {
    await setEnabled(settings, name, false);
  }
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
  await book.locator('#sidebar .book-row.selected button.thumb-export').click();
  const none = book.locator('.task-lines p.error', { hasText: 'No export plugins are enabled.' });
  await none.getByRole('button', { name: 'Open Plugins' }).click();
  await none.waitFor({ state: 'detached' });
  settings = book.locator('dialog.settings-sheet');
  await settings.getByRole('checkbox', { name: `Enable ${EXPORTER_PLUGINS.epub}`, exact: true }).waitFor();

  // When the plugins are enabled again, each is back in Export, and the two selected formats are still selected.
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

test('chapter preview renders via the active EPUB plugin spine order and reverts to built-in EPUB when an override is removed', async () => {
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
  const shown = book.frameLocator('iframe.preview').locator('h2.mine');
  // The first chapter shows the first page of the spine, which is the last section's page.
  await shown.getByText(titles.at(-1), { exact: true }).waitFor();
  await openChapters(book);
  await chaptersOf(book).last().click();
  await shown.getByText(titles[0], { exact: true }).waitFor();

  settings = await pluginSettings(book);
  await settings.getByRole('button', { name: 'Remove My EPUB' }).click();
  await settings.getByText('Removed My EPUB.').waitFor();
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  book = await openBookWithId(crawled);
  await book.frameLocator('iframe.preview').locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  assert.equal(await book.frameLocator('iframe.preview').locator('h2.mine').count(), 0);
});

test('keeps original WebP images in Markdown while transcoding opaque/transparent WebP to JPEG/PNG in EPUB and previews', async () => {
  const tab = await tabShowing(`${base}/pictures.html`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open Book' }).click();
  const book = await opened;
  await popup.close();
  await tab.close();

  // The preview shows both pictures, as the EPUB plugin lays them out.
  await book.waitForFunction(() => {
    const images = [...(document.querySelector('iframe.preview')?.contentDocument?.images ?? [])];
    return images.length === 2 && images.every((image) => image.complete && image.naturalWidth > 0);
  });

  // The EPUB contains a JPEG of the pie chart and a PNG of the mark. The
  // package lists them and the chapter shows them. It contains no WebP.
  const epub = await exportedOf(book, EXPORTER_PLUGINS.epub);
  // (Its pictures are in Images/, next to the cover.)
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

  // Markdown keeps the pictures as the site served them.
  const markdown = await exportedOf(book, EXPORTER_PLUGINS.markdown);
  assert.equal([...markdown.files.keys()].filter((name) => name.endsWith('.webp')).length, 2);
  assert.deepEqual([...markdown.files.keys()].filter((name) => /\.(jpg|png)$/.test(name)), []);
});

/** Runs the sibling `rknit` CLI binary against the test's shared library file. */
function rknit(...args) {
  return execFileSync(rknitBuilt(), ['--library', join(profile, 'shared-library.sqlite'), ...args], { encoding: 'utf8' });
}

function rknitBuilt() {
  const rustCore = resolve(here, '../../rknit');
  execFileSync('cargo', ['build', '--quiet', '-p', 'rknit'], { cwd: rustCore });
  return resolve(rustCore, process.env.CARGO_TARGET_DIR || 'target', 'debug/rknit');
}

/** Spawns `rknit mcp` against the shared library file over stdio JSON-RPC. */
async function assistant() {
  const server = spawn(rknitBuilt(), ['--library', join(profile, 'shared-library.sqlite'), 'mcp'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const answers = new Map();
  createInterface({ input: server.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    answers.get(message.id)?.(message);
  });
  const send = (message) => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  let asked = 0;
  const ask = (method, params) => new Promise((answered) => {
    asked += 1;
    answers.set(asked, answered);
    send({ id: asked, method, params });
  });
  await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'extension.test', version: '0' } });
  send({ method: 'notifications/initialized' });
  return {
    async call(name, args = {}) {
      const { result, error } = await ask('tools/call', { name, arguments: args });
      assert.ok(!error && !result.isError, JSON.stringify(error ?? result));
      return result.content[0].text;
    },
    close: () => server.kill(),
  };
}

/** Opens Settings directly to the MCP tab and returns `{ settings, share, said }`. */
async function mcpSettings(page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.locator('dialog.settings-sheet');
  // The panes, in order. Debugging exists only in an unpacked copy, which the tests' copy is.
  assert.deepEqual(await settings.getByRole('tab').allTextContents(), ['Content Updates', 'MCP', 'Plugins', 'Debugging']);
  await settings.getByRole('tab', { name: 'MCP', exact: true }).click();
  return {
    settings,
    share: settings.getByRole('checkbox', { name: 'Share the library with ReadKnit on this computer' }),
    said: settings.locator('.library-status'),
  };
}

// Moves the earlier browser books into the shared library, then turns sharing back off so later tests start with an empty browser library.
test('sharing the library in Settings → MCP moves existing books and their preferences into rknit\'s library file, stores, previews and exports new books including large images through it, syncs with `rknit mcp` and across engine restarts, and returns to the browser library when turned off', async () => {
  const page = await libraryPage();
  await page.goto(`chrome-extension://${id}/library.html`);
  const titles = () => page.locator('#sidebar .book-row .book-title').allTextContents();
  await page.locator('#sidebar .book-row').first().waitFor();
  const own = await page.evaluate(async () => (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books);
  // A preference of the oldest book.
  const styled = own.at(-1);
  await page.evaluate((bookId) => chrome.storage.local.set({ bookPreferences: { [bookId]: { css: 'p { color: teal; }' } } }), styled.id);

  // Native messaging host is not yet registered for this Chromium profile.
  let { settings, share, said } = await mcpSettings(page);
  // MCP tab shows install + registration commands and hides the assistant command until shared.
  const commands = settings.locator('code.command');
  await settings.getByText('Once library sharing is enabled, the MCP server command for your shared library file will appear here.').waitFor();
  assert.deepEqual(await commands.allTextContents(), ['cargo install rknit', `rknit share --extension ${id}`]);
  await share.check();
  await said.filter({ hasText: `Couldn't connect to ReadKnit on this computer` }).waitFor();
  assert.ok((await said.textContent()).includes(`In a terminal, install rknit (“cargo install rknit”) if needed, run “rknit share --extension ${id}”, and try again.`), await said.textContent());
  assert.equal(await share.isChecked(), false);

  rknit('share', '--extension', id, '--into', join(profile, 'NativeMessagingHosts'));
  await share.check();
  await said.filter({ hasText: `Library sharing is on — moved ${own.length} book${own.length === 1 ? '' : 's'} to ReadKnit's local library.` }).waitFor({ timeout: 60_000 });
  assert.equal(await share.isChecked(), true);
  // The command for an assistant's client names the shared file.
  await commands.nth(2).waitFor();
  assert.equal(await commands.nth(2).textContent(), `rknit --library ${join(profile, 'shared-library.sqlite')} mcp`);
  await screenshot(page, 'settings-mcp');
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();

  // The file has the books, newest first as the browser had them, and the library shows them.
  const listed = JSON.parse(rknit('list', '--json'));
  assert.deepEqual(listed.map((book) => book.title), own.map((book) => book.title));
  assert.deepEqual((await titles()).sort(), own.map((book) => book.title).sort());
  const kept = await page.evaluate(() => chrome.storage.local.get('bookPreferences'));
  assert.deepEqual(kept.bookPreferences, { [listed.at(-1).id]: { css: 'p { color: teal; }' } });

  // A book fetched here is stored in the file, and read back from it
  const tab = await tabShowing(`${base}/drawing.html`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (opening) => opening.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open Book' }).click();
  const book = await opened;
  watched(book, 'the shared book');
  await popup.close();
  await tab.close();
  assert.equal(JSON.parse(rknit('list', '--json'))[0].title, 'A large drawing');
  await book.waitForFunction(() => {
    const images = [...(document.querySelector('iframe.preview')?.contentDocument?.images ?? [])];
    return images.length === 1 && images.every((image) => image.complete && image.naturalWidth > 0);
  });
  const epub = await exportedOf(book, EXPORTER_PLUGINS.epub);
  const drawing = [...epub.files.keys()].find((name) => name.startsWith('Images/') && name.endsWith('.svg'));
  assert.ok(epub.files.get(drawing).equals(DRAWING), `${drawing} is not the drawing as the site served it`);
  await book.close();

  // An assistant reads what the browser fetched, through `rknit mcp` on the file
  const mcp = await assistant();
  assert.deepEqual(JSON.parse(await mcp.call('list_documents')), []);
  ({ settings } = await mcpSettings(page));
  await settings.getByLabel('MCP filter').fill('drawing lines');
  await settings.getByRole('button', { name: 'Preview filter' }).click();
  await settings.getByRole('button', { name: 'Share only 1 book' }).click();
  await settings.getByText('1 book shared · read only').waitFor();
  const visible = JSON.parse(await mcp.call('list_documents'));
  assert.equal(visible.length, 1);
  const [drawn] = visible;
  assert.equal(drawn.title, 'A large drawing');
  assert.match(await mcp.call('read_section', { id: drawn.id, section: 1 }), /A drawing of many lines, which a site serves as it was drawn\./);
  const [hit] = JSON.parse(await mcp.call('search', { query: 'drawing lines' }));
  assert.equal(hit.document_id, drawn.id);

  await assert.rejects(mcp.call('read_section', { id: listed[0].id, section: 1 }));
  await settings.getByRole('button', { name: 'Pause access' }).click();
  await settings.getByText('MCP access paused').waitFor();
  assert.deepEqual(JSON.parse(await mcp.call('list_documents')), []);
  page.once('dialog', (dialog) => dialog.accept());
  await settings.getByRole('button', { name: 'Share all…' }).click();
  await settings.getByText('All current and future books shared').waitFor();
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();

  // The assistant's change to the library is shown once the user returns.
  await mcp.call('delete_document', { id: listed[0].id });
  mcp.close();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('#sidebar .book-row').nth(own.length - 1).waitFor();
  await page.locator('#sidebar .book-row').nth(own.length).waitFor({ state: 'detached' });
  assert.ok(!(await titles()).includes(listed[0].title) || own.filter((other) => other.title === listed[0].title).length > 1);

  // When the engine is restarted, as it is when the browser restarts, it uses the shared library.
  await context.serviceWorkers()[0].evaluate(() => chrome.offscreen.closeDocument());
  await page.reload();
  await page.locator('#sidebar .book-row').nth(own.length - 1).waitFor();

  assert.equal(await page.locator('.sidebar-notice').textContent(), '');
  // Turning off sharing switches back to the empty browser library while keeping shared books intact.
  ({ settings, share, said } = await mcpSettings(page));
  await share.uncheck();
  await said.filter({ hasText: 'Library sharing is off. Chrome is using its local browser library again; books already in the shared library remain there.' }).waitFor();
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByText('Open a web page you want to turn into a book, then click the ReadKnit icon in Chrome\'s toolbar.').waitFor();
  assert.equal(JSON.parse(rknit('list', '--json')).length, own.length);
});

test('reordering chapters via drag/keyboard and inserting links persists custom order across refetches', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?arranged`);
  const popup = await popupOver(tab);
  await popup.locator('select.candidates option[data-source="navigation"]').first().waitFor({ state: 'attached', timeout: 30_000 });
  await popup.getByText('Scanning for pages…').waitFor({ state: 'detached', timeout: 30_000 });
  await keepOnly(popup, ['4.1. What Is a Tally?', '4.2. Counting and Borrowing']);
  // The page itself is in the book and stays in it.
  assert.ok(await rowOf(popup, 'This page').locator('input').isDisabled());
  assert.ok(await rowOf(popup, 'This page').locator('input').isChecked());

  // Add two pages below 4.2 by their URLs. One is not in the list and is
  // inserted there. The other is already in the list and is checked where it is.
  const added = `${base}/book/news.html?arranged`;
  const adding = await addingBeside(popup, '4.2. Counting and Borrowing', 'below');
  await adding.getByLabel('Page URLs to add').fill(`${added} ${base}/book/ch04-03-windows.html`);
  await adding.getByRole('button', { name: 'Add', exact: true }).click();
  await popup.locator('.outline-bar', { hasText: /^5 of / }).waitFor();
  const checked = () => popup.locator('label.entry:has(input:checked) .entry-title').allTextContents();
  assert.deepEqual((await checked()).slice(1), ['4.1. What Is a Tally?', '4.2. Counting and Borrowing', added, '4.3. The Window Type']);

  // Drag 4.2 above 4.1, and move the added page up one position with the keyboard.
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

  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 5 Pages' }));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open Book' }).click();
  const book = await opened;
  watched(book, 'the arranged book');
  await popup.close();
  await tab.close();

  // The book has the pages in that order, and stores the order with its source.
  const pages = [`${base}/book/toc.html?arranged`, `${base}/book/ch04-02-counting-and-borrowing.html`, added, `${base}/book/ch04-01-what-is-a-tally.html`, `${base}/book/ch04-03-windows.html`];
  const kept = await book.evaluate(async () => {
    const id = Number(new URLSearchParams(location.search).get('book'));
    const ask = async (command, details) => (await chrome.runtime.sendMessage({ to: 'engine', command, ...details })).value;
    const outline = await ask('outline', { id });
    const source = JSON.parse((await ask('state')).books.find((each) => each.id === id).source);
    return { chapters: outline.sections.map((section) => section.source_url), source, fresh: await ask('newPages', { id }) };
  });
  assert.deepEqual(kept.chapters, pages);
  assert.deepEqual([kept.source.toc, kept.source.includes_address, kept.source.arranged.map((page) => page.url)], ['navigation', true, pages]);
  // Its source lists no page that the book lacks or that the user excluded.
  assert.deepEqual(kept.fresh, []);

  // After a refetch, the book is unchanged.
  await book.getByRole('button', { name: 'Refetch', exact: true }).click();
  await book.getByText('Refetched from source.').waitFor({ timeout: 60_000 });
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
  /** Clicks an Advanced reset button, checks its confirmation prompt, and awaits reload if accepted. */
  const advanced = async (name, accept, asks) => {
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

  // Reset the settings to their defaults. The CSS, the book and the plugins stay.
  await book.getByRole('button', { name: 'Settings', exact: true }).click();
  await book.locator('dialog.settings-sheet .danger-zone').scrollIntoViewIfNeeded();
  await screenshot(book, 'settings-advanced');
  await book.locator('dialog.settings-sheet').getByRole('button', { name: 'Cancel', exact: true }).click();
  await advanced('Reset All Settings', true, /^Reset all settings to their defaults\?/);
  let now = await kept();
  assert.deepEqual(now.stored.bookPreferences, { [bookId]: { css: 'p { color: teal; }' } });
  assert.deepEqual(now.stored.sourcePreferences, { watchHours: 0, muted: [], css: { 'example.com': 'p { color: red; }' } });
  assert.deepEqual([now.stored.pluginOptions, now.atOnce, now.books], [undefined, null, before]);

  // Delete the books. Nothing is deleted when the confirmation is declined.
  await advanced('Delete All Content…', false, /^Delete every book in the library\?\n\nThis cannot be undone\./);
  assert.deepEqual((await kept()).books, before);
  await advanced('Delete All Content…', true, /cannot be undone/);
  await book.getByText('Open a web page you want to turn into a book, then click the ReadKnit icon in Chrome\'s toolbar.').waitFor();
  now = await kept();
  assert.deepEqual([now.books, now.stored.bookPreferences], [[], undefined]);
  assert.deepEqual(now.stored.sourcePreferences.css, { 'example.com': 'p { color: red; }' });
  await book.close();

  // Reset Everything deletes newly created books, custom CSS, and stored preferences.
  const other = await bookOfPage(`${base}/drawing.html?everything`);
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
  await other.getByText('Open a web page you want to turn into a book, then click the ReadKnit icon in Chrome\'s toolbar.').waitFor();
  const left = await other.evaluate(async () => ({
    stored: Object.keys(await chrome.storage.local.get(['bookPreferences', 'sourcePreferences', 'pluginOptions', 'plugins', 'libraryShared'])),
    books: (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books.length,
  }));
  assert.deepEqual(left, { stored: [], books: 0 });
  await other.close();

  // New Book opens cleanly and fetches normally afterward.
  const tab = await tabShowing(`${base}/drawing.html?afresh`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  await popup.close();
  await tab.close();
});

test('starting a fetch scrolls its progress card into view in a short popup window', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?view`);
  const popup = await popupOver(tab);
  await popup.locator('select.candidates option[data-source="navigation"]').first().waitFor({ state: 'attached', timeout: 30_000 });
  await keepOnly(popup, ['4.2. Counting and Borrowing']);

  // In a window too short to show the fetches under the list.
  await popup.setViewportSize({ width: 420, height: 380 });
  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 2 Pages' }));
  await popup.waitForFunction((item) => {
    const at = document.querySelector(`.fetch-item[data-fetch="${item}"]`).getBoundingClientRect();
    return at.top >= 0 && at.bottom <= window.innerHeight;
  }, await fetch.getAttribute('data-fetch'));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  await popup.close();
  await tab.close();
});

test('the library and popup track discovered links while only the first page is saved', async () => {
  const book = await libraryPage();
  const tab = await tabShowing(`${base}/unlabeled.html`);
  const popup = await popupOver(tab);
  const button = await thisPageAlone(popup);
  await popup.getByLabel('Include linked pages from the same site').check();
  // Keep the last linked page pending after the one-page archive has been saved.
  slower.set('/book/ch04-03-windows.html', 10_000);
  const fetch = await started(popup, button);
  const row = book.locator('#sidebar .book-row', { hasText: 'Plain Links' });
  const task = book.locator('.task-lines p.working', { hasText: 'Plain Links' });
  for (const area of [fetch, row, task]) {
    await area.getByText(/3 of 4 pages/).waitFor();
    assert.equal(await area.locator('progress').evaluate((bar) => bar.position), 3 / 4);
  }
  await task.getByRole('button', { name: 'Cancel' }).click();
  await row.getByText('1 page', { exact: true }).waitFor();
  assert.equal(await row.locator('progress').count(), 0);
  await popup.close();
  await tab.close();
});

test('rich chapter preview typesets math, highlights code and reversibly sorts data', async () => {
  const tab = await tabShowing(base + '/book/reader.html');
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open Book' }).click();
  const book = await opened;
  const preview = book.frameLocator('iframe.preview');
  await preview.locator('blockquote').waitFor();
  await book.setViewportSize({ width: 1280, height: 1100 });
  await screenshot(book, 'rich-chapter');
  await book.emulateMedia({ colorScheme: 'dark' });
  await screenshot(book, 'rich-dark');
  // Capture clipboard writes without touching the system clipboard.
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
  assert.ok(await preview.locator('pre .hljs-keyword').count());
  await preview.getByRole('button', { name: 'Wrap lines' }).click();
  assert.equal(await preview.locator('pre').evaluate((el) => getComputedStyle(el).whiteSpace), 'pre-wrap');
  const sort = preview.getByRole('button', { name: 'Mean (°C)' });
  for (const first of ['North ridge', 'Greenhouse', 'Orchard']) {
    await sort.click();
    assert.equal(await preview.locator('td').first().textContent(), first);
  }
  await book.close();
  await popup.close();
  await tab.close();
});

test('collection moves and named topic filters persist across reloads', async () => {
  const page = await libraryPage();
  await page.goto('chrome-extension://' + id + '/library.html');
  const rows = page.locator('#sidebar .book-row');
  // Use two real captures, even when running this test in isolation.
  for (const path of ['/book/reader.html', '/book/news.html']) {
    const tab = await tabShowing(base + path);
    const popup = await popupOver(tab);
    const fetch = await started(popup, await thisPageAlone(popup));
    await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
    await popup.close();
    await tab.close();
  }
  await page.reload();
  await rows.nth(1).waitFor();
  const first = await rows.first().getAttribute('data-book');
  const second = await rows.nth(1).getAttribute('data-book');
  const row = (key) => page.locator('[data-book="' + key + '"]');
  const options = page.getByRole('button', { name: 'Collections and filters' });
  const dialog = page.locator('dialog.organize');
  const save = async () => {
    await dialog.getByRole('button', { name: 'Save' }).click();
    await dialog.waitFor({ state: 'detached' });
  };
  await row(second).dragTo(row(first), { targetPosition: { x: 100, y: 4 } });
  const sort = page.getByRole('combobox', { name: 'Sort books' });
  await sort.locator('option:checked', { hasText: 'Custom order' }).waitFor({ state: 'attached' });
  assert.equal(await rows.first().getAttribute('data-book'), second);
  await sort.selectOption({ label: 'Newest first' });
  assert.equal(await rows.first().getAttribute('data-book'), first);
  await sort.selectOption({ label: 'Custom order' });
  assert.equal(await rows.first().getAttribute('data-book'), second);
  for (const name of ['Full Stack', 'Backend']) {
    await options.click();
    await page.getByRole('menuitem', { name: 'New collection…' }).click();
    await dialog.getByPlaceholder('Collection name').fill(name);
    await save();
  }
  const folder = (name) => page.locator('.collection-row', { hasText: name });
  await folder('Backend').dragTo(folder('Full Stack'));
  await row(second).dragTo(folder('Backend'));
  await row(second).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Organize…' }).click();
  assert.equal(await dialog.locator('select option:checked').textContent(), 'Full Stack / Backend');
  await dialog.getByLabel('Topics').fill('rust, css');
  await save();
  const field = page.locator('#sidebar .search-field');
  await field.fill('collection: Full Stack, topic: rust, pytorch');
  await rows.nth(1).waitFor({ state: 'detached' });
  assert.equal(await rows.first().getAttribute('data-book'), second);
  await options.click();
  await page.getByRole('menuitem', { name: 'Save filter…' }).click();
  await dialog.getByPlaceholder('filter_name').fill('dev');
  await save();
  await page.reload();
  await field.fill('@de');
  await page.locator('datalist option[value="@dev"]').waitFor({ state: 'attached' });
  await field.fill('@dev, topic: football');
  await row(second).waitFor();
  assert.equal(await rows.count(), 1);
  await field.fill('');
  await row(second).click();
  await page.frameLocator('iframe.preview').locator('blockquote').waitFor();
  await screenshot(page, 'collections');
});

test('a single page offers link insertion without selection or reorder instructions', async () => {
  const page = await libraryPage();
  await page.evaluate(() => localStorage.removeItem('guide.capture'));
  unavailable.add('/sitemap.xml');
  const tab = await tabShowing(base + '/pictures.html?only');
  const popup = await popupOver(tab);
  await popup.setViewportSize({ width: 480, height: 600 });
  const note = popup.locator('.guide.capture');
  await note.waitFor();
  assert.doesNotMatch(await note.innerText(), /checked|reorder/i);
  assert.equal(await popup.locator('.entry-row .grip, .outline-bar button.small').count(), 0);
  const row = popup.locator('.entry-row');
  await row.focus();
  await row.locator('.insert.below').waitFor();
  await screenshot(popup, 'single-page-tips');
  await row.locator('.insert.below').click();
  await popup.getByLabel('Page URLs to add').waitFor();
  await popup.close();
  await tab.close();
});

test('capture and reading tips stay beside usable controls and stay dismissed', async () => {
  const page = await libraryPage();
  await page.evaluate(() => {
    localStorage.removeItem('guide.capture');
    localStorage.removeItem('libraryFolded');
  });
  const tab = await tabShowing(base + '/book/toc.html?guide');
  const popup = await popupOver(tab);
  await popup.setViewportSize({ width: 480, height: 600 });
  await popup.emulateMedia({ colorScheme: 'dark' });
  const tips = popup.locator('.outline-panel .guide');
  await tips.getByText('Checked pages become chapters. This page is always included.').waitFor();
  assert.equal(await popup.locator('select.candidates option:checked').textContent(), 'Sidebar · 26 links');
  const outline = popup.locator('.popup-outline');
  const entry = outline.locator('.entry-row').filter({ has: popup.locator('input:enabled') }).first();
  await entry.hover();
  await entry.locator('.insert.above').waitFor();
  await entry.locator('.insert.below').waitFor();
  const box = await outline.boundingBox();
  assert.ok(box.y + box.height <= (await tips.boundingBox()).y);
  const fetchButton = await popup.locator('.fetch-row .primary').boundingBox();
  assert.ok(fetchButton.y + fetchButton.height <= 600);
  await screenshot(popup, 'capture-tips');
  await entry.locator('input').uncheck();
  await popup.locator('.outline-bar', { hasText: '26 of 27' }).waitFor();
  await tips.getByRole('button', { name: 'Hide tips' }).click();
  await popup.getByRole('button', { name: 'Show page tips' }).click();
  await tips.waitFor();
  await popup.keyboard.press('Escape');
  await popup.reload();
  await popup.locator('.entry-row').first().waitFor();
  assert.equal(await tips.count(), 0);
  await keepOnly(popup, ['4.1. What Is a Tally?', '4.2. Counting and Borrowing']);
  await putFirst(popup, '4.1. What Is a Tally?');
  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 3 Pages' }));
  await fetch.getByText('Saved to library.').waitFor({ timeout: 60_000 });
  // Simulate the first open after any existing library tabs have refreshed.
  await popup.evaluate(() => localStorage.removeItem('guide.library'));
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open Book' }).click();
  const book = await opened;
  const tour = book.locator('.book-row.selected + .guide');
  await tour.waitFor();
  await book.frameLocator('iframe.preview').locator('h3', { hasText: 'Moving a Tally' }).waitFor();
  const tools = book.getByRole('button', { name: 'Reading Tools' });
  await tools.getByText('Font & color').waitFor();
  await book.locator('button.chapters-button .guide-label').waitFor();
  await screenshot(book, 'reading-tips');
  await book.emulateMedia({ colorScheme: 'dark' });
  await book.locator('.book-row.selected').evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
  await screenshot(book, 'reading-tips-dark');
  await book.setViewportSize({ width: 680, height: 650 });
  assert.ok(await book.locator('.book-toolbar').evaluate((bar) => bar.scrollWidth <= bar.clientWidth));
  await screenshot(book, 'reading-tips-narrow');
  await book.setViewportSize({ width: 1280, height: 800 });
  await tools.click();
  assert.equal(await tools.getAttribute('aria-pressed'), 'true');
  await tools.click();
  await tour.getByRole('button', { name: 'Hide tips' }).click();
  assert.equal(await book.locator('.guide-label').count(), 0);
  await book.getByRole('button', { name: 'Collections and filters' }).click();
  await book.getByRole('menuitem', { name: 'Show reading tips' }).click();
  await tour.waitFor();
  await book.keyboard.press('Escape');
  assert.equal(await tour.count(), 0);
  await book.reload();
  await book.locator('.chapter-foot').waitFor();
  assert.equal(await tour.count(), 0);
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
