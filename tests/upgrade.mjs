import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

test('an existing library remains searchable offline across an in-place extension upgrade', async (t) => {
  assert.ok(process.env.READKNIT_PREVIOUS_DIR, 'Set READKNIT_PREVIOUS_DIR to the unpacked previous release');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'readknit-upgrade-')));
  const path = join(root, 'extension');
  const profile = join(root, 'profile');
  // Chromium derives the unpacked ID from the path. Preserve both it and the profile.
  const hash = createHash('sha256').update(path).digest('hex').slice(0, 32);
  const id = [...hash].map(d => String.fromCharCode(97 + parseInt(d, 16))).join('');
  const origin = 'chrome-extension://' + id;
  const errors = [];
  let context;
  const server = createServer((request, response) => {
    if (request.url !== '/article') return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    const prose = 'Oceanographers studied seagrass at the lighthouse for many summers to understand changing tides. ';
    response.end('<!doctype html><html lang="en"><title>Coastal Archives</title><body><article>' +
      '<h1>Coastal Archives</h1><p>' + prose.repeat(12) + '</p></article></body></html>');
  });
  t.after(async () => {
    server.close();
    await context?.close();
    rmSync(root, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/article';

  async function start(source) {
    const { version } = JSON.parse(readFileSync(join(source, 'manifest.json')));
    cpSync(source, path, { recursive: true });
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', executablePath: process.env.READKNIT_CHROME || undefined, headless: true,
      env: { ...process.env, HOME: profile },
      args: ['--disable-extensions-except=' + path, '--load-extension=' + path, '--host-resolver-rules=MAP api.github.com ~NOTFOUND'],
    });
    context.on('weberror', e => errors.push(e.error().message));
    if (!context.serviceWorkers().length) await context.waitForEvent('serviceworker');
    const page = await context.newPage();
    await page.goto(origin + '/icons/icon32.png');
    assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version), version);
    t.diagnostic('Loaded ' + version + ' in ' + context.browser().version());
    return { page, version };
  }

  const { page, version } = await start(resolve(process.env.READKNIT_PREVIOUS_DIR));
  await page.evaluate(() => localStorage.setItem('readknit.tour', 'off'));
  const tab = await context.newPage();
  await tab.goto(url);
  const tabId = await page.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, url);
  const popup = await context.newPage();
  await popup.goto(origin + '/popup.html?tab=' + tabId);
  if (version === '0.0.1') await popup.getByText('Agree and Continue').click();
  await popup.locator('.fetch-row .primary').click();
  await popup.getByText('Saved to library.').waitFor();
  await page.goto(origin + '/library.html');
  const row = page.locator('.book-row', { hasText: 'Coastal Archives' });
  await row.click();
  const book = Number(await row.getAttribute('data-book'));
  assert.ok(book > 0);
  await page.frameLocator('iframe.preview').getByText(/Oceanographers/).first().waitFor();
  await page.evaluate(async ({ book, font }) => {
    localStorage.setItem('readingTools', JSON.stringify({ font, theme: 'sepia', size: 1.2, width: 'narrow' }));
    await (await import('./preferences.js')).setBookPreferences(book, { css: 'p { letter-spacing: 2px !important; }', watchHours: 72 });
  }, { book, font: version === '0.0.1' ? 'sans' : 'inter' });
  await context.close();
  server.close();
  renameSync(path, join(root, 'previous'));

  const { page: library, version: current } = await start(resolve(process.env.READKNIT_EXTENSION_DIR || 'extension'));
  assert.ok(current.localeCompare(version, 'en', { numeric: true }) > 0, 'Expected a newer extension version');
  await context.setOffline(true);
  await library.goto(origin + '/library.html');
  const found = library.locator('.book-row', { hasText: 'Coastal Archives' });
  await found.click();
  assert.equal(Number(await found.getAttribute('data-book')), book);
  const frame = library.frameLocator('iframe.preview[data-ready="true"]');
  const paragraph = frame.locator('p', { hasText: 'Oceanographers' }).first();
  const style = await paragraph.evaluate(p => [getComputedStyle(p).letterSpacing, getComputedStyle(p).fontFamily]);
  assert.equal(style[0], '2px');
  assert.match(style[1], /Inter/);
  assert.equal(await library.evaluate(() => document.documentElement.dataset.readingTheme), 'sepia');
  assert.equal(await library.evaluate(async id => (await chrome.storage.local.get('bookPreferences')).bookPreferences[id].watchHours, book), 72);
  await library.locator('#sidebar input.search-field').fill('seagrass');
  await library.locator('button.search-hit').first().click();
  await frame.locator('mark.readknit-found').first().waitFor();
  assert.ok(!context.pages().some(p => p.url().includes('?welcome')));
  if (process.env.READKNIT_SCREENSHOTS) await library.screenshot({ path: join(process.env.READKNIT_SCREENSHOTS, 'upgraded.png') });
  assert.deepEqual(errors, []);
});
