import { followReadingTheme } from './reading-tools.js';
import { DOWNLOADS_AT_A_TIME, downloadsAtATime, setDownloadsAtATime } from './loading.js';
import { h, fill, count, info } from './dom.js';
import { ICONS } from './icons.js';
import { engine, onEngineChange } from './messages.js';

followReadingTheme();

let tab = null;
let session = null;

function failed(error) {
  fill(view, h('p.error', {}, error.message));
}

async function ask(command, details = {}) {
  try {
    await engine(command, { tabId: tab.id, ...details });
    await refresh();
  } catch (error) {
    failed(error);
  }
}

async function pageInTab() {
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['serialize-page.js'] });
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        url: location.href,
        title: document.title,
        html: (globalThis.__readknitSerializeHtml ?? ((node) => node.outerHTML))(document.documentElement),
        faviconUrl: document.querySelector('link[rel~="icon" i]')?.href,
      }),
    });
    if (!/^https?:/.test(result.url)) return null;
    if (tab.url === result.url && tab.favIconUrl) result.faviconUrl = tab.favIconUrl;
    return result;
  } catch {
    return null;
  }
}

async function refresh() {
  session = await engine('session', { tabId: tab.id });
  render();
}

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

async function pickInPage() {
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['picker.js'] });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.__readknitSetPicking(true) });
  window.close();
}

const view = h('div.popup-body');
const sampleError = h('p.error', { role: 'alert', hidden: true });
const sample = h('button.quiet', {
  onclick: async () => {
    sample.disabled = true;
    sampleError.hidden = true;
    try {
      await openLibrary(await engine('sample'));
    } catch (error) {
      sampleError.textContent = `Couldn't open the sample: ${error.message}`;
      sampleError.hidden = false;
      sample.disabled = false;
    }
  },
}, 'Read a sample →');
const sleeping = h('div.sleeping',
  h('img', { src: 'sleeping-book.svg', alt: '' }),
  h('strong', {}, 'This page is a little sleepy'),
  h('p', {}, 'No readable links here. Open an article or a chapter list, then click ReadKnit again.'),
  sample, sampleError);

function pageCard(page) {
  const name = page.title || new URL(page.url).host;
  return h('div.page-card',
    h('span.page-tile', { 'aria-hidden': 'true' }, name.trim().charAt(0).toUpperCase()),
    h('div.page-line', { title: page.url }, h('strong', {}, name), h('span.meta', {}, page.url)),
    h('button.reload', {
      onclick: lookAgain, disabled: session.discovering, 'aria-label': 'Reload', title: 'Scan this page again for links', innerHTML: ICONS.refetch,
    }));
}

let dragged = null;
let drawAfterDrag = false;

const isBelow = (event, row) => event.clientY - row.getBoundingClientRect().top > row.offsetHeight / 2;

const dropMarks = (row, below = null) => {
  row.classList.toggle('drop-above', below === false);
  row.classList.toggle('drop-below', below === true);
};

let showFetch = false;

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
let addingAt = '';
let ownScrollSignature = null;
let ownScrollFrame = null;
let ownScrollTarget = null;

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
        className: own ? 'entry-row current-page' : 'entry-row',
        draggable: session.listedCount > 1, tabIndex: -1,
        'data-entry': entry.id,
        'aria-current': own ? 'page' : null,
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
            engine('move', { tabId: tab.id, id: dragged, beside: entry.id, below: isBelow(event, row) }).catch(failed);
          }
        },
        ondragend: () => {
          dragged = null;
          row.classList.remove('dragged');
          if (drawAfterDrag) {
            refresh().catch(failed);
          }
        },
        onkeydown: (event) => {
          if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault();
            ask('step', { id: entry.id, down: event.key === 'ArrowDown' }).then(() => view.querySelector(`[data-entry="${entry.id}"] input`)?.focus());
          }
        },
      },
      session.listedCount > 1 ? h('span.grip', { 'aria-hidden': 'true', title: 'Drag to reorder or press Alt + ↑ or ↓' }, '⋮⋮') : null,
      h('label.entry', { title: entry.url },
        h('input', {
          type: 'checkbox', checked: !excluded.has(entry.url),
          onchange: (event) => ask('setChecked', { id: entry.id, checked: event.target.checked }),
        }),
        h('span.entry-text', h('span.entry-title', {}, name)),
        own ? h('span.entry-tag', {}, 'This page') : null),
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
    fill(view, sleeping, fetches());
    return;
  }
  const { adding } = session;
  const at = adding ? `${adding.id} ${adding.below}` : '';
  if (at !== addingAt) {
    links.value = '';
  }
  const scrolled = view.querySelector('.popup-outline')?.scrollTop ?? 0;
  const typing = document.activeElement === links;
  const outlineBox = h('div.popup-outline', outline());
  fill(view,
    pageCard(session.page),

    session.discovering ? h('p.working', {}, h('span.spinner'), 'Scanning for pages…') : null,
    session.message ? h('p.message', {}, session.message) : null,

    h('div.outline-bar',
      h('span.meta', {}, session.listedCount === 1 && session.pageCount ? '1 page selected' : `${session.pageCount} of ${count(session.listedCount, 'page')} selected`),
      h('span.spacer'),
      session.listedCount > 1 ? [
        h('button.small', { onclick: () => ask('checkAll') }, 'Select All'),
        h('button.small', { onclick: () => ask('uncheckAll') }, 'Deselect All'),
      ] : null),
    h('div.outline-panel', outlineBox),

    h('div.option-row',
      h('label.toggle', {},
        h('input', { type: 'checkbox', checked: session.followInternalLinks, onchange: (event) => ask('followInternalLinks', { follow: event.target.checked }) }),
        'Include referenced pages'),
      info('Also fetch same-site pages linked from each selected page, placing them right after the page that links to them. This can make the book much larger. Pages disallowed for automated clients in robots.txt are skipped.')),

    h('div.fetch-row',
      h('button.primary', { disabled: !session.pageCount, onclick: () => { showFetch = true; ask('fetchPages'); } }, `Fetch ${count(session.pageCount, 'Page')}`),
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
  const stopOwnScroll = () => { ownScrollTarget = null; };
  outlineBox.addEventListener('wheel', stopOwnScroll, { passive: true, once: true });
  outlineBox.addEventListener('pointerdown', stopOwnScroll, { passive: true, once: true });
  outlineBox.addEventListener('touchstart', stopOwnScroll, { passive: true, once: true });
  outlineBox.addEventListener('scrollend', () => {
    if (ownScrollTarget !== null && Math.abs(outlineBox.scrollTop - ownScrollTarget) <= 2) {
      ownScrollTarget = null;
    }
  });
  const ownRow = outlineBox.querySelector('.entry-row.current-page');
  const ownIndex = ownRow ? [...outlineBox.querySelectorAll('.entry-row')].indexOf(ownRow) : -1;
  const signature = ownRow ? `${session.page.url}|${ownIndex}` : null;
  if (ownRow && (signature !== ownScrollSignature || ownScrollTarget !== null)) {
    ownScrollSignature = signature;
    cancelAnimationFrame(ownScrollFrame);
    const maxScroll = Math.max(0, outlineBox.scrollHeight - outlineBox.clientHeight);
    if (maxScroll > 0) {
      const boxRect = outlineBox.getBoundingClientRect();
      const rowRect = ownRow.getBoundingClientRect();
      const top = rowRect.top - boxRect.top + outlineBox.scrollTop;
      const bottom = top + rowRect.height;
      const visibleTop = outlineBox.scrollTop + 6;
      const visibleBottom = outlineBox.scrollTop + outlineBox.clientHeight - 6;
      const target = ownScrollTarget !== null
        ? Math.max(0, Math.min(ownScrollTarget, maxScroll))
        : (top < visibleTop || bottom > visibleBottom)
          ? Math.max(0, Math.min(top - (outlineBox.clientHeight - rowRect.height) / 2, maxScroll))
          : null;
      if (target !== null && Math.abs(outlineBox.scrollTop - target) > 2) {
        ownScrollTarget = target;
        const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
        ownScrollFrame = requestAnimationFrame(() => {
          outlineBox.scrollTo({ top: target, behavior: reduced ? 'instant' : 'smooth' });
          if (reduced) ownScrollTarget = null;
        });
      } else {
        ownScrollTarget = null;
      }
    } else {
      ownScrollTarget = null;
    }
  }
  if (adding && (at !== addingAt || typing)) {
    links.focus();
    links.scrollIntoView({ block: 'nearest' });
  }
  addingAt = at;
  if (showFetch && session.fetches[0]) {
    view.querySelector('.fetch-item').scrollIntoView({ block: 'nearest' });
    showFetch = session.fetches[0].state === 'fetching' && session.fetches[0].bookId === null;
  }
}

const fetches = () => (session.fetches.length ? h('section.fetches', h('h2', {}, 'Fetches'), session.fetches.map(fetchItem)) : null);

function fetchItem(fetch) {
  const busy = fetch.state === 'fetching';
  return h('div.fetch-item', { 'data-fetch': fetch.id },
    h('div.fetch-head',
      h('strong.fetch-title', { title: fetch.title }, fetch.title),
      busy ? null : h('button.small.link', { onclick: () => ask('dismissFetch', { id: fetch.id }), title: 'Remove from this list', 'aria-label': `Remove ${fetch.title} from this list` }, '×')),
    fetch.state === 'fetching' ? [h('progress', { value: fetch.fraction, max: 1 }), h('p.meta', {}, fetch.progressText)] : null,
    fetch.state === 'fetching' && fetch.bookId !== null
      ? h('p.meta', {}, 'You can start reading stored chapters while the rest download. ', h('button.small.open-book', { onclick: () => openLibrary(fetch.bookId) }, 'Open Book'))
      : null,
    busy ? h('button.small', {
      onclick: () => ask('cancelFetch', { id: fetch.id }), disabled: fetch.cancelling, title: fetch.bookId === null ? 'Cancel fetch without creating a book' : 'Cancel fetch and keep chapters already downloaded',
    }, 'Cancel') : null,
    fetch.state === 'done' ? h('p.ok', {}, 'Saved to library. ', h('button.small.open-book', { onclick: () => openLibrary(fetch.bookId) }, 'Open Book')) : null,
    fetch.state === 'cancelled' && fetch.bookId === null ? h('p.meta', {}, 'Canceled — no book was created.') : null,
    fetch.state === 'cancelled' && fetch.bookId !== null
      ? h('p.meta', {}, 'Canceled — downloaded chapters were kept; remaining pages are marked missing. ', h('button.small.open-book', { onclick: () => openLibrary(fetch.bookId) }, 'Open Book'))
      : null,
    fetch.state === 'failed' ? h('p.error', {}, fetch.reason) : null,
    fetch.failures.length ? h('p.warning', { title: fetch.failures.slice(0, 20).join('\n') }, `${count(fetch.failures.length, 'item')} couldn't be downloaded`) : null);
}

async function lookAgain() {
  ownScrollSignature = null;
  ownScrollTarget = null;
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
      h('button', { onclick: () => openLibrary(), title: 'Open your library to read, edit, and export books' },
        h('span.tool-icon', { innerHTML: ICONS.library }), 'Library')),
    view);
  fill(view, h('p.working', {}, h('span.spinner'), 'Reading page…'));
  onEngineChange(() => refresh().catch(failed));
  const page = await pageInTab();
  if (page) await ask('open', { page });
  else await ask('closeSession');
}

start().catch(failed);
