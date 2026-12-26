import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshBrowser, id, installed, launch, libraryPage } from './browser.mjs';

test('reopening the same profile leaves the welcome tab closed', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'readknit-restart-'));
  let browser = await launch(directory);
  t.after(() => browser.close());
  await (await installed(browser)).close();
  await browser.close();
  browser = await launch(directory);
  const library = await browser.newPage();
  await library.goto(`chrome-extension://${id}/library.html`);
  await library.locator('body.ready').waitFor();
  assert.ok(!browser.pages().some(page => page.url().includes('?welcome')));
});

test('the background worker restarts and answers messages after it stops', async (t) => {
  const started = performance.now();
  const context = await freshBrowser(t);
  const page = await libraryPage(context);
  t.diagnostic(`Browser and library ready in ${Math.round(performance.now() - started)} ms`);
  await t.test('stop, restart and reply', { timeout: 15000 }, () => checkRestart(context, page));
});

async function checkRestart(context, page) {
  const cdp = await context.newCDPSession(page);
  const script = `chrome-extension://${id}/background.js`;
  const running = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  const restarted = Promise.withResolvers();
  let stopping;
  let sawStop = false;
  cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
    for (const version of versions) {
      if (version.scriptURL !== script) continue;
      if (version.runningStatus === 'running') {
        if (sawStop) restarted.resolve();
        else running.resolve(version.versionId);
      }
      if (version.versionId === stopping && version.runningStatus === 'stopped') {
        sawStop = true;
        stopped.resolve();
      }
    }
  });
  await cdp.send('ServiceWorker.enable');
  const probe = () => page.evaluate(() => Promise.race([
    chrome.runtime.sendMessage({ to: 'background', command: 'mcp' }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('No background reply')), 5000)),
  ]));
  assert.equal((await probe()).enabled, false);
  stopping = await running.promise;
  await cdp.send('ServiceWorker.stopWorker', { versionId: stopping });
  await stopped.promise;
  assert.equal((await probe()).enabled, false);
  await restarted.promise;
}

test('Library starts even if reading the manifest file stalls', async (t) => {
  const context = await freshBrowser(t);
  const page = await context.newPage();
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = (url, ...args) => url === '/manifest.json' ? new Promise(() => {}) : original(url, ...args);
  });
  await page.goto(`chrome-extension://${id}/library.html`, { waitUntil: 'commit' });
  await page.locator('body.ready').waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'Debugging' }).waitFor({ timeout: 3000 });
});

function stallBackground() {
  const send = chrome.runtime.sendMessage.bind(chrome.runtime);
  chrome.runtime.sendMessage = (message) => message.to === 'background' ? new Promise(() => {}) : send(message);
}

test('a missing background reply does not block Settings or access to a running engine', async (t) => {
  const context = await freshBrowser(t);
  const page = await libraryPage(context);
  await page.evaluate(stallBackground);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.locator('dialog.settings-sheet').waitFor({ timeout: 3000 });
  await page.addInitScript(stallBackground);
  await page.reload();
  await page.locator('body.ready').waitFor({ timeout: 3000 });
  await page.getByRole('button', { name: 'Hide sidebar' }).click();
  await page.getByRole('button', { name: 'Show sidebar' }).click();

  const tab = await context.newPage();
  await tab.route('https://book.example/news', route => route.fulfill({ contentType: 'text/html', body: '<title>News</title>' }));
  await tab.goto('https://book.example/news');
  const popup = await context.newPage();
  const tabId = await page.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, tab.url());
  await popup.addInitScript(stallBackground);
  await popup.goto(`chrome-extension://${id}/popup.html?tab=${tabId}`);
  await popup.locator('.popup-body .page-line').waitFor({ timeout: 3000 });
});

test('two library tabs can start a single engine without a background reply', async (t) => {
  const context = await freshBrowser(t);
  const first = await libraryPage(context);
  await first.evaluate(() => chrome.runtime.sendMessage({ to: 'background', command: 'stopEngine' }));
  await first.close();
  const tabs = await Promise.all([context.newPage(), context.newPage()]);
  await Promise.all(tabs.map(async (tab) => {
    await tab.addInitScript(stallBackground);
    await tab.goto(`chrome-extension://${id}/library.html`);
    await tab.locator('body.ready').waitFor({ timeout: 8000 });
    assert.equal(await tab.getByRole('alert').count(), 0);
    assert.equal(await tab.evaluate(async () =>
      (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length), 1);
  }));
});

test('a library change survives losing the offscreen document just before the state read', async (t) => {
  const context = await freshBrowser(t);
  const page = await libraryPage(context);
  await page.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.stateReads = 0;
    chrome.runtime.sendMessage = async (message) => {
      if (message.to !== 'engine' || message.command !== 'state') return send(message);
      if (++window.stateReads === 1) await send({ to: 'background', command: 'stopEngine' });
      const reply = await send(message);
      if (reply?.value?.books) window.recovered = true;
      return reply;
    };
  });
  await context.serviceWorkers()[0].evaluate(() => chrome.runtime.sendMessage({ type: 'changed' }).catch(() => {}));
  await page.waitForFunction(() => window.recovered, null, { timeout: 5000 });
  assert.ok(await page.evaluate(() => window.stateReads >= 2));
  assert.equal(await page.locator('.sidebar-notice').textContent(), '');
});

test('a stalled library read keeps the sidebar accessible and reports the failed request', async (t) => {
  const context = await freshBrowser(t);
  const page = await context.newPage();
  await page.addInitScript(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (message) => message.command === 'state' ? new Promise(() => {}) : send(message);
  });
  await page.goto(`chrome-extension://${id}/library.html`);
  await page.getByText('Loading library…').waitFor();
  await page.getByRole('button', { name: 'Hide sidebar' }).click();
  await page.getByRole('button', { name: 'Show sidebar' }).waitFor();
  await page.getByRole('alert').filter({ hasText: 'No reply from the engine (state)' }).waitFor();
  await page.getByRole('button', { name: 'Show sidebar' }).click();
});
