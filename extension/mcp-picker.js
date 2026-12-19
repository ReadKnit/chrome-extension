import { h, fill } from './dom.js';
import { ICONS } from './icons.js';
import { bookIcon, groupBooks } from './library-rows.js';
import { sharedIds, selectionFor } from './mcp-sharing.js';

export function mcpPicker(books, preferences, saved, toggle, onSelection) {
  const groups = groupBooks(books, preferences);
  // Only the library checkbox grants access to future top-level books.
  let entire = !saved.selected;
  const checked = entire ? new Set(books.map(({ id }) => id)) : sharedIds(saved, preferences.books);
  const empty = new Set(entire ? groups.keys() : saved.collections);
  const rows = new Map();
  const headers = new Map();
  const list = h('div.book-list');
  const total = h('span', { 'aria-live': 'polite' });
  const error = h('p.error', { hidden: true, role: 'alert' });
  const hint = h('p.meta');
  const master = h('input', { type: 'checkbox', 'aria-label': 'Select all books' });
  const picker = h('div.mcp-picker',
    h('div.mcp-total', h('strong', 'Library'), h('label', total, master)), list);
  const controls = h('fieldset.mcp-scope', { 'aria-label': 'Books to share' }, picker, hint, error);

  function choose(items, value) {
    for (const { id } of items) {
      if (value) checked.add(id);
      else checked.delete(id);
    }
  }

  function sync(box, items) {
    const n = items.filter(({ id }) => checked.has(id)).length;
    box.checked = n > 0 && n === items.length;
    box.indeterminate = n > 0 && n < items.length;
    return n;
  }

  function render() {
    hint.textContent = entire ? 'Sharing all current and future books. Uncheck a book or collection to limit access.'
      : 'Only fully checked collections include future additions. Other new books stay private.';
    for (const [id, { row, box }] of rows) {
      box.checked = checked.has(id);
      row.classList.toggle('picked', box.checked);
    }
    for (const [name, box] of headers) {
      const items = groups.get(name);
      if (items.length) sync(box, items);
      else box.checked = empty.has(name);
    }
    const n = books.filter(({ id }) => checked.has(id)).length;
    const collections = [...headers.values()];
    master.checked = entire || (books.length + collections.length > 0 && n === books.length && collections.every((box) => box.checked));
    master.indeterminate = !master.checked && (n > 0 || collections.some((box) => box.checked));
    onSelection(books.find(({ id }) => checked.has(id)));
    total.textContent = n + ' of ' + books.length + ' selected';
  }

  master.onchange = () => {
    entire = master.checked;
    choose(books, entire);
    empty.clear();
    if (entire) for (const name of headers.keys()) empty.add(name);
  };
  let anchor;
  for (const [name, items] of groups) {
    const members = h('div', { hidden: Boolean(name && preferences.collections[name]?.collapsed) });
    if (name) {
      const button = h('button.collection-toggle', {
        type: 'button', 'aria-label': name, 'aria-expanded': String(!members.hidden),
        onclick: () => {
          members.hidden = !members.hidden;
          button.setAttribute('aria-expanded', String(!members.hidden));
        },
      }, h('span', { innerHTML: ICONS.chevron }), h('span.collection-name', name),
      h('span.collection-count', String(items.length)));
      const box = h('input', {
        type: 'checkbox', 'aria-label': 'Select all ' + name,
        onchange: () => {
          choose(items, box.checked);
          if (box.checked) empty.add(name);
          else empty.delete(name);
        },
      });
      headers.set(name, box);
      list.append(h('div.collection', button, h('label', box)));
    }
    for (const book of items) {
      const box = h('input', {
        type: 'checkbox', 'aria-label': 'Select ' + book.title,
        onclick: (event) => {
          if (event.shiftKey && anchor && !anchor.members.hidden) {
            const visible = [...rows.values()].filter((item) => !item.members.hidden);
            const from = visible.indexOf(anchor);
            const to = visible.indexOf(rows.get(book.id));
            choose(visible.slice(Math.min(from, to), Math.max(from, to) + 1), true);
          } else {
            choose([book], box.checked);
            anchor = rows.get(book.id);
          }
        },
      });
      const row = h('label.book-row', { title: book.title }, bookIcon(book),
        h('span.book-text', h('span.book-title', h('span', book.title))), box);
      if (name) row.classList.add('in-collection');
      rows.set(book.id, { id: book.id, row, box, members });
      members.append(row);
    }
    list.append(members);
  }
  if (!books.length && !headers.size) fill(list, h('p.hint', 'Your library is empty.'));

  controls.onchange = async (event) => {
    if (event.target !== master) entire = false;
    render();
    controls.disabled = toggle.disabled = true;
    error.hidden = true;
    try {
      const next = entire ? { selected: false, ids: [], collections: [] } : selectionFor(groups, checked, empty);
      await chrome.storage.local.set({ mcpSharing: next });
      saved = next;
    } catch (reason) {
      controls.replaceWith(mcpPicker(books, preferences, saved, toggle, onSelection), error);
      error.textContent = 'Could not save sharing settings. ' + reason.message;
      error.hidden = false;
    } finally {
      controls.disabled = toggle.disabled = false;
    }
  };
  render();
  return controls;
}
