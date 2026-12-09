// Loads the extension in Chromium and drives it as a user does. The test
// site is the handbook written for the engine's tests (rknit's
// fixtures/handbook, in the checkout next to this folder). A local server
// serves it at /book/, as handbook.example would, and again at /private/ to
// a signed-in session only. The site also has:
// - a page that advertises a feed, the feed, and a sitemap (fixtures/,
//   where `{origin}` stands for the server's address);
// - a page whose script writes its text after the page has loaded, and
//   which the site forbids framing by another origin;
// - an app's page with nothing readable in it.
// The same server also acts as a second site, other.test, for books from
// more than one site. Its feed gains the entries in `feedEntries`, as a
// site's feed does over time.
//
// The last test shares the library with `rknit`, built from rknit (cargo).
// It uses its own library file in the browser's profile, where the browser
// also finds what `rknit share` installs.
//
// The popup is opened as a page over a tab (popup.html?tab=ID), the same
// way the toolbar button opens it over the user's current tab.
//
// Run `npm test` after `scripts/fetch_engine.sh`, which installs the engine.
// The tests use the Chromium that Playwright 1.59 runs (`npx playwright
// install chromium` when it is not installed). When READKNIT_SCREENSHOTS
// names a folder, the screens are saved there as the tests run, for
// inspection.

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
import { chromium } from 'playwright';

const here = new URL('.', import.meta.url).pathname;
const extension = resolve(here, '../extension');
const handbook = resolve(here, '../../rknit/fixtures/handbook');
const site = resolve(here, 'fixtures');

/** Returns the file name under which a saved site stores a URL, as the engine's fixtures name it. */
const savedName = (url) => url.replace('://', '_').replace(/[.\-/]/g, '_');

const MEDIA_TYPES = {
  html: 'text/html; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', xml: 'application/xml', js: 'text/javascript', json: 'application/json',
};

/** A page with two WebP pictures: the tutorials' pie chart, and a picture
 * whose right half is transparent (64 × 48, lossless). */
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

/** A page with one drawing: an SVG that is too large for a single message
 * from a browser to a native host. */
const DRAWING = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48" viewBox="0 0 64 48"><!-- ${'a line of the drawing left out; '.repeat(40_000)} --><rect width="64" height="48" fill="#2266aa"/></svg>`);
const DRAWING_PAGE = `<!doctype html><html lang="en"><head><title>A large drawing</title></head><body><article><h1>A large drawing</h1>
<p>${'A drawing of many lines, which a site serves as it was drawn. '.repeat(6)}</p>
<p><img src="/pictures/drawing.svg" alt="The drawing" width="64" height="48"></p>
<p>${'A book that shows it keeps every one of its lines. '.repeat(6)}</p>
</article></body></html>`;

/** The extra response headers the server sends, by path. The page that its script fills in may not be shown in a frame of another site */
const HEADERS = { '/book/filled.html': { 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'" } };

/** The entries the feed lists after its own, as `{ title, path }`. */
const feedEntries = [];
/** The URLs for which the server returns a temporary failure, while they are in this set. */
const unavailable = new Set();
/** The number of requests the server is answering at the same time, and the maximum it reached */
const load = { now: 0, most: 0 };
/** The number of times the server was requested for each path */
const requests = new Map();
const timesAsked = (path) => requests.get(path) ?? 0;
/** Returns the chapters of the book that were requested from the server, sorted by URL. */
const chaptersAsked = () => [...requests.keys()].filter((path) => /\/ch\d/.test(path)).sort();
/** The delay of each answer in ms, as on a network, and the longer delays of some paths */
const PACE = 40;
const pace = { ms: PACE };
const slower = new Map();
/** The uncaught errors that pages of the extension threw, as `page: why`. */
const thrown = [];
/** Records the errors that `page`, named `name`, throws. No test may leave any. */
const watched = (page, name) => page.on('pageerror', (error) => thrown.push(`${name}: ${error.message}`));

/** The plugin repository that the server stands in for: its current
 * commit, and each file of that commit. `changed(path, text)` returns the
 * file as the commit changed it from the one the extension shipped with. */
const pluginsRepository = { revision: '', changed: (path, text) => text };
/** The content of the site's robots.txt, when it has one. */
const robots = { text: null };
/** The server's refusals. The server refuses a download of a path that
 * matches `pattern` with `status`, and asks to wait `retryAfter` seconds
 * when that is set. It does not refuse a frame's own load of such a path,
 * which happens when a page is being read. It refuses `left` more times.
 * `at` records the time of each refusal. `then` records the time of the
 * first request for such a path after the last refusal. */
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

/** Returns the file the server answers `path` with, or null. */
function fileFor(path) {
  if (['/book/news.html', '/book/shell.html', '/book/feed.xml', '/sitemap.xml', '/book/filled.html', '/book/filled.js', '/book/filled.json'].includes(path)) {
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

/** Returns the id that Chromium gives an extension loaded from `path`. */
function extensionId(path) {
  const hash = createHash('sha256').update(path).digest('hex').slice(0, 32);
  return [...hash].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');
}

let server;
let base;
let context;
/** The folder where Chromium stores the test's profile */
let profile;
let library;
/** The id of the book the crawl made, and the pages kept for it */
let crawled;
const CRAWLED_PAGES = [
  '/book/ch04-01-what-is-a-tally.html', '/book/ch04-02-counting-and-borrowing.html', '/book/ch04-03-windows.html', '/book/ch08-02-labels.html',
];
/** The id of the book made from the links picked in the page */
let picked;
const id = extensionId(extension);

/** Saves a screenshot of `page` as `name`, when screenshots are requested. */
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
  // New Book explains how it works the first time and waits for the user to agree. The tests agree here, once.
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/popup.html?tab=0`);
  await page.evaluate(() => chrome.storage.local.set({ agreedToHowItWorks: true }));
  await page.close();
});

after(async () => {
  await context?.close();
  server?.close();
});

// Reset the server, so it answers each test the same way regardless of
// what the previous test set up. Check that no extension page threw
// during the test.
afterEach(() => {
  slower.clear();
  unavailable.clear();
  feedEntries.length = 0;
  refusal.pattern = null;
  robots.text = null;
  pace.ms = PACE;
  assert.deepEqual(thrown.splice(0), []);
});

/** Opens a tab that shows `address`, as a user has it open, and returns it. */
async function tabShowing(address) {
  const tab = await context.newPage();
  await tab.goto(address);
  return tab;
}

/** Opens the popup over `tab` and returns it. */
async function popupOver(tab) {
  const popup = await context.newPage();
  watched(popup, 'popup');
  await popup.goto(`chrome-extension://${id}/popup.html?tab=0`);
  const tabId = await popup.evaluate(async (address) => (await chrome.tabs.query({ url: address }))[0].id, tab.url());
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  await popup.locator('.popup-body .page-line').waitFor();
  return popup;
}

/** Keeps only the page itself, which stays selected, and the entries of the
 * list whose titles start with one of `titles`. */
async function keepOnly(popup, titles) {
  await popup.getByRole('button', { name: 'Deselect All' }).click();
  await popup.locator('.outline-bar', { hasText: /^1 of / }).waitFor();
  for (const title of titles) {
    const box = popup.locator('label.entry', { hasText: title }).first().locator('input');
    await box.check();
  }
}

/** Returns the row in the list of `popup` whose title starts with `title`. */
const rowOf = (popup, title) => popup.locator('.entry-row', { hasText: title }).first();

/** Opens the row that adds pages above or below the row titled `title`,
 * and returns it. */
async function addingBeside(popup, title, where) {
  const row = rowOf(popup, title);
  await row.hover();
  await row.getByRole('button', { name: new RegExp(`^Add pages ${where} `) }).click();
  const adding = popup.locator('.adding');
  await adding.waitFor();
  return adding;
}

/** Drags the row titled `title` to above the row titled `onto`. The list is
 * scrolled to `onto` on the way, as it scrolls when a row is dragged to its
 * edge. */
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

/** Drags the row titled `title` above the page itself, so the book starts with it. */
async function putFirst(popup, title) {
  await dragAbove(popup, title, 'This page');
  await popup.waitForFunction((title) => document.querySelector('.entry-row .entry-title')?.textContent.startsWith(title), title);
}

/** Returns the button that fetches only the page that `popup` is over,
 * once the pages the page leads to have been found and unchecked. */
async function thisPageAlone(popup) {
  await popup.getByText('Looking for the pages this page leads to…').waitFor({ state: 'detached', timeout: 30_000 });
  await keepOnly(popup, []);
  return popup.getByRole('button', { name: 'Fetch 1 Page', exact: true });
}

/** Clicks `button`, which starts a fetch in `popup`. Returns the fetch as
 * the popup lists it, once it is listed. */
async function started(popup, button) {
  const before = await popup.locator('.fetch-item').evaluateAll((items) => Math.max(0, ...items.map((item) => Number(item.dataset.fetch))));
  await button.click();
  const latest = await popup.waitForFunction(
    (before) => Number(document.querySelector('.fetch-item')?.dataset.fetch) > before && document.querySelector('.fetch-item').dataset.fetch,
    before,
  );
  return popup.locator(`.fetch-item[data-fetch="${await latest.jsonValue()}"]`);
}

/** Returns the library page, and opens it if it is not open. */
async function libraryPage() {
  if (!library || library.isClosed()) {
    library = await context.newPage();
    watched(library, 'library page');
    await library.goto(`chrome-extension://${id}/library.html`);
  }
  return library;
}

/** Returns the chapters of the book shown, from its Chapters list, whether
 * the list is open or not. */
const chaptersOf = (page) => page.locator('nav.contents button.chapter');

/** Opens the Chapters list of the book shown, if it is not open. */
async function openChapters(page) {
  const button = page.getByRole('button', { name: 'Chapters', exact: true });
  if (await button.getAttribute('aria-expanded') !== 'true') {
    await button.click();
  }
  await page.locator('nav.contents').waitFor();
}

/** Opens book `bookId` in the library. */
async function openBookWithId(bookId) {
  const page = await libraryPage();
  await page.goto(`chrome-extension://${id}/library.html?book=${bookId}`);
  await chaptersOf(page).first().waitFor({ state: 'attached' });
  return page;
}

/** Opens the book whose title starts with `title` in the library. */
async function openBook(title) {
  const page = await libraryPage();
  await page.reload();
  const row = page.locator('#sidebar .book-row', { hasText: title }).first();
  await row.waitFor({ timeout: 60_000 });
  await row.click();
  return page;
}

test('the first time, with no book yet, the library says how to make one, and Settings opens from it, at any of its panes', async () => {
  const page = await libraryPage();
  await page.getByText('Make a book from the ReadKnit button in the toolbar, on the page of a site you want to read.').waitFor();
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

test('New Book says how a book is made the first time, and reads the page once that is agreed to; how many downloads run at a time is set there, and kept', async () => {
  const tab = await tabShowing(`${base}/book/news.html`);
  let popup = await context.newPage();
  watched(popup, 'popup');
  await popup.goto(`chrome-extension://${id}/popup.html?tab=0`);
  const tabId = await popup.evaluate(async (address) => {
    await chrome.storage.local.remove('agreedToHowItWorks');
    return (await chrome.tabs.query({ url: address }))[0].id;
  }, tab.url());
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  await popup.getByRole('heading', { name: 'How ReadKnit makes a book' }).waitFor();
  await popup.getByText('Nothing of them, of you or of what you read is sent to ReadKnit or to anyone else.').waitFor();
  assert.equal(await popup.locator('.popup-body .page-line').count(), 0);
  await popup.getByRole('button', { name: 'Agree and Continue' }).click();
  await popup.locator('.popup-body .page-line').waitFor();
  const atATime = popup.getByLabel('Downloads at once');
  assert.equal(await atATime.inputValue(), '6');
  await atATime.fill('2');
  await atATime.blur();
  await popup.close();

  // The agreement is requested only once, and the number is kept as the user left it.
  popup = await popupOver(tab);
  assert.equal(await popup.getByRole('heading', { name: 'How ReadKnit makes a book' }).count(), 0);
  assert.equal(await popup.getByLabel('Downloads at once').inputValue(), '2');
  await popup.getByLabel('Downloads at once').fill('6');
  await popup.getByLabel('Downloads at once').blur();
  await popup.close();
  await tab.close();
});

test('a page\'s feed and the site\'s sitemap become tables of contents', async () => {
  const tab = await tabShowing(`${base}/book/news.html`);
  const popup = await popupOver(tab);
  const options = popup.locator('select.candidates option');
  await options.filter({ hasText: 'Sitemap' }).waitFor({ state: 'attached', timeout: 30_000 });
  await options.filter({ hasText: 'Feed' }).waitFor({ state: 'attached' });
  // The sitemap is narrowed to the pages under the page's folder. The feed's entries are unchanged.
  assert.match(await options.filter({ hasText: 'Sitemap' }).textContent(), /8 pages$/);
  assert.match(await options.filter({ hasText: 'Feed' }).textContent(), /3 pages$/);
  await popup.close();
  await tab.close();
});

test('the page\'s table of contents is crawled into a book titled as its first page, side by side, with the popup closed and no tab or window opened', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?crawl`);
  const popup = await popupOver(tab);
  await popup.locator('select.candidates option', { hasText: 'Links in the page' }).waitFor({ state: 'attached', timeout: 30_000 });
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
  // The four pages kept from the pages the page lists, and the page itself.
  assert.equal(await chaptersOf(book).count(), 5);
  crawled = await book.evaluate(async () => (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books[0].id);
  // Only the pages the test opened and the library page exist. The fetch opened no page or window.
  assert.equal(context.pages().length, pages);
  assert.equal(await book.evaluate(async () => (await chrome.windows.getAll()).length), windows);
  assert.ok(load.most > 1, `${load.most} request at a time`);
  // The title comes from the first page, as the fetch read it: that page was
  // requested no more often than the others.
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

test('the library is read while a fetch downloads, and a fetch cancelled stops at once and makes no book', async () => {
  // A page that takes a long time to arrive, as on a slow network.
  const slow = '/book/ch04-03-windows.html';
  const tab = await tabShowing(`${base}${slow}?cancel`);
  const popup = await popupOver(tab);
  // Make it slow only for the fetch, after the popup has searched it for tables of contents.
  await popup.getByText('Looking for the pages this page leads to…').waitFor({ state: 'detached', timeout: 30_000 });
  slower.set(slow, 20_000);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.locator('progress').waitFor();

  // Meanwhile a book of the library opens, with its chapters and its preview.
  const book = await openBookWithId(crawled);
  await book.frameLocator('iframe.preview').locator('h3', { hasText: 'Moving a Tally' }).waitFor({ timeout: 5_000 });
  await book.locator('#sidebar .book-row').first().waitFor({ timeout: 5_000 });
  const books = await book.locator('#sidebar .book-row').count();
  assert.equal(await fetch.locator('progress').count(), 1, 'the fetch is still under way');

  // The fetch is cancelled without waiting for the page, which takes four times as long as this timeout.
  await fetch.getByRole('button', { name: 'Cancel' }).click();
  await fetch.getByText('Cancelled: no book was made').waitFor({ timeout: 5_000 });
  slower.clear();
  await book.reload();
  await book.locator('#sidebar .book-row').first().waitFor();
  assert.equal(await book.locator('#sidebar .book-row').count(), books);

  // The next fetch runs normally.
  const next = await started(popup, await thisPageAlone(popup));
  await next.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  await popup.close();
  await tab.close();
});

test('a new book is in the library while it is fetched, as far as it is read, the pages not read yet marked so, and whole once it is done', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?so-far`);
  const popup = await popupOver(tab);
  await popup.locator('select.candidates option', { hasText: 'Links in the page' }).waitFor({ state: 'attached', timeout: 30_000 });
  await keepOnly(popup, ['4.2. Counting and Borrowing', '4.3. The Window Type', '8.2. Storing Labels as UTF-8 Text']);
  // The last page takes a long time to arrive.
  slower.set('/book/ch08-02-labels.html', 15_000);
  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 4 Pages' }));
  await fetch.getByText('You can start reading what is already stored while the rest downloads.').waitFor({ timeout: 30_000 });
  const bookId = await popup.evaluate(async () => {
    const { refetches } = (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value;
    return Number(Object.entries(refetches).find(([, fetch]) => fetch.first && fetch.isWorking)[0]);
  });

  const book = await openBookWithId(bookId);
  // The book has the pages read so far. The page not read yet is marked as
  // pending, not as failed. The book's row shows the fetch's progress.
  await book.locator('nav.contents button.chapter.pending', { hasText: 'Storing Labels' }).waitFor({ state: 'attached', timeout: 30_000 });
  assert.equal(await chaptersOf(book).count(), 4);
  assert.equal(await book.locator('nav.contents button.chapter.failed').count(), 0);
  await book.locator('#sidebar .book-row.selected progress.book-progress').waitFor();
  assert.match(await book.locator('#sidebar .book-row.selected .book-title').textContent(), /The Tally Handbook/);
  await book.frameLocator('iframe.preview').getByText('Borrowing').first().waitFor({ timeout: 30_000 });
  assert.equal(await fetch.locator('progress').count(), 1, 'the fetch is still under way');

  // When the fetch is done, the book has every page, and its row no longer shows the fetch.
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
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

test('a link chosen that cannot be read stands in the book as a chapter, marked, saying why', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?failed`);
  const popup = await popupOver(tab);
  await popup.locator('select.candidates option', { hasText: 'Links in the page' }).waitFor({ state: 'attached', timeout: 30_000 });
  // The server has no page 1.1.
  await keepOnly(popup, ['4.1. What Is a Tally?', '1.1. Installation']);
  await putFirst(popup, '1.1. Installation');
  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 3 Pages' }));
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  await fetch.getByText('1 could not be downloaded').waitFor();
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open It' }).click();
  const book = await opened;
  const failed = book.locator('nav.contents button.chapter.failed');
  await failed.waitFor({ state: 'attached' });
  assert.equal(await chaptersOf(book).count(), 3);
  assert.match(await failed.textContent(), /Installation/);
  // The title comes from the first page that was read, although the page that failed comes first.
  assert.equal(await book.locator('.book-row.selected').first().getAttribute('title'), 'The Tally Handbook');
  assert.match(await failed.getAttribute('title'), /^Couldn't be read: HTTP error with code 404 for .*ch01-01-installation\.html/);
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

test('a page chosen with nothing readable in it stands in the book as a chapter, marked, saying why', async () => {
  const tab = await tabShowing(`${base}/book/ch04-03-windows.html?shell`);
  const popup = await popupOver(tab);
  // Add the page with nothing readable above the page itself.
  await thisPageAlone(popup);
  const adding = await addingBeside(popup, 'This page', 'above');
  await adding.getByLabel('Addresses of the pages to add').fill(`${base}/book/shell.html`);
  await adding.getByLabel('Addresses of the pages to add').press('Enter');
  await rowOf(popup, `${base}/book/shell.html`).locator('input:checked').waitFor();
  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 2 Pages' }));
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open It' }).click();
  const book = await opened;
  const failed = book.locator('nav.contents button.chapter.failed');
  await failed.waitFor({ state: 'attached' });
  assert.match(await failed.getAttribute('title'), /^Couldn't be read: No readable content was found on the page\n.*shell\.html$/);
  await book.locator('.status-lines p.warning', { hasText: '1 page couldn\'t be read' }).waitFor();
  await openChapters(book);
  await failed.click();
  await book.frameLocator('iframe.preview').getByText('No readable content was found on the page').waitFor();
  await book.close();
  await popup.close();
  await tab.close();
});

test('a link in a chapter leads to its place in the book, in the preview, and Back and Forward go over what was read', async () => {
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
  // A link to a place in the chapter shows the chapter at that place, in the library.
  await preview().locator('a[href="#the-borrow-rules"]').first().click();
  await book.waitForFunction(() => document.querySelector('iframe.preview').contentWindow.scrollY > 0);
  const atTheRules = await scrolled();
  assert.equal(preview().url(), 'about:srcdoc');
  assert.equal(await book.locator('#sidebar').count(), 1);
  // A link to another chapter opens that chapter at the linked place.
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

test('the library\'s search finds the chapters that say what is asked, and opens one where it says it', async () => {
  const book = await openBookWithId(crawled);
  const search = book.locator('#sidebar input.search-field');
  const sidebar = book.locator('#sidebar');
  const first = await book.locator('nav.contents button.chapter.selected').textContent();
  await search.fill('bo');
  await sidebar.getByText('Type three letters or more.').waitFor();
  await search.fill('borrow RULES');
  const hit = sidebar.locator('button.search-hit', { hasText: 'Counting and Borrowing' }).first();
  await hit.waitFor();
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
  await sidebar.getByText('No chapter says “no such words anywhere”.').waitFor();
  await search.press('Escape');
  await sidebar.locator('.book-row').first().waitFor();
  await sidebar.getByRole('button', { name: 'Sort by date added' }).waitFor();
  // Go back from the chapter the search opened.
  await book.getByRole('button', { name: 'Back', exact: true }).click();
  await book.locator('nav.contents button.chapter.selected', { hasText: first }).waitFor({ state: 'attached' });
});

test('a chapter whose page says when it was published says so, in the one line under its title: its day, how long it takes to read, and Source, a link to its page', async () => {
  const tab = await tabShowing(`${base}/book/news.html?published`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open It' }).click();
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

test('links picked in the page are added to the list where they were asked for, those it has already checked where they are, and fetch', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?pick`);
  let popup = await popupOver(tab);
  await thisPageAlone(popup);
  const listed = await popup.locator('label.entry').count();
  const adding = await addingBeside(popup, 'This page', 'below');
  await adding.getByRole('button', { name: 'Pick in Page' }).click();
  await tab.getByText('Click the part of the page that links to the pages you want to add.').waitFor();
  await tab.locator('ol.chapter').first().dispatchEvent('click');
  await tab.getByText(/pages picked\. Open ReadKnit again to see them in the list\./).waitFor();
  await screenshot(tab, 'picking');
  if (!popup.isClosed()) {
    await popup.close();
  }

  popup = await popupOver(tab);
  // Every entry of the contents (chapters and their sections) was already in
  // the list. None is duplicated, each is checked, and the adding row is closed.
  await popup.locator('.outline-bar', { hasText: /^27 of / }).waitFor();
  assert.equal(await popup.locator('label.entry').count(), listed);
  assert.equal(await popup.locator('.adding').count(), 0);
  const addresses = await popup.locator('label.entry:has(input:checked)').evaluateAll((entries) => entries.map((entry) => entry.title));
  assert.deepEqual(addresses.filter((address) => address.includes('#') || !address.startsWith('http')), []);
  await keepOnly(popup, ['4.1. What Is a Tally?', '4.2. Counting and Borrowing']);
  // Record the fetch's progress and its status text each time the popup shows them.
  await popup.evaluate(() => {
    window.shown = [];
    window.said = [];
    new MutationObserver(() => {
      const bar = document.querySelector('.fetch-item progress');
      if (bar && bar.value !== window.shown.at(-1)) {
        window.shown.push(bar.value);
      }
      const text = bar?.parentElement.querySelector('p.meta')?.textContent;
      if (text && text !== window.said.at(-1)) {
        window.said.push(text);
      }
    }).observe(document.body, { subtree: true, childList: true });
  });
  // Slow answers, as on a slow network. The second page is slower than the
  // first, so that the fetch's progress can be observed.
  pace.ms = 250;
  slower.set('/book/ch04-02-counting-and-borrowing.html', 1500);
  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 3 Pages' }));
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  pace.ms = 40;
  slower.clear();
  assert.equal(await fetch.locator('p.warning').count(), 0);
  // The progress increases as each page arrives, then as the images arrive, and never decreases.
  const shown = await popup.evaluate(() => window.shown);
  assert.ok(shown.filter((fraction) => fraction > 0 && fraction < 1).length >= 2, `shown: ${shown}`);
  assert.deepEqual(shown, [...shown].sort((a, b) => a - b));
  // The pages are counted once: the page itself and the two kept.
  const said = await popup.evaluate(() => window.said);
  const totals = said.map((text) => text.match(/of (\d+) pages/)?.[1]).filter(Boolean);
  assert.ok(totals.length > 0 && totals.every((total) => total === '3'), `said: ${said.join(' | ')}`);
  picked = await popup.evaluate(async () => (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books[0].id);
  await popup.close();
  await tab.close();
});

test('a fetch under way is named after its first page as the table of contents lists it, and after its book once it is in the library, over any tab', async () => {
  const contents = await tabShowing(`${base}/book/toc.html?under-way`);
  let popup = await popupOver(contents);
  await popup.locator('select.candidates option', { hasText: 'Links in the page' }).waitFor({ state: 'attached', timeout: 30_000 });
  await keepOnly(popup, ['4.2. Counting and Borrowing']);
  await putFirst(popup, '4.2. Counting and Borrowing');
  pace.ms = 600;
  // Make its page even slower. The book is in the library once its page has been read.
  slower.set('/book/ch04-02-counting-and-borrowing.html', 4000);
  await started(popup, popup.getByRole('button', { name: 'Fetch 2 Pages' }));
  await popup.close();

  // In another tab, the popup lists the fetch too, separately from that page's own tables of contents.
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
  await item.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  assert.equal(await item.locator('.fetch-title').textContent(), 'Counting and Borrowing - The Tally Handbook');
  await popup.close();
  await contents.close();
  await other.close();
});

test('a page its script fills in is read once the script has, with the user\'s session, though the site forbids frames', async () => {
  await context.addCookies([{ name: 'session', value: 'signed-in', url: base, sameSite: 'Strict' }]);
  const tab = await tabShowing(`${base}/private/filled.html`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open It' }).click();
  const book = await opened;
  const preview = book.frameLocator('iframe.preview');
  await preview.getByText('This paragraph is written by the page\'s script').waitFor({ timeout: 30_000 });
  await preview.getByText('The last paragraph, written after the others').waitFor();
  await book.close();
  await popup.close();
  await tab.close();
});

test('a page behind a sign-in comes with the user\'s session', async () => {
  await context.addCookies([{ name: 'session', value: 'signed-in', url: base, sameSite: 'Strict' }]);
  const tab = await tabShowing(`${base}/private/ch04-03-windows.html`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  await popup.close();
  const book = await openBook('The Window Type');
  await chaptersOf(book).filter({ hasText: 'The Window Type' }).waitFor({ state: 'attached' });
  await tab.close();
});

test('the popup\'s Library button brings forward the library already open, and opens no other', async () => {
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

test('an image that failed for a reason of the moment is kept missing, and fetched with Retry Missing', async () => {
  unavailable.add('/book/img/tally04-01.svg');
  const tab = await tabShowing(`${base}/book/ch04-01-what-is-a-tally.html?retry`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open It' }).click();
  const book = await opened;
  const missing = book.locator('.status-lines p.warning', { hasText: '1 image didn\'t download' });
  await missing.waitFor();
  unavailable.clear();
  slower.set('/book/img/tally04-01.svg', 1000);
  await missing.getByRole('button', { name: 'Retry Missing' }).click();
  // Only the image is requested, and counted.
  await book.getByText('Fetching what was missing: 0 of 1 images').waitFor();
  const fetched = book.locator('.status-lines p.ok', { hasText: 'Fetched what was missing' });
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

test('a book made of pages kept from a table of contents is fetched again the same way, in its place', async () => {
  const book = await openBookWithId(crawled);
  await chaptersOf(book).nth(4).waitFor({ state: 'attached' });
  const chapters = await chaptersOf(book).allTextContents();
  const books = await book.locator('#sidebar .book-row').count();
  requests.clear();
  await book.getByRole('button', { name: 'Refetch', exact: true }).click();
  // The table of contents is found again in its page, then its pages are counted as they arrive.
  await book.getByText(`Finding the pages again at ${base}/book/toc.html?crawl`).waitFor();
  await book.getByText(/Fetching again: \d of 5 pages/).waitFor({ timeout: 30_000 });
  await book.getByText('Fetched again from the source').waitFor({ timeout: 60_000 });
  // Only the kept pages are requested. The excluded ones stay excluded.
  assert.deepEqual(chaptersAsked(), CRAWLED_PAGES);
  assert.deepEqual(await chaptersOf(book).allTextContents(), chapters);
  assert.equal(await book.locator('#sidebar .book-row').count(), books);
});

test('a book of a few pages of a list is fetched again as the page and those pages, in its place', async () => {
  const book = await openBookWithId(picked);
  await chaptersOf(book).nth(2).waitFor({ state: 'attached' });
  const books = await book.locator('#sidebar .book-row').count();
  requests.clear();
  await book.getByRole('button', { name: 'Refetch', exact: true }).click();
  await book.getByText('Fetched again from the source').waitFor({ timeout: 60_000 });
  // Only the two pages kept from the list are requested.
  assert.deepEqual(chaptersAsked(), CRAWLED_PAGES.slice(0, 2));
  assert.equal(await chaptersOf(book).count(), 3);
  assert.equal(await book.locator('#sidebar .book-row').count(), books);
});

test('a book whose page does not come says why it was not fetched again, and stays as it was', async () => {
  const book = await openBookWithId(picked);
  await chaptersOf(book).nth(1).waitFor({ state: 'attached' });
  unavailable.add('/book/toc.html');
  await book.getByRole('button', { name: 'Refetch', exact: true }).click();
  await book.getByText(/Couldn't fetch again: .* 503 .*toc\.html/).waitFor({ timeout: 30_000 });
  unavailable.clear();
  assert.equal(await chaptersOf(book).count(), 3);
});

test('the preview follows dark mode: the chapter\'s light text on a dark page', async () => {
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

test('the reading tools open in a bar of their own under the book\'s, each setting named, and set the preview\'s theme, font, width and text size from capsules of buttons of one size, kept; their button closes them again', async () => {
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
    ['Light', 'Paper', 'Sepia', 'Dusk', 'Dark', 'Match the System']);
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

/** Installs fake Chrome voices, as `chrome.tts` reports them. One of them
 * is an online voice. Chrome's own natural voices are added once
 * `naturalVoicesOn()` is called (Reading mode was opened). The fake also
 * records what the voices are asked to say: `spoken` contains what was
 * said, and `finishSaying()` ends the current utterance, as a voice does. */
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

test('Speak reads the chapter aloud from where the reader is, a sentence at a time, with the best of the computer\'s own voices, Chrome\'s natural ones first once Reading mode turns them on, its paragraph marked; it pauses, goes a paragraph on, speeds up, and reads the next chapter once this one is read', async () => {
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
  assert.equal(await voice.locator('optgroup').getAttribute('label'), 'Chrome\'s natural voices: open any page in Reading mode once');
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

test('the book\'s bar holds Back and Forward, then Refetch, the book\'s name in its middle, then Speak and the Reading Tools, then Settings alone, its icons in capsules of one size; the library\'s toggle tops the library, and starts the bar once it is folded', async () => {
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
  // Every icon of the toolbar, and the library's toggle, is in a capsule, and all have the same size.
  const buttons = book.locator('.toolbar-start .tool-group button, .toolbar-end > .tool-group button, #sidebar .brand button');
  assert.ok(await buttons.evaluateAll((all) => all.every((button) => button.parentElement.matches('.tool-group'))));
  const sizes = await buttons.evaluateAll((all) => all.map((button) => `${button.offsetWidth}×${button.offsetHeight}`));
  assert.equal(new Set(sizes).size, 1, sizes.join(', '));

  // When the library is collapsed, the toggle is at the start of the toolbar, and the library stays collapsed until it is shown again.
  await sidebar.locator('.brand').getByRole('button', { name: 'Fold the library' }).click();
  await sidebar.waitFor({ state: 'hidden' });
  assert.deepEqual(await labels(bar.locator('.toolbar-start .tool-group')), [['Show the library'], ['Back', 'Forward'], ['Refetch']]);
  await screenshot(book, 'library-folded');
  await book.reload();
  await chaptersOf(book).first().waitFor({ state: 'attached' });
  assert.ok(await sidebar.isHidden());
  await bar.getByRole('button', { name: 'Show the library' }).click();
  await sidebar.locator('.book-row').first().waitFor();
  await sidebar.locator('.brand').getByRole('button', { name: 'Fold the library' }).waitFor();
  assert.deepEqual(await labels(bar.locator('.toolbar-start .tool-group')), [['Back', 'Forward'], ['Refetch']]);
});

test('the foot under the preview holds the chapters\' button, which says the one shown, with which of them it is beside it; the chapters open over it, whole rows that scroll in a short window, the one shown marked; choosing one opens it, and Escape or a click in the preview closes them; a line along the foot grows as the chapter is scrolled', async () => {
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

/** Returns where the book screen reports that the export started at
 * `started` was saved (the message matches `named`), and what the browser
 * downloaded for it. Fails with the book screen's message when the export
 * failed. The message is shown in the status area under the toolbar,
 * whichever book is shown. Playwright stores the browser's downloads in
 * its own folder under its own names. The files are therefore read from
 * there, and nothing is written to the user's downloads folder. */
async function downloadsSince(book, started, named) {
  const message = book.locator('.task-lines p.ok', { hasText: named });
  const failed = book.locator('.task-lines p.error', { hasText: 'Couldn\'t export' });
  await message.or(failed).waitFor({ timeout: 30_000 });
  if (await failed.count()) {
    assert.fail(await failed.textContent());
  }
  const path = (await message.locator('.task-says').textContent()).replace('Saved to your downloads: ', '');
  // The download that the line reports, once Chrome has completed it.
  const complete = await book.waitForFunction(async (after) => {
    const found = await chrome.downloads.search({ startedAfter: after, state: 'complete' });
    return found.length ? found : null;
  }, started, { timeout: 10_000 });
  const items = await complete.jsonValue();
  for (const item of items) {
    assert.match(item.filename, /playwright-artifacts/, `saved outside the test: ${item.filename}`);
  }
  return { path, items };
}

/** Exports the book shown with Export's last selection. Returns the result
 * of `downloadsSince` for it. */
async function exported(book, named) {
  return exportedFrom(await exportOptions(book), named);
}

/** Opens Export's dialog from the cover of the book shown, in its row, and returns it. */
async function exportOptions(book) {
  await book.locator('#sidebar .book-row.selected button.thumb-export').click();
  const sheet = book.locator('dialog.export-sheet');
  await sheet.getByRole('checkbox', { name: 'Select All', exact: true }).waitFor();
  return sheet;
}

/** Exports the selection in `sheet`, Export's dialog, for the book shown.
 * Returns the result of `downloadsSince` for it. */
async function exportedFrom(sheet, named) {
  const started = new Date().toISOString();
  await sheet.locator('.sheet-actions button.primary').click();
  return downloadsSince(sheet.page(), started, named);
}

test('Export, on the cover of a book\'s row, asks for the formats in the middle of the window, as last chosen, in one list that scrolls, which a click outside closes, exporting nothing; it exports a valid EPUB, and every format as one .zip', async () => {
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
  const epub = await downloadsSince(book, startedEpub, /Saved to your downloads: .*\.epub/);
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
  const allZip = await exportedFrom(sheet, /Saved to your downloads: .*-all-formats\.zip/);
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

test('Embedding Chunks chosen in Export with a tokenizer to download: Export downloads it into OPFS once, then exports from the cache', async () => {
  const book = await openBookWithId(crawled);
  const tokUrl = `${base}/tokenizers/tally-wp.json`;

  const settings = await exportOptions(book);
  await settings.getByRole('checkbox', { name: 'Select All', exact: true }).uncheck();
  await settings.getByRole('checkbox', { name: 'Embedding Chunks (.chunks.jsonl)' }).check();
  await settings.locator('select.candidates').selectOption('__custom__');
  await settings.getByLabel('Custom HuggingFace repository or URL').fill(tokUrl);
  await settings.getByLabel('Max tokens').fill('96');
  await settings.getByLabel('Overlap tokens').fill('12');
  await screenshot(book, 'chunks-settings');
  const first = await exportedFrom(settings, /Saved to your downloads: .*\.chunks\.jsonl/);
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
  const second = await exported(book, /Saved to your downloads: .*\.chunks\.jsonl/);
  assert.equal(second.items.length, 1);
  assert.equal(timesAsked('/tokenizers/tally-wp.json'), 1);

  // Export shows the tokenizer as cached.
  await exportOptions(book);
  await settings.locator('.tokenizer-details').getByText(/Cached in OPFS/).waitFor();
  await settings.getByRole('button', { name: 'Cancel' }).click();
});

test('a tokenizer the chunks plugin can\'t count with is refused, downloaded or imported, saying why, and none is kept', async () => {
  const book = await openBookWithId(crawled);
  const settings = await exportOptions(book);
  await settings.getByRole('checkbox', { name: 'Select All', exact: true }).uncheck();
  await settings.getByRole('checkbox', { name: 'Embedding Chunks (.chunks.jsonl)' }).check();
  const candidates = settings.locator('select.candidates');
  const offered = await candidates.locator('option').allTextContents();
  await candidates.selectOption('__custom__');
  await settings.getByLabel('Custom HuggingFace repository or URL').fill(`${base}/tokenizers/no-model.json`);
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

test('a tokenizer that can\'t be downloaded offers the approximate count in its place: in Export\'s choice, and after an Export that needed it', async () => {
  const book = await openBookWithId(crawled);
  const gone = `${base}/tokenizers/gone.json`;
  const settings = book.locator('dialog.export-sheet');
  /** Opens Export's dialog and sets it to count with the tokenizer at `address`. */
  const countingWith = async (address) => {
    await exportOptions(book);
    await settings.locator('select.candidates').selectOption('__custom__');
    await settings.getByLabel('Custom HuggingFace repository or URL').fill(address);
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
  const approximate = await downloadsSince(book, started, /Saved to your downloads: .*\.chunks\.jsonl/);
  const records = readFileSync(approximate.items[0].filename, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(records.length > 0 && records.every((record) => record.tokenizer === 'heuristic'));

  // Export counts again with the tokenizer that is available.
  await countingWith(`${base}/tokenizers/tally-wp.json`);
  await exportedFrom(settings, /Saved to your downloads: .*\.chunks\.jsonl/);
});

test('a click outside a dialog (Settings over the library, the bar or the preview; Details, Custom CSS and Watch Settings) closes it as Cancel does, keeping nothing it changed; text chosen in it and let go outside leaves it open', async () => {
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

  // The book's own dialogs, opened from its menu, also save none of the changes made in them.
  const row = book.locator('#sidebar .book-row.selected');
  const sheet = book.locator('dialog.sheet');
  const typed = (field) => [(locator) => locator.fill(field), (locator) => locator.inputValue()];
  const dialogs = [
    ['Details…', sheet.getByLabel('Title', { exact: true }), ...typed('Not Kept')],
    ['Custom CSS…', sheet.getByRole('textbox', { name: 'Custom CSS' }), ...typed('h1 { color: red; }')],
    ['Watch Settings…', sheet.getByRole('radio', { name: 'Never', exact: true }), (locator) => locator.check(), (locator) => locator.isChecked()],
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

test('a book renamed, then deleted, leaves the library, which is kept across visits', async () => {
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

/** Returns the library's group of the books from `site`. */
const siteGroup = (page, site) => page.locator(`#sidebar section.site-group[aria-label="${site}"]`);

test('the library lists its books by the site they came from, each with its cover, title, author and pages, in the order its foot sorts them', async () => {
  const tab = await tabShowing(`http://other.test:${server.address().port}/book/ch05-03-method-syntax.html`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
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
  await sidebar.getByRole('button', { name: 'Sort by title' }).click();
  const ascending = await local.locator('.book-title').allTextContents();
  assert.deepEqual(ascending, [...ascending].sort(byTitle));
  // A second click reverses the order.
  await sidebar.getByRole('button', { name: 'Sort by title' }).click();
  assert.deepEqual(await local.locator('.book-title').allTextContents(), [...ascending].sort(byTitle).reverse());
  await sidebar.getByRole('button', { name: 'Sort by number of pages' }).click();
  const pages = (await local.locator('.book-row .meta').allTextContents()).map((text) => parseInt(text, 10));
  assert.deepEqual(pages, [...pages].sort((a, b) => b - a));
  // The order is kept across visits, until the books are sorted by date again.
  await book.reload();
  assert.equal(await sidebar.getByRole('button', { name: 'Sort by number of pages' }).getAttribute('aria-pressed'), 'true');
  await sidebar.getByRole('button', { name: 'Sort by date added' }).click();
  assert.deepEqual(await sidebar.locator('h2.site-name').allTextContents(), ['other.test', '127.0.0.1']);
});

test('a book is renamed by double-clicking its title in the library, or in its bar: Return keeps the new title, Escape the old', async () => {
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

test('books selected by their covers, with Command and Shift on their rows, or all at once, are exported from Export Selection together, as one .zip that holds each as it is saved alone', async () => {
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
  const told = book.locator('.task-lines p.ok', { hasText: 'Saved to your downloads: ReadKnit 2 books.zip' });
  await told.waitFor({ timeout: 60_000 });
  assert.equal(await told.locator('.task-name').textContent(), '2 books');
  const complete = await book.waitForFunction(async (after) => {
    const found = await chrome.downloads.search({ startedAfter: after, state: 'complete' });
    return found.length ? found : null;
  }, started, { timeout: 10_000 });
  const items = await complete.jsonValue();
  assert.equal(items.length, 1, 'one download for the selection');
  // Chrome names the file as a zip, from the type it is saved with, as the browser's downloads report it.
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

test('a book\'s menu, the same from its row and its preview, goes to its source, exports it from Export\'s choice, as last chosen, the book shown staying shown, and deletes it', async () => {
  const book = await openBookWithId(crawled);
  const row = siteGroup(book, 'other.test').locator('.book-row');
  const menu = book.getByRole('menu', { name: 'Book' });
  const items = ['Go to Source', 'Refetch', 'Export…', 'Details…', 'Watch Settings…', 'Custom CSS…', 'Delete…'];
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

  // The book is exported with Export's last selection (EPUB, for the selection) and reported in the status area with its name. The book shown stays shown.
  const shown = await book.locator('.book-toolbar .book-name').textContent();
  const startedAt = new Date().toISOString();
  await row.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Export…' }).click();
  await book.locator('dialog.export-sheet').locator('.sheet-actions button.primary').click();
  const saved = await downloadsSince(book, startedAt, /Saved to your downloads: .*\.epub/);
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

/** Waits until the title of the chapter in the preview has the color `color`. */
const titleColored = (page, color) => page.waitForFunction((color) => {
  const title = document.querySelector('iframe.preview')?.contentDocument?.querySelector('h1.title_head');
  return title && getComputedStyle(title).color === color;
}, color);

test('the CSS Settings sets for a site styles its books, and a book\'s own Custom CSS takes its place, kept across visits', async () => {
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
  assert.match(await sheet.getByRole('textbox', { name: 'Custom CSS' }).getAttribute('placeholder'), /CSS set for 127\.0\.0\.1 in Settings applies/);
  await sheet.getByRole('textbox', { name: 'Custom CSS' }).fill('h1.title_head { color: rgb(4, 5, 6); }');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await titleColored(book, 'rgb(4, 5, 6)');
  await book.reload();
  await titleColored(book, 'rgb(4, 5, 6)');
  // Another book of the same site has the site's CSS.
  await openBookWithId(picked);
  await titleColored(book, 'rgb(1, 2, 3)');
});

test('a book\'s source is watched for pages it doesn\'t have, an interval after it was last fetched: their number shows beside it, and a click fetches them', async () => {
  const tab = await tabShowing(`${base}/book/news.html?watched`);
  const popup = await popupOver(tab);
  const feed = popup.locator('select.candidates option', { hasText: 'Feed' });
  await feed.waitFor({ state: 'attached', timeout: 30_000 });
  await popup.locator('select.candidates').selectOption(await feed.getAttribute('value'));
  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 4 Pages' }));
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open It' }).click();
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
  await book.getByRole('menuitem', { name: 'Watch Settings…' }).click();
  const sheet = book.locator('dialog.sheet', { hasText: 'Watch for New Pages' });
  assert.ok(await sheet.getByRole('radio', { name: 'Use the default: never, 127.0.0.1 is muted' }).isChecked());
  await sheet.getByText('No check is scheduled.').waitFor();

  // Its own interval: one hour after it was fetched.
  await sheet.getByRole('radio', { name: 'Its own interval' }).check();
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
  await book.getByRole('menuitem', { name: 'Watch Settings…' }).click();
  await sheet.getByRole('button', { name: 'Check Now' }).click();
  await sheet.getByText(/^Last checked .*: 1 new page\.$/).waitFor({ timeout: 30_000 });
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  const fresh = row.getByRole('button', { name: 'Fetch 1 new page' });
  await fresh.waitFor();
  await screenshot(book, 'new-pages');
  await fresh.click();
  await row.locator('.meta', { hasText: '5 pages' }).waitFor({ timeout: 60_000 });
  await fresh.waitFor({ state: 'detached' });

  // A check that runs on the book's interval was not requested by the user.
  // It skips a listing page that the site's robots.txt disallows for
  // automated clients, and reports why.
  robots.text = 'User-agent: *\nDisallow: /book/\n';
  /** Makes the book's check due, runs the checks that are due, and returns the result of the book's check. */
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
  await book.getByRole('menuitem', { name: 'Watch Settings…' }).click();
  await sheet.getByText(/^Last checked .*: couldn't check \(The site's robots\.txt asks programs not to fetch .*: it is checked only when you ask\)\.$/).waitFor();
  // Check Now is a request by the user, so the page is requested.
  await sheet.getByRole('button', { name: 'Check Now' }).click();
  await sheet.getByText(/^Last checked .*: nothing new\.$/).waitFor({ timeout: 30_000 });
  assert.ok(timesAsked('/book/feed.xml') > listed);
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  // A development copy that is set to ignore robots.txt also requests the page on the book's interval.
  await keepTo(book, 'Keep to a site\'s robots.txt', false);
  try {
    assert.equal((await checkedOnItsInterval()).error, undefined);
  } finally {
    await keepTo(book, 'Keep to a site\'s robots.txt', true);
  }
  feedEntries.length = 0;
  await book.evaluate(() => chrome.storage.local.remove(['sourcePreferences', 'bookPreferences']));
});

/** Returns the files of a .zip, keyed by name. It reads the central
 * directory and inflates each entry that is deflated. */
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

/** Returns the source of a plugin written for the tests, as its author
 * would write the file. It writes a file per chapter with the chapter's
 * title, the book's images, and what the plugin could access on the web
 * (the test's server) and in the extension. */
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

/** Returns the plugins the user added, as Settings lists them after the
 * shipped ones, once there are `count` of them. `shipped` is the number of
 * shipped plugins listed: ten, minus those that an added plugin replaces. */
async function addedPlugins(settings, count, shipped = 10) {
  await settings.locator('ul.plugin-list .plugin-shipped').nth(shipped - 1).waitFor();
  const added = settings.locator('ul.plugin-list li.plugin:not(:has(.plugin-shipped))');
  if (count) {
    await added.nth(count - 1).waitFor({ state: 'attached', timeout: 10_000 });
  }
  await added.nth(count).waitFor({ state: 'detached', timeout: 10_000 });
  return added;
}

/** Opens Settings at its Plugins pane, over `book`, and returns the dialog. */
async function pluginSettings(book) {
  await book.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = book.locator('dialog.settings-sheet');
  await settings.getByRole('tab', { name: 'Plugins', exact: true }).click();
  return settings;
}

/** Selects only `format` in Export's dialog. Select All deselects every
 * format once all of them are selected. */
async function chooseOnly(settings, format) {
  const all = settings.getByRole('checkbox', { name: 'Select All', exact: true });
  await all.check();
  await all.uncheck();
  await settings.getByRole('checkbox', { name: format, exact: true }).check();
}

/** Adds the plugin with script `source`, as the file `name`, from Settings. */
const addPluginFile = (settings, name, source) => settings.getByLabel('Plugin scripts')
  .setInputFiles({ name, mimeType: 'text/javascript', buffer: Buffer.from(source) });

test('a plugin added in Settings is listed with its icon, name, version and description, and its format exports what it writes, run in a sandbox that reaches neither the web nor the extension; disabled, its format leaves Export, with nothing left to export, and removed, the plugin leaves Settings', async () => {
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
  const outline = await exportedFrom(sheet, /Saved to your downloads: .*\.zip/);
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
  await exportedFrom(sheet, /Saved to your downloads: .*\.epub/);
  assert.deepEqual(await book.evaluate(() => chrome.storage.local.get('plugins')), { plugins: [] });
});

/** Returns the source of a plugin that depends on three assets, one from
 * each kind of source, and writes what it receives for each. */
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

test('a plugin that depends on assets is added once the user approves each, given where it asks to be given and picked where it asks to pick; they are downloaded once, kept, and handed to it as data, and go with it', async () => {
  const book = await openBookWithId(crawled);
  await book.evaluate(() => chrome.storage.local.remove('plugins'));
  const settings = await pluginSettings(book);
  const approval = settings.locator('.plugin-approval');

  // When the approval is cancelled, the plugin is not added and nothing is downloaded.
  await addPluginFile(settings, 'words.js', wordsPlugin());
  await approval.getByText('Words 1.0.0 asks to download, as data it reads:').waitFor({ timeout: 30_000 });
  await approval.getByText(`Text from ${base}/assets/common.txt`).waitFor();
  await approval.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.getByText('Didn\'t add Words.').waitFor();
  await addedPlugins(settings, 0);
  assert.equal(timesAsked('/assets/common.txt'), 0);

  // Approve it, with a URL entered and one of the page's links picked.
  await addPluginFile(settings, 'words.js', wordsPlugin());
  const pick = approval.getByLabel(`language: one of what ${base}/assets/languages.html lists`);
  await pick.locator('option', { hasText: `${base}/assets/french.json` }).waitFor({ state: 'attached' });
  assert.deepEqual(await pick.locator('option').allTextContents(), [`${base}/assets/english.json`, `${base}/assets/french.json`]);
  await approval.getByRole('button', { name: 'Approve and Add', exact: true }).click();
  await approval.getByText('Give mine an https address.').waitFor();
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
      ? await exported(book, /Saved to your downloads: words\.txt/)
      : await exportedFrom(options, /Saved to your downloads: words\.txt/);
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
  await exportedFrom(options, /Saved to your downloads: .*\.epub/);
});

test('a plugin the engine doesn\'t take is refused with why, one whose script never finishes is stopped, and what a plugin throws is what its export fails with', async () => {
  const book = await openBookWithId(crawled);
  await book.evaluate(() => chrome.storage.local.remove('plugins'));
  const settings = await pluginSettings(book);
  const plugin = (metadata, render) => `module.exports = { metadata: ${JSON.stringify({ version: '1.0.0', ...metadata })}, render: ${render} };`;

  // A plugin that would download over unencrypted HTTP, a script that sets
  // no plugin, and a plugin that never finishes.
  await addPluginFile(settings, 'plain.js', plugin({
    id: 'plain', name: 'Plain', description: 'Downloads over http',
    approved_deps: [{ id: 'words', dependency: { asset_download: { asset_type: 'text', source: { url: 'http://example.com/words.txt' } } } }],
  }, '() => {}'));
  await settings.getByText('Couldn\'t add plain.js: The plugin\'s metadata downloads "http://example.com/words.txt" for "words", which is no https address').waitFor({ timeout: 30_000 });
  await addPluginFile(settings, 'nothing.js', 'module.exports = 42;');
  await settings.getByText('Couldn\'t add nothing.js: the script sets no plugin: a plugin sets module.exports to its metadata and its render function').waitFor();
  await addPluginFile(settings, 'endless.js', 'while (true) {}');
  await settings.getByText('Couldn\'t add endless.js: its script didn\'t finish in 5 s').waitFor({ timeout: 30_000 });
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

// The plugins the extension ships (extension/plugins/<id>.js), each with
// the name of the format it writes.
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

/** Returns the files of the export saved as `filename`. For a zip, they
 * are its entries, each without the export's folder. Otherwise the result
 * is the file itself. */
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

/** Exports `book` in only the `formats` named (every format, when none is
 * named), selected in Export. Returns the name the export is saved under,
 * as the book's toolbar reports it, and its files. */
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
  const { path, items } = await exportedFrom(sheet, /Saved to your downloads: /);
  const line = book.locator('.task-lines p.ok', { hasText: 'Saved to your downloads: ' });
  await line.getByRole('button', { name: 'Dismiss' }).click();
  await line.waitFor({ state: 'detached' });
  assert.equal(items.length, 1);
  return { name: path, files: filesSaved(items[0].filename) };
}

/** Returns the number of icons the format `name` has in Export's dialog:
 * one, when a plugin writes it. */
async function iconsOf(settings, name) {
  const format = settings.locator('label.export-format-row', { has: settings.page().getByRole('checkbox', { name, exact: true }) });
  assert.equal(await format.count(), 1, name);
  return format.locator('img.export-format-icon').count();
}

test('ReadKnit\'s formats are written by the plugins the extension ships, listed in Settings as built in, with the book\'s CSS, its cover and the chunks Settings asks for, which the extension gives them; several are one zip, each format in its group\'s folder; a plugin added of a format\'s id writes it in its place while it is enabled', async () => {
  const book = await openBookWithId(crawled);
  await book.evaluate(() => chrome.storage.local.remove('plugins'));
  // The book has its own CSS, and Settings requests chunks of the sizes set
  // there, counted with a tokenizer that it downloads. These are what the
  // extension passes to the exporters and to its plugins.
  await book.locator('#sidebar .book-row.selected').click({ button: 'right' });
  await book.getByRole('menuitem', { name: 'Custom CSS…' }).click();
  const sheet = book.locator('dialog.sheet', { hasText: 'Custom CSS' });
  await sheet.getByRole('textbox', { name: 'Custom CSS' }).fill('p { line-height: 1.7; }');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await sheet.waitFor({ state: 'detached' });
  const chunking = await exportOptions(book);
  await chooseOnly(chunking, EXPORTER_PLUGINS.chunks);
  await chunking.locator('select.candidates').selectOption('__custom__');
  await chunking.getByLabel('Custom HuggingFace repository or URL').fill(`${base}/assets/tokenizer.json`);
  await chunking.getByLabel('Max tokens').fill('96');
  await chunking.getByLabel('Overlap tokens').fill('12');
  await exportedFrom(chunking, /Saved to your downloads: .*\.chunks\.jsonl/);

  // The plugins are listed in Settings, each built in and enabled, with no
  // way to remove it. They are also listed in Export, each at its format's
  // position, with its icon.
  let settings = await pluginSettings(book);
  await addedPlugins(settings, 0);
  const names = Object.values(EXPORTER_PLUGINS);
  assert.deepEqual(await settings.locator('li.plugin .plugin-name').allTextContents(), names.map((name) => `${name} 0.0.1`));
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
  // chunks have the size set in Settings, counted with the tokenizer it downloaded.
  assert.equal(written.epub.files.get('Styles/book_stylesheet.css').toString(), 'p { line-height: 1.7; }');
  assert.ok(written.epub.files.get('cover.png').subarray(1, 4).equals(Buffer.from('PNG')));
  assert.match(written.epub.files.get('content.opf').toString(), /<meta name="cover" content="cover-image" \/>/);
  const chunks = written.chunks.files.get('').toString().trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(chunks.length > 4);
  assert.deepEqual([...new Set(chunks.map((chunk) => chunk.tokenizer))].length, 1);
  assert.notEqual(chunks[0].tokenizer, 'heuristic');
  assert.ok(chunks.every((chunk) => chunk.token_count <= 96));

  // Exported together, they are one zip. A format with one file is in its
  // group's folder. A format with many files is in a folder named after its
  // id, inside the group's folder.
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

  // An added plugin with a format's id writes that format instead of the
  // shipped plugin, while it is enabled.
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

/** Returns the source of a plugin that declares its group in Export, the
 * label of its button, and its own options, and writes the option values
 * it receives. */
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

test('a plugin\'s manifest lists its format in the group it names and says what its button says; the options it declares are shown under it while it is chosen, as it declares them, set only to what each takes, handed to it, and kept for it until it is removed', async () => {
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
  const { items } = await exportedFrom(sheet, /Saved to your downloads: stamp\.txt/);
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
  await exportedFrom(book.locator('dialog.export-sheet'), /Saved to your downloads: .*\.epub/);
});

/** Makes a book with New Book from only the page at `address`. Returns the
 * book, opened in the library. */
async function bookOfPage(address) {
  const tab = await tabShowing(address);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open It' }).click();
  const book = await opened;
  watched(book, 'the new book');
  await popup.close();
  await tab.close();
  return book;
}

test('a book keeps that its site reserved its pages from AI uses when it was fetched, and Export says so under the formats written for a model, asking the site nothing', async () => {
  robots.text = 'User-agent: *\nContent-Signal: search=yes, ai-train=no\nAllow: /\n';
  const book = await bookOfPage(`${base}/book/news.html?reserved`);
  robots.text = null;
  const asked = timesAsked('/robots.txt');
  let sheet = await exportOptions(book);
  const embedding = sheet.locator('section.export-group:has(.export-group-title:text-is("Embedding / LLM-Friendly"))');
  await embedding.getByText(`${new URL(base).hostname} reserved its pages from AI training or data mining (its robots.txt) when they were fetched.`).waitFor();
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

/** Opens Settings → Debugging, in an unpacked copy, and sets the switch
 * `name` to `kept`. */
async function keepTo(page, name, kept) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.locator('dialog.settings-sheet');
  await settings.getByRole('tab', { name: 'Debugging', exact: true }).click();
  await settings.getByRole('checkbox', { name }).setChecked(kept);
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
}

test('a page whose site says to wait is asked again once the wait has passed, and at once in a copy made to debug with that is set not to wait', async () => {
  const again = async (address) => {
    const tab = await tabShowing(address);
    const popup = await popupOver(tab);
    // Wait until the page's tables of contents are found. After that, only the fetch requests the page.
    await popup.locator('select.candidates option', { hasText: 'Feed' }).waitFor({ state: 'attached', timeout: 30_000 });
    refusing(/^\/book\/news\.html$/, { status: 429, retryAfter: 3, left: 1 });
    const fetch = await started(popup, await thisPageAlone(popup));
    await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
    await popup.close();
    await tab.close();
    return refusal.then - refusal.at[0];
  };
  const waited = await again(`${base}/book/news.html?wait`);
  assert.ok(waited >= 3000, `asked again after ${waited} ms`);

  const page = await libraryPage();
  await keepTo(page, 'Wait as a site asks, and stop asking one that keeps refusing', false);
  try {
    const hurried = await again(`${base}/book/news.html?hurry`);
    assert.ok(hurried < 2500, `asked again after ${hurried} ms`);
  } finally {
    await keepTo(page, 'Wait as a site asks, and stop asking one that keeps refusing', true);
  }
});

test('a site that refuses page after page is asked for no more in that fetch', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?refused`);
  const popup = await popupOver(tab);
  await popup.locator('select.candidates option', { hasText: 'Links in the page' }).waitFor({ state: 'attached', timeout: 30_000 });
  const pages = Number((await popup.getByRole('button', { name: /^Fetch \d+ Pages$/ }).textContent()).match(/\d+/)[0]);
  assert.ok(pages > 8, `${pages} pages`);
  // One download at a time, so the pages are requested in the order the fetch reads them.
  await popup.getByLabel('Downloads at once').fill('1');
  await popup.getByLabel('Downloads at once').blur();
  refusing(/^\/book\/ch\d/);
  try {
    const fetch = await started(popup, popup.getByRole('button', { name: `Fetch ${pages} Pages` }));
    // The page itself, which the site allowed, is the book. The pages the site refused are missing.
    await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
    await fetch.getByText(`${pages - 1} could not be downloaded`).waitFor();
    // Five refusals in a row, plus the request that was already in progress.
    assert.ok(refusal.at.length >= 5 && refusal.at.length <= 6, `${refusal.at.length} of ${pages} pages asked for`);
  } finally {
    await popup.getByLabel('Downloads at once').fill('6');
    await popup.getByLabel('Downloads at once').blur();
    await popup.close();
    await tab.close();
  }
});

test('a later version of ReadKnit\'s own plugins is shown in Settings with what it changes, the Settings button marked, and taken only when Update is chosen; one with a script that is no plugin is not taken, and the ones in use stay', async () => {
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
  const settingsButton = book.getByRole('button', { name: 'Settings', exact: true });
  try {
    pluginsRepository.revision = 'a1'.repeat(20);
    pluginsRepository.changed = versioned('0.0.2', [{ version: '0.0.2', changes: ['Sections JSONL numbers its records'] }],
      (text) => text.replace('version: "0.0.1"', 'version: "9.9.9"'));
    let settings = await pluginSettings(book);
    await settings.getByText('ReadKnit\'s own plugins are version 0.0.1.').waitFor();
    await settings.locator('.plugin-name', { hasText: 'Sections JSONL (.jsonl) 0.0.1' }).waitFor();
    await settings.getByRole('button', { name: 'Check for Updates' }).click();
    const update = settings.locator('.plugin-update');
    await update.getByText('Version 0.0.2 is available').waitFor({ timeout: 30_000 });
    await update.getByText('Sections JSONL numbers its records').waitFor();
    // The check installs nothing.
    await settings.getByText('ReadKnit\'s own plugins are version 0.0.1.').waitFor();
    await settings.locator('.plugin-name', { hasText: 'Sections JSONL (.jsonl) 0.0.1' }).waitFor();
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
    await settings.waitFor({ state: 'detached' });

    // The button shows that an update is available, and opens Settings at it.
    await book.locator('button.tool.marked[aria-label="Settings"]').waitFor();
    assert.match(await settingsButton.getAttribute('title'), /Version 0\.0\.2 of ReadKnit's plugins is available/);
    await settingsButton.click();
    settings = book.locator('dialog.settings-sheet');
    await settings.locator('.plugin-update').getByRole('button', { name: 'Update', exact: true }).click();
    await settings.getByText('ReadKnit\'s own plugins are version 0.0.2.').waitFor({ timeout: 30_000 });
    await settings.locator('.plugin-name', { hasText: 'Sections JSONL (.jsonl) 9.9.9' }).waitFor();
    assert.equal(await settings.locator('.plugin-update').count(), 0);
    assert.equal(await book.locator('button.tool.marked').count(), 0);
    await addedPlugins(settings, 0);

    pluginsRepository.revision = 'b2'.repeat(20);
    pluginsRepository.changed = versioned('0.0.3', [{ version: '0.0.3', changes: ['Broken'] }, { version: '0.0.2', changes: ['Sections JSONL numbers its records'] }],
      () => 'module.exports = {};');
    await settings.getByRole('button', { name: 'Check for Updates' }).click();
    await settings.locator('.plugin-update').getByText('Version 0.0.3 is available').waitFor({ timeout: 30_000 });
    // Changes that the version in use already has are not listed again.
    assert.equal(await settings.locator('.plugin-update').getByText('Sections JSONL numbers its records').count(), 0);
    await settings.locator('.plugin-update').getByRole('button', { name: 'Update', exact: true }).click();
    await settings.getByText('jsonl.js is no plugin: the script sets no plugin').waitFor({ timeout: 30_000 });
    await settings.getByText('ReadKnit\'s own plugins are version 0.0.2.').waitFor();
    await settings.locator('.plugin-name', { hasText: 'Sections JSONL (.jsonl) 9.9.9' }).waitFor();
    await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
    await settings.waitFor({ state: 'detached' });

    // The version in use is the one that exports.
    await chooseOnly(await exportOptions(book), 'Sections JSONL (.jsonl)');
    await exportedFrom(book.locator('dialog.export-sheet'), /Saved to your downloads: .*\.jsonl/);
  } finally {
    await book.evaluate(async () => {
      await chrome.storage.local.remove(['pluginsRepository', 'pluginsUpdate']);
      await (await navigator.storage.getDirectory()).removeEntry('plugins-update', { recursive: true }).catch(() => {});
    });
    await chooseOnly(await exportOptions(book), 'EPUB (.epub)');
    await exportedFrom(book.locator('dialog.export-sheet'), /Saved to your downloads: .*\.epub/);
  }
});

/** Enables or disables the plugin `name` in Settings' Plugins pane, then
 * waits until the pane lists the plugins again with the change applied. */
async function setEnabled(settings, name, enabled) {
  const toggle = await settings.getByRole('checkbox', { name: `Enable ${name}`, exact: true }).elementHandle();
  assert.equal(await toggle.isChecked(), !enabled);
  // The pane lists the plugins again once the change has taken effect.
  await toggle.click();
  await settings.page().waitForFunction((listed) => !listed.isConnected, toggle);
  assert.equal(await settings.getByRole('checkbox', { name: `Enable ${name}`, exact: true }).isChecked(), enabled);
}

test('a built-in plugin turned off in Settings leaves Export, which writes the other formats chosen, and the preview is laid out as before; with every plugin off Export says so and opens Plugins; turned on again, each is back, still chosen', async () => {
  let book = await openBookWithId(crawled);
  const names = Object.values(EXPORTER_PLUGINS);
  /** Dismisses the message in which the book's toolbar reports a saved export. */
  const dismissSaved = async () => {
    const saved = book.locator('.task-lines p.ok', { hasText: 'Saved to your downloads: ' });
    await saved.getByRole('button', { name: 'Dismiss' }).click();
    await saved.waitFor({ state: 'detached' });
  };
  let options = await exportOptions(book);
  await chooseOnly(options, EXPORTER_PLUGINS.epub);
  await options.getByRole('checkbox', { name: EXPORTER_PLUGINS.markdown, exact: true }).check();
  await exportedFrom(options, /Saved to your downloads: /);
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
  const { path } = await exportedFrom(options, /Saved to your downloads: /);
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
  const none = book.locator('.task-lines p.error', { hasText: 'No plugin is enabled to export with.' });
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

test('the preview is the book as the EPUB plugin enabled lays it out: one added of its id, in the order of its spine, then the one the extension ships once it is removed', async () => {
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

test('a page\'s WebP pictures are kept as the site served them, and the EPUB, its preview too, holds them redrawn, as older readers show no WebP: as a JPEG, or with transparency as a PNG', async () => {
  const tab = await tabShowing(`${base}/pictures.html`);
  const popup = await popupOver(tab);
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open It' }).click();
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

/** Runs `rknit`, built from the rknit checkout next to this folder, with
 * `args` on the library file the test shares. Returns its output. */
function rknit(...args) {
  return execFileSync(rknitBuilt(), ['--library', join(profile, 'shared-library.sqlite'), ...args], { encoding: 'utf8' });
}

function rknitBuilt() {
  const rustCore = resolve(here, '../../rknit');
  execFileSync('cargo', ['build', '--quiet', '-p', 'rknit'], { cwd: rustCore });
  return join(rustCore, 'target/debug/rknit');
}

/** Starts `rknit mcp` on the library file the test shares, and communicates
 * with it over its standard input and output, as an assistant's client
 * does. `call(tool, arguments)` returns the text of the tool's answer, and
 * `close()` ends the server. */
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

/** Opens Settings at its MCP pane, over `page`. Returns the dialog, the
 * pane's switch, and the pane's message about the result. */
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

// This is the last test: after it, the books are the shared library's.
test('the library shared with ReadKnit on this computer, from Settings, whose panes are MCP, Content Updates and Plugins: MCP says how to install it with cargo and let the browser run it, and until that is done, sharing says so; shared, it says the command an assistant\'s client runs, with the library file; then the browser\'s books are in the library file readknit lists, in their order, each with what it set for itself; a book fetched here is in the file, with a picture too large for one message, and is previewed and exported from it; an assistant lists, reads and searches it through `rknit mcp`, and a book it deletes leaves the library once the user is back, and the library is still the shared one once the engine starts again; turned off, the browser keeps its own library again', async () => {
  const page = await libraryPage();
  await page.goto(`chrome-extension://${id}/library.html`);
  const titles = () => page.locator('#sidebar .book-row .book-title').allTextContents();
  await page.locator('#sidebar .book-row').first().waitFor();
  const own = await page.evaluate(async () => (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books);
  // A preference of the oldest book.
  const styled = own.at(-1);
  await page.evaluate((bookId) => chrome.storage.local.set({ bookPreferences: { [bookId]: { css: 'p { color: teal; }' } } }), styled.id);

  // Nothing allows the browser to run ReadKnit yet.
  let { settings, share, said } = await mcpSettings(page);
  // The pane explains how: install it with cargo and allow the browser to run it. There is no command for an assistant yet.
  const commands = settings.locator('code.command');
  await settings.getByText('Once the library is shared, the command an assistant\'s MCP client runs shows here').waitFor();
  assert.deepEqual(await commands.allTextContents(), ['cargo install rknit', `rknit share --extension ${id}`]);
  await share.check();
  await said.filter({ hasText: `ReadKnit on this computer can't be reached` }).waitFor();
  assert.ok((await said.textContent()).includes(`In a terminal, install it (“cargo install rknit”) when it is not, and run “rknit share --extension ${id}”; then try again.`), await said.textContent());
  assert.equal(await share.isChecked(), false);

  rknit('share', '--extension', id, '--into', join(profile, 'NativeMessagingHosts'));
  await share.check();
  await said.filter({ hasText: `The books are kept in ReadKnit's library on this computer: ${own.length} book${own.length === 1 ? '' : 's'} of this browser moved there.` }).waitFor({ timeout: 60_000 });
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
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (opening) => opening.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open It' }).click();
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
  const [drawn] = JSON.parse(await mcp.call('list_documents'));
  assert.equal(drawn.title, 'A large drawing');
  assert.match(await mcp.call('read_section', { id: drawn.id, section: 1 }), /A drawing of many lines, which a site serves as it was drawn\./);
  const [hit] = JSON.parse(await mcp.call('search', { query: 'drawing lines' }));
  assert.equal(hit.document_id, drawn.id);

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

  // When sharing is turned off, the library is the browser's own, which no longer has the books.
  ({ settings, share, said } = await mcpSettings(page));
  await share.uncheck();
  await said.filter({ hasText: 'The books are kept in this browser again. Those of the shared library stay in it.' }).waitFor();
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByText('Make a book from the ReadKnit button in the toolbar, on the page of a site you want to read.').waitFor();
  assert.equal(JSON.parse(rknit('list', '--json')).length, own.length);
});

test('the pages of a book are put in another order by dragging, with pages added among them, and the book is fetched again as they were left', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?arranged`);
  const popup = await popupOver(tab);
  await popup.locator('select.candidates option', { hasText: 'Links in the page' }).waitFor({ state: 'attached', timeout: 30_000 });
  await popup.getByText('Looking for the pages this page leads to…').waitFor({ state: 'detached', timeout: 30_000 });
  await keepOnly(popup, ['4.1. What Is a Tally?', '4.2. Counting and Borrowing']);
  // The page itself is in the book and stays in it.
  assert.ok(await rowOf(popup, 'This page').locator('input').isDisabled());
  assert.ok(await rowOf(popup, 'This page').locator('input').isChecked());

  // Add two pages below 4.2 by their URLs. One is not in the list and is
  // inserted there. The other is already in the list and is checked where it is.
  const added = `${base}/book/news.html?arranged`;
  const adding = await addingBeside(popup, '4.2. Counting and Borrowing', 'below');
  await adding.getByLabel('Addresses of the pages to add').fill(`${added} ${base}/book/ch04-03-windows.html`);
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
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  const opened = context.waitForEvent('page', (page) => page.url().includes('library.html?book='));
  await fetch.getByRole('button', { name: 'Open It' }).click();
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
  await book.getByText('Fetched again from the source').waitFor({ timeout: 60_000 });
  const again = await book.evaluate(async () => {
    const id = Number(new URLSearchParams(location.search).get('book'));
    return (await chrome.runtime.sendMessage({ to: 'engine', command: 'outline', id })).value.sections.map((section) => section.source_url);
  });
  assert.deepEqual(again, pages);
  await book.close();
});

test('Advanced, in Settings, sets ReadKnit back, each asked once more: its settings, the CSS and the books staying; its books; and all of it, as it was installed', async () => {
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
  /** Clicks `name` under Advanced and answers its confirmation. The page is reloaded when the action is done. */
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
  await advanced('Reset All Settings', true, /^Reset all settings to how they come\?/);
  let now = await kept();
  assert.deepEqual(now.stored.bookPreferences, { [bookId]: { css: 'p { color: teal; }' } });
  assert.deepEqual(now.stored.sourcePreferences, { watchHours: 0, muted: [], css: { 'example.com': 'p { color: red; }' } });
  assert.deepEqual([now.stored.pluginOptions, now.atOnce, now.books], [undefined, null, before]);

  // Delete the books. Nothing is deleted when the confirmation is declined.
  await advanced('Delete All Content…', false, /^Delete every book in the library\?\n\nThis can't be undone\./);
  assert.deepEqual((await kept()).books, before);
  await advanced('Delete All Content…', true, /can't be undone/);
  await book.getByText('Make a book from the ReadKnit button in the toolbar, on the page of a site you want to read.').waitFor();
  now = await kept();
  assert.deepEqual([now.books, now.stored.bookPreferences], [[], undefined]);
  assert.deepEqual(now.stored.sourcePreferences.css, { 'example.com': 'p { color: red; }' });
  await book.close();

  // Reset everything: a book made since, the CSS, and the agreement to how a book is made are removed.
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
  assert.match(asked, /^Reset everything\? This deletes every book in the library, your settings, your CSS/);
  await other.getByText('Make a book from the ReadKnit button in the toolbar, on the page of a site you want to read.').waitFor();
  const left = await other.evaluate(async () => ({
    stored: Object.keys(await chrome.storage.local.get(['bookPreferences', 'sourcePreferences', 'pluginOptions', 'plugins', 'libraryShared', 'agreedToHowItWorks'])),
    books: (await chrome.runtime.sendMessage({ to: 'engine', command: 'state' })).value.books.length,
  }));
  assert.deepEqual(left, { stored: [], books: 0 });
  await other.close();

  // New Book explains how a book is made again, and a book is made as before.
  const tab = await tabShowing(`${base}/drawing.html?afresh`);
  const popup = await context.newPage();
  watched(popup, 'popup');
  await popup.goto(`chrome-extension://${id}/popup.html?tab=0`);
  const tabId = await popup.evaluate(async (address) => (await chrome.tabs.query({ url: address }))[0].id, tab.url());
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  await popup.getByRole('button', { name: 'Agree and Continue' }).click();
  const fetch = await started(popup, await thisPageAlone(popup));
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  await popup.close();
  await tab.close();
});

test('a fetch started is brought into view', async () => {
  const tab = await tabShowing(`${base}/book/toc.html?view`);
  const popup = await popupOver(tab);
  await popup.locator('select.candidates option', { hasText: 'Links in the page' }).waitFor({ state: 'attached', timeout: 30_000 });
  await keepOnly(popup, ['4.2. Counting and Borrowing']);

  // In a window too short to show the fetches under the list.
  await popup.setViewportSize({ width: 420, height: 380 });
  const fetch = await started(popup, popup.getByRole('button', { name: 'Fetch 2 Pages' }));
  await popup.waitForFunction((item) => {
    const at = document.querySelector(`.fetch-item[data-fetch="${item}"]`).getBoundingClientRect();
    return at.top >= 0 && at.bottom <= window.innerHeight;
  }, await fetch.getAttribute('data-fetch'));
  await fetch.getByText('The book is in the library.').waitFor({ timeout: 60_000 });
  await popup.close();
  await tab.close();
});
