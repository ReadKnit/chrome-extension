import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = fileURLToPath(new URL('.', import.meta.url));
export const extension = process.env.READKNIT_EXTENSION_DIR ? resolve(process.env.READKNIT_EXTENSION_DIR) : resolve(here, '../extension');

function extensionId(path) {
  const hash = createHash('sha256').update(path).digest('hex').slice(0, 32);
  return [...hash].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('');
}

export const id = extensionId(extension);

// Chrome can announce a new page while its URL is still empty.
export async function openingLibrary(browser, query = 'book=', existing) {
  const page = existing ?? await browser.waitForEvent('page', { timeout: query === 'welcome' ? 30000 : 10000 });
  const target = `chrome-extension://${id}/library.html?${query}`;
  await page.waitForURL(url => url.href.startsWith(target), { waitUntil: 'commit', timeout: 10000 });
  return page;
}

export async function installed(browser) {
  const existing = browser.pages().find(tab => !tab.url() || tab.url() === `chrome-extension://${id}/library.html?welcome`);
  const page = await openingLibrary(browser, 'welcome', existing);
  await page.waitForSelector('.welcome .primary');
  return page;
}

export async function launch(profile) {
  return chromium.launchPersistentContext(profile, {
    env: { ...process.env, HOME: profile },
    channel: 'chromium',
    executablePath: process.env.READKNIT_CHROME || undefined,
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: ['--mute-audio', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--host-resolver-rules=MAP other.test 127.0.0.1, MAP api.github.com ~NOTFOUND'],
  });
}

export async function freshBrowser(t) {
  const profile = mkdtempSync(join(tmpdir(), 'readknit-test-'));
  const browser = await launch(profile);
  t.after(async () => {
    await browser.close();
    rmSync(profile, { recursive: true, force: true });
  });
  const welcome = await installed(browser);
  await welcome.evaluate(() => localStorage.setItem('readknit.tour', 'off'));
  await welcome.close();
  return browser;
}

export async function libraryPage(browser) {
  const page = await browser.newPage();
  await page.goto(`chrome-extension://${id}/library.html`);
  await page.locator('body.ready').waitFor();
  return page;
}
