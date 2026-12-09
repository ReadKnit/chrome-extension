// The popup of the extension's toolbar button: New Book for the page the
// user is on. The book consists of that page and the pages it leads to.
// The popup offers the lists of pages found for the page, as its tab shows
// it. The pages of the chosen list are listed under the page itself. The
// user can keep or exclude each one, drag it to another position, and add
// links above or below it, typed or picked in the page. The selected pages
// are fetched.
//
// The engine does the work in its offscreen document. The popup can
// therefore close while a fetch runs or while the user picks links in the
// page, and finds everything unchanged when it opens again. The running
// fetches and the most recently finished ones are listed under the form,
// by book, regardless of the tab they were started from. When the popup is
// opened as a page (popup.html?tab=ID), it works on that tab.

import { DOWNLOADS_AT_A_TIME, downloadsAtATime, setDownloadsAtATime } from './loading.js';
import { h, fill, count, info } from './dom.js';
import { ICONS } from './icons.js';
import { engine, onEngineChange } from './messages.js';

const SOURCE_NAMES = {
  navigation: 'Links in the page',
  article_list: 'List of articles',
  feed: 'Feed',
  sitemap_xml: 'Sitemap',
};

let tab = null;
let session = null;

/** Sends `command` to the engine, then immediately redraws the popup with
 * the new state. Returns the engine's answer. */
const ask = async (command, details = {}) => {
  const answer = await engine(command, { tabId: tab.id, ...details });
  if (command !== 'session') {
    await refresh();
  }
  return answer;
};

/** Returns the page the tab shows, as currently rendered. Returns nothing
 * for a page the extension cannot read (the browser's own pages). */
async function pageInTab() {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({ url: location.href, title: document.title, html: document.documentElement.outerHTML }),
    });
    return /^https?:/.test(result.url) ? result : null;
  } catch {
    return null;
  }
}

async function refresh() {
  session = await ask('session');
  render();
}

/** Opens the library, at `book` when one is given. Without a book, a tab
 * that already shows the library is brought to the front. */
async function openLibrary(book) {
  const url = chrome.runtime.getURL(`library.html${book ? `?book=${book}` : ''}`);
  const library = chrome.runtime.getURL('library.html');
  const open = (await chrome.runtime.getContexts({ contextTypes: ['TAB'] })).find((page) => page.documentUrl.startsWith(library));
  if (open && !book) {
    await chrome.tabs.update(open.tabId, { active: true });
  } else {
    await chrome.tabs.create({ url });
  }
  window.close();
}

/** Turns picking on in the page and closes the popup, so the user can pick
 * the links for the row they are adding. */
async function pickInPage() {
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['picker.js'] });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.__readknitSetPicking(true) });
  window.close();
}

const view = h('div.popup-body');
/** Returns the card of the page the book is made from: the first letter of its name, its name and its URL. */
function pageCard(page) {
  const name = page.title || new URL(page.url).host;
  return h('div.page-card',
    h('span.page-tile', { 'aria-hidden': 'true' }, name.trim().charAt(0).toUpperCase()),
    h('div.page-line', { title: page.url }, h('strong', {}, name), h('span.meta', {}, page.url)));
}

/** The row being dragged to another position in the list. The list is not
 * redrawn while a row is dragged. */
let dragged = null;
let drawAfterDrag = false;

/** Returns whether the pointer is in the lower half of `row`, which means
 * below it. */
const isBelow = (event, row) => event.clientY - row.getBoundingClientRect().top > row.offsetHeight / 2;

const dropMarks = (row, below = null) => {
  row.classList.toggle('drop-above', below === false);
  row.classList.toggle('drop-below', below === true);
};

/** Whether the fetch the user just started still has to be scrolled into view. */
let showFetch = false;

/** The field for typed links in the row that adds them. It is kept across redraws of the popup. */
const links = h('textarea.links', {
  rows: 1, placeholder: 'Paste one or more addresses', spellcheck: false, 'aria-label': 'Addresses of the pages to add',
  onkeydown: (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      ask('addLinks', { text: links.value });
    } else if (event.key === 'Escape') {
      event.preventDefault();
      ask('cancelAdding');
    }
  },
});
/** The row where links are being added, as last drawn: `id` and `below` */
let addingAt = '';

/** Returns the row above or below an entry where links are added, typed or picked in the page. */
const addingRow = (depth) => h('div.adding', { style: { marginLeft: `${depth * 16}px` } },
  links,
  h('button.small.primary', { onclick: () => ask('addLinks', { text: links.value }) }, 'Add'),
  h('button.small', { onclick: pickInPage, title: 'Closes this, for you to click the part of the page that links to the pages you want. Open ReadKnit again when you are done.' }, 'Pick in Page'),
  h('button.small.quiet', { onclick: () => ask('cancelAdding'), 'aria-label': 'Cancel adding pages' }, '×'));

function outline() {
  const excluded = new Set(session.excluded);
  const { adding } = session;
  const rows = [];
  const addRows = (entries, depth) => {
    for (const entry of entries) {
      const own = entry.id === session.ownId;
      const name = entry.title || (own && session.page.title) || entry.url;
      const here = adding?.id === entry.id;
      if (here && !adding.below) {
        rows.push(addingRow(depth));
      }
      const row = h('div.entry-row', {
        draggable: true,
        'data-entry': entry.id,
        style: { paddingLeft: `${depth * 16}px` },
        ondragstart: (event) => {
          dragged = entry.id;
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', entry.url);
          row.classList.add('dragged');
        },
        ondragover: (event) => {
          if (dragged !== null && dragged !== entry.id) {
            event.preventDefault();
            dropMarks(row, isBelow(event, row));
          }
        },
        ondragleave: () => dropMarks(row),
        ondrop: (event) => {
          event.preventDefault();
          dropMarks(row);
          if (dragged !== null && dragged !== entry.id) {
            engine('move', { tabId: tab.id, id: dragged, beside: entry.id, below: isBelow(event, row) });
          }
        },
        ondragend: () => {
          dragged = null;
          row.classList.remove('dragged');
          if (drawAfterDrag) {
            refresh();
          }
        },
        onkeydown: (event) => {
          if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault();
            ask('step', { id: entry.id, down: event.key === 'ArrowDown' }).then(() => view.querySelector(`[data-entry="${entry.id}"] input`)?.focus());
          }
        },
      },
      h('span.grip', { 'aria-hidden': 'true', title: 'Drag to another place in the book' }, '⋮⋮'),
      h('label.entry', { title: entry.url },
        h('input', {
          type: 'checkbox', checked: own || !excluded.has(entry.url), disabled: own,
          onchange: (event) => ask('setChecked', { id: entry.id, checked: event.target.checked }),
        }),
        h('span.entry-text', h('span.entry-title', {}, name)),
        own ? h('span.entry-tag', { title: 'The page you are on is always in the book' }, 'This page') : null),
      // The buttons for adding pages, on the row's upper and lower edges. While
      // hovered, each draws the line where the pages will be inserted.
      [false, true].map((below) => h(`button.insert.${below ? 'below' : 'above'}`, {
        onclick: () => ask('beginAdding', { id: entry.id, below }), 'aria-label': `Add pages ${below ? 'below' : 'above'} ${name}`, title: 'Add pages here', innerHTML: ICONS.plus,
      })));
      rows.push(row);
      if (here && adding.below) {
        rows.push(addingRow(depth));
      }
      addRows(entry.sub_urls, depth + 1);
    }
  };
  addRows(session.entries, 0);
  return rows;
}

/** Returns the name of a list of pages that was found: how it was found,
 * and its label when the label adds information. */
const nameOf = ({ source, label }) => {
  const found = SOURCE_NAMES[source] ?? source;
  return [found, label !== found && label].filter(Boolean).join(' · ');
};

/** Returns the full name of a list: its name, the page it starts at when
 * another list has the same name, and its number of pages. */
function listName(list) {
  const name = nameOf(list);
  const alike = session.candidates.some((other) => other.id !== list.id && nameOf(other) === name);
  return [name, alike && list.first && `from “${list.first}”`, count(list.url_count, 'page')].filter(Boolean).join(' · ');
}

function render() {
  if (!session) {
    return;
  }
  if (dragged !== null) {
    drawAfterDrag = true;
    return;
  }
  drawAfterDrag = false;
  if (!session.page) {
    fill(view,
      h('p.message', {}, 'ReadKnit can\'t read this page. Open the page your book starts from, and open this again.'),
      fetches());
    return;
  }
  const { adding } = session;
  const at = adding ? `${adding.id} ${adding.below}` : '';
  if (at !== addingAt) {
    links.value = '';
  }
  // The list is redrawn as a fetch progresses. Keep the user's scroll position.
  const scrolled = view.querySelector('.popup-outline')?.scrollTop ?? 0;
  const typing = document.activeElement === links;
  fill(view,
    pageCard(session.page),
    h('p.intro', {}, 'The book is this page and the pages you select below, in this order.'),

    h('div.toc-row',
      h('label.from', {}, 'Pages from',
        h('select.candidates', { disabled: session.candidates.length === 0, onchange: (event) => ask('select', { id: Number(event.target.value) }) },
          // With no list chosen, the book is the page and the links added to it.
          session.selectedId === null ? h('option', { selected: true, disabled: session.candidates.length > 0 }, session.discovering ? 'Looking…' : 'This page alone') : null,
          session.candidates.map((c) => h('option', { value: c.id, selected: c.id === session.selectedId }, listName(c))))),
      info('The places ReadKnit found pages this one leads to: the links in the page, a list of articles, the site\'s feed or its sitemap. Choose the one that lists the pages you want; the list below shows its pages.'),
      h('button.reload', {
        onclick: lookAgain, disabled: session.discovering, 'aria-label': 'Reload', title: 'Reload: reads the page as it is now, for when it has shown more since you opened this', innerHTML: ICONS.refetch,
      })),
    session.discovering ? h('p.working', {}, h('span.spinner'), 'Looking for the pages this page leads to…') : null,
    session.message ? h('p.message', {}, session.message) : null,

    h('div.outline-bar',
      h('span.meta', {}, `${session.pageCount} of ${count(session.listedCount, 'page')} selected`),
      info('Select the pages the book is to have. Drag a row to another place, or press Alt with the up or down arrow on it, to change the order of the book. Point at a row and click the + on its upper or lower edge to add pages at that place. The page you are on is always in the book.'),
      h('span.spacer'),
      h('button.small', { onclick: () => ask('checkAll') }, 'Select All'),
      h('button.small', { onclick: () => ask('uncheckAll'), title: 'Leaves this page alone selected' }, 'Deselect All')),
    h('div.popup-outline', outline()),

    h('div.option-row',
      h('label.toggle', {},
        h('input', { type: 'checkbox', checked: session.followInternalLinks, onchange: (event) => ask('followInternalLinks', { follow: event.target.checked }) }),
        'Add the pages the selected pages link to'),
      info('Each selected page is read for links to other pages of the same site, and those pages are fetched into the book too, after the page that links to them. The book can grow a lot. Pages the site\'s robots.txt asks programs to leave are left.')),

    h('div.fetch-row',
      h('button.primary', { onclick: () => { showFetch = true; ask('fetchPages'); } }, `Fetch ${count(session.pageCount, 'Page')}`),
      h('label.downloads', {},
        'Downloads at once',
        h('input', {
          type: 'number', min: DOWNLOADS_AT_A_TIME.least, max: DOWNLOADS_AT_A_TIME.most, step: 1, value: String(downloadsAtATime()),
          onchange: (event) => {
            const number = Number(event.target.value);
            if (Number.isInteger(number) && number >= DOWNLOADS_AT_A_TIME.least && number <= DOWNLOADS_AT_A_TIME.most) {
              setDownloadsAtATime(number);
            } else {
              event.target.value = String(downloadsAtATime());
            }
          },
        })),
      info(`How many pages and images ReadKnit asks a site for at the same time, from ${DOWNLOADS_AT_A_TIME.least} to ${DOWNLOADS_AT_A_TIME.most}. More is faster; fewer is gentler on the site, and less likely to be refused by one that limits how fast it is asked. It is kept for the next books.`)),

    fetches());
  const outlineBox = view.querySelector('.popup-outline');
  outlineBox.scrollTop = scrolled;
  if (adding && (at !== addingAt || typing)) {
    links.focus();
    links.scrollIntoView({ block: 'nearest' });
  }
  addingAt = at;
  // The fetch just started is below everything else. Scroll it into view
  // until it reports that the book can be opened.
  if (showFetch && session.fetches[0]) {
    view.querySelector('.fetch-item').scrollIntoView({ block: 'nearest' });
    showFetch = session.fetches[0].state === 'fetching' && session.fetches[0].bookId === null;
  }
}

const fetches = () => (session.fetches.length ? h('section.fetches', h('h2', {}, 'Fetches'), session.fetches.map(fetchItem)) : null);

/** Returns the item of one fetch, named after its book: its progress, or its result. */
function fetchItem(fetch) {
  const busy = fetch.state === 'fetching';
  return h('div.fetch-item', { 'data-fetch': fetch.id },
    h('div.fetch-head',
      h('strong.fetch-title', { title: fetch.title }, fetch.title),
      busy ? null : h('button.small.link', { onclick: () => ask('dismissFetch', { id: fetch.id }), title: 'Remove from this list', 'aria-label': `Remove ${fetch.title} from this list` }, '×')),
    fetch.state === 'fetching' ? [h('progress', { value: fetch.fraction, max: 1 }), h('p.meta', {}, fetch.progressText)] : null,
    // The book can be read while it is fetched, as far as it has been stored.
    fetch.state === 'fetching' && fetch.bookId !== null
      ? h('p.meta', {}, 'You can start reading what is already stored while the rest downloads. ', h('button.small', { onclick: () => openLibrary(fetch.bookId) }, 'Open It'))
      : null,
    busy ? h('button.small', {
      onclick: () => ask('cancelFetch', { id: fetch.id }), disabled: fetch.cancelling, title: fetch.bookId === null ? 'Stop fetching: no book is made of what came so far' : 'Stop fetching: the book keeps what was read, the rest missing',
    }, 'Cancel') : null,
    fetch.state === 'done' ? h('p.ok', {}, 'The book is in the library. ', h('button.small', { onclick: () => openLibrary(fetch.bookId) }, 'Open It')) : null,
    fetch.state === 'cancelled' && fetch.bookId === null ? h('p.meta', {}, 'Cancelled: no book was made') : null,
    fetch.state === 'cancelled' && fetch.bookId !== null
      ? h('p.meta', {}, 'Cancelled: the book has what was read, the rest missing. ', h('button.small', { onclick: () => openLibrary(fetch.bookId) }, 'Open It'))
      : null,
    fetch.state === 'failed' ? h('p.error', {}, fetch.reason) : null,
    fetch.failures.length ? h('p.warning', { title: fetch.failures.slice(0, 20).join('\n') }, `${fetch.failures.length} could not be downloaded`) : null);
}

async function lookAgain() {
  const page = await pageInTab();
  if (page) {
    await ask('lookAgain', { page });
  }
}

/** The key, in the extension's storage, that records that the user agreed
 * to how ReadKnit makes a book. */
const AGREED = 'agreedToHowItWorks';
const PRIVACY = 'https://github.com/ReadKnit/chrome-extension/blob/main/PRIVACY.md';

/** Explains, the first time, how a book is made, and waits for the user to
 * agree. Nothing is requested from the page or its site before that. */
async function agreed() {
  if ((await chrome.storage.local.get(AGREED))[AGREED]) {
    return;
  }
  await new Promise((resolve) => {
    fill(view, h('section.how-it-works',
      h('h2', {}, 'How ReadKnit makes a book'),
      h('p', {}, 'ReadKnit reads the page you are on to find the pages of a book, and asks their site for the ones you choose, the way your browser does when you read them: signed in where you are.'),
      h('p', {}, 'The books are kept in this browser, on your computer. Nothing of them, of you or of what you read is sent to ReadKnit or to anyone else.'),
      h('p.meta', {}, h('a', { href: PRIVACY, target: '_blank', rel: 'noreferrer' }, 'Privacy')),
      h('button.primary', { onclick: resolve }, 'Agree and Continue')));
  });
  await chrome.storage.local.set({ [AGREED]: true });
}

async function start() {
  const asked = new URLSearchParams(location.search).get('tab');
  [tab] = asked ? [await chrome.tabs.get(Number(asked))] : await chrome.tabs.query({ active: true, currentWindow: true });
  fill(document.body,
    h('header.popup-header',
      h('img', { src: 'icons/icon32.png', alt: '' }),
      h('h1', {}, 'New Book'),
      h('span.spacer'),
      h('button.quiet', { onclick: () => openLibrary(), title: 'Your books, to read, edit and export' }, 'Library')),
    view);
  render();
  await agreed();
  fill(view, h('p.working', {}, h('span.spinner'), 'Reading the page…'));
  onEngineChange(refresh);
  const page = await pageInTab();
  if (page) {
    await ask('open', { page });
  }
  await refresh();
}

start().catch((error) => fill(view, h('p.error', {}, error.message)));
