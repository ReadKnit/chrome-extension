// Toolbar popup: New Book for the active tab. Builds a book from the current
// page and any linked pages the user selects. Discovers candidate page lists
// from the rendered tab, lets the user check/uncheck, drag-reorder, or insert
// extra links (pasted or picked on the page), and kicks off background fetches.
//
// Because the engine runs in an offscreen document, closing the popup does not
// interrupt active fetches or link picking; reopening restores state. Active
// and recently finished fetches are listed at the bottom across all tabs. When
// opened directly as `popup.html?tab=ID`, targets that specific tab.

import { DOWNLOADS_AT_A_TIME, downloadsAtATime, setDownloadsAtATime } from './loading.js';
import { h, fill, count, info } from './dom.js';
import { captureTips, grip } from './guides.js';
import { ICONS } from './icons.js';
import { engine, onEngineChange } from './messages.js';

const SOURCE_NAMES = {
  navigation: 'Navigation',
  article_list: 'Article list',
  feed: 'Feed',
  sitemap_xml: 'Sitemap',
};

let tab = null;
let session = null;

/** Sends `command` to the engine and refreshes the popup immediately. */
const ask = async (command, details = {}) => {
  const answer = await engine(command, { tabId: tab.id, ...details });
  if (command !== 'session') {
    await refresh();
  }
  return answer;
};

/** Captures the active tab's current HTML, returning null on restricted browser pages. */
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

/** Opens the library tab (focusing an existing library tab when no `book` ID
 * is specified) and closes the popup. */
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

/** Injects `picker.js`, activates Pick in Page on the active tab, and closes the popup. */
async function pickInPage() {
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['picker.js'] });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.__readknitSetPicking(true) });
  window.close();
}

const view = h('div.popup-body');
/** Renders the header card summarizing the active page (monogram tile, title, URL). */
function pageCard(page) {
  const name = page.title || new URL(page.url).host;
  return h('div.page-card',
    h('span.page-tile', { 'aria-hidden': 'true' }, name.trim().charAt(0).toUpperCase()),
    h('div.page-line', { title: page.url }, h('strong', {}, name), h('span.meta', {}, page.url)));
}

/** Entry ID currently being dragged (defers re-renders until drag finishes). */
let dragged = null;
let drawAfterDrag = false;

/** Returns true if the pointer is in the lower half of `row` (drop below). */
const isBelow = (event, row) => event.clientY - row.getBoundingClientRect().top > row.offsetHeight / 2;

const dropMarks = (row, below = null) => {
  row.classList.toggle('drop-above', below === false);
  row.classList.toggle('drop-below', below === true);
};

/** True while a newly started fetch still needs to be scrolled into view. */
let showFetch = false;

/** Input for pasting URLs in the inline insert row. Persists across redraws. */
const links = h('textarea.links', {
  rows: 1, placeholder: 'Paste one or more URLs', spellcheck: false, 'aria-label': 'Page URLs to add',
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
/** Tracks the current insert target (`id` and `below`) so we reset input when it moves. */
let addingAt = '';

/** Inline row inserted above or below an entry for pasting or picking extra links. */
const addingRow = (depth) => h('div.adding', { style: { marginLeft: `${depth * 16}px` } },
  links,
  h('button.small.primary', { onclick: () => ask('addLinks', { text: links.value }) }, 'Add'),
  h('button.small', { onclick: pickInPage, title: 'Close this popup and click the section of the page containing the links you want, then reopen ReadKnit.' }, 'Pick in Page'),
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
        draggable: session.listedCount > 1, tabIndex: own ? 0 : -1,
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
      session.listedCount > 1 ? grip() : null,
      h('label.entry', { title: entry.url },
        h('input', {
          type: 'checkbox', checked: own || !excluded.has(entry.url), disabled: own,
          onchange: (event) => ask('setChecked', { id: entry.id, checked: event.target.checked }),
        }),
        h('span.entry-text', h('span.entry-title', {}, name)),
        own ? h('span.entry-tag', { title: 'The current page is always included in the book' }, 'This page') : null),
      // Hover `+` buttons on the top and bottom edges to insert pages above or below.
      [false, true].map((below) => h(`button.insert.${below ? 'below' : 'above'}`, {
        onclick: () => ask('beginAdding', { id: entry.id, below }), 'aria-label': `Add pages ${below ? 'below' : 'above'} ${name}`, title: below ? 'Insert links below' : 'Insert links above', innerHTML: ICONS.plus,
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

// Lead with what distinguishes each list. Keep the count visible even when
// a page title is long, and retain the full title in the option tooltip.
function listNames(lists) {
  const names = lists.map(({ source, label, first }) => {
    const name = label?.trim();
    if (source === 'navigation') return name || first || SOURCE_NAMES.navigation;
    const kind = SOURCE_NAMES[source] ?? source;
    return name && name.toLowerCase() !== kind.toLowerCase() ? name + ' · ' + kind : kind;
  });
  return lists.map(({ first, url_count }, i) => {
    let name = names[i];
    if (first && first !== name && names.indexOf(name) !== names.lastIndexOf(name)) name += ' · ' + first;
    const short = name.length > 36 ? name.slice(0, 35).trimEnd() + '…' : name;
    return { title: name, text: short + ' · ' + count(url_count, 'page') };
  });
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
      h('p.message', {}, 'ReadKnit can\'t read this page. Open a web page you want to turn into a book, then reopen ReadKnit.'),
      fetches());
    return;
  }
  const { adding } = session;
  const at = adding ? `${adding.id} ${adding.below}` : '';
  if (at !== addingAt) {
    links.value = '';
  }
  // Preserve scroll position while redrawing during fetch updates.
  const scrolled = view.querySelector('.popup-outline')?.scrollTop ?? 0;
  const typing = document.activeElement === links;
  const names = listNames(session.candidates);
  const outlineBox = h('div.popup-outline', outline());
  fill(view,
    pageCard(session.page),

    h('div.toc-row',
      session.candidates.length || session.discovering ? h('label.from', {}, 'Page list',
        h('select.candidates', { disabled: session.candidates.length === 0, onchange: (event) => ask('select', { id: Number(event.target.value) }) },
          // When no candidate list is selected, the book contains only this page and manually added links.
          session.selectedId === null ? h('option', { selected: true, disabled: session.candidates.length > 0 }, session.discovering ? 'Searching…' : 'This page only') : null,
          session.candidates.map((c, i) => h('option', { value: c.id, selected: c.id === session.selectedId, title: names[i].title, 'data-source': c.source }, names[i].text)))) : h('span.meta.spacer', {}, 'No page lists found'),
      h('button.reload', {
        onclick: lookAgain, disabled: session.discovering, 'aria-label': 'Reload', title: 'Scan this page again for links', innerHTML: ICONS.refetch,
      })),
    session.discovering ? h('p.working', {}, h('span.spinner'), 'Scanning for pages…') : null,
    session.message ? h('p.message', {}, session.message) : null,

    h('div.outline-bar',
      h('span.meta', {}, session.listedCount === 1 ? '1 page selected' : `${session.pageCount} of ${count(session.listedCount, 'page')} selected`),
      h('button.quiet.page-help', { title: 'Show page tips', 'aria-label': 'Show page tips', onclick: () => captureTips(outlineBox, true) }, '?'),
      h('span.spacer'),
      session.listedCount > 1 ? [
        h('button.small', { onclick: () => ask('checkAll') }, 'Select All'),
        h('button.small', { onclick: () => ask('uncheckAll'), title: 'Keep only the current page selected' }, 'Deselect All'),
      ] : null),
    h('div.outline-panel', outlineBox),

    h('div.option-row',
      h('label.toggle', {},
        h('input', { type: 'checkbox', checked: session.followInternalLinks, onchange: (event) => ask('followInternalLinks', { follow: event.target.checked }) }),
        'Include linked pages from the same site'),
      info('Also fetch same-site pages linked from each selected page, placing them right after the page that links to them. This can make the book much larger. Pages disallowed for automated clients in robots.txt are skipped.')),

    h('div.fetch-row',
      h('button.primary', { onclick: () => { showFetch = true; ask('fetchPages'); } }, `Fetch ${count(session.pageCount, 'Page')}`),
      h('label.downloads', {},
        'Concurrent downloads',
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
      info(`Maximum pages and images downloaded at the same time (${DOWNLOADS_AT_A_TIME.least}–${DOWNLOADS_AT_A_TIME.most}). Higher values are faster; lower values are gentler on rate-limited sites. Saved for future books.`)),

    fetches());
  outlineBox.scrollTop = scrolled;
  if (!session.discovering && !adding) captureTips(outlineBox);
  if (adding && (at !== addingAt || typing)) {
    links.focus();
    links.scrollIntoView({ block: 'nearest' });
  }
  addingAt = at;
  // Scroll the newly started fetch into view at the bottom until it stores its first snapshot.
  if (showFetch && session.fetches[0]) {
    view.querySelector('.fetch-item').scrollIntoView({ block: 'nearest' });
    showFetch = session.fetches[0].state === 'fetching' && session.fetches[0].bookId === null;
  }
}

const fetches = () => (session.fetches.length ? h('section.fetches', h('h2', {}, 'Fetches'), session.fetches.map(fetchItem)) : null);

/** Renders a single active or recently finished fetch card. */
function fetchItem(fetch) {
  const busy = fetch.state === 'fetching';
  return h('div.fetch-item', { 'data-fetch': fetch.id },
    h('div.fetch-head',
      h('strong.fetch-title', { title: fetch.title }, fetch.title),
      busy ? null : h('button.small.link', { onclick: () => ask('dismissFetch', { id: fetch.id }), title: 'Remove from this list', 'aria-label': `Remove ${fetch.title} from this list` }, '×')),
    fetch.state === 'fetching' ? [h('progress', { value: fetch.fraction, max: 1 }), h('p.meta', {}, fetch.progressText)] : null,
    // The book can be opened as soon as its first progressive snapshot is stored.
    fetch.state === 'fetching' && fetch.bookId !== null
      ? h('p.meta', {}, 'You can start reading stored chapters while the rest download. ', h('button.small', { onclick: () => openLibrary(fetch.bookId) }, 'Open Book'))
      : null,
    busy ? h('button.small', {
      onclick: () => ask('cancelFetch', { id: fetch.id }), disabled: fetch.cancelling, title: fetch.bookId === null ? 'Cancel fetch without creating a book' : 'Cancel fetch and keep chapters already downloaded',
    }, 'Cancel') : null,
    fetch.state === 'done' ? h('p.ok', {}, 'Saved to library. ', h('button.small', { onclick: () => openLibrary(fetch.bookId) }, 'Open Book')) : null,
    fetch.state === 'cancelled' && fetch.bookId === null ? h('p.meta', {}, 'Canceled — no book was created.') : null,
    fetch.state === 'cancelled' && fetch.bookId !== null
      ? h('p.meta', {}, 'Canceled — downloaded chapters were kept; remaining pages are marked missing. ', h('button.small', { onclick: () => openLibrary(fetch.bookId) }, 'Open Book'))
      : null,
    fetch.state === 'failed' ? h('p.error', {}, fetch.reason) : null,
    fetch.failures.length ? h('p.warning', { title: fetch.failures.slice(0, 20).join('\n') }, `${count(fetch.failures.length, 'item')} couldn't be downloaded`) : null);
}

async function lookAgain() {
  const page = await pageInTab();
  if (page) {
    await ask('lookAgain', { page });
  }
}

async function start() {
  const asked = new URLSearchParams(location.search).get('tab');
  [tab] = asked ? [await chrome.tabs.get(Number(asked))] : await chrome.tabs.query({ active: true, currentWindow: true });
  fill(document.body,
    h('header.popup-header',
      h('img', { src: 'icons/icon32.png', alt: '' }),
      h('h1', {}, 'New Book'),
      h('span.spacer'),
      h('button.quiet', { onclick: () => openLibrary(), title: 'Open your library to read, edit, and export books' }, 'Library')),
    view);
  fill(view, h('p.working', {}, h('span.spinner'), 'Reading page…'));
  onEngineChange(refresh);
  const page = await pageInTab();
  if (page) {
    await ask('open', { page });
  }
  await refresh();
}

start().catch((error) => fill(view, h('p.error', {}, error.message)));
