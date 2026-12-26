import { followReadingTheme } from './reading-tools.js';
import { DOWNLOADS_AT_A_TIME, downloadsAtATime, setDownloadsAtATime } from './loading.js';
import { h, fill, count, info, sheet } from './dom.js';
import { fetchCard } from './fetch-card.js';
import { tabContext, webPage } from './popup-context.js';
import { ICONS, svg } from './icons.js';
import { ExportForm } from './export-form.js';
import { catalogOf, enabledPlugins } from './plugins.js';
import { saveFormats } from './exports.js';
import { askBackground, engine, onEngineChange } from './messages.js';

followReadingTheme();

let tab = null;
let session = null;
let pendingEdits = 0;

function failed(error) {
  fill(view, h('p.error', {}, error.message));
}

async function ask(command, details = {}) {
  // Apply sends the displayed snapshot, so wait for every edit and its refresh.
  const refreshSelection = !['cancelFetch', 'dismissFetch'].includes(command);
  if (refreshSelection) {
    pendingEdits++;
    download.disabled = true;
  }
  try {
    await engine(command, { tabId: tab.id, ...details });
    if (refreshSelection) await refresh();
  } catch (error) {
    failed(error);
  } finally {
    if (refreshSelection) {
      pendingEdits--;
      if (session?.page) updateDownload();
    }
  }
}

async function pageInTab() {
  if (!webPage(tab.url)) return null;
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

async function openLibrary(book, { reveal = false } = {}) {
  const library = chrome.runtime.getURL('library.html');
  const open = (await chrome.runtime.getContexts({ contextTypes: ['TAB'] })).find((page) => page.documentUrl.startsWith(library));
  if (open && !book) {
    await chrome.tabs.update(open.tabId, { active: true });
  } else {
    const url = new URL(library);
    if (book != null) url.searchParams.set('book', book);
    if (reveal) url.searchParams.set('reveal', '1');
    await chrome.tabs.create({ url: url.href });
  }
  window.close();
}

async function pickInPage() {
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['picker.js'] });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => window.__readknitSetPicking(true) });
  await chrome.tabs.update(tab.id, { active: true });
  window.close();
}

const view = h('div.popup-body');
const heading = h('h1', 'New Book');
const downloads = h('section.fetches', { 'aria-label': 'Downloads' });
const cards = new Map();
let context;

function pageCard(page) {
  const name = page.title || new URL(page.url).host;
  return h('div.page-card',
    h('span.page-tile', { 'aria-hidden': 'true' }, name.trim().charAt(0).toUpperCase()),
    h('div.page-line', { title: page.url }, h('strong', {}, name),
      session.discovering ? h('span.working', h('span.spinner'), 'Scanning for pages…') : h('span.meta', {}, page.url)),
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
            ask('move', { id: dragged, beside: entry.id, below: isBelow(event, row) });
          }
        },
        ondragend: () => {
          dragged = null;
          row.classList.remove('dragged');
          if (drawAfterDrag) render();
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

function downloadSettings() {
  const { least, most } = DOWNLOADS_AT_A_TIME;
  const number = h('input', { type: 'number', min: least, max: most, required: true, value: downloadsAtATime() });
  const { show, done } = sheet('sheet.download-settings',
    h('h2.sheet-title', 'Download settings'),
    h('label', 'Concurrent downloads', number),
    h('p.meta', `Maximum pages and images downloaded at once (${least}–${most}). Lower values are gentler on rate-limited sites.`),
    h('div.sheet-actions',
      h('button', { onclick: () => done() }, 'Cancel'),
      h('button.primary', { onclick: () => {
        if (!number.reportValidity()) return;
        setDownloadsAtATime(number.valueAsNumber);
        done();
      } }, 'Done')));
  show();
}

let destination = 'store';
let form;
let chosen = [];
let starting = false;
const formats = h('div.popup-formats');
const download = h('button.primary', { onclick: fetchSelected });
const summary = h('span.meta', { role: 'status' });
const tabs = h('div.destinations', { role: 'group', 'aria-label': 'Destination' }, [
  ['store', 'Add to Library', ICONS.library, 'Add to the library without downloading files'],
  ['export', 'Download As', ICONS.export, 'Download files without adding a book to the library'],
  ['both', 'Both', svg('<path d="M2 2h6v12H2zM11.5 2v8m-2-2 2 2 2-2M10 14h4"/>'), 'Add to the library and download files'],
].map(([value, label, icon, title]) => h('button', { value, title, onclick: () => selectDestination(value) },
  h('span.tool-icon', { innerHTML: icon }), label)));

function updateDownload() {
  const store = destination === 'store';
  for (const button of tabs.children) button.setAttribute('aria-pressed', String(button.value === destination));
  formats.hidden = summary.hidden = store;
  summary.textContent = chosen.length > 1 ? chosen.length + ' formats · 1 ZIP' : chosen.length ? '1 format' : 'Choose a format';
  download.textContent = 'Apply to ' + count(session.pageCount, 'Page');
  download.disabled = starting || pendingEdits > 0 || !session.pageCount || (!store && (!chosen.length || form.busy));
}

async function selectDestination(name) {
  destination = name;
  updateDownload();
  if (name === 'store' || formats.childElementCount) return;
  fill(formats, h('p.meta', 'Loading formats…'));
  try {
    const catalog = catalogOf(await enabledPlugins());
    if (!catalog.length) throw new Error('Enable an export format in Library → Settings → Plugins.');
    form = new ExportForm(catalog, [], ids => {
      chosen = ids;
      updateDownload();
    });
    await form.load({ compact: true });
    fill(formats, form.element);
  } catch (error) {
    fill(formats, h('p.error', error.message));
  }
}

async function resolveDuplicate({ token, matches, exporting }) {
  showFetch = false;
  const { id: tabId, url } = tab;
  const target = h('select', { 'aria-label': 'Saved book' }, matches.map(({ id, title }) =>
    h('option', { value: id }, matches.length > 1 ? title + ' (#' + id + ')' : title)));
  const { show, done } = sheet('sheet.duplicate',
    h('h2', 'Already in your library'),
    h('p', exporting ? 'Saving and downloading are paused until you choose what to do.' : 'Saving is paused until you choose what to do.'),
    target,
    h('p', 'Merge updates matching pages and adds new ones. Replace removes pages outside this selection.'),
    h('div.sheet-actions',
      h('button', { onclick: () => done(null) }, 'Cancel'),
      h('button', { onclick: () => done({}) }, 'Create new'),
      h('button', { onclick: () => done({ replacing: Number(target.value) }) }, 'Replace'),
      h('button.primary', { onclick: () => done({ replacing: Number(target.value), merge: true }) }, 'Merge')));
  const choice = await show();
  showFetch = !!choice;
  await askBackground('answerDuplicate', { tabId, url, token, choice });
}

async function fetchSelected() {
  starting = true;
  updateDownload();
  view.inert = true;
  try {
    const { fetches, ...selection } = session;
    const request = { tabId: tab.id, selection, exportOnly: destination === 'export' };
    if (destination !== 'store') {
      request.formats = chosen;
      request.options = form.optionsFor(chosen);
      saveFormats([...form.selectedFormats]);
    }
    showFetch = true;
    const decision = await askBackground('submitPages', { request });
    if (decision.matches) await resolveDuplicate(decision);
  } catch (error) {
    showFetch = false;
    if (destination === 'store') failed(error);
    else form.say(error.message, true);
  } finally {
    view.inert = false;
    starting = false;
    updateDownload();
  }
}

function render() {
  if (dragged !== null) {
    drawAfterDrag = true;
    return;
  }
  drawAfterDrag = false;
  if (!session.page) {
    fill(view, context);
    showFetches(session.fetches);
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

    session.message ? h('p.message', {}, session.message) : null,

    h('div.outline-bar',
      h('span.meta', {}, session.listedCount === 1 && session.pageCount ? '1 page selected' : `${session.pageCount} of ${count(session.listedCount, 'page')} selected`),
      h('span.spacer'),
      session.listedCount > 1 ? [
        h('button.small', { onclick: () => ask('checkAll') }, 'Select All'),
        h('button.small', { onclick: () => ask('checkAll', { checked: false }) }, 'Deselect All'),
      ] : null),
    h('div.outline-panel', outlineBox),

    h('div.option-row',
      h('label.toggle', {},
        h('input', { type: 'checkbox', checked: session.followInternalLinks, onchange: (event) => ask('followInternalLinks', { follow: event.target.checked }) }),
        'Include referenced pages'),
      info('Also download same-site pages linked from each selected page, placing them right after the page that links to them. This can make the book much larger. Pages disallowed for automated clients in robots.txt are skipped.'),
      h('span.spacer'),
      h('button.small.quiet', { onclick: downloadSettings }, h('span.tool-icon', { innerHTML: ICONS.settings }), 'Settings')),
    tabs, formats, h('div.fetch-row', download, summary));
  updateDownload();
  showFetches(session.fetches);
  outlineBox.scrollTop = scrolled;
  const ownRow = outlineBox.querySelector('.current-page');
  const signature = ownRow && `${session.page.url}|${[...outlineBox.children].indexOf(ownRow)}`;
  if (ownRow && signature !== ownScrollSignature) {
    const box = outlineBox.getBoundingClientRect();
    const row = ownRow.getBoundingClientRect();
    const settled = () => { ownScrollSignature = signature; };
    if (row.top < box.top || row.bottom > box.bottom) {
      // A second discovery pass may interrupt the first scroll. Retry until
      // it settles, unless the user takes over.
      for (const event of ['scrollend', 'pointerdown', 'wheel', 'touchstart']) {
        outlineBox.addEventListener(event, settled, { passive: true, once: true });
      }
      outlineBox.scrollBy({
        top: row.top - box.top + (row.height - box.height) / 2,
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    } else settled();
  }
  if (adding && (at !== addingAt || typing)) {
    links.focus();
    links.scrollIntoView({ block: 'nearest' });
  }
  addingAt = at;
}

function showFetches(fetches) {
  session.fetches = fetches;
  for (const [id, card] of cards) {
    if (!fetches.some((fetch) => fetch.id === id)) {
      card.item.remove();
      cards.delete(id);
    }
  }
  const ordered = fetches.toSorted((a, b) =>
    Number(b.state === 'fetching') - Number(a.state === 'fetching') || b.id - a.id);
  for (const [index, fetch] of ordered.entries()) {
    let card = cards.get(fetch.id);
    const at = downloads.children[index] ?? null;
    if (!card) {
      card = fetchCard(fetch.id, ask, openLibrary);
      cards.set(fetch.id, card);
      downloads.insertBefore(card.item, at);
    } else if (card.item !== at) {
      downloads.moveBefore(card.item, at);
    }
    card.update(fetch);
  }
  if (showFetch && fetches.length) {
    cards.get(fetches[0].id).item.scrollIntoView({ block: 'nearest' });
    showFetch = false;
  }
}

async function updateFetches({ refetches }) {
  if (!session) return;
  const active = session.fetches.filter((fetch) => fetch.state === 'fetching');
  if (!refetches || active.some((fetch) => fetch.bookId === null)) {
    showFetches(await engine('fetches'));
  } else if (active.length) {
    showFetches(session.fetches.map((fetch) => refetches[fetch.bookId]?.fetch.id === fetch.id ? refetches[fetch.bookId].fetch : fetch));
  }
}

async function lookAgain() {
  ownScrollSignature = null;
  const page = await pageInTab();
  if (page) {
    await ask('lookAgain', { page });
  }
}

async function selectTab(id) {
  fill(view, h('p.working', {}, h('span.spinner'), 'Reading page…'));
  try {
    tab = id == null ? (await chrome.tabs.query({ active: true, currentWindow: true }))[0] : await chrome.tabs.get(id);
    if (!tab.url) {
      // A reader tab also has a chapter preview frame. Only the top frame identifies the tab.
      const [own] = await chrome.runtime.getContexts({ contextTypes: ['TAB'], tabIds: [tab.id], frameIds: [0] });
      tab.url = own?.documentUrl;
    }
    const page = await pageInTab();
    heading.textContent = page || !tab.url || tab.url.startsWith('chrome://newtab/') ? 'New Book' : 'ReadKnit';
    if (page) {
      await ask('open', { page });
      const decision = await askBackground('pendingDuplicate', { tabId: tab.id, url: page.url });
      if (decision.matches && !starting) await resolveDuplicate(decision);
    } else {
      context = await tabContext(tab, selectTab, openLibrary);
      await ask('closeSession');
    }
  } catch (error) {
    failed(error);
  }
}

async function start() {
  document.body.append(h('main.popup-surface',
    h('header.popup-header',
      h('img', { src: 'icons/icon32.png', alt: '' }),
      heading,
      h('span.spacer'),
      h('button', { onclick: () => openLibrary(), title: 'Open your library to read, edit, and export books' },
        h('span.tool-icon', { innerHTML: ICONS.library }), 'Library')),
    view, downloads));
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'discovered' && message.tabId === tab?.id) refresh().catch(failed);
  });
  onEngineChange((message) => updateFetches(message).catch(failed));
  const asked = new URLSearchParams(location.search).get('tab');
  await selectTab(asked === null ? null : Number(asked));
}

start().catch(failed);
