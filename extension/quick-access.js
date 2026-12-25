import { searchWords } from './books.js';
import { count, fill, h, sheet } from './dom.js';
import { ICONS } from './icons.js';
import { bookIcon } from './library-rows.js';
import { engine } from './messages.js';
import { recentPages } from './reading-history.js';

export function quickShortcut(event, open) {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
      event.metaKey === event.ctrlKey || event.key.toLowerCase() !== 'k' ||
      document.querySelector('dialog[open]')) return;
  event.preventDefault();
  if (!event.repeat) open();
}

export async function quickAccess(books, searchIcon) {
  const library = new Map(books.map(book => [book.id, book]));
  const recent = recentPages().filter(page => library.has(page.book));
  const heading = h('h2', { id: 'quick-heading' });
  const list = h('div.quick-list', { id: 'quick-results', role: 'listbox', 'aria-labelledby': heading.id });
  const status = h('div.quick-status', { role: 'status' });
  const input = h('input', {
    type: 'text', autofocus: true, placeholder: 'Search books and pages', autocomplete: 'off',
    role: 'combobox', 'aria-label': 'Search books and pages', 'aria-autocomplete': 'list',
    'aria-controls': list.id, 'aria-expanded': 'true', oninput: filter, onkeydown: keydown,
  });
  const { show, done, dialog } = sheet('quick-access',
    h('div.quick-field', h('span.foot-icon', { innerHTML: searchIcon }), input,
      h('button', { type: 'button', 'aria-label': 'Close quick access', onclick: () => done(null) }, 'Esc')),
    heading, list, status,
    h('footer', h('kbd', '↑'), h('kbd', '↓'), 'Navigate', h('kbd', '↵'), 'Open'));
  dialog.setAttribute('aria-label', 'Quick access');
  let results = [];
  let active = -1;
  let timer;
  let revision = 0;

  function select(index) {
    list.children[active]?.setAttribute('aria-selected', 'false');
    active = index;
    const row = list.children[index];
    if (!row) return input.removeAttribute('aria-activedescendant');
    row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest' });
  }

  function keydown(event) {
    if (event.isComposing || !results.length) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      done(results[active]);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      select((active + (event.key === 'ArrowUp' ? -1 : 1) + results.length) % results.length);
    }
  }

  function render(rows, message = '', selected = 0) {
    results = rows;
    status.textContent = message;
    fill(list, rows.map((place, index) => {
      const book = library.get(place.book);
      const label = place.chapter == null ? count(book.section_count, 'page') : book.title;
      return h('div.quick-result', {
        id: `quick-option-${index}`, role: 'option', 'aria-selected': 'false',
        onmousedown: event => event.preventDefault(),
        onclick: () => done(place),
        onpointermove: event => {
          if (event.pointerType === 'mouse' && active !== index) select(index);
        },
      }, place.chapter == null ? bookIcon(book) : h('span.foot-icon', { innerHTML: ICONS.singlePage }),
      h('div.quick-copy', h('strong', place.title || book.title), h('span', label),
        place.excerpt && h('span.hit-excerpt', place.excerpt.map(part => part.matched ? h('mark', part.text) : part.text))));
    }));
    select(rows.length ? selected : -1);
  }

  function filter() {
    clearTimeout(timer);
    const asked = ++revision;
    const query = input.value.trim();
    heading.textContent = query ? 'Library results' : 'Recently visited';
    if (!query) return render(recent, recent.length ? '' : 'Open a page to see it here.');
    const matches = title => title.toLowerCase().includes(query.toLowerCase());
    const titles = books.filter(book => matches(book.title)).map(book => ({ book: book.id }));
    if (!searchWords(query).length) {
      const rows = [...titles, ...recent.filter(page => matches(page.title))];
      return render(rows, rows.length ? '' : 'Type three characters to search page text.');
    }
    render(titles, 'Searching pages…');
    timer = setTimeout(async () => {
      try {
        const hits = await engine('search', { query });
        if (revision !== asked) return;
        const pages = hits.filter(hit => library.has(hit.document_id)).map(hit => ({
          book: hit.document_id, chapter: hit.display_order, found: query, title: hit.title, excerpt: hit.excerpt,
        }));
        const rows = [...titles, ...pages];
        render(rows, rows.length ? '' : 'No matching books or pages.', Math.max(0, active));
      } catch (error) {
        if (revision === asked) status.textContent = `Couldn't search pages: ${error.message}`;
      }
    }, 120);
  }

  filter();
  const selected = await show();
  clearTimeout(timer);
  revision++;
  if (!selected) return null;
  const { title, excerpt, ...place } = selected;
  return place;
}
