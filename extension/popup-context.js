import { h, fill } from './dom.js';
import { engine } from './messages.js';

const store = /^https:\/\/(?:chromewebstore\.google\.com\/|chrome\.google\.com\/webstore(?:\/|$))/;
export const webPage = (url) => /^https?:\/\//.test(url) && !store.test(url);

const action = (name, onclick) => h('button.link', { onclick }, name);

export async function tabContext(tab, selectTab, openLibrary) {
  const error = h('p.error', { role: 'alert', hidden: true });
  const extra = h('div.context-extra');
  const sample = action('Read a sample →', async () => {
    sample.disabled = true;
    error.hidden = true;
    try {
      await openLibrary(await engine('sample'));
    } catch (reason) {
      error.textContent = `Couldn't open the sample: ${reason.message}`;
      error.hidden = false;
      sample.disabled = false;
    }
  });
  const card = (art, title, text, ...buttons) => h('section.tab-context',
    h('div.context-head',
      art ? h('span.context-art', { 'aria-hidden': 'true', innerHTML: art })
        : h('img', { src: 'sleeping-book.svg', alt: '' }),
      h('div', h('strong', title), h('p', text), h('div.context-actions', buttons))),
    extra, error);

  async function listTabs() {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const choices = tabs.filter(({ id, url }) => id !== tab.id && webPage(url));
    fill(extra, choices.length ? h('div.tab-choices', choices.map(({ id, title, url }) =>
      h('button', { title: url, onclick: () => selectTab(id) },
        h('strong', title || url), h('span.meta', url))))
      : h('p.meta', 'Open an article in this window, then click ReadKnit on that tab.'));
  }
  const choose = action('Choose a tab', async () => {
    steps.textContent = 'Show steps';
    if (extra.querySelector('.tab-choices')) fill(extra);
    else await listTabs();
  });
  const steps = action('Show steps', () => {
    const visible = extra.querySelector('ol');
    steps.textContent = visible ? 'Show steps' : 'Hide steps';
    fill(extra, visible ? null : h('ol',
      h('li', 'Find ReadKnit on Chrome’s Extensions page and open Details.'),
      h('li', 'Under Site access, allow the site you want to save.'),
      h('li', 'Return to the article and click ReadKnit.')));
  });

  const url = tab.url || '';
  if (url.startsWith(chrome.runtime.getURL('library.html'))) {
    const place = (contents) => chrome.runtime.sendMessage({ type: 'readingPlace', tabId: tab.id, contents });
    const book = await place(false).catch(() => null);
    if (book) {
      const chapter = book.chapter ? ` · Chapter ${book.chapter} of ${book.total}` : '';
      return card(ART.own, 'Continue reading', book.title + chapter,
        action('Resume chapter', () => window.close()),
        action('Contents', async () => { await place(true); window.close(); }));
    }
    return card(ART.own, 'Start a new book', 'Choose an article from another tab or explore The Living Coast.', choose, sample);
  }
  if (store.test(url)) {
    await listTabs();
    return card(ART.store, 'Save a guide or review instead', 'Chrome protects store listings. Choose another open page to save.');
  }
  if (url.startsWith('chrome://extensions/')) {
    return card(ART.extensions, 'Manage site access', 'If an article didn’t load, check which sites ReadKnit can read.', steps, choose);
  }
  if (!url || /^(?:about:blank|chrome(?:-search)?:\/\/(?:newtab|new-tab-page|local-ntp)\/)/.test(url)) {
    return card(null, 'Start a book', 'Pick an open article or try a short read from ReadKnit.', choose, sample);
  }
  if (webPage(url)) {
    return card(ART.blocked, 'Can’t read this page', 'Let ReadKnit access this site in Chrome, then try again.',
      steps, action('Try again', () => selectTab(tab.id)));
  }
  return card(ART.blocked, 'Choose a web page', 'ReadKnit can save articles and chapter lists from websites.', choose);
}

const ART = {
 own:`<svg viewBox="0 0 118 90" fill="none" stroke-linejoin="round"><ellipse cx="56" cy="81" rx="52" ry="4" fill="#8799ed" opacity=".2"/><g stroke="#8799ed" stroke-width="2.5">
 <rect x="10" y="21" width="21" height="57" rx="4" fill="#c4d1ff"/><rect x="32" y="9" width="25" height="69" rx="4" fill="#899eec" stroke="#b9c6ff"/><rect x="58" y="27" width="16" height="51" rx="4" fill="#f1f3ff"/><path d="M11 30h19M11 65h19m29-32h14m-14 36h14M34 20h21m-21 46h21" stroke="#5869ca"/><path d="M39 8h10v21l-5-4-5 4z" stroke="none" fill="#ffad77"/>
 <g transform="rotate(-17 90 76)"><rect x="87" y="19" width="18" height="59" rx="4" fill="#e2eaff"/><path d="M87 27h18m-18 40h18"/></g>
 <path d="M87 6v12m-6-6h12M109 29v8m-4-4h8" stroke-linecap="round"/></g></svg>`,
 extensions:`<svg viewBox="0 0 100 85"><g stroke-width="2.3" stroke="#8196ee" stroke-linejoin="round"><rect x="6" y="13" width="80" height="59" rx="7" fill="#dbe5ff"/><path d="M6 28h80" fill="none"/><path d="M15 21h1m6 0h1m6 0h1M17 39h18m-18 9h26m-26 9h14" stroke-linecap="round"/><path d="M53 39h13c-4-12 16-12 12 0h11v13c12-4 12 15 0 11v13H76c4-12-15-12-11 0H53V64c12 4 12-15 0-11Z" fill="#98aaff" stroke="#5c71d7"/><path d="M68 11V2m-5 5h10" fill="none" stroke-linecap="round"/></g><circle cx="77" cy="54" r="4" fill="#ffb387"/></svg>`,
 store:`<svg viewBox="0 0 100 85" fill="#e1e9ff" stroke="#8497ef" stroke-width="2.5" stroke-linejoin="round"><rect x="15" y="32" width="70" height="43" rx="4"/><path d="M7 32 20 10h59l14 22q-1 19-17 7-10 10-17 0-9 10-18 0-9 9-17 0Q10 50 7 32Z" fill="#a2b2fa"/><path d="m28 31 9-21m13 21V10m22 21-9-21" stroke="#fafaff" stroke-width="8"/><path d="M30 75V53h16v22M55 53h18v9H55z" fill="#ffb387"/></svg>`,
 blocked:`<svg viewBox="0 0 100 85" stroke="#8ea1ed" stroke-width="3"><rect x="19" y="8" width="54" height="69" rx="6" fill="#e2ebff"/><path d="M30 22h32M30 32h28M30 42h12"/><path d="M61 55V44a10 10 0 0 1 20 0v11" fill="none" stroke-width="6"/><rect x="52" y="51" width="37" height="29" rx="5" fill="#8297ea" stroke="#6d82dd"/><path d="M71 61v9" stroke="#fff" stroke-linecap="round"/></svg>`
};
